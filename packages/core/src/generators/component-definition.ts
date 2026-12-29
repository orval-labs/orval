import {
  getResReqTypes,
  hasZodSchemaTypes,
  isBinaryScalarSchema,
} from '../getters';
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
  if (Object.keys(responses).length === 0) {
    return [];
  }

  const generatorSchemas: GeneratorSchema[] = [];
  const zod = hasZodSchemaTypes(context);
  for (const [name, response] of Object.entries(responses)) {
    // Inline content types are named after the component too, so they must use
    // the collision-aware name (`Error` / `error` → `Error` / `Error2`).
    const baseName = getComponentBaseName(responses, name);
    const allResponseTypes = getResReqTypes(
      // oxlint-disable-next-line typescript/no-unsafe-argument
      [[suffix, response]],
      baseName,
      context,
      'void',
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
    const contentSchemas: OpenApiSchemaObject[] = [];
    for (const { originalSchema } of media) {
      if (originalSchema === undefined) continue;
      // Check Blob before an object with optional fields can strip it to {}.
      if (zod && isBinaryScalarSchema(originalSchema)) {
        contentSchemas.unshift(originalSchema);
      } else {
        contentSchemas.push(originalSchema);
      }
    }
    const unionMembers = contentSchemas.filter((member) => member !== false);
    // `false` adds nothing to a union but is a real schema on its own.
    // Only a missing schema needs an unconstrained Zod export for the client.
    const schema =
      unionMembers.length > 1
        ? { anyOf: unionMembers }
        : (unionMembers.at(0) ??
          contentSchemas.at(0) ??
          (zod ? true : undefined));

    const type = allResponseTypes.map(({ value }) => value).join(' | ');

    const modelName = getComponentModelName(baseName, prefix, suffix);
    // oxlint-disable-next-line typescript/no-unsafe-argument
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
