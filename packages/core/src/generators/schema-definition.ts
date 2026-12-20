import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import {
  getEnum,
  getEnumMembers,
  getFormDataComponentContexts,
  resolveDiscriminators,
} from '../getters';
import type { FormDataContext } from '../getters/object';
import {
  buildDynamicScope,
  dynamicAnchorsToUniqueParamNames,
  dynamicAnchorToParamName,
  extractBoundAliasInfo,
  resolveRef,
  resolveValue,
} from '../resolvers';
import {
  getOriginalRequestSpec,
  getOriginalRequestSchemaName,
  getRequestSchemaVariants,
} from '../schema-graph/request-projection';
import type {
  ContextSpec,
  GeneratorSchema,
  InputFiltersOptions,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
  OpenApiSchemasObject,
} from '../types';
import {
  getComponentBaseName,
  getComponentModelName,
  isBoolean,
  isBrandablePrimitiveSchema,
  isInlineSchema,
  isSchemaNullable,
  isString,
  jsDoc,
  toObjectSchema,
} from '../utils';
import { generateFactory } from './factory';
import { generateInterface } from './interface';

/**
 * Extract all types from #/components/schemas
 */
export function generateSchemasDefinition(
  schemas: OpenApiSchemasObject = {},
  context: ContextSpec,
  suffix: string,
  filters?: InputFiltersOptions,
  prefix = '',
): GeneratorSchema[] {
  if (Object.keys(schemas).length === 0) {
    return [];
  }

  const originalSpec = getOriginalRequestSpec(context.spec);
  // Request variants already point to other projected components. All other
  // JSON Pointers, including ones into an operation, still describe the source.
  const modelContext =
    originalSpec === context.spec
      ? context
      : {
          ...context,
          spec: {
            ...originalSpec,
            components: { ...originalSpec.components, schemas },
          },
        };
  const transformedSchemas = resolveDiscriminators(schemas, modelContext);

  let generateSchemas = Object.entries(transformedSchemas);
  if (filters?.schemas) {
    const schemasFilters = filters.schemas;
    const mode = filters.mode ?? 'include';
    const requestVariants = getRequestSchemaVariants(context.spec);

    generateSchemas = generateSchemas.filter(([schemaName]) => {
      if (requestVariants && Object.hasOwn(requestVariants, schemaName))
        return true;
      const isMatch = schemasFilters.some((filter) =>
        isString(filter) ? filter === schemaName : filter.test(schemaName),
      );

      return mode === 'include' ? isMatch : !isMatch;
    });
  }

  // A component schema used as a `multipart/form-data` request body is emitted
  // here, detached from the operation that declares its media type, so its
  // binary parts would otherwise fall back to the context-free `Blob` that
  // inline bodies avoid (#4177). Scanned once for the whole run.
  const formDataContexts = getFormDataComponentContexts(context);
  if (originalSpec !== context.spec) {
    for (const [name, form] of getFormDataComponentContexts({
      ...context,
      spec: originalSpec,
    })) {
      if (!formDataContexts.has(name)) formDataContexts.set(name, form);
    }
  }

  const nativeEnums =
    originalSpec !== context.spec &&
    context.output.override.enumGenerationType === 'enum'
      ? {
          spec: context.spec,
          declarations: new Map<string, { name: string; members: string }>(),
        }
      : undefined;
  const models = generateSchemas.flatMap(([schemaName, schema]) => {
    const sanitizedSchemaName = getComponentModelName(
      getComponentBaseName(modelContext.spec.components?.schemas, schemaName),
      prefix,
      suffix,
    );
    return generateSchemaDefinitions(
      schemaName,
      sanitizedSchemaName,
      schema,
      modelContext,
      formDataContexts.get(schemaName),
      nativeEnums,
    ).map((model) =>
      model.name === sanitizedSchemaName
        ? { ...model, componentName: schemaName }
        : model,
    );
  });

  // Deduplicate exact names only. Distinct identifiers that normalize to
  // the same file key (UserDTO and UserDto in kebab-case) must both reach
  // the schema output planner, which allocates separate files for them.
  const seenNames = new Set<string>();
  const deduplicatedModels: GeneratorSchema[] = [];
  for (const schema of models) {
    if (!seenNames.has(schema.name)) {
      seenNames.add(schema.name);

      if (context.output.factoryMethods && schema.schema) {
        const factoryData = generateFactory(
          schema.schema,
          schema.name,
          modelContext,
        );
        if (factoryData) {
          if (context.output.factoryMethods.mode === 'single') {
            schema.model += `\n${factoryData.model}`;
            for (const imp of factoryData.imports) {
              const index = schema.imports.findIndex(
                (existing) => existing.name === imp.name,
              );
              if (index === -1) {
                schema.imports.push(imp);
              } else if (imp.values && !schema.imports[index].values) {
                // A `formatType` type and its `decode` can share one name.
                schema.imports[index] = {
                  ...schema.imports[index],
                  values: true,
                };
              }
            }
          } else {
            schema.factory = factoryData.model;
            schema.factoryImports = factoryData.imports;
            schema.factoryMode = context.output.factoryMethods.mode;
          }
        }
      }

      deduplicatedModels.push(schema);
    }
  }

  return sortSchemasByDependencies(deduplicatedModels);
}

function sortSchemasByDependencies(
  schemas: GeneratorSchema[],
): GeneratorSchema[] {
  if (schemas.length === 0) {
    return schemas;
  }

  const schemaNames = new Set(schemas.map((schema) => schema.name));
  const dependencyMap = new Map<string, Set<string>>();

  for (const schema of schemas) {
    const dependencies = new Set<string>();

    if (schema.dependencies)
      for (const dependencyName of schema.dependencies) {
        if (dependencyName && schemaNames.has(dependencyName)) {
          dependencies.add(dependencyName);
        }
      }

    for (const imp of schema.imports) {
      const dependencyName = imp.alias ?? imp.name;
      if (dependencyName && schemaNames.has(dependencyName)) {
        dependencies.add(dependencyName);
      }
    }

    dependencyMap.set(schema.name, dependencies);
  }

  const sorted: GeneratorSchema[] = [];
  const temporary = new Set<string>();
  const permanent = new Set<string>();
  const schemaMap = new Map(schemas.map((schema) => [schema.name, schema]));

  const visit = (name: string) => {
    if (permanent.has(name)) {
      return;
    }

    if (temporary.has(name)) {
      // Circular dependency detected; retain current DFS order for this cycle
      return;
    }

    temporary.add(name);

    const dependencies = dependencyMap.get(name);
    if (dependencies)
      for (const dep of dependencies) {
        if (dep !== name) {
          visit(dep);
        }
      }

    temporary.delete(name);
    permanent.add(name);

    const schema = schemaMap.get(name);
    if (schema) {
      sorted.push(schema);
    }
  };

  for (const schema of schemas) visit(schema.name);

  return sorted;
}

function shouldCreateInterface(schema: OpenApiSchemaObject) {
  if (isBooleanJsonSchema(schema)) {
    return false;
  }

  const isNullable = Array.isArray(schema.type) && schema.type.includes('null');

  return (
    (!schema.type || schema.type === 'object') &&
    !schema.allOf &&
    !schema.oneOf &&
    !schema.anyOf &&
    isInlineSchema(schema) &&
    !schema.enum &&
    !isNullable
  );
}

function collectGenericParams(
  schema: OpenApiSchemaObject | OpenApiReferenceObject,
): { anchorName: string; paramName: string }[] {
  const defs = (schema as Record<string, unknown>).$defs as
    | Record<string, OpenApiSchemaObject>
    | undefined;
  if (!defs || typeof defs !== 'object') return [];
  const anchors: string[] = [];
  for (const defSchema of Object.values(defs)) {
    if (!defSchema || typeof defSchema !== 'object') {
      continue;
    }
    const rec = defSchema as Record<string, unknown>;
    if (rec.$dynamicAnchor !== undefined && rec.$ref === undefined) {
      anchors.push(rec.$dynamicAnchor as string);
    }
  }
  const uniqueNames = dynamicAnchorsToUniqueParamNames(anchors);
  return anchors.map((anchor) => ({
    anchorName: anchor,
    paramName: uniqueNames.get(anchor) ?? dynamicAnchorToParamName(anchor),
  }));
}

function generateSchemaDefinitions(
  schemaName: string,
  sanitizedSchemaName: string,
  schema: OpenApiSchemaObject,
  context: ContextSpec,
  formDataContext?: FormDataContext,
  nativeEnums?: {
    spec: ContextSpec['spec'];
    declarations: NonNullable<ContextSpec['requestEnums']>['declarations'];
  },
): GeneratorSchema[] {
  if (nativeEnums) {
    const sourceName = getOriginalRequestSchemaName(
      sanitizedSchemaName,
      nativeEnums.spec,
    );
    context = {
      ...context,
      requestEnums: {
        declarations: nativeEnums.declarations,
        path: [sourceName],
        projected: sourceName !== sanitizedSchemaName,
      },
    };
  }

  if (isBooleanJsonSchema(schema)) {
    return [
      {
        name: sanitizedSchemaName,
        model: `export type ${sanitizedSchemaName} = ${schema ? 'unknown' : 'never'};\n`,
        imports: [],
        schema: schema as OpenApiSchemaObject,
        kind: 'schema',
      },
    ];
  }

  const schemaType = schema.type as string | string[] | undefined;
  const nullable =
    Array.isArray(schemaType) && schemaType.includes('null') ? ' | null' : '';

  const alias = extractBoundAliasInfo(schema, context);
  if (alias) {
    const genericParams = alias.genericParams.map((paramName) => ({
      anchorName: paramName,
      paramName,
    }));
    const genericSuffix =
      genericParams.length > 0
        ? `<${genericParams.map((p) => p.paramName).join(', ')}>`
        : '';

    const typeArgsStr = alias.typeArgs.join(', ');
    const genericPart = `${alias.genericName}<${typeArgsStr}>`;

    let model: string;
    const allImports: { name: string; schemaName: string }[] = [
      { name: alias.genericName, schemaName: alias.genericName },
      ...alias.imports,
    ];

    if (alias.extraSchemas && alias.extraSchemas.length > 0) {
      const aliasScopedContext = {
        ...context,
        dynamicScope: buildDynamicScope(
          schemaName,
          toObjectSchema(schema),
          context,
        ),
      };
      const subSchemas: GeneratorSchema[] = [];
      const extraParts = alias.extraSchemas.map((extraSchema) => {
        const resolved = resolveValue({
          schema: extraSchema,
          name: sanitizedSchemaName,
          // The extra `allOf` members are intersected into the alias, so their
          // properties are top-level parts of the same multipart body.
          context: aliasScopedContext,
          formDataContext,
        });
        for (const imp of resolved.imports) {
          const impSchemaName = imp.schemaName ?? imp.name;
          if (
            !allImports.some(
              (a) => a.name === imp.name && a.schemaName === impSchemaName,
            )
          ) {
            allImports.push({ name: imp.name, schemaName: impSchemaName });
          }
        }
        for (const sub of resolved.schemas) {
          if (sub.name !== sanitizedSchemaName) {
            subSchemas.push(sub);
          }
        }
        return resolved.value;
      });
      model = `export type ${sanitizedSchemaName}${genericSuffix} = (${[genericPart, ...extraParts].join(' & ')})${nullable};\n`;
      return [
        ...subSchemas,
        {
          name: sanitizedSchemaName,
          model,
          imports: allImports,
          dependencies: allImports.map((i) => i.name),
          schema,
          kind: 'schema',
        },
      ];
    } else {
      model = `export type ${sanitizedSchemaName}${genericSuffix} = ${genericPart}${nullable};\n`;
    }

    return [
      {
        name: sanitizedSchemaName,
        model,
        imports: allImports,
        dependencies: allImports.map((i) => i.name),
        schema,
        kind: 'schema',
      },
    ];
  }

  const scopedContext = isBoolean(schema)
    ? context
    : {
        ...context,
        dynamicScope: buildDynamicScope(
          schemaName,
          toObjectSchema(schema),
          context,
        ),
      };

  const genericParams = collectGenericParams(schema);

  if (shouldCreateInterface(schema)) {
    return generateInterface({
      name: sanitizedSchemaName,
      schema,
      context: scopedContext,
      formDataContext,
      genericParams:
        genericParams.length > 0
          ? genericParams.map((p) => p.paramName)
          : undefined,
    });
  }

  const resolvedValue = resolveValue({
    schema,
    name: sanitizedSchemaName,
    context: scopedContext,
    formDataContext,
  });

  let output = '';

  let imports = resolvedValue.imports;
  let kind: 'enum' | 'schema' =
    resolvedValue.isEnum && !resolvedValue.isRef ? 'enum' : 'schema';

  output += jsDoc(schema);

  if (resolvedValue.isEnum && !resolvedValue.isRef) {
    output += getEnum(
      getEnumMembers(resolvedValue.originalSchema),
      sanitizedSchemaName,
      !!nullable || isSchemaNullable(resolvedValue.originalSchema),
      context.output.override.enumGenerationType,
      context.output.override.namingConvention.enum,
    );
  } else if (
    sanitizedSchemaName === resolvedValue.value &&
    resolvedValue.isRef
  ) {
    if (isInlineSchema(schema)) {
      throw new Error(
        `Expected a reference schema for ${sanitizedSchemaName}, but received an inline schema`,
      );
    }
    // Don't add type if schema has same name and the referred schema will be an interface
    const { schema: referredSchema } = resolveRef(schema, scopedContext);
    if (!shouldCreateInterface(referredSchema as OpenApiSchemaObject)) {
      const imp = resolvedValue.imports.find(
        (imp) => imp.name === sanitizedSchemaName,
      );

      if (imp) {
        const alias = `${resolvedValue.value}Bis`;

        output += `export type ${sanitizedSchemaName} = ${alias};\n`;

        imports = imports.map((imp) =>
          imp.name === sanitizedSchemaName ? { ...imp, alias } : imp,
        );
        resolvedValue.dependencies = [imp.name];
      } else {
        output += `export type ${sanitizedSchemaName} = ${resolvedValue.value};\n`;
      }
    }
  } else {
    resolvedValue.schemas = resolvedValue.schemas.filter((schema) => {
      if (schema.name !== sanitizedSchemaName) {
        return true;
      }

      output += `${schema.model}\n`;
      imports = [...imports, ...schema.imports];
      resolvedValue.dependencies.push(...(schema.dependencies ?? []));
      kind = schema.kind ?? kind;

      return false;
    });
    const genericSuffix =
      genericParams.length > 0
        ? `<${genericParams.map((p) => p.paramName).join(', ')}>`
        : '';
    const baseValue = resolvedValue.value.replace(/ \| null$/, '');
    const branded =
      context.output.override.useBrandedTypes &&
      genericParams.length === 0 &&
      isBrandablePrimitiveSchema(schema) &&
      ['string', 'number', 'boolean', 'bigint', 'Date'].includes(baseValue) &&
      // The date-transform deserializer assigns `new Date(...)` into the
      // model, which a branded `Date` alias would reject.
      !(baseValue === 'Date' && context.output.override.useDatesTransform);
    const brand = `${baseValue} & { readonly __orvalBrand: '${sanitizedSchemaName}' }`;
    const value = branded
      ? baseValue === resolvedValue.value
        ? brand
        : `(${brand}) | null`
      : resolvedValue.value;
    output += `export type ${sanitizedSchemaName}${genericSuffix} = ${value};\n`;
  }

  return [
    ...resolvedValue.schemas,
    {
      name: sanitizedSchemaName,
      model: output,
      imports,
      dependencies: resolvedValue.dependencies,
      schema,
      kind,
    },
  ];
}
