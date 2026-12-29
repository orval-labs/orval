import { OPERATION_METHODS } from '../constants';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  InputFiltersOptions,
  NormalizedInputOptions,
  OpenApiDocument,
  OpenApiOperationObject,
  OpenApiPathItemObject,
} from '../types';
import { isInlineSchema, isString } from '../utils';

const COMPONENT_TYPES = [
  'schemas',
  'responses',
  'parameters',
  'requestBodies',
] as const;

type ComponentType = (typeof COMPONENT_TYPES)[number];

function matchesFilter(value: string, filter: string | RegExp): boolean {
  if (isString(filter)) return filter === value;

  // Reset stateful regexes before testing each candidate.
  if (filter.global || filter.sticky) filter.lastIndex = 0;
  return filter.test(value);
}

export function filteredVerbs(
  verbs: OpenApiPathItemObject,
  filters: NormalizedInputOptions['filters'],
): [string, OpenApiOperationObject][] {
  if (filters?.tags === undefined && filters?.operationIds === undefined) {
    return Object.entries(verbs) as [string, OpenApiOperationObject][];
  }

  const filterTags = filters.tags;
  const filterOperationIds = filters.operationIds;
  const filterMode = filters.mode ?? 'include';
  const passes = (isMatch: boolean) =>
    filterMode === 'exclude' ? !isMatch : isMatch;

  return (Object.entries(verbs) as [string, OpenApiOperationObject][]).filter(
    ([, operation]) => {
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      if (!operation || typeof operation !== 'object') {
        return false;
      }
      // An operation must pass every filter that is set.
      if (filterTags) {
        const operationTags = operation.tags ?? [];

        const isMatch = operationTags.some((tag) =>
          filterTags.some((filter) => matchesFilter(tag, filter)),
        );

        if (!passes(isMatch)) return false;
      }

      if (filterOperationIds) {
        const { operationId } = operation;

        const isMatch =
          operationId !== undefined &&
          filterOperationIds.some((filter) =>
            matchesFilter(operationId, filter),
          );

        if (!passes(isMatch)) return false;
      }

      return true;
    },
  );
}

function findRefs(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap((item) => findRefs(item));

  const obj = value as Record<string, unknown>;

  const refs: string[] = [];
  if (typeof obj.$ref === 'string') {
    refs.push(obj.$ref);
  }
  return refs.concat(Object.values(obj).flatMap((val) => findRefs(val)));
}

function parseComponentRef(
  ref: string,
): { type: ComponentType; name: string } | undefined {
  const parts = ref.split('/');

  if (parts[0] !== '#' || parts[1] !== 'components' || parts.length < 4) {
    return undefined;
  }

  const type = parts[2];
  const name = parts[3];

  if (!COMPONENT_TYPES.includes(type as ComponentType)) {
    return undefined;
  }

  return { type: type as ComponentType, name };
}

function getComponentNames(
  refs: string[],
  spec: OpenApiDocument,
): { type: ComponentType; name: string }[] {
  return refs
    .map((ref) => parseComponentRef(ref))
    .filter(
      (parsed): parsed is { type: ComponentType; name: string } =>
        !!parsed && !!spec.components?.[parsed.type]?.[parsed.name],
    );
}

function resolveReferencedComponents(
  refs: string[],
  spec: OpenApiDocument,
): Record<ComponentType, string[]> {
  const resolved: Record<ComponentType, string[]> = {
    schemas: [],
    responses: [],
    parameters: [],
    requestBodies: [],
  };
  const seen = new Set<string>();

  // Keep breadth-first order, but mark each component immediately so refs
  // in the same batch don't expand the same subtree multiple times.
  let pending = refs;
  while (pending.length > 0) {
    pending = getComponentNames(pending, spec).flatMap(({ type, name }) => {
      const key = `${type}/${name}`;
      if (seen.has(key)) return [];
      seen.add(key);
      resolved[type].push(name);
      return findRefs(spec.components?.[type]?.[name]);
    });
  }

  return resolved;
}

export const collectReferencedComponents = (
  spec: OpenApiDocument,
  tags: InputFiltersOptions['tags'],
  mode: InputFiltersOptions['mode'],
  operationIds?: InputFiltersOptions['operationIds'],
): Record<ComponentType, string[]> => {
  const filters = { tags, mode, operationIds };
  const httpMethods = new Set<string>(OPERATION_METHODS);
  // A spec may still hold an empty path item, though the type rules it out.
  const refs = Object.values<OpenApiPathItemObject | undefined>(
    spec.paths ?? {},
  )
    .filter((pathItem): pathItem is OpenApiPathItemObject => !!pathItem)
    // Resolve `$ref` path items the same way `getApiBuilder` does, so the
    // schemas their operations use are kept. Output overrides only affect
    // generated names, so an empty `override` is enough to resolve the ref.
    .map((pathItem) =>
      isInlineSchema(pathItem)
        ? pathItem
        : resolveRef<OpenApiPathItemObject>(pathItem, {
            spec,
            output: { override: {} },
          } as unknown as ContextSpec).schema,
    )
    .flatMap((pathItem) => {
      // Only HTTP methods are operations; in `exclude` mode `filteredVerbs`
      // also returns path-item fields such as `parameters`.
      const operations = filteredVerbs(pathItem, filters).filter(([method]) =>
        httpMethods.has(method.toLowerCase()),
      );
      // Path-level parameters only matter when the path keeps an operation.
      if (operations.length === 0) return [];
      return [
        ...operations.flatMap(([, operation]) => findRefs(operation)),
        ...findRefs(pathItem.parameters),
      ];
    });

  return resolveReferencedComponents(refs, spec);
};

/**
 * Prune operations that do not reference any of the kept schemas, so only
 * artifacts related to the requested schemas are generated (#3689).
 *
 * An operation is kept when at least one of its (transitively resolved)
 * component references points at a schema matching the include/exclude
 * filters. Operations without any schema references cannot be attributed to
 * the filter and are kept as-is.
 */
export function filterPathsBySchemas(
  spec: OpenApiDocument,
  schemas: NonNullable<InputFiltersOptions['schemas']>,
  mode: InputFiltersOptions['mode'] = 'include',
): OpenApiDocument {
  const keepSchemaName = (name: string): boolean => {
    const isMatch = schemas.some((filter) => {
      if (isString(filter)) return filter === name;
      // Reset lastIndex so stateful flags (`g`, `y`) cannot leak between
      // operations and wrongly reject a schema that matches.
      filter.lastIndex = 0;
      return filter.test(name);
    });
    return mode === 'exclude' ? !isMatch : isMatch;
  };

  const schemasOfRefs = (
    refs: string[],
    visited: Set<string> = new Set(),
  ): { type: ComponentType; name: string }[] => {
    const components = getComponentNames(refs, spec).filter(
      ({ type, name }) => !visited.has(`${type}/${name}`),
    );
    components.forEach(({ type, name }) => visited.add(`${type}/${name}`));

    return components.flatMap(({ type, name }) => {
      if (type === 'schemas') return [{ type, name }];
      // Resolve transitive schema references through other component
      // sections (responses, requestBodies, parameters).
      return schemasOfRefs(
        findRefs(spec.components?.[type]?.[name]),
        new Set(visited),
      );
    });
  };

  return {
    ...spec,
    paths: Object.fromEntries(
      Object.entries(spec.paths ?? {})
        .map(([pathRoute, pathItem]) => {
          // oxlint-disable-next-line typescript/no-unnecessary-condition
          if (!pathItem || typeof pathItem !== 'object') {
            return [pathRoute, pathItem] as const;
          }

          const resolvedPathItem = !isInlineSchema(pathItem)
            ? resolveRef<OpenApiPathItemObject>(pathItem, {
                spec,
              } as unknown as ContextSpec).schema
            : pathItem;

          const httpMethods = new Set<string>(OPERATION_METHODS);

          const isOperationKeptBySchema = (operation: unknown): boolean => {
            if (
              !operation ||
              typeof operation !== 'object' ||
              !isInlineSchema(operation)
            ) {
              return true;
            }
            const referencedSchemas = schemasOfRefs([
              ...findRefs(operation),
              ...findRefs(resolvedPathItem.parameters),
            ])
              .filter((c) => c.type === 'schemas')
              .map((c) => c.name);
            return (
              referencedSchemas.length === 0 ||
              referencedSchemas.some(keepSchemaName)
            );
          };

          const keptVerbs: Record<string, unknown> = {};
          const pathMetadata: Record<string, unknown> = {};
          let hasKeptAdditionalOperations = false;
          for (const [key, operation] of Object.entries(resolvedPathItem)) {
            if (
              key === 'additionalOperations' &&
              operation &&
              typeof operation === 'object'
            ) {
              const keptAdditional = Object.fromEntries(
                Object.entries(operation as Record<string, unknown>).filter(
                  ([, customOp]) => isOperationKeptBySchema(customOp),
                ),
              );
              if (Object.keys(keptAdditional).length > 0) {
                pathMetadata[key] = keptAdditional;
                hasKeptAdditionalOperations = true;
              }
              continue;
            }
            if (!httpMethods.has(key.toLowerCase())) {
              // Path-item metadata (summary, description, parameters,
              // servers, ...) is preserved as-is.
              pathMetadata[key] = operation;
              continue;
            }
            if (isOperationKeptBySchema(operation)) {
              keptVerbs[key] = operation;
            }
          }

          if (
            Object.keys(keptVerbs).length === 0 &&
            !hasKeptAdditionalOperations
          ) {
            return [pathRoute, undefined] as const;
          }

          return [pathRoute, { ...pathMetadata, ...keptVerbs }] as const;
        })
        .filter((entry): entry is [string, OpenApiPathItemObject] =>
          Boolean(entry[1]),
        ),
    ),
  };
}
