import fs from 'node:fs';
import nodePath from 'node:path';

import {
  camelPathParamName,
  type ClientBuilder,
  conventionName,
  type ClientExtraFilesBuilder,
  type ClientFooterBuilder,
  type ClientGeneratorsBuilder,
  type ClientHeaderBuilder,
  type ContextSpec,
  findMediaType,
  generateImports,
  generateMutatorImports,
  type GeneratorDependency,
  type GeneratorImport,
  type GeneratorVerbOptions,
  getFileInfo,
  getGlobalTypeNames,
  getOperationTagKey,
  getOrvalGeneratedTypes,
  qualifyTemplate,
  getParamsInPath,
  hasPackageVersionAtLeast,
  type HonoHandlerStrategy,
  isFormDataContentType,
  isFormUrlEncodedContentType,
  isObject,
  isOperationInTagBucket,
  jsDoc,
  jsStringLiteralEscape,
  type NormalizedMutator,
  type NormalizedOutputOptions,
  type OpenApiInfoObject,
  getKey,
  pascal,
  sanitizePathParamName,
  stripFileExtension,
  getImportExtension,
  SOURCE_FILE_EXTENSIONS,
  type Tsconfig,
  upath,
  Verbs,
} from '@orval/core';
import {
  generateZodSections,
  getFormatTypeZodImports,
  getZodImportSource,
  type RequestSchemaNames,
} from '@orval/zod';

function successResponseJsonSchema(
  originalSchema: GeneratorVerbOptions['response']['originalSchema'],
) {
  const response = originalSchema?.['200'];
  if (!response || !('content' in response)) {
    return undefined;
  }

  return findMediaType(response.content, 'application/json');
}

import {
  type DesiredImports,
  type DesiredValidator,
  type ExtractedHandlerBody,
  extractHandlerEntries,
  hasAllDeclaredHandlers,
  reconcileHandlerFile,
} from './handler-merge';
import { getRoute } from './route';
// oxlint-disable-next-line import/default -- ?raw exports the TypeScript source.
import zValidatorSource from './zValidator.ts?raw';

// Always a namespace import: `import { z as zod }` pulls in zod's assembled `z` object,
// which transitively references every locale table and cannot be tree-shaken. Matches
// what `@orval/zod` and `@orval/effect` already emit via `namespaceImport`.
const getZodSchemaImportStatement = (
  variant: NormalizedOutputOptions['override']['zod']['variant'],
) => `import * as zod from '${getZodImportSource(variant)}';`;

const getFormatTypeImportStatements = (
  implementation: string,
  output: NormalizedOutputOptions,
) => {
  const imports = generateImports({
    imports: getFormatTypeZodImports(implementation, output.override),
  });
  return imports ? `${imports}\n` : '';
};

const HONO_DEPENDENCIES: GeneratorDependency[] = [
  {
    exports: [
      {
        name: 'Hono',
        values: true,
      },
      {
        name: 'Context',
      },
      {
        name: 'Env',
      },
    ],
    dependency: 'hono',
  },
];

/**
 * generateModuleSpecifier generates the specifier that _from_ would use to
 * import _to_. This is syntactical and does not validate the paths.
 *
 * @param from The filesystem path to the importer.
 * @param to If a filesystem path, it and _from_ must be use the same frame of
 * reference, such as process.cwd() or both be absolute. If only one is
 * absolute, the other must be relative to process.cwd().
 *
 * Otherwise, treated as a package name and returned directly.
 *
 * @param tsconfig Optional tsconfig used to derive the runtime import
 * extension. Under `module: 'nodenext'/'node16'` the source extension (e.g.
 * `.ts`) is rewritten to its runtime equivalent (e.g. `.js`); otherwise the
 * extension is dropped to match the rest of orval.
 *
 * @return A module specifier that can be used at _from_ to import _to_.
 */
const generateModuleSpecifier = (
  from: string,
  to: string,
  tsconfig?: Tsconfig,
) => {
  if (to.startsWith('.') || nodePath.isAbsolute(to)) {
    const resolvedFrom = nodePath.resolve(from);
    const resolvedTo = nodePath.resolve(to);
    const sourceExt = nodePath.extname(to);
    // A module that is not source, such as the spec that the content mapper
    // serves, is imported by its own file name.
    if (sourceExt && !SOURCE_FILE_EXTENSIONS.has(sourceExt.toLowerCase())) {
      return upath.getRelativeImportPath(resolvedFrom, resolvedTo, true);
    }
    const relative = upath.getRelativeImportPath(resolvedFrom, resolvedTo);
    return `${relative}${sourceExt ? getImportExtension(sourceExt, tsconfig) : ''}`;
  }

  // Not a relative or absolute file path. Import as-is.
  return to;
};

export const getHonoDependencies = () => HONO_DEPENDENCIES;

export const getHonoHeader: ClientHeaderBuilder = ({
  verbOptions,
  output,
  tag,
  clientImplementation,
}) => {
  const targetInfo = getFileInfo(output.target, {
    extension: output.fileExtension,
  });

  let handlers: string;

  const importHandlers = Object.values(verbOptions).filter((verbOption) =>
    clientImplementation.includes(`${verbOption.operationName}Handlers`),
  );

  if (output.override.hono.handlers) {
    const handlerFileInfo = getFileInfo(output.override.hono.handlers);
    handlers = importHandlers
      .map((verbOption) => {
        // Only `tags-split` puts each tag's client file inside its own
        // sub-directory. `tags` mode flattens them next to `target`, so the
        // import must be resolved from `targetInfo.dirname` directly.
        const isSplitDir = output.mode === 'tags-split';
        const tag = getOperationTagKey(verbOption);

        const handlersPath = upath.relativeSafe(
          nodePath.join(targetInfo.dirname, isSplitDir ? tag : ''),
          nodePath.join(
            handlerFileInfo.dirname,
            `./${conventionName(verbOption.operationName, output.namingConvention)}`,
          ),
        );

        return `import { ${verbOption.operationName}Handlers } from '${handlersPath}';`;
      })
      .join('\n');
  } else {
    const importHandlerNames = importHandlers
      .map((verbOption) => ` ${verbOption.operationName}Handlers`)
      .join(`, \n`);

    handlers = `import {\n${importHandlerNames}\n} from './${tag ?? targetInfo.filename}.handlers';`;
  }

  return `${handlers}\n\nconst app = new Hono()\n`;
};

export const getHonoFooter: ClientFooterBuilder = () =>
  ';\n\nexport default app;\n';

// The verbs that every supported `Hono` has a method for. Any other goes through
// `.on()`: `.query()` exists from Hono 4.13 on. Hono 4 has no `.head()`, and it
// answers a HEAD request with the GET route, so it never calls a HEAD handler.
const HONO_METHODS = new Set<Verbs>([
  Verbs.GET,
  Verbs.POST,
  Verbs.PUT,
  Verbs.DELETE,
  Verbs.OPTIONS,
  Verbs.PATCH,
]);

const generateHonoRoute = (
  { operationName, verb }: GeneratorVerbOptions,
  pathRoute: string,
) => {
  const path = getRoute(pathRoute);
  const method = HONO_METHODS.has(verb)
    ? `${verb}(`
    : `on('${verb.toUpperCase()}', `;

  // `getRoute` only rewrites `{param}` placeholders and sanitizes the
  // captured parameter names; the literal path text passes through
  // unescaped. It is embedded below in a single-quoted literal, so escape it
  // for that context here rather than trusting the document's path text.
  return `\n  .${method}'${jsStringLiteralEscape(path)}', ...${operationName}Handlers)`;
};

export const generateHono: ClientBuilder = (verbOptions, options) => {
  if (options.override.hono.compositeRoute) {
    return {
      implementation: '',
      imports: [],
    };
  }

  const routeImplementation = generateHonoRoute(verbOptions, options.pathRoute);

  return {
    implementation: `${routeImplementation}\n`,
    imports: [
      ...verbOptions.params.flatMap((param) => param.imports),
      ...verbOptions.body.imports,
      ...(verbOptions.queryParams
        ? [
            {
              name: verbOptions.queryParams.schema.name,
            },
          ]
        : []),
    ],
  };
};

/**
 * getHonoHandlers generates TypeScript code for the given verbs and reports
 * whether the code requires zValidator.
 */
const DEFAULT_HANDLER_BODY = '\n\n  ';

/**
 * Whether a request body uses a form encoding. Hono validates these with
 * `zValidator('form', …)` against `c.req.parseBody()`, not `'json'`.
 */
const isFormBody = (body: GeneratorVerbOptions['body']): boolean =>
  isFormDataContentType(body.contentType) ||
  isFormUrlEncodedContentType(body.contentType);

type HandlerVerbOptions = GeneratorVerbOptions & {
  /** The names `@orval/zod` gave the request schemas, or the usual ones. */
  requestSchemas?: RequestSchemaNames;
  /** The query parameters that arrive as JSON text. */
  decodedQueryParams?: string[];
};

/**
 * getDesiredValidators returns the `zValidator` targets (and their PascalCase zod
 * schema identifiers) required by a verb, in canonical order. This is the single
 * source of truth shared by fresh generation and the `smart` reconcile.
 */
const getDesiredValidators = (
  verbOption: HandlerVerbOptions,
  validator: boolean | 'hono' | NormalizedMutator,
): DesiredValidator[] => {
  if (!validator) return [];

  const pascalTypeName = pascal(verbOption.typeName);
  const { requestSchemas } = verbOption;
  const validators: DesiredValidator[] = [];

  if (verbOption.headers) {
    validators.push({
      target: 'header',
      schema: requestSchemas?.headers ?? `${pascalTypeName}Header`,
    });
  }
  if (verbOption.params.length > 0) {
    validators.push({
      target: 'param',
      schema: requestSchemas?.params ?? `${pascalTypeName}Params`,
    });
  }
  if (verbOption.queryParams) {
    validators.push({
      target: 'query',
      schema: requestSchemas?.queryParams ?? `${pascalTypeName}QueryParams`,
    });
  }
  if (verbOption.body.definition) {
    const isForm = isFormBody(verbOption.body);
    validators.push({
      target: isForm ? 'form' : 'json',
      schema: requestSchemas?.body ?? `${pascalTypeName}Body`,
      ...(!isForm &&
        verbOption.body.isOptional &&
        validator !== 'hono' && { optional: true }),
    });
  }
  if (
    validator !== 'hono' &&
    successResponseJsonSchema(verbOption.response.originalSchema)
  ) {
    validators.push({
      target: 'response',
      schema: `${pascalTypeName}Response`,
    });
  }

  return validators;
};

const renderHandlerWrapper = ({
  contextTypeName,
  validators,
  body,
  rawHandler,
  zValidatorName = 'zValidator',
  callee = 'factory.createHandlers',
  paramName = 'c',
  functionName,
}: {
  contextTypeName: string;
  validators: DesiredValidator[];
  body?: string;
  rawHandler?: string;
  zValidatorName?: string;
  callee?: string;
  paramName?: string;
  functionName?: string;
}) => {
  const currentValidator = validators
    .map((v) =>
      v.optional
        ? `${zValidatorName}('${v.target}', ${v.schema}, { optional: true }),\n`
        : `${zValidatorName}('${v.target}', ${v.schema}),\n`,
    )
    .join('');

  const trailingHandler =
    rawHandler ??
    (functionName
      ? `async function ${functionName}(${paramName}: ${contextTypeName}) {${body ?? DEFAULT_HANDLER_BODY}}`
      : `async (${paramName}: ${contextTypeName}) => {${body ?? DEFAULT_HANDLER_BODY}}`);

  const argumentsCode = `\n${currentValidator}${trailingHandler},\n`;
  return callee ? `${callee}(${argumentsCode})` : `[${argumentsCode}] as const`;
};

const getHonoHandlers = (
  ...opts: {
    handlerName: string;
    contextTypeName: string;
    verbOption: GeneratorVerbOptions;
    validator: boolean | 'hono' | NormalizedMutator;
    /**
     * Optional async-handler body to splice into the generated wrapper. Used by
     * the `full` strategy to preserve user logic across regeneration.
     */
    bodyOverride?: string;
    paramNameOverride?: string;
    functionNameOverride?: string;
    rawHandlerOverride?: string;
    callee?: string;
  }[]
): [
  /** The combined TypeScript handler code snippets. */
  handlerCode: string,
  /** Whether any of the handler code snippets requires importing zValidator. */
  hasZValidator: boolean,
] => {
  let code = '';
  let hasZValidator = false;

  for (const {
    handlerName,
    contextTypeName,
    verbOption,
    validator,
    bodyOverride,
    paramNameOverride,
    functionNameOverride,
    rawHandlerOverride,
    callee,
  } of opts) {
    const validators = getDesiredValidators(verbOption, validator);
    const call = renderHandlerWrapper({
      contextTypeName,
      validators,
      body: bodyOverride ?? DEFAULT_HANDLER_BODY,
      rawHandler: rawHandlerOverride,
      paramName: paramNameOverride,
      functionName: functionNameOverride,
      callee,
    });

    code += `\nexport const ${handlerName} = ${call};`;

    hasZValidator ||= validators.length > 0;
  }

  return [code, hasZValidator];
};

const getZvalidatorImports = (
  verbOptions: GeneratorVerbOptions[],
  importPath: string,
  validator: boolean | 'hono',
) => {
  const specifiers = verbOptions.flatMap((verbOption) =>
    getDesiredValidators(verbOption, validator).map(({ schema }) => schema),
  );

  return specifiers.length === 0
    ? ''
    : `import {\n${specifiers.join(',\n')}\n} from '${importPath}'`;
};

const getVerbOptionGroupByTag = <T extends GeneratorVerbOptions>(
  verbOptions: Record<string, T>,
) => {
  const grouped: Record<string, T[]> = {};

  for (const value of Object.values(verbOptions)) {
    const tag = getOperationTagKey(value);
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (!grouped[tag]) {
      grouped[tag] = [];
    }
    grouped[tag].push(value);
  }

  return grouped;
};

/** Computes the orval-owned imports a handler file should contain. */
const buildDesiredImports = ({
  verbList,
  activeVerbs = verbList,
  path,
  validatorModule,
  zodModule,
  contextModule,
  validator,
  tsconfig,
}: {
  verbList: GeneratorVerbOptions[];
  activeVerbs?: GeneratorVerbOptions[];
  path: string;
  validatorModule?: string;
  zodModule: string;
  contextModule: string;
  validator: boolean | 'hono';
  tsconfig?: Tsconfig;
}): DesiredImports => {
  const contextNames = verbList.map(
    (verb) => `${pascal(verb.typeName)}Context`,
  );
  const zodNames = activeVerbs.flatMap((verb) =>
    getDesiredValidators(verb, validator).map((v) => v.schema),
  );
  const hasValidators = zodNames.length > 0;

  return {
    factory: { names: ['createFactory'], module: 'hono/factory' },
    validator:
      validatorModule != undefined
        ? {
            names: hasValidators ? ['zValidator'] : [],
            module: generateModuleSpecifier(path, validatorModule, tsconfig),
          }
        : undefined,
    context: {
      names: contextNames,
      module: generateModuleSpecifier(path, contextModule, tsconfig),
    },
    zod: {
      names: zodNames,
      module: generateModuleSpecifier(path, zodModule, tsconfig),
    },
  };
};

/** Generates a complete handler file from scratch (no existing file to merge). */
const generateFreshHandlerFile = ({
  verbList,
  path,
  header,
  validatorModule,
  zodModule,
  contextModule,
  validator,
  entryFor,
  tsconfig,
  useHandlerTuple,
}: {
  verbList: GeneratorVerbOptions[];
  path: string;
  header: string;
  validatorModule?: string;
  zodModule: string;
  contextModule: string;
  validator: boolean | 'hono';
  entryFor?: (operationName: string) => ExtractedHandlerBody | undefined;
  tsconfig?: Tsconfig;
  useHandlerTuple: boolean;
}): string => {
  const [handlerCode, hasZValidator] = getHonoHandlers(
    ...verbList.map((verbOption) => {
      const entry = entryFor?.(verbOption.operationName);
      return {
        handlerName: `${verbOption.operationName}Handlers`,
        contextTypeName: `${pascal(verbOption.typeName)}Context`,
        verbOption,
        validator,
        bodyOverride: entry?.body,
        paramNameOverride: entry?.paramName,
        functionNameOverride: entry?.functionName,
        rawHandlerOverride: entry?.rawHandler,
        callee: useHandlerTuple ? '' : undefined,
      };
    }),
  );

  const imports = useHandlerTuple
    ? []
    : ["import { createFactory } from 'hono/factory';"];

  if (hasZValidator && validatorModule != undefined) {
    imports.push(
      `import { zValidator } from '${generateModuleSpecifier(path, validatorModule, tsconfig)}';`,
    );
  }

  imports.push(
    `import type { ${verbList
      .map((verb) => `${pascal(verb.typeName)}Context`)
      .join(
        ',\n',
      )} } from '${generateModuleSpecifier(path, contextModule, tsconfig)}';`,
  );

  if (hasZValidator) {
    imports.push(
      getZvalidatorImports(
        verbList,
        generateModuleSpecifier(path, zodModule, tsconfig),
        validator,
      ),
    );
  }

  const factory = useHandlerTuple ? '' : '\nconst factory = createFactory();';
  return `${header}${imports.filter((imp) => imp !== '').join('\n')}\n${factory}${handlerCode}`;
};

const resolveVerbStrategy = (
  verbOption: GeneratorVerbOptions,
): HonoHandlerStrategy => verbOption.override.hono.handlerGenerationStrategy;

/**
 * Generates or updates a handler file according to `strategy` (a single
 * strategy for all verbs or a per-verb resolver):
 *
 * - a non-existent file is always freshly generated;
 * - `skip` leaves an existing file (or skipped handler in a shared file)
 *   unchanged;
 * - `full` rebuilds the preamble + validator chain and splices back user bodies
 *   when all verbs in the file use `full`, or rebuilds just the `full` handler
 *   call in place when mixed with `smart`/`skip` siblings;
 * - `smart` non-destructively reconciles orval-owned imports + validators and
 *   appends handlers for new operations, preserving all user-authored code.
 */
export const generateHandlerFile = async ({
  verbs,
  path,
  header,
  validatorModule,
  zodModule,
  contextModule,
  strategy,
  strategyFor,
  tsconfig,
  useHandlerTuple = false,
}: {
  verbs: GeneratorVerbOptions[];
  path: string;
  header: string;
  validatorModule?: string;
  zodModule: string;
  contextModule: string;
  strategy: HonoHandlerStrategy;
  strategyFor?: (verb: GeneratorVerbOptions) => HonoHandlerStrategy;
  tsconfig?: Tsconfig;
  useHandlerTuple?: boolean;
}) => {
  const validator =
    validatorModule === '@hono/zod-validator'
      ? ('hono' as const)
      : validatorModule != undefined;

  const verbList = Object.values(verbs);

  if (!fs.existsSync(path)) {
    return generateFreshHandlerFile({
      verbList,
      path,
      header,
      validatorModule,
      zodModule,
      contextModule,
      validator,
      tsconfig,
      useHandlerTuple,
    });
  }

  const source = await fs.promises.readFile(path, 'utf8');
  const getStrategy = strategyFor ?? (() => strategy);
  const allSkip =
    verbList.length > 0
      ? verbList.every((verbOption) => getStrategy(verbOption) === 'skip')
      : strategy === 'skip';

  if (
    allSkip &&
    (strategy === 'skip' ||
      verbList.length <= 1 ||
      hasAllDeclaredHandlers(
        source,
        verbList.map((verbOption) => `${verbOption.operationName}Handlers`),
      ))
  ) {
    return source;
  }

  const allFull =
    verbList.length > 0
      ? strategy === 'full' &&
        verbList.every((verbOption) => getStrategy(verbOption) === 'full')
      : strategy === 'full';

  if (allFull) {
    const entries = await extractHandlerEntries(source);
    // A parse failure yields `undefined` (not an empty map): preserve the file
    // rather than regenerate with empty bodies and drop the user's logic.
    if (!entries) {
      return source;
    }
    return generateFreshHandlerFile({
      verbList,
      path,
      header,
      validatorModule,
      zodModule,
      contextModule,
      validator,
      entryFor: (operationName) => entries.get(`${operationName}Handlers`),
      tsconfig,
      useHandlerTuple,
    });
  }

  const activeVerbs = verbList.filter(
    (verbOption) => getStrategy(verbOption) !== 'skip',
  );

  return reconcileHandlerFile(source, {
    supportsOptionalJsonValidator: validator !== 'hono',
    useHandlerTuple,
    imports: buildDesiredImports({
      verbList,
      activeVerbs,
      path,
      validatorModule,
      zodModule,
      contextModule,
      validator,
      tsconfig,
    }),
    handlers: verbList.map((verbOption) => {
      const verbStrategy = getStrategy(verbOption);
      const handlerName = `${verbOption.operationName}Handlers`;
      const contextTypeName = `${pascal(verbOption.typeName)}Context`;
      const validators = getDesiredValidators(verbOption, validator);
      return {
        handlerName,
        validators,
        strategy: verbStrategy,
        contextTypeName,
        renderFullCall:
          verbStrategy === 'full'
            ? ({
                body,
                paramName,
                functionName,
                rawHandler,
                zValidatorName,
                callee,
              }) =>
                renderHandlerWrapper({
                  contextTypeName,
                  validators,
                  body,
                  rawHandler,
                  zValidatorName,
                  callee,
                  paramName,
                  functionName,
                })
            : undefined,
        renderStub: (zValidatorName: string, callee: string) =>
          `\nexport const ${handlerName} = ${renderHandlerWrapper({
            contextTypeName,
            validators,
            body: DEFAULT_HANDLER_BODY,
            zValidatorName,
            callee,
          })};`,
        stub: getHonoHandlers({
          handlerName,
          contextTypeName,
          verbOption,
          validator,
          callee: useHandlerTuple ? '' : undefined,
        })[0],
      };
    }),
  });
};

const generateHandlerFiles = async (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
  validatorModule: string,
) => {
  const header = getHeader(output.override.header, getSpecInfo(context));
  const { extension, dirname, filename } = getFileInfo(output.target, {
    extension: output.fileExtension,
  });
  const defaultStrategy = output.override.hono.handlerGenerationStrategy;
  const useHandlerTuple =
    hasPackageVersionAtLeast(output.packageJson, 'hono', '5.0.0') === true;
  const strategyForVerb = (verbOption: GeneratorVerbOptions) =>
    resolveVerbStrategy(verbOption);

  // This function _does not control_ where the .zod and .context modules land.
  // That determination is made elsewhere and this function must implement the
  // same conventions.

  if (output.override.hono.handlers) {
    // One file per operation in the user-provided directory.
    return Promise.all(
      Object.values(verbOptions).map(async (verbOption) => {
        const tag = getOperationTagKey(verbOption);

        const path = nodePath.join(
          output.override.hono.handlers ?? '',
          `./${conventionName(verbOption.operationName, output.namingConvention)}` +
            extension,
        );

        // Mirror the layout used by generateZodFiles/generateContextFiles so
        // imports resolve to the actual emitted modules.
        let zodModule: string;
        let contextModule: string;
        if (output.mode === 'tags') {
          zodModule = nodePath.join(dirname, `${tag}.zod${extension}`);
          contextModule = nodePath.join(dirname, `${tag}.context${extension}`);
        } else if (output.mode === 'tags-split') {
          zodModule = nodePath.join(dirname, tag, tag + '.zod' + extension);
          contextModule = nodePath.join(
            dirname,
            tag,
            tag + '.context' + extension,
          );
        } else {
          zodModule = nodePath.join(dirname, `${filename}.zod${extension}`);
          contextModule = nodePath.join(
            dirname,
            `${filename}.context${extension}`,
          );
        }

        return {
          content: await generateHandlerFile({
            path,
            header,
            verbs: [verbOption],
            validatorModule,
            zodModule,
            contextModule,
            strategy: strategyForVerb(verbOption),
            tsconfig: output.tsconfig,
            useHandlerTuple,
          }),
          path,
        };
      }),
    );
  }

  if (output.mode === 'tags' || output.mode === 'tags-split') {
    // One file per operation _tag_ under dirname.
    const groupByTags = getVerbOptionGroupByTag(verbOptions);

    return Promise.all(
      Object.entries(groupByTags).map(async ([tag, verbs]) => {
        const handlerPath =
          output.mode === 'tags'
            ? nodePath.join(dirname, `${tag}.handlers${extension}`)
            : nodePath.join(dirname, tag, tag + '.handlers' + extension);

        return {
          content: await generateHandlerFile({
            path: handlerPath,
            header,
            verbs,
            validatorModule,
            zodModule:
              output.mode === 'tags'
                ? nodePath.join(dirname, `${tag}.zod${extension}`)
                : nodePath.join(dirname, tag, tag + '.zod' + extension),
            contextModule:
              output.mode === 'tags'
                ? nodePath.join(dirname, `${tag}.context${extension}`)
                : nodePath.join(dirname, tag, tag + '.context' + extension),
            strategy: defaultStrategy,
            strategyFor: strategyForVerb,
            tsconfig: output.tsconfig,
            useHandlerTuple,
          }),
          path: handlerPath,
        };
      }),
    );
  }

  // One file with all operations.
  const handlerPath = nodePath.join(
    dirname,
    `${filename}.handlers${extension}`,
  );

  return [
    {
      content: await generateHandlerFile({
        path: handlerPath,
        header,
        verbs: Object.values(verbOptions),
        validatorModule,
        zodModule: nodePath.join(dirname, `${filename}.zod${extension}`),
        contextModule: nodePath.join(
          dirname,
          `${filename}.context${extension}`,
        ),
        strategy: defaultStrategy,
        strategyFor: strategyForVerb,
        tsconfig: output.tsconfig,
        useHandlerTuple,
      }),
      path: handlerPath,
    },
  ];
};

export const getContext = (verbOption: GeneratorVerbOptions) => {
  return buildContext(verbOption);
};

const buildContext = (
  verbOption: HandlerVerbOptions,
  validator?: boolean | 'hono' | NormalizedMutator,
  useReadonly = false,
) => {
  let paramType = '';
  if (verbOption.params.length > 0) {
    const readonly = useReadonly ? 'readonly ' : '';
    const params = getParamsInPath(verbOption.pathRoute).map((name) => {
      const param = verbOption.params.find(
        (p) => p.name === camelPathParamName(name),
      );
      const definition = param?.definition.replace(/^[^:]+:/, '');
      const required = param?.required ?? false;
      // The key must be the same name the emitted route uses (`:name`), which
      // is the sanitized spec name — that is the key Hono's runtime exposes.
      return {
        definition: `${readonly}${getKey(sanitizePathParamName(name))}${required ? '' : '?'}:${definition}`,
      };
    });
    paramType = `param: {\n ${params
      .map((property) => property.definition)
      .join(',\n    ')},\n },`;
  }

  const headerType = verbOption.headers
    ? `header: ${verbOption.headers.schema.name},`
    : '';
  const queryType = verbOption.queryParams
    ? `query: ${verbOption.queryParams.schema.name},`
    : '';
  // The validator decodes these, so the client sends them as strings.
  const decodedNames = (verbOption.decodedQueryParams ?? [])
    .map((name) => `'${jsStringLiteralEscape(name)}'`)
    .join(' | ');
  const queryInType =
    verbOption.queryParams && decodedNames
      ? `query: { [K in keyof ${verbOption.queryParams.schema.name}]: K extends ${decodedNames} ? string : ${verbOption.queryParams.schema.name}[K] },`
      : queryType;
  const isForm = isFormBody(verbOption.body);
  const bodyKey = isForm ? 'form' : 'json';
  const isOptionalJsonBody =
    !!verbOption.body.definition &&
    !isForm &&
    verbOption.body.isOptional &&
    validator !== 'hono';
  const bodyInType = verbOption.body.definition
    ? `${bodyKey}${isOptionalJsonBody ? '?' : ''}: ${verbOption.body.definition},`
    : '';
  const bodyOutType = verbOption.body.definition
    ? `${bodyKey}: ${verbOption.body.definition}${isOptionalJsonBody ? ' | undefined' : ''},`
    : '';
  const hasIn = !!headerType || !!paramType || !!queryType || !!bodyInType;

  // `getRoute` only rewrites `{param}` placeholders and sanitizes the captured
  // parameter names; the literal path text passes through unescaped. It is
  // embedded below in a single-quoted type literal, so escape it for that
  // context here rather than trusting the document's path text.
  return `export type ${pascal(
    verbOption.typeName,
  )}Context<E extends Env = any> = Context<E, '${jsStringLiteralEscape(
    getRoute(verbOption.pathRoute),
  )}'${
    hasIn
      ? `, { in: { ${headerType}${paramType}${queryInType}${bodyInType} }, out: { ${headerType}${paramType}${queryType}${bodyOutType} } }`
      : ''
  }>`;
};

const getHeader = (
  option: false | ((info: OpenApiInfoObject) => string | string[]),
  info: OpenApiInfoObject,
): string => {
  if (!option) {
    return '';
  }

  const header = option(info);

  return Array.isArray(header) ? jsDoc({ description: header }) : header;
};

const getSpecInfo = (context: ContextSpec): OpenApiInfoObject =>
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  context.spec.info ?? {
    title: 'API',
    version: '1.0.0',
  };

const generateContextFile = ({
  path,
  verbs,
  schemaModule,
  tsconfig,
  useReadonly,
  useReadonlyArrays,
  context,
  validator,
}: {
  path: string;
  verbs: HandlerVerbOptions[];
  schemaModule: string;
  tsconfig?: Tsconfig;
  useReadonly?: boolean;
  useReadonlyArrays?: boolean;
  context: ContextSpec;
  validator?: boolean | 'hono' | NormalizedMutator;
}) => {
  let content = `import type { Context, Env } from 'hono';\n\n`;

  const contexts = verbs.map((verb) =>
    buildContext(verb, validator, useReadonly),
  );

  const imps = new Set(
    verbs
      .flatMap((verb) => {
        const imports: GeneratorImport[] = [];
        if (verb.params.length > 0) {
          imports.push(...verb.params.flatMap((param) => param.imports));
        }

        if (verb.headers) {
          imports.push({
            name: verb.headers.schema.name,
          });
        }

        if (verb.queryParams) {
          imports.push({
            name: verb.queryParams.schema.name,
          });
        }

        if (verb.body.definition) {
          imports.push(...verb.body.imports);
        }

        return imports;
      })
      .map((imp) => imp.name)
      .filter((imp) => contexts.some((type) => type.includes(imp))),
  );

  if (contexts.some((type) => type.includes('NonReadonly<'))) {
    content += qualifyTemplate(
      getOrvalGeneratedTypes(
        useReadonlyArrays,
        getGlobalTypeNames(context).blob,
      ),
      context,
    );
    content += '\n';
  }

  if (imps.size > 0) {
    content += `import type {\n${[...imps]
      .toSorted()
      .join(
        ',\n  ',
      )}\n} from '${generateModuleSpecifier(path, schemaModule, tsconfig)}';\n\n`;
  }

  content += contexts.join('\n');

  return content;
};

const generateContextFiles = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
  schemaModule: string,
) => {
  const header = getHeader(output.override.header, getSpecInfo(context));
  const { extension, dirname, filename } = getFileInfo(output.target, {
    extension: output.fileExtension,
  });

  if (output.mode === 'tags' || output.mode === 'tags-split') {
    const groupByTags = getVerbOptionGroupByTag(verbOptions);

    return Object.entries(groupByTags).map(([tag, verbs]) => {
      const path =
        output.mode === 'tags'
          ? nodePath.join(dirname, `${tag}.context${extension}`)
          : nodePath.join(dirname, tag, tag + '.context' + extension);
      const code = generateContextFile({
        verbs,
        path,
        schemaModule: schemaModule,
        tsconfig: output.tsconfig,
        useReadonly: output.override.useReadonly,
        useReadonlyArrays: output.override.useReadonlyArrays,
        context,
        validator: output.override.hono.validator,
      });
      return { content: `${header}${code}`, path };
    });
  }

  const path = nodePath.join(dirname, `${filename}.context${extension}`);
  const code = generateContextFile({
    verbs: Object.values(verbOptions),
    path,
    schemaModule: schemaModule,
    tsconfig: output.tsconfig,
    useReadonly: output.override.useReadonly,
    useReadonlyArrays: output.override.useReadonlyArrays,
    context,
    validator: output.override.hono.validator,
  });

  return [
    {
      content: `${header}${code}`,
      path,
    },
  ];
};

type HonoOperation = Awaited<ReturnType<typeof generateOperation>>;

/**
 * An operation with its Zod schemas. Request parts without a schema, such as a
 * binary body, are left out, as nothing validates them.
 */
const generateOperation = async (
  verbOption: GeneratorVerbOptions,
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const { request, response, requestSchemas, decodedQueryParams, mutators } =
    await generateZodSections(verbOption, {
      route: verbOption.route,
      pathRoute: verbOption.pathRoute,
      override: output.override,
      context,
      output: output.target,
    });
  const implementation = [request, response].filter(Boolean).join('\n\n');

  return {
    ...verbOption,
    params: requestSchemas.params ? verbOption.params : [],
    queryParams: requestSchemas.queryParams
      ? verbOption.queryParams
      : undefined,
    headers: requestSchemas.headers ? verbOption.headers : undefined,
    body: requestSchemas.body
      ? verbOption.body
      : { ...verbOption.body, definition: '' },
    requestSchemas,
    decodedQueryParams,
    zod: {
      implementation: implementation && `${implementation}\n\n`,
      mutators,
    },
  };
};

const generateZodFiles = (
  operations: Record<string, HonoOperation>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const { extension, dirname, filename } = getFileInfo(output.target, {
    extension: output.fileExtension,
  });

  const header = getHeader(output.override.header, getSpecInfo(context));

  if (output.mode === 'tags' || output.mode === 'tags-split') {
    const groupByTags = getVerbOptionGroupByTag(operations);

    const builderContexts = Object.entries(groupByTags).map(([tag, verbs]) => {
      const zods = verbs.map(({ zod }) => zod);

      if (zods.every((z) => z.implementation === '')) {
        return {
          content: '',
          path: '',
        };
      }

      const allMutators = new Map(
        zods.flatMap((z) => z.mutators).map((m) => [m.name, m]),
      )
        .values()
        .toArray();

      const mutatorsImports = generateMutatorImports({
        mutators: allMutators,
        oneMore: output.mode === 'tags-split',
      });

      const implementation = zods.map((zod) => zod.implementation).join('\n');
      const content = `${header}${getZodSchemaImportStatement(output.override.zod.variant)}\n${mutatorsImports}${getFormatTypeImportStatements(implementation, output)}\n${implementation}`;

      const zodPath =
        output.mode === 'tags'
          ? nodePath.join(dirname, `${tag}.zod${extension}`)
          : nodePath.join(dirname, tag, tag + '.zod' + extension);

      return {
        content,
        path: zodPath,
      };
    });

    return builderContexts.filter((context) => context.content !== '');
  }

  const zods = Object.values(operations).map(({ zod }) => zod);

  const allMutators = new Map(
    zods.flatMap((z) => z.mutators).map((m) => [m.name, m]),
  )
    .values()
    .toArray();

  const mutatorsImports = generateMutatorImports({
    mutators: allMutators,
  });

  const implementation = zods.map((zod) => zod.implementation).join('\n');
  const content = `${header}${getZodSchemaImportStatement(output.override.zod.variant)}\n${mutatorsImports}${getFormatTypeImportStatements(implementation, output)}\n${implementation}`;

  const zodPath = nodePath.join(dirname, `${filename}.zod${extension}`);

  return [
    {
      content,
      path: zodPath,
    },
  ];
};

const generateZvalidator = (
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const header = getHeader(output.override.header, getSpecInfo(context));

  let validatorPath = output.override.hono.validatorOutputPath;
  if (!output.override.hono.validatorOutputPath) {
    const { extension, dirname, filename } = getFileInfo(output.target, {
      extension: output.fileExtension,
    });

    validatorPath = nodePath.join(dirname, `${filename}.validator${extension}`);
  }

  return {
    content: `${header}${zValidatorSource}`,
    path: validatorPath,
  };
};

const generateCompositeRoutes = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => {
  const targetInfo = getFileInfo(output.target, {
    extension: output.fileExtension,
  });
  const compositeRouteInfo = getFileInfo(output.override.hono.compositeRoute);

  const header = getHeader(output.override.header, getSpecInfo(context));

  const routes = Object.values(verbOptions)
    .map((verbOption) => {
      return generateHonoRoute(verbOption, verbOption.pathRoute);
    })
    .join('');

  const importHandlers = Object.values(verbOptions);

  let ImportHandlersImplementation: string;
  if (output.override.hono.handlers) {
    const handlerFileInfo = getFileInfo(output.override.hono.handlers);
    const operationNames = importHandlers.map(
      (verbOption) => verbOption.operationName,
    );

    ImportHandlersImplementation = operationNames
      .map((operationName) => {
        const importHandlerName = `${operationName}Handlers`;

        const handlersPath = generateModuleSpecifier(
          compositeRouteInfo.path,
          nodePath.join(
            handlerFileInfo.dirname,
            `./${conventionName(operationName, output.namingConvention)}${targetInfo.extension}`,
          ),
          output.tsconfig,
        );

        return `import { ${importHandlerName} } from '${handlersPath}';`;
      })
      .join('\n');
  } else {
    const tags = importHandlers.map((verbOption) =>
      getOperationTagKey(verbOption),
    );
    const uniqueTags = tags.filter((t, i) => tags.indexOf(t) === i);

    ImportHandlersImplementation = uniqueTags
      .map((tag) => {
        const importHandlerNames = importHandlers
          .filter((verbOption) => isOperationInTagBucket(verbOption, tag))
          .map((verbOption) => ` ${verbOption.operationName}Handlers`)
          .join(`, \n`);

        const handlerFilePath =
          output.mode === 'tags-split'
            ? nodePath.join(
                targetInfo.dirname,
                tag,
                `${tag}.handlers${targetInfo.extension}`,
              )
            : nodePath.join(
                targetInfo.dirname,
                `${tag}.handlers${targetInfo.extension}`,
              );

        const handlersPath = generateModuleSpecifier(
          compositeRouteInfo.path,
          handlerFilePath,
          output.tsconfig,
        );

        return `import {\n${importHandlerNames}\n} from '${handlersPath}';`;
      })
      .join('\n');
  }

  const honoImport = `import { Hono } from 'hono';`;
  const honoInitialization = `\nconst app = new Hono()`;
  const honoAppExport = `\nexport default app;`;

  const content = `${header}${honoImport}
${ImportHandlersImplementation}
${honoInitialization}${routes};
${honoAppExport}
`;

  return [
    {
      content,
      path: output.override.hono.compositeRoute || '',
    },
  ];
};

/**
 * Module (or directory, when `output.schemas` names one) that the generated
 * `.context` and `.zod` files import shared schema types from.
 */
export const resolveDefaultSchemaModule = (
  output: NormalizedOutputOptions,
): string => {
  const { path, extension } = getFileInfo(output.target, {
    extension: output.fileExtension,
  });

  // The content mapper serves the models from the spec.
  if (output.contentMapper?.schemas) {
    return upath.toUnix(output.contentMapper.specPath);
  }

  if (output.schemas != undefined) {
    const schemasPath = (
      isObject(output.schemas) ? output.schemas.path : output.schemas
    ) as string;
    return upath.toUnix(getFileInfo(schemasPath).dirname);
  }

  if (output.mode === 'single') {
    return upath.toUnix(path);
  }

  // The extension comes off in one piece, so `.generated.ts` leaves no
  // `.generated` behind, and a target that carries a different extension
  // (`client.ts` under `.gen.ts`) does not keep its own.
  return `${upath.toUnix(stripFileExtension(path, extension))}.schemas${extension}`;
};

export const generateExtraFiles: ClientExtraFilesBuilder = async (
  verbOptions,
  output,
  context,
) => {
  const validator = generateZvalidator(output, context);
  const schemaModule = resolveDefaultSchemaModule(output);

  const operations = Object.fromEntries(
    await Promise.all(
      Object.entries(verbOptions).map(
        async ([key, verbOption]) =>
          [key, await generateOperation(verbOption, output, context)] as const,
      ),
    ),
  );

  const contexts = generateContextFiles(
    output.override.hono.validator ? operations : verbOptions,
    output,
    context,
    schemaModule,
  );
  const compositeRoutes = output.override.hono.compositeRoute
    ? generateCompositeRoutes(verbOptions, output, context)
    : [];
  const handlers = await generateHandlerFiles(
    operations,
    output,
    context,
    validator.path,
  );
  const zods = generateZodFiles(operations, output, context);

  return [
    ...handlers,
    ...contexts,
    ...zods,
    ...(output.override.hono.validator &&
    output.override.hono.validator !== 'hono'
      ? [validator]
      : []),
    ...compositeRoutes,
  ];
};

const honoClientBuilder: ClientGeneratorsBuilder = {
  client: generateHono,
  dependencies: getHonoDependencies,
  header: getHonoHeader,
  footer: getHonoFooter,
  extraFiles: generateExtraFiles,
};

export const builder = () => () => honoClientBuilder;

export default builder;
