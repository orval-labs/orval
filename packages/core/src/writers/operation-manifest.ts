import path from 'node:path';

import {
  generateDependencyImports,
  supportsOperationManifestTypes,
} from '../generators';
import {
  camelPathParamName,
  getArrayFormatParameters,
  getDeepObjectParameters,
  getExplodeParameters,
  getOperationParameters,
  getStaticBaseUrl,
  isExplodeOnly,
  parseRoutePath,
  toColonRoutePath,
} from '../getters';
import { resolveRef } from '../resolvers/ref';
import { getModelsImportPath } from '../schema-graph/model-type-checks';
import {
  type ContextSpec,
  type GeneratorImport,
  type GeneratorOperation,
  type GeneratorVerbOptions,
  type NormalizedOutputOptions,
  type OpenApiResponseObject,
  OutputClient,
  OutputHttpClient,
  OutputMode,
  type WriteSpecBuilder,
} from '../types';
import {
  conventionName,
  dedupeUnionType,
  filterByContentType,
  getContentMapperSchemasImportPath,
  getFileInfo,
  getImportExtension,
  getOperationTagKey,
  getSchemasImportPath,
  isObject,
  isString,
  logger,
  pascal,
  SOURCE_FILE_EXTENSIONS,
  stripFileExtension,
  upath,
} from '../utils';
import { writeGeneratedFile } from './file';
import { generateImportsForBuilder } from './generate-imports-for-builder';
import { generateOrvalHelperTypes } from './implementation-parts';
import { resolveMockSchemasPath } from './mock-utils';

export interface OperationManifestPathParam {
  /** The name in the spec path, e.g. `pet-id` in `/pets/{pet-id}`. */
  name: string;
  /** The generated identifier the client takes, e.g. `petId`. */
  key: string;
}

export interface OperationManifestEntry {
  operationId: string;
  operationName: string;
  method: string;
  /** The spec path, e.g. `/pets/{petId}`. */
  path: string;
  /** `path` with the static base URL. Unset when the base URL is runtime-only. */
  url?: string;
  /**
   * The method and URL path with `:param` placeholders, e.g. `GET /v1/pets/:petId`.
   * Keyed by the generated param names, without the base URL's origin.
   */
  route: string;
  /** The tag directory the operation is written to in the tags modes. */
  tag: string;
  tags: string[];
  pathParams: OperationManifestPathParam[];
  queryParams: string[];
  serialization: {
    explode: string[];
    arrayFormat: string[];
    deepObject: string[];
    explodeOnly: boolean;
  };
  body: { contentType: string; required: boolean } | null;
  /** The `get<Op>ResponseMock` factory, when a mock generator emits one. */
  mock: string | null;
  deprecated: boolean;
}

export interface OperationManifestTypes {
  pathParams: string;
  query: string;
  body: string;
  headers: string;
  response: string;
  error: string;
  responsesByStatus?: string;
  imports: GeneratorImport[];
}

/** Clients that build URLs with `@orval/fetch` when `httpClient` is fetch. */
const FETCH_HTTP_CLIENTS = new Set<string>([
  OutputClient.REACT_QUERY,
  OutputClient.VUE_QUERY,
  OutputClient.SVELTE_QUERY,
  OutputClient.SOLID_QUERY,
  OutputClient.SWR,
  OutputClient.PINIA_COLADA,
]);

/**
 * Whether the generated client builds its URLs with `@orval/fetch`, the only
 * URL builder that reads `override.fetch.arrayFormat`. `httpClient` defaults to
 * fetch for every client, so it alone doesn't tell: Axios, Angular and
 * solid-start serialize query params their own way.
 */
const usesFetchUrlBuilder = (output: NormalizedOutputOptions) => {
  if (!isString(output.client)) return false;
  if (
    output.client === OutputClient.FETCH ||
    output.client === OutputClient.MCP
  ) {
    return true;
  }
  return (
    FETCH_HTTP_CLIENTS.has(output.client) &&
    output.httpClient === OutputHttpClient.FETCH
  );
};

/** Joins a base URL and a route without doubling the `/` between them. */
const joinUrl = (base: string, route: string) =>
  base.endsWith('/') && route.startsWith('/')
    ? `${base}${route.slice(1)}`
    : `${base}${route}`;

/** The manifest entry of one operation, read from its verb options. */
export function getOperationManifestEntry(
  verbOptions: GeneratorVerbOptions,
  operation: Pick<GeneratorOperation, 'operationName' | 'mockOutputs'>,
  context: ContextSpec,
): OperationManifestEntry {
  const { output } = context;
  const pathItem = context.spec.paths?.[verbOptions.pathRoute];
  const base = getStaticBaseUrl(
    pathItem?.servers ?? context.spec.servers,
    output.baseUrl,
  );

  const parameters = getOperationParameters(verbOptions, context);
  const arrayFormat = usesFetchUrlBuilder(output)
    ? output.override.fetch.arrayFormat
    : undefined;
  const explode = getExplodeParameters(parameters, context, arrayFormat);
  const arrayFormatParameters = getArrayFormatParameters(
    parameters,
    context,
    arrayFormat,
  );
  const deepObject = getDeepObjectParameters(parameters);

  // `getParams` returns the path params in path order, one per placeholder.
  const specNames = parseRoutePath(verbOptions.pathRoute).flatMap((token) =>
    token.kind === 'param' ? [token.name] : [],
  );

  const mockName = `get${pascal(operation.operationName)}ResponseMock`;
  const declaresMock = new RegExp(`\\bexport const ${mockName}\\b`);
  const hasMock = operation.mockOutputs.some((m) =>
    declaresMock.test(m.implementation.function),
  );

  const hasBody = verbOptions.body.definition.trim().length > 0;
  const method = verbOptions.verb.toUpperCase();
  const url =
    base === undefined
      ? undefined
      : base
        ? joinUrl(base, verbOptions.pathRoute)
        : verbOptions.pathRoute;
  const keys = new Map(
    verbOptions.params.map((param, index) => [
      specNames[index] ?? param.name,
      param.name,
    ]),
  );

  return {
    operationId: verbOptions.operationId,
    operationName: verbOptions.operationName,
    method,
    path: verbOptions.pathRoute,
    ...(url === undefined ? {} : { url }),
    route: `${method} ${toColonRoutePath(
      // Match on the path only, so an absolute base URL keeps just its path.
      (url ?? verbOptions.pathRoute).replace(
        /^[a-z][\d+.a-z-]*:\/\/[^/]+/i,
        '',
      ),
      (name) => keys.get(name) ?? camelPathParamName(name),
    )}`,
    tag: getOperationTagKey(verbOptions),
    tags: verbOptions.tags,
    pathParams: verbOptions.params.map((param, index) => ({
      name: specNames[index] ?? param.name,
      key: param.name,
    })),
    queryParams: parameters
      .filter((parameter) => parameter.in === 'query')
      .map((parameter) => parameter.name),
    serialization: {
      explode: explode.map((parameter) => parameter.name),
      arrayFormat: arrayFormatParameters.map((parameter) => parameter.name),
      deepObject: deepObject.map((parameter) => parameter.name),
      explodeOnly: isExplodeOnly(
        parameters,
        explode,
        arrayFormatParameters,
        deepObject,
      ),
    },
    body: hasBody
      ? {
          contentType: verbOptions.body.contentType,
          required: !verbOptions.body.isOptional,
        }
      : null,
    mock: hasMock ? mockName : null,
    deprecated: verbOptions.deprecated ?? false,
  };
}

const renderResponsesByStatus = (
  { response, override }: GeneratorVerbOptions,
  context: ContextSpec,
): string => {
  const byStatus = new Map<string, string[]>();
  for (const { key, value } of [
    ...response.types.success,
    ...response.types.errors,
  ]) {
    const payloads = byStatus.get(key) ?? [];
    payloads.push(value || 'unknown');
    byStatus.set(key, payloads);
  }

  // Check the original media types because the getter can skip those without
  // schemas. Any retained media type without a schema makes the status unknown.
  const filter = override.contentType;
  const hasContentTypeFilter = Boolean(
    filter?.include || filter?.exclude?.length,
  );
  for (const [key, entry] of Object.entries(response.originalSchema ?? {})) {
    if (!isObject(entry)) continue;
    const originalResponse =
      typeof entry.$ref === 'string'
        ? resolveRef<OpenApiResponseObject>({ $ref: entry.$ref }, context)
            .schema
        : entry;
    const content = originalResponse.content;
    const mediaTypes = filterByContentType(
      isObject(content)
        ? Object.entries(content).map(([contentType, mediaType]) => ({
            contentType,
            schema: isObject(mediaType) ? mediaType.schema : undefined,
          }))
        : [],
      filter,
    );
    const hasUntypedBody = mediaTypes.some(
      ({ schema }) => schema === undefined || schema === null,
    );
    if (
      hasUntypedBody ||
      (!byStatus.has(key) && (!hasContentTypeFilter || mediaTypes.length > 0))
    ) {
      byStatus.set(key, ['unknown']);
    }
  }

  const members = [...byStatus].map(([key, payloads]) => {
    const status = /^[1-5]\d{2}$/.test(key) ? key : JSON.stringify(key);
    return `      ${status}: ${dedupeUnionType(payloads.join(' | '))};\n`;
  });
  return members.length ? `{\n${members.join('')}    }` : '{}';
};

/**
 * The request and response types of one operation, as references to the types
 * orval already generates. `response` is the payload type, not the client's
 * return type (which a mutator or `includeHttpResponseReturnType` can wrap).
 */
export function getOperationManifestTypes(
  verbOptions: GeneratorVerbOptions,
  useReadonly = false,
  manifest?: { filePath: string; targetDir?: string },
): OperationManifestTypes {
  const { params, queryParams, body, response } = verbOptions;
  const headers = verbOptions.headers ?? verbOptions.manifestHeaders;
  const typeImport = (name: string): GeneratorImport => ({ name });
  const imports = [
    ...params.flatMap((param) => param.imports),
    ...(queryParams ? [typeImport(queryParams.schema.name)] : []),
    ...(headers ? [typeImport(headers.schema.name)] : []),
    ...body.imports,
    ...response.imports,
  ]
    .filter((imp) => manifest || !imp.importPath)
    .map((imp) => {
      // Relative formatType imports are based at the client, or at the
      // manifest itself when there is no client.
      if (
        manifest?.targetDir &&
        imp.importPath &&
        /^\.{1,2}(?:\/|$)/.test(imp.importPath)
      ) {
        const importPath = upath.getRelativeImportPath(
          manifest.filePath,
          upath.resolve(manifest.targetDir, imp.importPath),
          true,
        );
        return { ...imp, importPath, values: false };
      }
      return { ...imp, values: false };
    });

  return {
    pathParams:
      params.length > 0
        ? `{ ${params.map((param) => (useReadonly ? 'readonly ' : '') + param.definition).join('; ')} }`
        : 'never',
    query: queryParams?.schema.name ?? 'never',
    body: body.definition.trim() || 'never',
    headers: headers?.schema.name ?? 'never',
    response: response.definition.success || 'unknown',
    error: response.definition.errors || 'unknown',
    imports,
  };
}

/**
 * The operations a client generated, sorted by name, each with its verb
 * options. A client can skip an operation, which then has no generated
 * function; a name used twice keeps its first operation. A schemas-only
 * manifest uses the filtered verb options directly, without client or mock code.
 *
 * @param label Prefixes the duplicate-name warning.
 */
export function getManifestOperations(
  builder: Pick<
    WriteSpecBuilder,
    'operations' | 'verbOptions' | 'operationVerbOptions'
  >,
  label: string,
  schemasOnly = false,
): { verbOptions: GeneratorVerbOptions; operation: GeneratorOperation }[] {
  const operationsByName = new Map<string, GeneratorOperation>();
  for (const operation of Object.values(builder.operations)) {
    if (!operationsByName.has(operation.operationName)) {
      operationsByName.set(operation.operationName, operation);
    }
  }

  const seen = new Map<string, string>();
  const result: {
    verbOptions: GeneratorVerbOptions;
    operation: GeneratorOperation;
  }[] = [];
  const verbOptionsList =
    builder.operationVerbOptions ?? Object.values(builder.verbOptions);
  const sorted = verbOptionsList.toSorted((a, b) =>
    a.operationName.localeCompare(b.operationName),
  );
  for (const verbOptions of sorted) {
    const operation = schemasOnly
      ? {
          operationName: verbOptions.operationName,
          tags: verbOptions.tags,
          imports: [],
          implementation: '',
          mockOutputs: [],
        }
      : operationsByName.get(verbOptions.operationName);
    if (!operation) continue;
    const first = seen.get(verbOptions.operationName);
    if (first !== undefined) {
      logger.warn(
        `${label}: two operations are named "${verbOptions.operationName}", keeping the first one (${first}).`,
      );
      continue;
    }
    seen.set(verbOptions.operationName, verbOptions.operationId);
    result.push({ verbOptions, operation });
  }
  return result;
}

/** Renders the `operations` data as an `as const` object literal. */
const renderEntries = (entries: Record<string, OperationManifestEntry>) =>
  `export const operations = ${JSON.stringify(entries, undefined, 2)} as const;\n`;

/** Renders the `OperationTypes` map from each operation's type references. */
const renderTypes = (types: Record<string, OperationManifestTypes>) => {
  const lines = Object.entries(types).map(
    ([name, t]) =>
      `  ${JSON.stringify(name)}: {\n` +
      `    pathParams: ${t.pathParams};\n` +
      `    query: ${t.query};\n` +
      `    body: ${t.body};\n` +
      `    headers: ${t.headers};\n` +
      `    response: ${t.response};\n` +
      `    error: ${t.error};\n` +
      (t.responsesByStatus
        ? `    responsesByStatus: ${t.responsesByStatus};\n`
        : '') +
      `  };`,
  );
  return `/** The request and response types of every operation. \`response\` is the payload type. */
export type OperationTypes = {
${lines.join('\n')}
};
`;
};

/**
 * Builds the manifest file's content.
 *
 * @param importPath Where the manifest imports schema types from.
 */
export function buildOperationManifest(
  builder: Pick<
    WriteSpecBuilder,
    | 'operations'
    | 'verbOptions'
    | 'operationVerbOptions'
    | 'spec'
    | 'target'
    | 'schemaTagMap'
    | 'schemaOutputPlan'
  >,
  output: NormalizedOutputOptions,
  {
    header,
    filePath,
    relativeSchemasPath,
  }: { header: string; filePath: string; relativeSchemasPath: string },
): string {
  const context: ContextSpec = {
    spec: builder.spec,
    target: builder.target,
    workspace: '',
    output,
  };
  const withTypes = supportsOperationManifestTypes(output);
  const targetDir = output.target && getFileInfo(output.target).dirname;

  const entries: Record<string, OperationManifestEntry> = {};
  const types: Record<string, OperationManifestTypes> = {};
  for (const { verbOptions, operation } of getManifestOperations(
    builder,
    'Operation manifest',
    !output.target && !!output.schemas,
  )) {
    entries[verbOptions.operationName] = getOperationManifestEntry(
      verbOptions,
      operation,
      context,
    );
    if (!withTypes) continue;

    const operationTypes = getOperationManifestTypes(
      verbOptions,
      output.override.useReadonly,
      { filePath, targetDir },
    );
    if (output.operationManifest?.responsesByStatus) {
      operationTypes.responsesByStatus = renderResponsesByStatus(
        verbOptions,
        context,
      );
    }
    types[verbOptions.operationName] = operationTypes;
  }

  let implementation = renderEntries(entries);
  implementation += '\nexport type OperationName = keyof typeof operations;\n';
  if (withTypes) {
    const renderedTypes = renderTypes(types);
    // A body with readOnly props is typed `NonReadonly<T>`, a helper each
    // generated file declares locally rather than exports, so declare it here too.
    const helperTypes = generateOrvalHelperTypes(
      renderedTypes,
      output.override.useReadonlyArrays,
    );
    implementation += `${helperTypes ? `\n${helperTypes.trimEnd()}\n` : ''}\n${renderedTypes}`;
  }

  const imports = withTypes
    ? generateDependencyImports(
        implementation,
        generateImportsForBuilder(
          output,
          Object.values(types).flatMap((t) => t.imports),
          relativeSchemasPath,
          builder.schemaTagMap,
          builder.schemaOutputPlan,
          filePath,
        ),
        undefined,
        !!output.schemas,
        false,
      )
    : '';

  return `${header}${imports ? `${imports}\n\n` : ''}${implementation}`;
}

function getSchemasPath({ schemas }: NormalizedOutputOptions) {
  return isString(schemas) ? schemas : schemas?.path;
}

/** Without a client target, name the manifest relative to the schemas output. */
export function getTargetFileInfo(
  builder: Pick<WriteSpecBuilder, 'info'>,
  output: NormalizedOutputOptions,
) {
  const backupFilename = conventionName(
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    builder.info.title ?? 'filename',
    output.namingConvention,
  );
  const extension = output.fileExtension;
  const schemasPath = getSchemasPath(output);
  if (!output.target && schemasPath) {
    // A schemas directory may contain dots. Only a source extension names a file.
    const stem = SOURCE_FILE_EXTENSIONS.has(
      path.extname(schemasPath).toLowerCase(),
    )
      ? stripFileExtension(schemasPath, extension)
      : path.join(schemasPath, backupFilename);
    return getFileInfo(stem + extension, { extension });
  }
  return getFileInfo(output.target, { backupFilename, extension });
}

/**
 * Where a file written at `filePath` imports the schema types from, as in the
 * mode writers: the schemas directory, the target file itself in `single`
 * mode, else `<target>.schemas`.
 */
export function getSchemasImportPathFrom(
  filePath: string,
  output: NormalizedOutputOptions,
  {
    filename,
    dirname,
    extension,
  }: { filename: string; dirname: string; extension: string },
): string {
  const contentMapperImportPath = getContentMapperSchemasImportPath(
    output,
    filePath,
  );
  if (contentMapperImportPath) return contentMapperImportPath;

  const customImportPath = getSchemasImportPath(output.schemas);
  if (customImportPath) return customImportPath;

  const schemasPath = getSchemasPath(output);
  if (
    !output.target &&
    output.indexFiles &&
    schemasPath &&
    (isString(output.schemas) || output.schemas?.mode !== 'single')
  ) {
    const modelsPath = getModelsImportPath(
      filePath,
      schemasPath,
      output.tsconfig,
    );
    return modelsPath === './' ? './index' : modelsPath;
  }
  const schemasTarget =
    schemasPath ??
    (output.mode === OutputMode.SINGLE
      ? path.join(dirname, filename + extension)
      : path.join(
          dirname,
          filename +
            '.schemas' +
            getImportExtension(output.schemaFileExtension, output.tsconfig),
        ));
  return resolveMockSchemasPath(filePath, schemasTarget);
}

/**
 * Writes the `output.operationManifest` file.
 *
 * @returns The path written, or `undefined` when the option is off.
 */
export async function writeOperationManifest(
  builder: WriteSpecBuilder,
  output: NormalizedOutputOptions,
  header: string,
): Promise<string | undefined> {
  if (!output.operationManifest) return undefined;

  const fileInfo = getTargetFileInfo(builder, output);
  const filePath =
    output.operationManifest.path ??
    path.join(
      fileInfo.dirname,
      `${fileInfo.filename}.operations${fileInfo.extension}`,
    );

  await writeGeneratedFile(
    filePath,
    buildOperationManifest(builder, output, {
      header,
      filePath,
      relativeSchemasPath: getSchemasImportPathFrom(filePath, output, fileInfo),
    }),
  );
  return filePath;
}
