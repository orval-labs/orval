import {
  getGlobalTypeNames,
  getResReqTypes,
  isBinaryScalarSchema,
} from '../getters';
import {
  getZodComponentInfo,
  hasZodComponents,
  resolveMediaSchema,
} from '../getters/zod-media';
import type {
  ContextSpec,
  GeneratorSchema,
  OpenApiComponentsObject,
  OpenApiSchemaObject,
} from '../types';
import { getComponentBaseName, getComponentModelName, jsDoc } from '../utils';

export function generateComponentDefinition(
  responses:
    | OpenApiComponentsObject['responses']
    | OpenApiComponentsObject['requestBodies'] = {},
  context: ContextSpec,
  suffix: string,
  prefix = '',
): GeneratorSchema[] {
  const generatorSchemas: GeneratorSchema[] = [];
  const zod = hasZodComponents(context);
  const { blob } = getGlobalTypeNames(context);
  for (const name of Object.keys(responses)) {
    const response = responses[name];
    // Inline content types are named after the component too, so they must use
    // the collision-aware name (`Error` / `error` → `Error` / `Error2`).
    const baseName = getComponentBaseName(responses, name);
    const modelName = getComponentModelName(baseName, prefix, suffix);
    if (getZodComponentInfo(response, modelName, context)?.alias) continue;
    const allResponseTypes = getResReqTypes(
      [[suffix, response]],
      baseName,
      context,
      'void',
      // Binary representations share a type but can have distinct defaults.
      ({ value, originalSchema }) =>
        zod &&
        value === blob &&
        typeof originalSchema === 'object' &&
        originalSchema.default !== undefined
          ? originalSchema
          : value,
    );

    const imports = allResponseTypes.flatMap(({ imports }) => imports);
    const schemas = allResponseTypes.flatMap(({ schemas }) => schemas);
    // A component alias has one type but can have several media schemas.
    const media = zod
      ? allResponseTypes.flatMap((type) => [
          type,
          ...(type.additionalRepresentations ?? []),
        ])
      : allResponseTypes;
    const binarySchemas: OpenApiSchemaObject[] = [];
    const otherSchemas: OpenApiSchemaObject[] = [];
    for (const { originalSchema } of media) {
      if (originalSchema === undefined) continue;
      // Check Blob before an object with optional fields can strip it to {}.
      // Keep declaration order within each group so the first default wins.
      if (
        zod &&
        media.length > 1 &&
        isBinaryScalarSchema(resolveMediaSchema(originalSchema, context))
      ) {
        binarySchemas.push(originalSchema);
      } else {
        otherSchemas.push(originalSchema);
      }
    }
    const contentSchemas = [...binarySchemas, ...otherSchemas];
    const unionMembers = contentSchemas.filter((member) => member !== false);
    // `false` adds nothing to a union but is a real schema on its own.
    // Only a missing schema needs an unconstrained Zod export for the client.
    const schema =
      unionMembers.length > 1
        ? { anyOf: unionMembers }
        : (unionMembers.at(0) ??
          contentSchemas.at(0) ??
          (zod && context.output.schemas ? true : undefined));

    const type = allResponseTypes.map(({ value }) => value).join(' | ');

    const doc = jsDoc(response);
    const model = `${doc}export type ${modelName} = ${type || 'unknown'};\n`;

    // An inline object content type already produced a schema named after the component.
    generatorSchemas.push(
      ...schemas.map((generated) =>
        generated.name === modelName && generated.schema === undefined
          ? { ...generated, schema }
          : generated,
      ),
    );

    if (modelName !== type) {
      generatorSchemas.push({
        name: modelName,
        model,
        imports,
        schema,
        kind: 'schema',
      });
    }
  }

  return generatorSchemas;
}
