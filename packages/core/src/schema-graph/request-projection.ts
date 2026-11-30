import { getSchemaLibrary } from '../generators/runtime-validation';
import { getRefInfo, NAMED_COMPONENT_SECTIONS } from '../getters/ref';
import { resolveRef } from '../resolvers/ref';
import {
  type ContextSpec,
  type OpenApiDocument,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiOperationObject,
  type OpenApiPathItemObject,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiSchemaObject,
  type OpenApiSchemasObject,
  OutputClient,
  Verbs,
} from '../types';
import {
  getComponentBaseNames,
  getComponentModelName,
  getSchemaNameKey,
  isInlineSchema,
  isObject,
  pascal,
} from '../utils';
import { getRequestReferenceOmissions, omitDirectional } from './read-only';
import { schemaReachesDirection } from './ref-policy';
import {
  getComponentKey,
  getLocalRefTarget,
  getRef,
  toComponentRef,
} from './refs';
import { isNonBoolean } from './schema-type';

interface RequestProjection {
  original: OpenApiDocument;
  bodies: Map<OpenApiRequestBodyObject, OpenApiRequestBodyObject>;
  variants: OpenApiSchemasObject;
  originalNames: Map<string, string>;
}

const projections = new WeakMap<
  OpenApiDocument,
  WeakMap<ContextSpec['output'], OpenApiDocument>
>();
const projectedSpecs = new WeakMap<OpenApiDocument, RequestProjection>();

export const getRequestSchemaVariants = (
  spec: OpenApiDocument,
): OpenApiSchemasObject | undefined => projectedSpecs.get(spec)?.variants;

export const getOriginalRequestSpec = (
  spec: OpenApiDocument,
): OpenApiDocument => projectedSpecs.get(spec)?.original ?? spec;

export const getOriginalRequestSchemaName = (
  name: string,
  spec: OpenApiDocument,
): string => {
  const original = projectedSpecs.get(spec)?.originalNames;
  if (!original) return name;
  const suffix = ' | null';
  if (name.endsWith(suffix)) {
    const base = name.slice(0, -suffix.length);
    return (original.get(base) ?? base) + suffix;
  }
  return original.get(name) ?? name;
};

export function getReadonlyRequestBodyView(
  requestBody: OpenApiReferenceObject | OpenApiRequestBodyObject,
  context: ContextSpec,
): {
  requestBody: OpenApiReferenceObject | OpenApiRequestBodyObject;
  context: ContextSpec;
} {
  const spec = projectReadonlyRequests(context);
  const projection = projectedSpecs.get(spec);
  if (!projection) return { requestBody, context };
  return {
    requestBody: isInlineSchema(requestBody)
      ? (projection.bodies.get(requestBody) ?? requestBody)
      : requestBody,
    context: { ...context, spec },
  };
}

const verbs = new Set<string>(Object.values(Verbs));
const validatorClients = new Set<ContextSpec['output']['client']>([
  OutputClient.ZOD,
  OutputClient.EFFECT,
  OutputClient.VALIBOT,
]);

/** A request-only view of shared models, with recursive refs kept as refs. */
export function projectReadonlyRequests(context: ContextSpec): OpenApiDocument {
  const { spec, output } = context;
  if (
    !output.override.useReadonly ||
    output.override.preserveReadonlyRequestBodies === 'preserve' ||
    getSchemaLibrary(output) ||
    validatorClients.has(output.client)
  ) {
    return spec;
  }

  if (projectedSpecs.has(spec)) return spec;
  let outputs = projections.get(spec);
  if (!outputs) {
    outputs = new WeakMap();
    projections.set(spec, outputs);
  }
  const existing = outputs.get(output);
  if (existing) return existing;

  const schemas = spec.components?.schemas;
  const variants: OpenApiSchemasObject = {};
  const projectedRefs = new Map<string, Map<string, string>>();
  const reservedBaseNames = new Set<string>();
  const reservedModelNames = new Set<string>();
  const modelNameKey = (
    baseName: string,
    section: (typeof NAMED_COMPONENT_SECTIONS)[number],
  ) => {
    const { prefix, suffix } = output.override.components[section];
    return getSchemaNameKey(
      getComponentModelName(baseName, prefix, suffix),
      output.namingConvention,
    );
  };
  for (const section of NAMED_COMPONENT_SECTIONS) {
    for (const baseName of getComponentBaseNames(
      spec.components?.[section],
    ).values()) {
      reservedModelNames.add(modelNameKey(baseName, section));
      // Adding a synthetic schema must also preserve the source schemas' base names.
      if (section === 'schemas') {
        reservedBaseNames.add(getComponentModelName(baseName));
      }
    }
  }

  const normalizeRef = (ref: string): string =>
    !ref.includes('#') && schemas && Object.hasOwn(schemas, ref)
      ? toComponentRef(ref)
      : ref;

  const resolve = (ref: string): OpenApiSchemaObject | undefined => {
    const target = getLocalRefTarget(normalizeRef(ref), context);
    return isObject(target)
      ? (target as OpenApiNonBooleanSchemaObject)
      : undefined;
  };

  const emptied = new WeakSet<OpenApiNonBooleanSchemaObject>();
  const isProjectedEmpty = (ref: string): boolean => {
    const seen = new Set<string>();
    let current = ref;
    while (!seen.has(current)) {
      seen.add(current);
      const key = getComponentKey(current);
      const target =
        key && Object.hasOwn(variants, key) ? variants[key] : undefined;
      if (!isNonBoolean(target)) return false;
      if (emptied.has(target)) return true;
      const nested = getRef(target);
      if (!nested) return false;
      current = nested;
    }
    return false;
  };

  const references = {
    resolve,
    project,
    isProjectedEmpty,
    markProjectedEmpty: (schema: OpenApiNonBooleanSchemaObject) => {
      emptied.add(schema);
    },
  };

  function project(
    ref: string,
    inherited: ReadonlySet<string>,
    omitDiscriminator?: string,
  ): string {
    const originalRef = normalizeRef(ref);
    const target = resolve(originalRef);
    if (!isNonBoolean(target)) return ref;
    const omissions = getRequestReferenceOmissions(
      target,
      resolve,
      inherited,
      omitDiscriminator,
    );
    const omissionKey = JSON.stringify([
      omissions.keys,
      omissions.discriminator,
    ]);
    const refs = projectedRefs.get(omissionKey) ?? new Map<string, string>();
    const cached = refs.get(originalRef);
    if (cached) return cached;
    if (
      omissions.keys.length === 0 &&
      omissions.discriminator === undefined &&
      !schemaReachesDirection({ $ref: originalRef }, context, 'readOnly')
    )
      return ref;

    const key =
      getComponentKey(originalRef) ??
      getRefInfo(originalRef, context).originalName;
    const baseName = pascal(key) + 'Request';
    let name = baseName;
    for (
      let index = 2;
      reservedBaseNames.has(getComponentModelName(name)) ||
      reservedModelNames.has(modelNameKey(name, 'schemas'));
      index++
    ) {
      name = `${baseName}${index}`;
    }
    reservedBaseNames.add(getComponentModelName(name));
    reservedModelNames.add(modelNameKey(name, 'schemas'));
    const projectedRef = toComponentRef(name);
    projectedRefs.set(omissionKey, refs);
    refs.set(originalRef, projectedRef);
    variants[name] = omitDirectional(
      target,
      'readOnly',
      references,
      new Set(omissions.keys),
      omissions.discriminator,
    );
    return projectedRef;
  }

  const projectedBodies = new Map<
    OpenApiRequestBodyObject,
    OpenApiRequestBodyObject
  >();
  const projectBody = (
    body: OpenApiRequestBodyObject,
  ): OpenApiRequestBodyObject => {
    const existing = projectedBodies.get(body);
    if (existing) return existing;
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- malformed specs may omit content.
    if (!body.content) return body;
    let content: OpenApiRequestBodyObject['content'] | undefined;
    for (const [type, media] of Object.entries(body.content)) {
      const schema = media.schema;
      if (
        !isNonBoolean(schema) ||
        !schemaReachesDirection(schema, context, 'readOnly')
      ) {
        continue;
      }
      content ??= { ...body.content };
      content[type] = {
        ...media,
        schema: omitDirectional(schema, 'readOnly', references),
      };
    }
    if (!content) return body;
    const projection = { ...body, content };
    projectedBodies.set(body, projection);
    return projection;
  };

  const bodies = spec.components?.requestBodies;
  const requestBodies = Object.fromEntries(
    Object.entries(bodies ?? {}).map(([name, body]) => [
      name,
      isInlineSchema(body) ? projectBody(body) : body,
    ]),
  );

  const changedPaths = new Map<string, OpenApiPathItemObject>();
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- malformed specs may declare empty path items.
    if (!item) continue;
    const pathItem = isInlineSchema(item)
      ? item
      : resolveRef<OpenApiPathItemObject>(item, context).schema;
    let projectedItem: OpenApiPathItemObject | undefined;
    for (const [method, value] of Object.entries(pathItem)) {
      if (!verbs.has(method)) continue;
      const operation = value as OpenApiOperationObject;
      const body = operation.requestBody;
      if (!body || !isInlineSchema(body)) continue;
      const requestBody = projectBody(body);
      if (requestBody === body) continue;
      projectedItem ??= { ...pathItem };
      Object.assign(projectedItem, { [method]: { ...operation, requestBody } });
    }
    if (projectedItem) changedPaths.set(path, projectedItem);
  }

  if (projectedBodies.size === 0) {
    outputs.set(output, spec);
    return spec;
  }

  const projectedSpec = {
    ...spec,
    paths:
      changedPaths.size > 0
        ? { ...spec.paths, ...Object.fromEntries(changedPaths) }
        : spec.paths,
    components: {
      ...spec.components,
      schemas: { ...schemas, ...variants },
      requestBodies,
    },
  };
  const projectedContext = { ...context, spec: projectedSpec };
  const originalNames = new Map(
    [...projectedRefs.values()]
      .flatMap((refs) => [...refs])
      .map(([original, ref]) => [
        getRefInfo(ref, projectedContext).name,
        getRefInfo(original, context).name,
      ]),
  );
  const projection = {
    original: spec,
    bodies: projectedBodies,
    variants,
    originalNames,
  };
  outputs.set(output, projectedSpec);
  projectedSpecs.set(projectedSpec, projection);
  return projectedSpec;
}
