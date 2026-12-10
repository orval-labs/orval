import nodePath from 'node:path';

import type {
  GeneratedSchemaKind,
  GeneratorSchema,
  NormalizedOutputOptions,
  NormalizedSchemaOptions,
  NamingConvention,
  Tsconfig,
} from '../types';
import {
  conventionName,
  escapeRegExp,
  getImportExtension,
  getSchemaNameKey,
  isString,
  upath,
} from '../utils';

/** Detects enum definitions used to select the configured schema route. */
function isOpenApiEnumSchema(schema: GeneratorSchema['schema']): boolean {
  return (
    !!schema &&
    typeof schema === 'object' &&
    Array.isArray((schema as { enum?: unknown }).enum)
  );
}

export type SchemaRouteKey = 'default' | 'enum';

export interface SchemaOutputPlanOptions {
  basePath: string;
  schemas: GeneratorSchema[];
  routes: NonNullable<NormalizedSchemaOptions['routes']>;
  namingConvention: NamingConvention;
  fileExtension: string;
  indexFiles: boolean;
  importPath?: string;
  tsconfig?: Tsconfig;
  schemaTagMap?: ReadonlyMap<string, string>;
}

// Shared by schema writers and client import generation.
export interface SchemaOutputPlan {
  basePath: string;
  canonicalSchemas: GeneratorSchema[];
  canonicalNameByAlias: Map<string, string>;
  routeKeyByName: Map<string, SchemaRouteKey>;
  routePathByName: Map<string, string>;
  scopePathByName: Map<string, string>;
  filePathByName: Map<string, string>;
  importPathByName: Map<string, string>;
  routePathByKey: Record<SchemaRouteKey, string>;
  routeDirectories: string[];
  usesTagRouting: boolean;
  rootIndexPath?: string;
  /** Registers a schema path that is discovered after the initial plan. */
  registerSchema(
    name: string,
    route: SchemaRouteKey,
    scopePath?: string,
  ): string;
  /** Returns the canonical generated identifier for a schema alias. */
  canonicalNameFor(name: string): string;
  /** Computes a relative import from one planned schema to another. */
  importPathFor(importerName: string, targetName: string): string;
  /** Computes a client import path for a planned schema. */
  clientImportPath(name: string, relativeSchemasPath: string): string;
  /** Computes a package import path for a planned schema when applicable. */
  packageImportPath(name: string): string | undefined;
  /** Reports whether a name or alias is present in the plan. */
  hasSchema(name: string): boolean;
}

/** Converts a schema name to the configured output naming convention. */
function canonicalName(name: string, namingConvention: NamingConvention) {
  return conventionName(name, namingConvention);
}

/** Merges generated schemas that share the same original name. */
function mergeSchemas(schemas: GeneratorSchema[]): GeneratorSchema {
  const first = schemas[0];
  const kinds = new Set(schemas.map((schema) => requireSchemaKind(schema)));
  if (kinds.size > 1) {
    throw new Error(
      `Conflicting generated schema kinds for canonical schema "${first.name}".`,
    );
  }

  return {
    ...first,
    model: schemas.map((schema) => schema.model).join('\n'),
    imports: [
      ...new Map(
        schemas
          .flatMap((schema) => schema.imports)
          .map((imp) => [JSON.stringify(imp), imp]),
      ).values(),
    ],
    dependencies: [
      ...new Set(schemas.flatMap((schema) => schema.dependencies ?? [])),
    ],
    kind: requireSchemaKind(first),
  };
}

/** Returns schema kind metadata or fails when route planning lacks it. */
function requireSchemaKind(schema: GeneratorSchema): GeneratedSchemaKind {
  if (!schema.kind) {
    throw new Error(
      `Generated schema "${schema.name}" is missing its kind metadata.`,
    );
  }
  return schema.kind;
}

/** Serializes schema values with sorted keys for order-independent comparison. */
function stableSerialize(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  if (typeof value !== 'object') return JSON.stringify(value);

  return `{${Object.entries(value as Record<string, unknown>)
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableSerialize(entry)}`)
    .join(',')}}`;
}

/** Brand names declared by a generated model, if it is branded. */
function brandNamesOf(schema: GeneratorSchema): string[] {
  return [...schema.model.matchAll(/__orvalBrand:\s*'([^']+)'/g)].map(
    (match) => match[1],
  );
}

/** Checks whether two generated schemas have the same kind and definition. */
function hasSameSchemaDefinition(
  left: GeneratorSchema,
  right: GeneratorSchema,
): boolean {
  // Branded aliases carry their own name in the brand, so identical
  // primitive definitions with different brands are distinct types.
  const leftBrands = brandNamesOf(left);
  const rightBrands = brandNamesOf(right);
  return (
    left.kind === right.kind &&
    left.schema !== undefined &&
    right.schema !== undefined &&
    stableSerialize(left.schema) === stableSerialize(right.schema) &&
    stableSerialize(leftBrands) === stableSerialize(rightBrands)
  );
}

/** Generic parameter declarations of a generated type, if it declares any. */
function genericParametersOf(schema: GeneratorSchema): string[] {
  const declaration = new RegExp(
    `export\\s+(?:interface|type)\\s+${escapeRegExp(schema.name)}\\s*<`,
  ).exec(schema.model);
  if (!declaration) return [];

  const start = declaration.index + declaration[0].length;
  let depth = 1;
  let end = start;
  while (end < schema.model.length && depth > 0) {
    if (schema.model[end] === '<') depth += 1;
    else if (schema.model[end] === '>') depth -= 1;
    end += 1;
  }
  if (depth !== 0) return [];

  const parameters: string[] = [];
  let current = '';
  depth = 0;
  for (const char of schema.model.slice(start, end - 1)) {
    if (char === '<' || char === '(' || char === '[' || char === '{') {
      depth += 1;
    } else if (char === '>' || char === ')' || char === ']' || char === '}') {
      depth -= 1;
    }
    if (char === ',' && depth === 0) {
      parameters.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) parameters.push(current.trim());
  return parameters;
}

/** Whether a generated model declares a value binding for its name. */
function hasValueBinding(schema: GeneratorSchema): boolean {
  // \b is ASCII-only, so an identifier ending in a Unicode letter needs an
  // identifier-aware boundary instead.
  return new RegExp(
    `export\\s+(?:declare\\s+)?(?:const|enum)\\s+${escapeRegExp(schema.name)}(?![\\p{L}\\p{N}_$])`,
    'u',
  ).test(schema.model);
}

/**
 * Partitions schemas that convert to the same file name into canonical
 * schemas. Names with identical definitions become aliases of the first,
 * exported from its file so references to the alias still resolve.
 * Names with different definitions each keep their own canonical schema;
 * their file names are disambiguated when paths are assigned.
 */
function canonicalizeGroup(schemas: GeneratorSchema[]): {
  canonical: GeneratorSchema;
  aliases: string[];
}[] {
  const classes: { schemas: GeneratorSchema[]; aliases: string[] }[] = [];

  for (const schema of schemas) {
    const existing = classes.find(
      (entry) =>
        entry.schemas[0].name === schema.name ||
        hasSameSchemaDefinition(entry.schemas[0], schema),
    );
    if (existing) {
      existing.schemas.push(schema);
      if (
        schema.name !== existing.schemas[0].name &&
        !existing.aliases.includes(schema.name)
      ) {
        existing.aliases.push(schema.name);
      }
    } else {
      classes.push({ schemas: [schema], aliases: [] });
    }
  }

  return classes.map(({ schemas: group, aliases }) => {
    const canonical =
      group.length === 1 || aliases.length > 0
        ? { ...group[0], kind: requireSchemaKind(group[0]) }
        : mergeSchemas(group);
    if (aliases.length === 0) return { canonical, aliases };

    const genericParameters = genericParametersOf(canonical);
    const genericDeclaration =
      genericParameters.length > 0 ? `<${genericParameters.join(', ')}>` : '';
    const genericArguments =
      genericParameters.length > 0
        ? `<${genericParameters
            .map((parameter) => parameter.split(/[\s=]/)[0])
            .join(', ')}>`
        : '';
    const aliasExports = aliases
      .map((alias) => {
        const typeAlias = `export type ${alias}${genericDeclaration} = ${canonical.name}${genericArguments};`;
        // Union-only enums declare no value, so only alias the value when
        // the canonical model actually declares one.
        return canonical.kind === 'enum' && hasValueBinding(canonical)
          ? `export const ${alias} = ${canonical.name};\n${typeAlias}`
          : typeAlias;
      })
      .join('\n');
    return {
      canonical: { ...canonical, model: `${canonical.model}\n${aliasExports}` },
      aliases,
    };
  });
}

/** Separator used when disambiguating colliding generated file names. */
function collisionSeparator(namingConvention: NamingConvention): string {
  if (namingConvention === 'kebab-case') return '-';
  if (namingConvention === 'snake_case') return '_';
  return '';
}

/** Removes the configured extension from a generated file name. */
function stripExtension(fileName: string, fileExtension: string) {
  return fileName.endsWith(fileExtension)
    ? fileName.slice(0, -fileExtension.length)
    : fileName;
}

/** Builds the output plan used to route generated schemas and their imports. */
export function createSchemaOutputPlan({
  basePath,
  schemas,
  routes,
  namingConvention,
  fileExtension,
  indexFiles,
  importPath,
  tsconfig,
  schemaTagMap,
}: SchemaOutputPlanOptions): SchemaOutputPlan {
  const grouped = new Map<string, GeneratorSchema[]>();
  for (const schema of schemas) {
    const key = getSchemaNameKey(schema.name, namingConvention);
    const group = grouped.get(key);
    if (group) group.push(schema);
    else grouped.set(key, [schema]);
  }

  const canonicalNameByAlias = new Map<string, string>();
  const canonicalSchemas = [...grouped.values()].flatMap((group) =>
    canonicalizeGroup(group).map(({ canonical, aliases }) => {
      canonicalNameByAlias.set(canonical.name, canonical.name);
      for (const alias of aliases) {
        canonicalNameByAlias.set(alias, canonical.name);
      }
      return canonical;
    }),
  );
  const routeKeyByName = new Map<string, SchemaRouteKey>();
  const routePathByName = new Map<string, string>();
  const scopePathByName = new Map<string, string>();
  const filePathByName = new Map<string, string>();
  const importPathByName = new Map<string, string>();
  const routePathByKey: Record<SchemaRouteKey, string> = {
    default: nodePath.join(basePath, routes.default),
    enum: nodePath.join(basePath, routes.enum ?? routes.default),
  };
  const placements = canonicalSchemas.map((schema) => {
    const routeKey: SchemaRouteKey =
      schema.kind === 'enum' && routes.enum ? 'enum' : 'default';
    const routePath = routePathByKey[routeKey];
    // '.' marks schemas shared across tag scopes.
    const tag = schemaTagMap?.get(schema.name);
    const directory = schemaTagMap
      ? nodePath.join(routePath, tag === '.' ? 'shared' : (tag ?? 'shared'))
      : routePath;
    return {
      schema,
      routeKey,
      directory,
      baseName: conventionName(schema.name, namingConvention),
    };
  });
  // Reserve every plain file name per directory first, so a disambiguated
  // name never steals the plain name of another schema in that directory.
  const reservedByDirectory = new Map<string, Set<string>>();
  for (const { directory, baseName } of placements) {
    const reserved = reservedByDirectory.get(directory) ?? new Set();
    reserved.add(baseName.toLowerCase());
    reservedByDirectory.set(directory, reserved);
  }
  const usedByDirectory = new Map<string, Set<string>>();
  const routeDirectories = [
    ...new Set(
      placements.map(({ schema, routeKey, directory, baseName }) => {
        const used = usedByDirectory.get(directory) ?? new Set();
        usedByDirectory.set(directory, used);
        let fileBaseName = baseName;
        if (used.has(fileBaseName.toLowerCase())) {
          const reserved = reservedByDirectory.get(directory) ?? new Set();
          const separator = collisionSeparator(namingConvention);
          let index = 2;
          fileBaseName = `${baseName}${separator}${index}`;
          while (
            used.has(fileBaseName.toLowerCase()) ||
            reserved.has(fileBaseName.toLowerCase())
          ) {
            index += 1;
            fileBaseName = `${baseName}${separator}${index}`;
          }
        }
        used.add(fileBaseName.toLowerCase());

        const key = schema.name;
        const filePath = nodePath.join(
          directory,
          `${fileBaseName}${fileExtension}`,
        );
        routeKeyByName.set(key, routeKey);
        routePathByName.set(key, directory);
        scopePathByName.set(key, directory);
        filePathByName.set(key, filePath);
        importPathByName.set(
          key,
          `./${upath.toUnix(
            stripExtension(
              nodePath.relative(basePath, filePath),
              fileExtension,
            ),
          )}`,
        );
        return directory;
      }),
    ),
  ];

  const findKey = (name: string) => {
    const alias = canonicalNameByAlias.get(name);
    if (alias && filePathByName.has(alias)) return alias;
    if (filePathByName.has(name)) return name;
    const converted = canonicalName(name, namingConvention);
    if (filePathByName.has(converted)) return converted;
    return (
      [...filePathByName.keys()].find(
        (key) => key.toLowerCase() === name.toLowerCase(),
      ) ?? name
    );
  };

  return {
    basePath,
    canonicalSchemas,
    canonicalNameByAlias,
    routeKeyByName,
    routePathByName,
    scopePathByName,
    filePathByName,
    importPathByName,
    routePathByKey,
    routeDirectories,
    usesTagRouting: !!schemaTagMap,
    rootIndexPath: indexFiles ? nodePath.join(basePath, 'index.ts') : undefined,
    registerSchema(name, route, scopePath = routePathByKey[route]) {
      const existing = filePathByName.get(name);
      if (existing) return existing;

      const takenPaths = new Set(
        [...filePathByName.values()].map((path) => path.toLowerCase()),
      );
      const baseName = conventionName(name, namingConvention);
      let fileBaseName = baseName;
      let index = 2;
      while (
        takenPaths.has(
          nodePath
            .join(scopePath, `${fileBaseName}${fileExtension}`)
            .toLowerCase(),
        )
      ) {
        fileBaseName = `${baseName}${collisionSeparator(namingConvention)}${index}`;
        index += 1;
      }
      const filePath = nodePath.join(
        scopePath,
        `${fileBaseName}${fileExtension}`,
      );
      routeKeyByName.set(name, route);
      routePathByName.set(name, scopePath);
      scopePathByName.set(name, scopePath);
      filePathByName.set(name, filePath);
      importPathByName.set(
        name,
        `./${upath.toUnix(
          stripExtension(nodePath.relative(basePath, filePath), fileExtension),
        )}`,
      );
      if (!routeDirectories.includes(scopePath)) {
        routeDirectories.push(scopePath);
      }
      return filePath;
    },
    canonicalNameFor(name) {
      return canonicalNameByAlias.get(name) ?? name;
    },
    importPathFor(importerName, targetName) {
      const importerPath = filePathByName.get(findKey(importerName));
      const targetPath = filePathByName.get(findKey(targetName));
      if (!importerPath || !targetPath) return `./${targetName}`;

      const extension = getImportExtension(fileExtension, tsconfig);
      const relative = upath.relativeSafe(
        nodePath.dirname(importerPath),
        stripExtension(targetPath, fileExtension),
      );
      return `${relative}${extension}`;
    },
    clientImportPath(name, relativeSchemasPath) {
      if (indexFiles) return relativeSchemasPath;
      const key = findKey(name);
      const importPath = key ? importPathByName.get(key) : undefined;
      if (!importPath) return upath.joinSafe(relativeSchemasPath, name);
      const extension = getImportExtension(fileExtension, tsconfig);
      return `${upath.joinSafe(relativeSchemasPath, importPath.slice(2))}${extension}`;
    },
    packageImportPath(name) {
      if (!importPath || indexFiles) return importPath;
      const key = findKey(name);
      const routeImportPath = key ? importPathByName.get(key) : undefined;
      if (!routeImportPath) return undefined;
      // A package subpath resolves through the consumer's export map, which
      // knows nothing of our tsconfig: keep the custom part of the extension
      // the way the flat rule does (getImportExtension with no tsconfig, #3966).
      const importExtension = getImportExtension(fileExtension, undefined);
      return `${upath.joinSafe(importPath, routeImportPath.slice(2))}${importExtension}`;
    },
    hasSchema(name) {
      return filePathByName.has(findKey(name));
    },
  };
}

/**
 * The plan for an output, or `undefined` when `schemas.routes` is not set.
 *
 * @remarks
 * Built once during API building and carried on `WriteSpecBuilder`, because
 * client extra files (Angular's `*.resource.ts`) are rendered before any mode
 * writer runs. Both sides therefore read one plan instead of deriving the
 * layout twice — a rule derived twice is a rule that can drift.
 *
 * Files are named from `schemaFileExtension`, like every other schema writer.
 */
export function createSchemaOutputPlanForOutput(
  schemas: GeneratorSchema[],
  output: NormalizedOutputOptions,
  schemaTagMap?: ReadonlyMap<string, string>,
): SchemaOutputPlan | undefined {
  const schemaOptions = output.schemas;
  if (!schemaOptions || isString(schemaOptions) || !schemaOptions.routes) {
    return undefined;
  }

  return createSchemaOutputPlan({
    basePath: schemaOptions.path,
    schemas: schemas.map((schema) => ({
      ...schema,
      kind:
        schema.kind ?? (isOpenApiEnumSchema(schema.schema) ? 'enum' : 'schema'),
    })),
    routes: schemaOptions.routes,
    namingConvention: output.namingConvention,
    fileExtension: output.schemaFileExtension || '.ts',
    indexFiles: output.indexFiles,
    importPath: schemaOptions.importPath,
    tsconfig: output.tsconfig,
    schemaTagMap,
  });
}
