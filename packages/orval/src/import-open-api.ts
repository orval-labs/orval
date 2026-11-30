import {
  collectReferencedComponents,
  filterPathsBySchemas,
  type ContextSpec,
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
import { pick } from '@orval/core';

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

  const schemas = [
    ...schemaDefinition,
    ...responseDefinition,
    ...swaggerResponseDefinition,
    ...bodyDefinition,
    ...parameters,
  ];

  return schemas;
}
