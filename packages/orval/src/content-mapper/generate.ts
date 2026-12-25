import path from 'node:path';

import {
  camel,
  type Config,
  type FakerMockOptions,
  generateImports,
  generateInlineModelsWithImports,
  generateModelsInline,
  generateSingleMode,
  type GeneratorMockOutputFull,
  type GeneratorOperation,
  type GeneratorSchema,
  type GeneratorVerbOptions,
  GetterPropType,
  hasSchemaDefinition,
  isFunction,
  isString,
  isUrl,
  type NormalizedOptions,
  type Options,
  OutputClient,
  OutputMockType,
  OutputMode,
  pascal,
  type Verbs,
  withMutatorSourceCache,
  type WriteModeProps,
  type WriteSpecBuilder,
} from '@orval/core';

import { importSpecs } from '../import-specs';
import {
  createSchemasInlineGenerator,
  isSchemaValidatorClient,
} from '../inline-schemas';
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

// Some generators indent their declarations.
const DECLARATION_PATTERN =
  /^[ \t]*export (interface|type|const|(?:async )?function) ([A-Za-z_$][\w$]*)/gm;

interface FoundDeclaration {
  /** The name with its space, as a type and a value can share a name. */
  key: string;
  name: string;
  start: number;
}

/** The name of the factory that faker's `schemas: true` generates. */
const getSchemaMockName = (schemaName: string) =>
  `get${pascal(schemaName)}Mock`;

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
  builder: { schemas, operationVerbOptions = [], operations },
  hasSchemaMocks,
  hasSchemaConstants,
}: GeneratedText): Map<string, DeclarationSource> {
  const sources = new Map<string, DeclarationSource>();
  const add = (key: string, source: DeclarationSource) => {
    if (!sources.has(key)) sources.set(key, source);
  };

  for (const { name, componentName } of schemas) {
    if (componentName !== undefined) {
      const source = { type: 'schema', componentName } as const;
      add(getDeclarationKey('type', name), source);
      if (hasSchemaConstants) add(getDeclarationKey('value', name), source);
      if (hasSchemaMocks) {
        add(getDeclarationKey('value', getSchemaMockName(name)), source);
      }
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

// The object that the `axios` client returns, and a member of the one that the
// `solid-start` client exports.
const RETURNED_NAMES_PATTERN = /^(return \{)(.*)\}\};$/m;
const SOLID_START_MEMBER_PATTERN = /^( {2})([^\s:]+): (?:query|action)\(/gm;

/**
 * The functions of a client that keeps them in one object, in the order of the
 * text. Only the code that names them is read, not the whole text, as a
 * function body or a comment could hold the same words.
 */
function findClientMembers({
  text,
  builder: { operationVerbOptions = [], operations },
  client,
}: GeneratedText): ModuleDeclaration[] {
  if (client === OutputClient.AXIOS) {
    const sources = new Map<string, DeclarationSource>();
    for (const verbOption of operationVerbOptions) {
      const { operationName, urlHelperName, pathRoute, verb } = verbOption;
      const operation = { type: 'operation', pathRoute, verb } as const;
      const urlName = urlHelperName ?? camel(`get-${operationName}-url`);
      // An operation can have the name of a helper that is not generated.
      if (!sources.has(urlName)) {
        sources.set(urlName, { ...operation, isOperation: false });
      }
      sources.set(operationName, { ...operation, isOperation: true });
    }

    // The names are mapped where the object is returned, as a property is
    // declared there. The functions above it are local: mapping them too would
    // only show each twice when its operation is hovered in the spec.
    const last = Object.values(operations).at(-1)?.implementation ?? '';
    const end = text.indexOf(last) + last.length;
    const returned = RETURNED_NAMES_PATTERN.exec(text.slice(end));
    if (!returned) return [];
    const [, opening, names] = returned;
    let start = end + returned.index + opening.length;
    return names.split(',').flatMap((name) => {
      const source = sources.get(name);
      const member = { start, length: name.length };
      start += name.length + 1;
      return source ? [{ source, ...member }] : [];
    });
  }

  if (client === OutputClient.SOLID_START) {
    const sources = new Map<string, DeclarationSource>(
      operationVerbOptions.map(({ operationName, pathRoute, verb }) => [
        operationName,
        { type: 'operation', pathRoute, verb, isOperation: true },
      ]),
    );
    let end = 0;
    return Object.values(operations).flatMap(
      ({ operationName, implementation }) => {
        const from = text.indexOf(implementation, end);
        const source = sources.get(operationName);
        if (from === -1 || !source) return [];
        end = from + implementation.length;
        const member = [
          ...implementation.matchAll(SOLID_START_MEMBER_PATTERN),
        ].find(([, , name]) => name === operationName);
        if (!member) return [];
        const start = from + member.index + member[1].length;
        return [{ source, start, length: operationName.length }];
      },
    );
  }

  return [];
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
    const generated = contentMapper?.client
      ? await generateClientText(
          workspace,
          options,
          projectName,
          specContent,
          contentMapper.specPath,
        )
      : await generateTypesText(workspace, options, projectName, specContent);
    const { text } = generated;

    // One scan of the text, rather than a search per name. The declarations
    // come in the order of the text.
    const sources = getDeclarationSources(generated);
    const declarations: ModuleDeclaration[] = [];
    const found = findDeclarations(text);
    for (const [index, { key, name, start }] of found.entries()) {
      const source = sources.get(key);
      if (!source) continue;
      declarations.push({ source, start, length: name.length });
      // Only the first declaration of a name is mapped.
      sources.delete(key);

      // The mock of a schema has no property of its own to map.
      if (source.type !== 'schema' || !key.startsWith('type ')) continue;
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

    const members = findClientMembers(generated);
    // The models are declared before the functions, and the mocks after them.
    return {
      text,
      declarations:
        members.length > 0
          ? [...declarations, ...members].toSorted((a, b) => a.start - b.start)
          : declarations,
    };
  });
}

interface GeneratedText {
  text: string;
  builder: Pick<
    WriteSpecBuilder,
    'schemas' | 'operationVerbOptions' | 'operations'
  >;
  /** The client that the text holds, when there is one. */
  client?: OutputClient;
  /** Whether the text holds the mocks of faker's `schemas: true`. */
  hasSchemaMocks?: boolean;
  /** Whether the text holds a validation schema per component schema. */
  hasSchemaConstants?: boolean;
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

const EMPTY_OPERATION: GeneratorOperation = {
  imports: [],
  implementation: '',
  mockOutputs: [],
  tags: [],
  operationName: '',
};

/**
 * The mocks of faker's `schemas: true`, which a normal run writes to a file of
 * their own. Undefined when the option is off or there is no schema.
 */
async function generateSchemaMocks(
  builder: WriteSpecBuilder,
  output: NormalizedOptions['output'],
  workspace: string,
): Promise<GeneratorMockOutputFull | undefined> {
  const { generators } = output.mock;
  const faker = generators.find(
    (entry): entry is FakerMockOptions =>
      !isFunction(entry) &&
      entry.type === OutputMockType.FAKER &&
      entry.schemas === true,
  );
  const schemas = builder.schemas.filter(hasSchemaDefinition);
  if (!faker || schemas.length === 0) return undefined;

  const { generateFakerForSchemas } = await import('@orval/mock');
  const { implementation, ...rest } = generateFakerForSchemas(
    schemas,
    { spec: builder.spec, target: builder.target, workspace, output },
    faker,
  );
  // One module keeps only the MSW output when both are configured, as it
  // declares the response factories too.
  const hasMsw = generators.some(
    (entry) => isFunction(entry) || entry.type === OutputMockType.MSW,
  );
  return {
    ...rest,
    type: hasMsw ? OutputMockType.MSW : OutputMockType.FAKER,
    implementation: {
      function: `${implementation}\n\n`,
      handler: '',
      handlerName: '',
    },
  };
}

/**
 * The operations with `mock` added to the first of them, so it is written with
 * their mocks and shares the imports and the helper types.
 */
function addMockOutput(
  operations: WriteSpecBuilder['operations'],
  mock: GeneratorMockOutputFull,
): WriteSpecBuilder['operations'] {
  const [key, operation] = Object.entries(operations).at(0) ?? [
    '',
    EMPTY_OPERATION,
  ];
  return {
    ...operations,
    [key]: { ...operation, mockOutputs: [mock, ...operation.mockOutputs] },
  };
}

/**
 * The operations followed by the definition of the MCP server, which refers to
 * all of them. A normal run writes it to a file of its own.
 */
async function addMcpServer(
  { operations, spec, target, verbOptions }: WriteSpecBuilder,
  output: NormalizedOptions['output'],
  workspace: string,
): Promise<WriteSpecBuilder['operations']> {
  if (output.client !== OutputClient.MCP) return operations;

  const { generateMcpServerDefinition } = await import('@orval/mcp');
  return {
    ...operations,
    // Not a name that an operation can have.
    'mcp server': {
      ...EMPTY_OPERATION,
      ...generateMcpServerDefinition(verbOptions, output, {
        spec,
        target,
        workspace,
        output,
      }),
    },
  };
}

/**
 * Rejects a schema whose mock has the name of another function of the module,
 * such as the schema `ListPetsResponse` with the operation `listPets`.
 */
function assertUniqueSchemaMocks(
  text: string,
  { schemas, operations }: WriteSpecBuilder,
): void {
  const counts = new Map<string, number>();
  for (const { key } of findDeclarations(text)) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const { name } of schemas.filter(hasSchemaDefinition)) {
    const mockName = getSchemaMockName(name);
    const key = getDeclarationKey('value', mockName);
    if ((counts.get(key) ?? 0) < 2) continue;

    const operation = Object.values(operations).find(({ mockOutputs }) =>
      mockOutputs.some(({ implementation }) =>
        findDeclarations(
          `${implementation.function}\n${implementation.handler}`,
        ).some((declaration) => declaration.key === key),
      ),
    );
    throw new Error(
      `The mock of the schema \`${name}\` and ${operation ? `a mock of the operation \`${operation.operationName}\`` : 'another function of the module'} are both named \`${mockName}\`. With \`output.contentMapper.mock\` they are in one module, so rename one of them or turn off \`schemas\` of the faker generator.`,
    );
  }
}

/**
 * The models and the validation schemas of the components. A client of
 * validation schemas writes no models, but the types of the spec are imported
 * whatever the client is. A type that the client declares itself, such as one
 * inferred from its schema, replaces the model of the same name.
 */
function withModels(
  models: GeneratorSchema[],
  generateSchemas: WriteModeProps['generateSchemasInline'],
): NonNullable<WriteModeProps['generateSchemasInline']> {
  return (precedingContent = '', followingContent = '') => {
    const schemas = generateSchemas?.(precedingContent, followingContent) ?? '';
    const declared = new Set(
      findDeclarations(`${schemas}\n${followingContent}`).map(({ key }) => key),
    );
    return (
      generateInlineModelsWithImports(
        models.filter(
          ({ name }) => !declared.has(getDeclarationKey('type', name)),
        ),
        { precedingContent: `${precedingContent}\n${schemas}` },
      ) + schemas
    );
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
      mcp: { ...options.output.override.mcp, singleModule: true },
    },
  };

  const builder = await importSpecs(
    workspace,
    { ...options, output },
    projectName,
    { specContent },
  );
  const schemaMocks = await generateSchemaMocks(builder, output, workspace);
  const schemaConstants = await createSchemasInlineGenerator(
    builder,
    output,
    workspace,
  );
  const operations = await addMcpServer(builder, output, workspace);
  const files = await generateSingleMode({
    builder: {
      ...builder,
      operations: schemaMocks
        ? addMockOutput(operations, schemaMocks)
        : operations,
    },
    output,
    workspace,
    projectName,
    header: getHeader(output.override.header, builder.info),
    needSchema: true,
    schemaTagMap: builder.schemaTagMap,
    schemaOutputPlan: builder.schemaOutputPlan,
    generateSchemasInline: isSchemaValidatorClient(output.client)
      ? withModels(builder.schemas, schemaConstants)
      : undefined,
  });
  const file = files.find((generated) => generated.path === target);
  if (!file) {
    throw new Error(`The client of ${specPath} was not generated`);
  }

  if (schemaMocks) assertUniqueSchemaMocks(file.content, builder);

  return {
    text: file.content,
    builder,
    // A custom client function is rejected with the options.
    client: isString(output.client) ? output.client : undefined,
    hasSchemaMocks: !!schemaMocks,
    hasSchemaConstants: !!schemaConstants,
  };
}
