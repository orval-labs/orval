import path from 'node:path';

import {
  type Config,
  generateImports,
  generateModelsInline,
  generateSingleMode,
  type GeneratorSchema,
  isFunction,
  isString,
  isUrl,
  type NormalizedOptions,
  type Options,
  OutputMode,
  withMutatorSourceCache,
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

/** A type declaration generated from a key under `components.schemas`. */
export interface ComponentDeclaration {
  /** The key under `components.schemas`. */
  componentName: string;
  /** Where the declared name starts in the text. */
  start: number;
  /** The length of the declared name. */
  length: number;
}

export interface ContentMapperModule {
  text: string;
  declarations: ComponentDeclaration[];
}

const DECLARATION_PATTERN = /^export (?:interface|type) ([A-Za-z_$][\w$]*)/gm;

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
 * The output of `generateContentMapperOutput`, with where the types generated
 * from `components.schemas` are declared in it.
 */
export async function generateContentMapperModule(
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
  { specContent }: { specContent?: string } = {},
): Promise<ContentMapperModule> {
  const { contentMapper } = options.output;
  return withMutatorSourceCache(async () => {
    const { text, schemas } = contentMapper?.client
      ? await generateClientText(
          workspace,
          options,
          projectName,
          specContent,
          contentMapper.specPath,
        )
      : await generateTypesText(workspace, options, projectName, specContent);

    // One scan of the text, rather than a search per schema.
    const starts = new Map<string, number>();
    for (const match of text.matchAll(DECLARATION_PATTERN)) {
      const name = match[1];
      if (!starts.has(name)) {
        starts.set(name, match.index + match[0].length - name.length);
      }
    }

    const declarations: ComponentDeclaration[] = [];
    for (const { name, componentName } of schemas) {
      const start = starts.get(name);
      if (componentName !== undefined && start !== undefined) {
        declarations.push({ componentName, start, length: name.length });
      }
    }
    declarations.sort((a, b) => a.start - b.start);

    return { text, declarations };
  });
}

interface GeneratedText {
  text: string;
  schemas: GeneratorSchema[];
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
    schemas: builder.schemas,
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
  // ignored. Mocks are written as files, beside `output.target`.
  const output: NormalizedOptions['output'] = {
    ...options.output,
    target,
    mode: OutputMode.SINGLE,
    mock: { ...options.output.mock, generators: [] },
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

  return { text: file.content, schemas: builder.schemas };
}
