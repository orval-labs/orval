import path from 'node:path';

import {
  type Config,
  generateImports,
  generateModelsInline,
  generateSingleMode,
  type GeneratorSchema,
  type GeneratorVerbOptions,
  GetterPropType,
  isFunction,
  isString,
  isUrl,
  type NormalizedOptions,
  type Options,
  OutputMode,
  pascal,
  type Verbs,
  withMutatorSourceCache,
  type WriteSpecBuilder,
} from '@orval/core';

import { importSpecs } from '../import-specs';
import {
  findConfigFile,
  getConfigProjects,
  loadConfigFile,
} from '../utils/config';
import { getHeader } from '../utils/header';
import { normalizeOptions } from '../utils/options';

export interface ProjectForSpec {
  /** The directory of the config file, which relative paths resolve from. */
  workspace: string;
  projectName: string;
  options: NormalizedOptions;
  /** The config file level `failOnWarnings` setting, when set. */
  failOnWarnings?: boolean;
  /**
   * The fallback inputs listed before the spec, which were skipped as they did
   * not exist. The selection holds only while none of them exists.
   */
  skippedInputs: string[];
}

/**
 * The spec files and URLs a project reads, before normalizing: an array input
 * lists fallbacks, and an inline document is left out.
 */
export function getInputTargets(options: Options): string[] {
  const target =
    isString(options.input) || Array.isArray(options.input)
      ? options.input
      : options.input?.target;
  return (Array.isArray(target) ? target : [target]).filter(isString);
}

/**
 * Load the Orval config and select the project whose input is `specPath`.
 */
export async function loadProjectForSpec(
  specPath: string,
  { config, project }: { config?: string; project?: string } = {},
): Promise<ProjectForSpec> {
  const configFilePath = findConfigFile(config);
  const configFile = await loadConfigFile(configFilePath);
  return selectProjectForSpec(configFile, configFilePath, specPath, project);
}

/**
 * Select the project of a loaded Orval config whose input is `specPath`. It
 * throws when no project reads it, or several do and `project` is not given.
 */
export async function selectProjectForSpec(
  configFile: Config,
  configFilePath: string,
  specPath: string,
  project?: string,
): Promise<ProjectForSpec> {
  const workspace = path.dirname(configFilePath);
  const specFile = path.resolve(specPath);

  const projects = getConfigProjects(configFile).filter(
    ([name]) => project === undefined || name === project,
  );
  if (project !== undefined && projects.length === 0) {
    throw new Error(`Project not found in ${configFilePath}: ${project}`);
  }

  const matches: ProjectForSpec[] = [];
  for (const [projectName, optionsExport] of projects) {
    const options = await (isFunction(optionsExport)
      ? optionsExport()
      : optionsExport);
    const targets = getInputTargets(options).map((entry) =>
      isUrl(entry) ? entry : path.resolve(workspace, entry),
    );
    const index = targets.indexOf(specFile);
    if (index === -1) {
      continue;
    }

    // An array input is a list of fallbacks, and normalizing picks the first
    // one that exists, so only that one counts as the input.
    const normalizedOptions = await normalizeOptions(options, workspace);
    if (normalizedOptions.input.target === specFile) {
      matches.push({
        workspace,
        projectName,
        options: normalizedOptions,
        failOnWarnings: configFile.failOnWarnings,
        skippedInputs: targets.slice(0, index),
      });
    }
  }

  if (matches.length === 0) {
    throw new Error(
      project === undefined
        ? `No project in ${configFilePath} has ${specPath} as its input`
        : `Project ${project} in ${configFilePath} does not have ${specPath} as its input`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `Several projects in ${configFilePath} have ${specPath} as their input: ${matches.map(({ projectName }) => projectName).join(', ')}. Choose one of them by its project name`,
    );
  }

  return matches[0];
}

/** What a declaration is generated from in the spec. */
export type DeclarationSource =
  | {
      type: 'schema';
      /** The key under `components.schemas`. */
      componentName: string;
    }
  | {
      type: 'property';
      /** The key under `components.schemas` of the schema that declares it. */
      componentName: string;
      /** The name in the type, which a naming convention can change. */
      propertyName: string;
    }
  | {
      type: 'operation';
      /** The key under `paths`. */
      pathRoute: string;
      verb: Verbs;
      /**
       * Whether the declaration is the function that calls the operation,
       * rather than a name derived from it, such as its parameters type.
       */
      isOperation: boolean;
    };

/** A declaration of the text that stands for a part of the spec. */
export interface ModuleDeclaration {
  source: DeclarationSource;
  /** Where the declared name starts in the text. */
  start: number;
  /** The length of the declared name. */
  length: number;
}

export interface ContentMapperModule {
  text: string;
  declarations: ModuleDeclaration[];
}

const DECLARATION_PATTERN =
  /^export (interface|type|const|(?:async )?function) ([A-Za-z_$][\w$]*)/gm;

interface FoundDeclaration {
  /** The name with its space, as a type and a value can share a name. */
  key: string;
  name: string;
  start: number;
}

const getDeclarationKey = (space: 'type' | 'value', name: string) =>
  `${space} ${name}`;

function findDeclarations(text: string): FoundDeclaration[] {
  return Array.from(text.matchAll(DECLARATION_PATTERN), (match) => {
    const [matched, keyword, name] = match;
    const space =
      keyword === 'interface' || keyword === 'type' ? 'type' : 'value';
    return {
      key: getDeclarationKey(space, name),
      name,
      start: match.index + matched.length - name.length,
    };
  });
}

// Comments and strings are matched whole, so what they hold is not read. A
// property name is matched with its `:`, from the start of a line.
const TYPE_TOKEN_PATTERN =
  /\/\*[\s\S]*?\*\/|^([ \t]*(?:readonly[ \t]+)?)([A-Za-z_$][\w$]*|'(?:[^'\\\n]|\\.)*')\??:|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|[{};]/gm;

/**
 * The properties that the type declared at `from` lists itself, not those of
 * the objects nested in it. One that is listed twice, such as by two members of
 * an intersection, is left out, as either could be the one in the spec.
 */
function findProperties(
  text: string,
  from: number,
  to: number,
): { name: string; start: number; length: number }[] {
  const declaration = text.slice(from, to);
  const found = new Map<
    string,
    { name: string; start: number; length: number } | undefined
  >();
  let depth = 0;
  for (const match of declaration.matchAll(TYPE_TOKEN_PATTERN)) {
    const [token, leading, key] = match as unknown as [
      string,
      string | undefined,
      string | undefined,
    ];
    if (token === '{') {
      depth += 1;
    } else if (token === '}') {
      depth -= 1;
    } else if (token === ';' && depth === 0) {
      break;
    } else if (key !== undefined && depth === 1) {
      const name = key.startsWith("'")
        ? key.slice(1, -1).replaceAll(/\\(.)/g, '$1')
        : key;
      found.set(
        name,
        found.has(name)
          ? undefined
          : {
              name,
              start: from + match.index + (leading?.length ?? 0),
              length: key.length,
            },
      );
    }
  }
  return [...found.values()].filter((property) => property !== undefined);
}

/** The types generated from the parameters, body and responses. */
function getOperationSchemas({
  props,
  queryParams,
  headers,
  body,
  response,
}: GeneratorVerbOptions): GeneratorSchema[] {
  return [
    ...props.flatMap((prop) =>
      prop.type === GetterPropType.NAMED_PATH_PARAMS ? [prop.schema] : [],
    ),
    ...[queryParams, headers].flatMap((params) =>
      params ? [params.schema, ...params.deps] : [],
    ),
    ...body.schemas,
    ...response.schemas,
  ];
}

/**
 * What each declaration is generated from. A component schema comes before an
 * operation, and an operation before the later ones that share a type with it.
 */
function getDeclarationSources({
  schemas,
  operationVerbOptions = [],
  operations,
}: GeneratedText['builder']): Map<string, DeclarationSource> {
  const sources = new Map<string, DeclarationSource>();
  const add = (key: string, source: DeclarationSource) => {
    if (!sources.has(key)) sources.set(key, source);
  };

  for (const { name, componentName } of schemas) {
    if (componentName !== undefined) {
      add(getDeclarationKey('type', name), { type: 'schema', componentName });
    }
  }

  const implementations = new Map(
    Object.values(operations).map(
      ({ operationName, implementation, mockOutputs }) => [
        operationName,
        [
          implementation,
          ...mockOutputs.flatMap((mock) => [
            mock.implementation.function,
            mock.implementation.handler,
          ]),
        ].join('\n'),
      ],
    ),
  );
  for (const verbOption of operationVerbOptions) {
    const { operationName, pathRoute, verb } = verbOption;
    const derived = {
      type: 'operation',
      pathRoute,
      verb,
      isOperation: false,
    } as const;
    for (const { name } of getOperationSchemas(verbOption)) {
      add(getDeclarationKey('type', name), derived);
    }
    // What the client and the mocks declare for the operation, whatever they
    // name it.
    const functionKeys = new Set(
      // A mutator that is a hook makes the function one that returns it.
      [operationName, `use${pascal(operationName)}Hook`].map((name) =>
        getDeclarationKey('value', name),
      ),
    );
    for (const { key } of findDeclarations(
      implementations.get(operationName) ?? '',
    )) {
      add(key, { ...derived, isOperation: functionKeys.has(key) });
    }
  }
  return sources;
}

/**
 * Generate what the content mapper returns for a single Orval project, without
 * writing any file. It differs from the files a normal run writes: it holds
 * only types, and enums are unions.
 *
 * The content holds the models of `components` and the types derived from the
 * operations (parameters, request bodies and responses), after the imports of
 * the types they take from other packages. Client functions, mocks, factory
 * methods and validation schemas are not generated, so the options that place
 * or post-process files (`output.target`, `mode`, `schemas`, `workspace`,
 * `mock`, `clean`, formatter, hooks, docs) have no effect.
 *
 * With `contentMapper.client`, the content is the client with the models, as
 * the `single` mode would write it next to the spec, without the formatter.
 * `contentMapper.mock` adds the mocks to it.
 *
 * `specContent` is read in place of the spec file, such as an unsaved edit.
 */
export async function generateContentMapperOutput(
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
  { specContent }: { specContent?: string } = {},
): Promise<string> {
  const { text } = await generateContentMapperModule(
    workspace,
    options,
    projectName,
    { specContent },
  );
  return text;
}

/**
 * The output of `generateContentMapperOutput`, with where the types and
 * functions generated from `components.schemas` and the operations are declared
 * in it.
 */
export async function generateContentMapperModule(
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
  { specContent }: { specContent?: string } = {},
): Promise<ContentMapperModule> {
  const { contentMapper } = options.output;
  return withMutatorSourceCache(async () => {
    const { text, builder } = contentMapper?.client
      ? await generateClientText(
          workspace,
          options,
          projectName,
          specContent,
          contentMapper.specPath,
        )
      : await generateTypesText(workspace, options, projectName, specContent);

    // One scan of the text, rather than a search per name. The declarations
    // come in the order of the text.
    const sources = getDeclarationSources(builder);
    const declarations: ModuleDeclaration[] = [];
    const found = findDeclarations(text);
    for (const [index, { key, name, start }] of found.entries()) {
      const source = sources.get(key);
      if (!source) continue;
      declarations.push({ source, start, length: name.length });
      // Only the first declaration of a name is mapped.
      sources.delete(key);

      if (source.type !== 'schema') continue;
      const end = found.at(index + 1)?.start ?? text.length;
      for (const property of findProperties(text, start + name.length, end)) {
        declarations.push({
          source: {
            type: 'property',
            componentName: source.componentName,
            propertyName: property.name,
          },
          start: property.start,
          length: property.length,
        });
      }
    }

    return { text, declarations };
  });
}

interface GeneratedText {
  text: string;
  builder: Pick<
    WriteSpecBuilder,
    'schemas' | 'operationVerbOptions' | 'operations'
  >;
}

/** The models and the types derived from the operations, without a client. */
async function generateTypesText(
  workspace: string,
  options: NormalizedOptions,
  projectName: string | undefined,
  specContent: string | undefined,
): Promise<GeneratedText> {
  // Without `output.target` the API builder takes its schemas-only path: it
  // collects the types derived from the operations but generates no client.
  // The field is typed as a string, and the builder tests it for truthiness.
  const typesOnlyOptions: NormalizedOptions = {
    ...options,
    output: {
      ...options.output,
      target: '',
      schemas: undefined,
      operationSchemas: undefined,
      workspace: undefined,
      mock: { ...options.output.mock, generators: [] },
      factoryMethods: undefined,
      // `const` and `enum` emit runtime values, which a content without a
      // runtime module cannot provide.
      override: { ...options.output.override, enumGenerationType: 'union' },
    },
  };

  const builder = await importSpecs(workspace, typesOnlyOptions, projectName, {
    specContent,
  });

  // The models are written together, so only the imports of other packages,
  // such as an `override.formatType` type, are kept.
  const packageImports = builder.schemas
    .flatMap((schema) => schema.imports)
    .filter((imp) => imp.importPath !== undefined);

  return {
    text:
      getHeader(typesOnlyOptions.output.override.header, builder.info) +
      generateImports({ imports: packageImports }) +
      (packageImports.length > 0 ? '\n\n' : '') +
      generateModelsInline(builder.schemas),
    builder,
  };
}

/**
 * The client with the models, as the `single` mode would write it. It is
 * generated as if written next to the spec, so its relative imports, such as
 * a mutator, resolve from the spec's directory. The models are inline, as
 * this module is the spec itself.
 */
async function generateClientText(
  workspace: string,
  options: NormalizedOptions,
  projectName: string | undefined,
  specContent: string | undefined,
  specPath: string,
): Promise<GeneratedText> {
  const target = `${specPath}.ts`;
  // The client is one module, so the settings that split it into files are
  // ignored. Mocks are written as files, beside `output.target`, unless
  // `contentMapper.mock` adds them to the module.
  const output: NormalizedOptions['output'] = {
    ...options.output,
    target,
    mode: OutputMode.SINGLE,
    mock: options.output.contentMapper?.mock
      ? { ...options.output.mock, inline: true }
      : { ...options.output.mock, generators: [] },
    contentMapper: undefined,
    override: {
      ...options.output.override,
      fetch: {
        ...options.output.override.fetch,
        runtimeImplementationStyle: 'inline',
      },
    },
  };

  const builder = await importSpecs(
    workspace,
    { ...options, output },
    projectName,
    { specContent },
  );
  const files = await generateSingleMode({
    builder,
    output,
    workspace,
    projectName,
    header: getHeader(output.override.header, builder.info),
    needSchema: true,
    schemaTagMap: builder.schemaTagMap,
    schemaOutputPlan: builder.schemaOutputPlan,
  });
  const file = files.find((generated) => generated.path === target);
  if (!file) {
    throw new Error(`The client of ${specPath} was not generated`);
  }

  return { text: file.content, builder };
}
