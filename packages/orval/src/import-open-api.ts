import {
  collectReferencedComponents,
  filterPathsBySchemas,
  type ContextSpec,
  type GeneratorSchema,
  generateComponentDefinition,
  generateParameterDefinition,
  generateSchemasDefinition,
  projectReadonlyRequests,
  type ImportOpenApi,
  type InputOptions,
  type OpenApiComponentsObject,
  type OpenApiDocument,
  type WriteSpecBuilder,
} from '@orval/core';
import { getComponentBaseName, getComponentModelName, pick } from '@orval/core';

import { getApiBuilder } from './api';

function filterSpecComponents(
  spec: OpenApiDocument,
  input: InputOptions,
): OpenApiDocument {
  const filters = input.filters;

  // `filters.schemas` prunes operations that do not reference any kept
  // schema, so only artifacts related to the requested schemas are
  // generated (#3689).
  if (filters?.schemas) {
    return filterPathsBySchemas(spec, filters.schemas, filters.mode);
  }

  if (!filters?.tags && !filters?.operationIds) return spec;

  const referenced = collectReferencedComponents(
    spec,
    filters.tags,
    filters.mode,
    filters.operationIds,
  );

  const allSchemas = spec.components?.schemas ?? {};

  return {
    ...spec,
    components: {
      ...spec.components,
      // `includeUnreferencedSchemas` keeps every `components.schemas` entry —
      // the section consumers are most likely to depend on — while the other
      // component sections stay pruned to what the matching operations use.
      schemas: filters.includeUnreferencedSchemas
        ? allSchemas
        : pick(allSchemas, referenced.schemas),
      responses: pick(spec.components?.responses ?? {}, referenced.responses),
      parameters: pick(
        spec.components?.parameters ?? {},
        referenced.parameters,
      ),
      requestBodies: pick(
        spec.components?.requestBodies ?? {},
        referenced.requestBodies,
      ),
    },
  };
}

export async function importOpenApi({
  spec,
  input,
  output,
  target,
  workspace,
  projectName,
}: ImportOpenApi): Promise<WriteSpecBuilder> {
  // The transformer has already been applied (pre-validation) in `resolveSpec`.
  const filteredSpec = filterSpecComponents(spec, input);
  const context: ContextSpec = {
    projectName,
    target,
    workspace,
    spec: filteredSpec,
    output,
  };
  const schemas = getApiSchemas(context, input.filters);
  const api = await getApiBuilder({
    input,
    output,
    componentSchemas: schemas,
    context,
  });

  return {
    ...api,
    schemas: [...schemas, ...api.schemas],
    target,
    // a valid spec will have info
    // oxlint-disable-next-line typescript/no-non-null-assertion
    info: filteredSpec.info!,
    spec: filteredSpec,
  };
}

const COMPONENT_SECTIONS = [
  'schemas',
  'responses',
  'requestBodies',
  'parameters',
] as const;

/**
 * Names are made unique inside each components section, but the suffixes for
 * responses and request bodies are added later. Two sections can therefore
 * emit the same export name, which TypeScript rejects. Stop with an error that
 * names both components and the suffix option to change (#5118).
 */
function assertNoComponentNameCollisions(
  context: ContextSpec,
  definitions: Record<(typeof COMPONENT_SECTIONS)[number], GeneratorSchema[]>,
): void {
  const owners = new Map<string, { section: string; key: string }>();
  for (const section of COMPONENT_SECTIONS) {
    const components = context.spec.components?.[section];
    if (!components) continue;
    const { prefix, suffix } = context.output.override.components[section];
    for (const key of Object.keys(components)) {
      const name = getComponentModelName(
        getComponentBaseName(components, key),
        prefix,
        suffix,
      );
      // A response or request body whose type is already the same name is not
      // emitted again (e.g. a content schema that references that type), so it
      // does not collide.
      if (
        !definitions[section].some((definition) => definition.name === name)
      ) {
        continue;
      }
      const previous = owners.get(name);
      if (previous) {
        const options = [...new Set([previous.section, section])]
          .map((value) => `override.components.${value}.suffix`)
          .join(' or ');
        throw new Error(
          `[orval] components.${previous.section}.${previous.key} and components.${section}.${key} both resolve to the export name "${name}". Change ${options} to avoid the collision.`,
        );
      }
      owners.set(name, { section, key });
    }
  }
}

function getApiSchemas(context: ContextSpec, filters: InputOptions['filters']) {
  const { spec, output } = context;
  const modelSpec = projectReadonlyRequests(context);
  const modelContext =
    modelSpec === spec ? context : { ...context, spec: modelSpec };

  const schemaDefinition = generateSchemasDefinition(
    modelSpec.components?.schemas,
    modelContext,
    output.override.components.schemas.suffix,
    filters,
    output.override.components.schemas.prefix,
  );

  const responseDefinition = generateComponentDefinition(
    spec.components?.responses,
    context,
    output.override.components.responses.suffix,
    output.override.components.responses.prefix,
  );

  const swaggerResponseDefinition = generateComponentDefinition(
    'responses' in spec
      ? (spec as { responses?: OpenApiComponentsObject['responses'] }).responses
      : undefined,
    context,
    '',
  );

  const bodyDefinition = generateComponentDefinition(
    modelSpec.components?.requestBodies,
    modelContext,
    output.override.components.requestBodies.suffix,
    output.override.components.requestBodies.prefix,
  );

  const parameters = generateParameterDefinition(
    spec.components?.parameters,
    context,
    output.override.components.parameters.suffix,
    output.override.components.parameters.prefix,
  );

  assertNoComponentNameCollisions(context, {
    schemas: schemaDefinition,
    responses: [...responseDefinition, ...swaggerResponseDefinition],
    requestBodies: bodyDefinition,
    parameters,
  });

  const schemas = [
    ...schemaDefinition,
    ...responseDefinition,
    ...swaggerResponseDefinition,
    ...bodyDefinition,
    ...parameters,
  ];

  return schemas;
}
