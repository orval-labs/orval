import type {
  ContextSpec,
  OpenApiNonBooleanSchemaObject,
  OpenApiSchemaObject,
} from '../types';
import { isObject, isSchemaNullable, isString } from '../utils/assertion';
import type { SchemaDirection } from './ref-policy';
import { getLocalRefTarget, getRef } from './refs';
import { ALTERNATIVE_KEYS, COMPOSITION_KEYS } from './schema-keys';
import {
  getCompositionKeys,
  hasProperties,
  isNonBoolean,
  toCanonicalNullable,
} from './schema-type';

/** Track the declaration site even when several fields share the same input schema object. */
export function atRequestEnumPath(
  context: ContextSpec,
  ...segments: (string | number)[]
): ContextSpec {
  const scope = context.requestEnums;
  if (!scope) return context;
  // Traversal of a named ref computes metadata; that component emits its own declarations.
  if (context.parents?.length) return { ...context, requestEnums: undefined };
  return {
    ...context,
    requestEnums: { ...scope, path: [...scope.path, ...segments] },
  };
}

// Dropping an empty allOf member must preserve the declaration sites of later members.
const sourceAllOfIndexes = new WeakMap<OpenApiNonBooleanSchemaObject, number>();
export const getSourceAllOfIndex = (
  member: OpenApiSchemaObject,
  index: number,
) => (isNonBoolean(member) ? (sourceAllOfIndexes.get(member) ?? index) : index);

type IsHidden = (schema: OpenApiSchemaObject | undefined) => boolean;

type Discriminator = NonNullable<
  OpenApiNonBooleanSchemaObject['discriminator']
>;

// A projected union can still dispatch its writable tags. The remaining
// variants lack the tag and must be handled separately by serializers.
const partialMappings = new WeakMap<Discriminator, Discriminator['mapping']>();
export const getWritableDiscriminatorMapping = (discriminator: Discriminator) =>
  discriminator.mapping ?? partialMappings.get(discriminator);

// Serializers can inspect the original member without treating arbitrary allOf
// intersections as safe structural alternatives.
const projectedDiscriminatorMembers = new WeakMap<
  OpenApiNonBooleanSchemaObject,
  { member: OpenApiSchemaObject; tag: OpenApiNonBooleanSchemaObject }
>();
export const getProjectedDiscriminatorMember = (
  schema: OpenApiNonBooleanSchemaObject,
) => projectedDiscriminatorMembers.get(schema);

interface DirectionalReferences {
  resolve: (ref: string) => OpenApiSchemaObject | undefined;
  project: (
    ref: string,
    inherited: ReadonlySet<string>,
    omitDiscriminator?: string,
  ) => string;
  isProjectedEmpty: (ref: string) => boolean;
  markProjectedEmpty: (schema: OpenApiNonBooleanSchemaObject) => void;
}

const hiddenKeys = (
  schema: OpenApiNonBooleanSchemaObject,
  isHidden: IsHidden,
  resolve?: DirectionalReferences['resolve'],
  seen = new Set<OpenApiNonBooleanSchemaObject>(),
): string[] => {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const properties = isObject(schema.properties) ? schema.properties : {};
  const keys = Object.entries(properties)
    .filter(([, property]) => isHidden(property))
    .map(([key]) => key);
  for (const member of Array.isArray(schema.allOf) ? schema.allOf : []) {
    if (isNonBoolean(member)) {
      keys.push(...hiddenKeys(member, isHidden, resolve, seen));
    }
  }
  const ref = getRef(schema);
  if (resolve && ref) {
    const target = resolve(ref);
    if (isNonBoolean(target)) {
      keys.push(...hiddenKeys(target, isHidden, resolve, seen));
    }
  }
  return keys;
};

export const getRequestReferenceOmissions = (
  target: OpenApiNonBooleanSchemaObject,
  resolve: DirectionalReferences['resolve'],
  inherited: ReadonlySet<string>,
  omitDiscriminator?: string,
): { keys: string[]; discriminator?: string } => {
  if (inherited.size === 0 && omitDiscriminator === undefined)
    return { keys: [] };
  const locallyHidden = new WeakMap<
    OpenApiNonBooleanSchemaObject,
    Set<string>
  >();
  const getHidden = (schema: OpenApiNonBooleanSchemaObject) => {
    const existing = locallyHidden.get(schema);
    if (existing) return existing;
    const hidden = new Set(
      hiddenKeys(
        schema,
        (property) => hasDirectionalFlag(property, 'readOnly', resolve),
        resolve,
      ),
    );
    locallyHidden.set(schema, hidden);
    return hidden;
  };
  const visible = (
    schema: OpenApiSchemaObject | undefined,
    key: string,
    seen: Set<OpenApiNonBooleanSchemaObject>,
  ): boolean => {
    if (!isNonBoolean(schema) || seen.has(schema) || getHidden(schema).has(key))
      return false;
    seen.add(schema);
    if (
      (isObject(schema.properties) && Object.hasOwn(schema.properties, key)) ||
      (Array.isArray(schema.required) && schema.required.includes(key)) ||
      schema.discriminator?.propertyName === key
    )
      return true;
    const ref = getRef(schema);
    return (
      (ref !== undefined && visible(resolve(ref), key, seen)) ||
      COMPOSITION_KEYS.some(
        (kind) =>
          Array.isArray(schema[kind]) &&
          schema[kind].some((member) => visible(member, key, seen)),
      )
    );
  };
  // The tag can be synthesized by discriminator mapping during model generation.
  const discriminator =
    omitDiscriminator !== undefined && !getHidden(target).has(omitDiscriminator)
      ? omitDiscriminator
      : undefined;
  return {
    keys: [...inherited]
      .filter((key) => key !== discriminator && visible(target, key, new Set()))
      .toSorted(),
    discriminator,
  };
};

const declaresContent = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  hasProperties(schema) ||
  (Array.isArray(schema.allOf) && schema.allOf.length > 0);

const hasWritableSiblings = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  hasProperties(schema) ||
  getCompositionKeys(schema).length > 0 ||
  (Array.isArray(schema.required) && schema.required.length > 0) ||
  !!(schema.additionalProperties ?? schema.unevaluatedProperties);

const isEmptied = (
  before: OpenApiSchemaObject | undefined,
  after: OpenApiSchemaObject,
): boolean =>
  isNonBoolean(before) &&
  isNonBoolean(after) &&
  declaresContent(before) &&
  !declaresContent(after) &&
  !getRef(after) &&
  !after.oneOf &&
  !after.anyOf &&
  !(after.additionalProperties ?? after.unevaluatedProperties);

// Null stays accepted when the schema, or an allOf member now dropped, allowed it.
const wasNullable = (
  before: OpenApiNonBooleanSchemaObject,
  after: OpenApiNonBooleanSchemaObject,
): boolean =>
  isSchemaNullable(after) ||
  (Array.isArray(before.allOf) ? before.allOf : []).some(
    (member) => isNonBoolean(member) && isSchemaNullable(member),
  );

// An emptied object would be an open dictionary, so it is closed instead.
const closeIfEmptied = (
  before: OpenApiNonBooleanSchemaObject,
  after: OpenApiNonBooleanSchemaObject,
): OpenApiNonBooleanSchemaObject =>
  isEmptied(before, after)
    ? {
        ...after,
        type: wasNullable(before, after) ? ['object', 'null'] : 'object',
        additionalProperties: false,
      }
    : after;

function projectDiscriminator(
  schema: OpenApiNonBooleanSchemaObject,
  result: OpenApiNonBooleanSchemaObject,
  references: DirectionalReferences,
  isHidden: IsHidden,
  hidden: ReadonlySet<string>,
): void {
  const discriminatorKey = schema.discriminator?.propertyName;
  if (!schema.discriminator || !isString(discriminatorKey)) return;
  const hidesTag = (member: OpenApiSchemaObject | undefined) =>
    isNonBoolean(member) &&
    hiddenKeys(member, isHidden, references.resolve).includes(discriminatorKey);
  const hiddenMembers = new Set(
    ALTERNATIVE_KEYS.flatMap((key) => schema[key] ?? []).filter(hidesTag),
  );
  const mapped = new Set<OpenApiSchemaObject>();
  if (schema.discriminator.mapping) {
    const entries = Object.entries(schema.discriminator.mapping);
    const writable = entries.filter(([, ref]) => {
      if (hidden.has(discriminatorKey)) return false;
      const target = isString(ref) ? references.resolve(ref) : undefined;
      if (hidesTag(target)) return false;
      if (target !== undefined) mapped.add(target);
      return true;
    });
    const mapping = Object.fromEntries(
      writable.map(([tag, target]) => [
        tag,
        isString(target) ? references.project(target, hidden) : target,
      ]),
    );
    result.discriminator = { ...schema.discriminator, mapping };
    if (hiddenMembers.size || writable.length < entries.length) {
      delete result.discriminator.mapping;
      if (writable.length > 0)
        partialMappings.set(result.discriminator, mapping);
    }
  }

  // A tag declared on the parent may only be writable in some branches.
  // Mapped variants acquire their literal tag when resolving models; keep the
  // parent's declaration on unmapped writable alternatives as an intersection.
  const tag = result.properties?.[discriminatorKey];
  if (hiddenMembers.size && tag !== undefined && result.properties) {
    const parentTag: OpenApiNonBooleanSchemaObject = {
      type: 'object',
      properties: { [discriminatorKey]: tag },
    };
    if (result.required?.includes(discriminatorKey)) {
      parentTag.required = [discriminatorKey];
      result.required = result.required.filter(
        (key) => key !== discriminatorKey,
      );
    }
    delete result.properties[discriminatorKey];
    for (const key of ALTERNATIVE_KEYS) {
      const members = schema[key];
      const projected = result[key];
      if (!members || !projected) continue;
      result[key] = projected.map((value, index) => {
        const member = members[index];
        if (hiddenMembers.has(member)) return value;
        const ref = getRef(member);
        const target = ref ? references.resolve(ref) : undefined;
        if (target !== undefined && mapped.has(target)) return value;
        const wrapper = { allOf: [value, parentTag] };
        projectedDiscriminatorMembers.set(wrapper, {
          member: value,
          tag: parentTag,
        });
        return wrapper;
      });
    }
  }
}

const strip = (
  input: OpenApiNonBooleanSchemaObject,
  inherited: ReadonlySet<string>,
  isHidden: IsHidden,
  keepProperties = false,
  references?: DirectionalReferences,
  omitDiscriminator?: string,
): OpenApiNonBooleanSchemaObject => {
  const schema = toCanonicalNullable(input);
  const hidden = new Set([
    ...inherited,
    ...hiddenKeys(schema, isHidden, references?.resolve),
  ]);
  if (omitDiscriminator !== undefined) hidden.add(omitDiscriminator);
  const discriminatorKey = schema.discriminator?.propertyName;
  const hiddenDiscriminator =
    isString(discriminatorKey) && hidden.has(discriminatorKey)
      ? discriminatorKey
      : undefined;
  // Hidden keys are also hidden from the `required` of sibling members.
  const nested = (
    member: OpenApiSchemaObject,
    shared: ReadonlySet<string> = new Set(),
    omitKey?: string,
  ): OpenApiSchemaObject =>
    isNonBoolean(member)
      ? closeIfEmptied(
          member,
          strip(member, shared, isHidden, keepProperties, references, omitKey),
        )
      : member;
  const result: OpenApiNonBooleanSchemaObject = { ...schema };
  const ref = getRef(schema);
  if (references && ref) {
    result.$ref = references.project(ref, hidden, omitDiscriminator);
  }

  if (isObject(schema.properties)) {
    result.properties = Object.fromEntries(
      Object.entries(schema.properties)
        .filter(
          ([key, property]) =>
            keepProperties ||
            (references ? !hidden.has(key) : !isHidden(property)),
        )
        .map(([key, property]) => [key, nested(property)]),
    );
  }
  if (Array.isArray(schema.required)) {
    result.required = schema.required.filter((key) => !hidden.has(key));
  }
  if (schema.items) result.items = nested(schema.items);
  if (schema.additionalProperties) {
    result.additionalProperties = nested(schema.additionalProperties);
  }
  if (references) {
    if (schema.unevaluatedProperties) {
      result.unevaluatedProperties = nested(schema.unevaluatedProperties);
    }
    if (Array.isArray(schema.prefixItems)) {
      result.prefixItems = schema.prefixItems.map((member) => nested(member));
    }
    if (isObject(schema.$defs)) {
      result.$defs = Object.fromEntries(
        Object.entries(schema.$defs).map(([key, member]) => [
          key,
          nested(member),
        ]),
      );
    }
  }
  for (const key of ALTERNATIVE_KEYS) {
    const members = schema[key];
    if (Array.isArray(members)) {
      result[key] = members.map((member) =>
        nested(member, hidden, hiddenDiscriminator ?? omitDiscriminator),
      );
    }
  }
  if (references && schema.discriminator) {
    projectDiscriminator(schema, result, references, isHidden, hidden);
  }
  if (
    references &&
    hasProperties(schema) &&
    !hasProperties(result) &&
    (schema.oneOf || schema.anyOf) &&
    !(schema.additionalProperties ?? schema.unevaluatedProperties)
  ) {
    // An empty properties object would add an open index signature to every variant.
    delete result.properties;
  }
  if (Array.isArray(schema.allOf)) {
    // A member left with nothing is dropped, as it would be an open object.
    const members = schema.allOf.map((member) =>
      isNonBoolean(member)
        ? strip(
            member,
            hidden,
            isHidden,
            keepProperties,
            references,
            omitDiscriminator,
          )
        : member,
    );
    const kept = members.filter((member, index) => {
      if (isEmptied(schema.allOf?.[index], member)) return false;
      const ref = getRef(member);
      if (
        references &&
        ref &&
        isNonBoolean(member) &&
        references.isProjectedEmpty(ref)
      ) {
        if (!hasWritableSiblings(member))
          return members.length === 1 && !hasProperties(schema);
        // Resolve the surviving siblings as an inline schema.
        delete member.$ref;
      }
      return true;
    });
    if (references && kept.length > 0 && kept.length < members.length) {
      for (const [index, member] of members.entries()) {
        if (isNonBoolean(member)) sourceAllOfIndexes.set(member, index);
      }
    }
    if (kept.length > 0) result.allOf = kept;
    else delete result.allOf;
  }
  return result;
};

/**
 * A schema without the properties its direction must not carry: read-only ones
 * for a request, write-only ones for a response. They are also removed from
 * `required`, in nested objects and composition members too.
 */
export const omitDirectional = (
  schema: OpenApiNonBooleanSchemaObject,
  direction: SchemaDirection,
  references?: DirectionalReferences,
  inherited: ReadonlySet<string> = new Set(),
  omitDiscriminator?: string,
): OpenApiNonBooleanSchemaObject => {
  const stripped = strip(
    schema,
    inherited,
    (property) => hasDirectionalFlag(property, direction, references?.resolve),
    false,
    references,
    omitDiscriminator,
  );
  const closed = closeIfEmptied(schema, stripped);
  if (closed !== stripped) references?.markProjectedEmpty(closed);
  return closed;
};

/**
 * A schema whose `writeOnly` properties are optional, also those that reference
 * a `writeOnly` schema, directly or through `allOf`. A component constant is
 * shared by requests and responses, and a response leaves those properties out.
 */
export const relaxWriteOnly = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject => {
  const isWriteOnly: IsHidden = (property) =>
    hasDirectionalFlag(property, 'writeOnly', (ref) => {
      const target = getLocalRefTarget(ref, context);
      return isObject(target)
        ? (target as OpenApiNonBooleanSchemaObject)
        : undefined;
    });
  return strip(schema, new Set(), isWriteOnly, true);
};

const hasDirectionalFlag = (
  property: OpenApiSchemaObject | undefined,
  direction: SchemaDirection,
  resolve: DirectionalReferences['resolve'] | undefined,
): boolean => {
  const pending = [property];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!isNonBoolean(current)) continue;
    if (current[direction] === true) return true;
    if (Array.isArray(current.allOf)) {
      for (const member of current.allOf) pending.push(member);
    }
    const ref = getRef(current);
    if (resolve && ref && !seen.has(ref)) {
      seen.add(ref);
      pending.push(resolve(ref));
    }
  }
  return false;
};
