import {
  type ContextSpec,
  getRefInfo,
  type OpenApiNonBooleanSchemaObject,
} from '@orval/core';
import { getAtPath } from '@orval/core';

import type { MockSchema } from '../../types';

// Resolve a `$ref` (following `$ref`-to-`$ref` alias chains, like the model
// side's `derefComponentSchema`) to its target schema. `seen` holds the refs
// on the current traversal path and breaks cycles; returns undefined for
// unresolvable or already-visited refs.
function derefAllOfMember(
  member: MockSchema,
  context: ContextSpec,
  seen: Set<string>,
): Partial<OpenApiNonBooleanSchemaObject> | undefined {
  let current: unknown = member;

  while (
    current &&
    typeof current === 'object' &&
    '$ref' in current &&
    typeof current.$ref === 'string'
  ) {
    const ref = current.$ref;
    if (seen.has(ref)) {
      return undefined;
    }
    seen.add(ref);
    const { refPaths } = getRefInfo(ref, context);
    current = Array.isArray(refPaths)
      ? getAtPath(context.spec, refPaths)
      : undefined;
  }

  return current && typeof current === 'object'
    ? (current as Partial<OpenApiNonBooleanSchemaObject>)
    : undefined;
}

// `allOf` makes `required` the union across every member, including `$ref`'d
// ones (resolved through alias chains and nested `allOf`, cycle-guarded by
// `seen`) and constraint-only members (`{ required: [...] }` alone, #3750).
//
// Boundary filter: names collected from a nested composition count only when
// that composition also declares the property. The generated types work the
// same way (core getters/combine.ts, #3663), and collecting more than the
// model requires would flip the #910 cyclic-reference guard from omission to
// `key: null` on a property the type keeps optional. Direct members are
// exempt: their `required` applies to the composition being emitted now.
//
// Returns the declared property names alongside `required` so callers one
// level up can apply the same boundary filter.
interface AllOfGraphNode {
  ownProps: string[];
  ownRequired: string[];
  children: AllOfGraphNode[];
}

function collectNestedAllOf(
  rootSchema: Partial<OpenApiNonBooleanSchemaObject>,
  rootProps: string[],
  context: ContextSpec,
  memberSeen: Set<string>,
  declared: Set<string>,
  required: string[],
  requiredSet: Set<string>,
): void {
  const refCache = new Map<
    string,
    Partial<OpenApiNonBooleanSchemaObject> | null
  >();
  const nodeBySchema = new Map<
    Partial<OpenApiNonBooleanSchemaObject>,
    AllOfGraphNode
  >();

  const resolveMember = (
    member: unknown,
  ): Partial<OpenApiNonBooleanSchemaObject> | undefined => {
    if (
      member &&
      typeof member === 'object' &&
      '$ref' in member &&
      typeof member.$ref === 'string'
    ) {
      const ref = member.$ref;
      if (memberSeen.has(ref)) {
        return undefined;
      }
      if (refCache.has(ref)) {
        return refCache.get(ref) ?? undefined;
      }
      const resolved = derefAllOfMember(
        member as MockSchema,
        context,
        new Set(memberSeen),
      );
      refCache.set(ref, resolved ?? null);
      return resolved;
    }
    return derefAllOfMember(member as MockSchema, context, new Set(memberSeen));
  };

  const makeNode = (
    schema: Partial<OpenApiNonBooleanSchemaObject>,
    ownPropsOverride?: string[],
  ): AllOfGraphNode => {
    const existing = nodeBySchema.get(schema);
    if (existing) return existing;

    const properties = schema.properties as Record<string, unknown> | undefined;
    const ownProps =
      ownPropsOverride ??
      (properties && typeof properties === 'object'
        ? Object.keys(properties)
        : []);
    const node: AllOfGraphNode = {
      ownProps,
      ownRequired: Array.isArray(schema.required) ? schema.required : [],
      children: [],
    };
    nodeBySchema.set(schema, node);
    return node;
  };

  // Iterative graph construction avoids stack overflow on deep linear chains.
  const rootNode = makeNode(rootSchema, rootProps);
  const expanded = new Set<AllOfGraphNode>();
  const buildQueue: Array<{
    schema: Partial<OpenApiNonBooleanSchemaObject>;
    node: AllOfGraphNode;
  }> = [{ schema: rootSchema, node: rootNode }];

  while (buildQueue.length > 0) {
    const item = buildQueue.pop();
    if (!item || expanded.has(item.node)) continue;
    expanded.add(item.node);
    if (!Array.isArray(item.schema.allOf)) continue;
    for (const child of item.schema.allOf as MockSchema[]) {
      const resolved = resolveMember(child);
      if (!resolved) continue;
      const childNode = makeNode(resolved);
      item.node.children.push(childNode);
      if (!expanded.has(childNode)) {
        buildQueue.push({ schema: resolved, node: childNode });
      }
    }
  }

  // Iterative Tarjan SCC condensation computes the properties declared anywhere
  // in each node's reachable `allOf` subgraph in O(V + E * P) without call-stack
  // growth (P = distinct property count). For non-root cyclic SCCs, reachability
  // includes properties declared on cycle members themselves rather than pruning
  // them by an arbitrary path prefix.
  let nextIndex = 0;
  const indexOf = new Map<AllOfGraphNode, number>();
  const lowLink = new Map<AllOfGraphNode, number>();
  const onStack = new Set<AllOfGraphNode>();
  const stack: AllOfGraphNode[] = [];
  const sccOf = new Map<AllOfGraphNode, number>();
  const sccDeclared: Set<string>[] = [];

  for (const start of nodeBySchema.values()) {
    if (indexOf.has(start)) continue;
    const callStack: Array<{ node: AllOfGraphNode; childIdx: number }> = [
      { node: start, childIdx: 0 },
    ];
    const idx0 = nextIndex++;
    indexOf.set(start, idx0);
    lowLink.set(start, idx0);
    stack.push(start);
    onStack.add(start);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const { node } = frame;
      if (frame.childIdx < node.children.length) {
        const child = node.children[frame.childIdx++];
        const childIndex = indexOf.get(child);
        if (childIndex === undefined) {
          const newIdx = nextIndex++;
          indexOf.set(child, newIdx);
          lowLink.set(child, newIdx);
          stack.push(child);
          onStack.add(child);
          callStack.push({ node: child, childIdx: 0 });
        } else if (onStack.has(child)) {
          const curLow = lowLink.get(node) ?? indexOf.get(node) ?? 0;
          lowLink.set(node, Math.min(curLow, childIndex));
        }
        continue;
      }

      callStack.pop();
      const nodeIdx = indexOf.get(node) ?? 0;
      const nodeLow = lowLink.get(node) ?? nodeIdx;
      if (callStack.length > 0) {
        const parent = callStack[callStack.length - 1].node;
        const parentLow = lowLink.get(parent) ?? 0;
        lowLink.set(parent, Math.min(parentLow, nodeLow));
      }

      if (nodeLow === nodeIdx) {
        const sccId = sccDeclared.length;
        const members: AllOfGraphNode[] = [];
        const props = new Set<string>();
        for (let member = stack.pop(); member; member = stack.pop()) {
          onStack.delete(member);
          sccOf.set(member, sccId);
          members.push(member);
          for (const prop of member.ownProps) {
            props.add(prop);
          }
          if (member === node) break;
        }
        const seenChildSccs = new Set<number>();
        for (const member of members) {
          for (const child of member.children) {
            const childScc = sccOf.get(child);
            if (
              childScc !== undefined &&
              childScc !== sccId &&
              !seenChildSccs.has(childScc)
            ) {
              seenChildSccs.add(childScc);
              for (const prop of sccDeclared[childScc]) {
                props.add(prop);
              }
            }
          }
        }
        sccDeclared.push(props);
      }
    }
  }

  const rootScc = sccOf.get(rootNode);
  if (rootScc !== undefined) {
    for (const prop of sccDeclared[rootScc]) {
      declared.add(prop);
    }
  }
  // Boundary filter per parent node: a child's `required` names survive only
  // when declared in the parent's own `properties` or reachable `allOf` subgraph.
  for (const parent of nodeBySchema.values()) {
    const parentScc = sccOf.get(parent);
    if (parentScc === undefined) continue;
    const parentDeclared = sccDeclared[parentScc];
    for (const child of parent.children) {
      for (const name of child.ownRequired) {
        if (parentDeclared.has(name) && !requiredSet.has(name)) {
          requiredSet.add(name);
          required.push(name);
        }
      }
    }
  }
}

export function collectAllOfRequiredWithDeclared(
  schemas: MockSchema[],
  context: ContextSpec,
  seen: Set<string>,
): { required: string[]; declared: Set<string> } {
  const required: string[] = [];
  const requiredSet = new Set<string>();
  const declared = new Set<string>();

  for (const val of schemas) {
    // Keep the cycle guard scoped to each direct member so a target visited
    // inside one member's nested chain can still be evaluated as a later direct
    // member whose `required` counts unfiltered.
    const memberSeen = new Set(seen);
    const schema = derefAllOfMember(val, context, memberSeen);
    if (!schema) {
      continue;
    }

    const properties = schema.properties as Record<string, unknown> | undefined;
    const ownProps =
      properties && typeof properties === 'object'
        ? Object.keys(properties)
        : [];
    for (const key of ownProps) {
      declared.add(key);
    }

    if (Array.isArray(schema.required)) {
      for (const name of schema.required) {
        if (!requiredSet.has(name)) {
          requiredSet.add(name);
          required.push(name);
        }
      }
    }

    if (Array.isArray(schema.allOf)) {
      collectNestedAllOf(
        schema,
        ownProps,
        context,
        memberSeen,
        declared,
        required,
        requiredSet,
      );
    }
  }

  return { required, declared };
}

export function collectAllOfRequired(
  schemas: MockSchema[],
  context: ContextSpec,
): string[] {
  return collectAllOfRequiredWithDeclared(schemas, context, new Set()).required;
}
