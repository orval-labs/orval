import fs from 'node:fs';
import path from 'node:path';

import type { Program as AcornProgram } from 'acorn';
import type { BuildOptions } from 'esbuild';
import {
  type ArrowFunctionExpression,
  type Expression,
  type Function as FunctionNode,
  type ParamPattern,
  parseSync,
  type Program,
  type TSType,
  Visitor,
} from 'oxc-parser';

import type { GeneratorMutatorParsingInfo } from '../types';
import { type MutatorSource, readMutatorSource } from './mutator-source';

const TYPESCRIPT_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts']);

const DIRECT_PARSE_EXTENSIONS = new Set([
  ...TYPESCRIPT_EXTENSIONS,
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

/**
 * `generateMutator` runs once per operation, and every operation usually shares
 * the same mutator, so without this each one re-inspected the same file (#4222).
 * Holding promises lets concurrent callers share one in-flight inspection.
 */
const mutatorInfoCache = new Map<
  string,
  Promise<GeneratorMutatorParsingInfo | undefined>
>();

export async function getMutatorInfo(
  filePath: string,
  options?: {
    root?: string;
    namedExport?: string;
    alias?: Record<string, string>;
    external?: string[];
  },
  source?: MutatorSource,
): Promise<GeneratorMutatorParsingInfo | undefined> {
  const {
    root = process.cwd(),
    namedExport = 'default',
    alias,
    external,
  } = options ?? {};

  // The default `external: ['*']` keeps every import, relative ones included,
  // out of the bundle, so the entry file is its only input. A custom `external`
  // can inline other files the key below does not track, so it is not cached.
  if (external !== undefined) {
    return bundleAndParseFile(root, filePath, namedExport, alias, external);
  }

  // Keyed on the entry file's contents, so watch mode picks up any edit, even
  // one that leaves its mtime and size unchanged.
  const resolvedPath = path.resolve(root, filePath);
  const mutatorSource = source ?? (await tryReadMutatorSource(resolvedPath));
  const verifiedOnDisk = source === undefined && mutatorSource !== undefined;
  const key = JSON.stringify([
    root,
    resolvedPath,
    namedExport,
    alias ?? null,
    mutatorSource?.hash ?? null,
  ]);

  let info = mutatorInfoCache.get(key);
  if (!info) {
    info = inspectDefaultMutator(
      root,
      filePath,
      resolvedPath,
      namedExport,
      alias,
      mutatorSource,
      verifiedOnDisk,
    );
    mutatorInfoCache.set(key, info);
    // Evict a failed inspection so the next call retries instead of replaying it.
    info.catch(() => mutatorInfoCache.delete(key));
  }

  return info;
}

/** `undefined` for a missing file or bare specifier, letting esbuild resolve or report it. */
async function tryReadMutatorSource(
  filePath: string,
): Promise<MutatorSource | undefined> {
  try {
    return await readMutatorSource(filePath);
  } catch {
    return undefined;
  }
}

async function inspectDefaultMutator(
  root: string,
  filePath: string,
  resolvedPath: string,
  namedExport: string,
  alias: Record<string, string> | undefined,
  source: MutatorSource | undefined,
  verifiedOnDisk: boolean,
): Promise<GeneratorMutatorParsingInfo | undefined> {
  if (
    alias === undefined &&
    source !== undefined &&
    path.isAbsolute(root) &&
    DIRECT_PARSE_EXTENSIONS.has(path.extname(resolvedPath).toLowerCase()) &&
    (verifiedOnDisk || fs.existsSync(resolvedPath))
  ) {
    const direct = tryParseDirectSource(
      resolvedPath,
      source.content,
      namedExport,
    );
    if (direct.handled) {
      return direct.info;
    }
  }

  return bundleAndParseFile(root, filePath, namedExport, alias);
}

/**
 * Bundles the mutator purely so its exported function can be parsed for arity —
 * `write: false`, and the only thing read back out is `numberOfParams` /
 * `returnNumberOfParams`. None of this output reaches the generated client.
 *
 * That is why no `target` is set: esbuild defaults to `esnext`, and downleveling
 * a throwaway bundle to the project's TypeScript target has no upside and three
 * failure modes. It emitted `"import.meta" is not available in the configured
 * target environment` for the `es6` fallback that applied whenever
 * `compilerOptions.target` was absent — which covers a TypeScript 6+ project
 * (where an omitted `target` means *latest*, not ES2015) and a solution-style
 * `tsconfig.json` that only carries `references`. It failed outright on a low
 * target, since esbuild cannot transform `const`, `async` or default arguments
 * to `es5`. And rewriting default or rest parameters into the function body
 * changes the very arity this parse exists to measure.
 *
 * @see https://github.com/orval-labs/orval/issues/4093
 * @see https://github.com/orval-labs/orval/issues/1185
 */
async function bundleAndParseFile(
  root: string,
  fileName: string,
  namedExport: string,
  alias?: Record<string, string>,
  external?: string[],
): Promise<GeneratorMutatorParsingInfo | undefined> {
  const [{ build }, { Parser }] = await Promise.all([
    import('esbuild'),
    import('acorn'),
  ]);
  const result = await build({
    absWorkingDir: root,
    entryPoints: [fileName],
    write: false,
    platform: 'node',
    bundle: true,
    format: 'esm',
    metafile: false,
    minify: false,
    minifyIdentifiers: false,
    minifySyntax: false,
    minifyWhitespace: false,
    treeShaking: false,
    keepNames: false,
    alias,
    external: external ?? ['*'],
  } satisfies BuildOptions);
  const { text } = result.outputFiles[0];

  return parseBundledFile(Parser, text, namedExport);
}

type DirectParseResult =
  | { handled: true; info: GeneratorMutatorParsingInfo | undefined }
  | { handled: false };

function hasDecorators(program: Program): boolean {
  let found = false;
  new Visitor({
    Decorator() {
      found = true;
    },
  }).visit(program);
  return found;
}

function tryParseDirectSource(
  filePath: string,
  content: string,
  name: string,
): DirectParseResult {
  let parsed;
  try {
    parsed = parseSync(filePath, content, {
      sourceType: 'unambiguous',
      preserveParens: false,
      showSemanticErrors: true,
    });
  } catch {
    return { handled: false };
  }

  const { program, module, errors } = parsed;
  if (
    errors.length > 0 ||
    module.staticExports.length === 0 ||
    (content.includes('@') && hasDecorators(program))
  ) {
    return { handled: false };
  }

  for (const statement of program.body) {
    if (
      statement.type === 'ExportAllDeclaration' ||
      statement.type === 'TSExportAssignment' ||
      statement.type === 'TSImportEqualsDeclaration' ||
      (statement.type === 'ImportDeclaration' && statement.phase !== null)
    ) {
      return { handled: false };
    }

    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration?.type === 'TSImportEqualsDeclaration') {
        return { handled: false };
      }
      if (
        statement.specifiers.some(
          (specifier) =>
            specifier.exported.type === 'Literal' ||
            specifier.local.type === 'Literal',
        )
      ) {
        return { handled: false };
      }
    }
  }

  const info = extractExportInfo(program, name);
  // The types of a JavaScript file come from elsewhere, such as a `.d.ts` file.
  const isTypeScript = TYPESCRIPT_EXTENSIONS.has(
    path.extname(filePath).toLowerCase(),
  );
  return {
    handled: true,
    info: isTypeScript ? info : withUnknownSignature(info),
  };
}

function extractExportInfo(
  ast: Program,
  name: string,
): GeneratorMutatorParsingInfo | undefined {
  for (const statement of ast.body) {
    if (name === 'default' && statement.type === 'ExportDefaultDeclaration') {
      const { declaration } = statement;
      if (declaration.type === 'FunctionDeclaration') {
        return inspectFunctionDeclaration(ast, declaration);
      }
      if (
        declaration.type === 'TSDeclareFunction' ||
        declaration.type === 'ClassDeclaration' ||
        declaration.type === 'TSInterfaceDeclaration'
      ) {
        continue;
      }
      return inspectExpression(ast, declaration);
    }

    if (
      statement.type !== 'ExportNamedDeclaration' ||
      statement.exportKind === 'type'
    ) {
      continue;
    }

    if (statement.declaration) {
      if (
        statement.declaration.type === 'FunctionDeclaration' &&
        statement.declaration.id?.name === name
      ) {
        return parseFunction(ast, name);
      }
      if (
        statement.declaration.type === 'VariableDeclaration' &&
        !statement.declaration.declare &&
        statement.declaration.declarations.some(
          (d) => d.id.type === 'Identifier' && d.id.name === name,
        )
      ) {
        return parseFunction(ast, name);
      }
      continue;
    }

    const specifier = statement.specifiers.find(
      (s) =>
        s.exportKind !== 'type' &&
        s.exported.type === 'Identifier' &&
        s.exported.name === name &&
        s.local.type === 'Identifier',
    );
    if (!specifier || specifier.local.type !== 'Identifier') {
      continue;
    }

    if (statement.source) {
      return standardMutatorInfo();
    }

    const localName = specifier.local.name;
    const mutatorInfo = parseFunction(ast, localName);
    if (mutatorInfo) {
      return mutatorInfo;
    }
    if (isImportedBinding(ast, localName)) {
      return standardMutatorInfo();
    }
  }
}

function isImportedBinding(ast: Program, name: string): boolean {
  return ast.body.some((node) => {
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type') {
      return false;
    }

    return node.specifiers.some((specifier) => {
      if (
        specifier.type === 'ImportSpecifier' &&
        specifier.importKind === 'type'
      ) {
        return false;
      }

      return specifier.local.name === name;
    });
  });
}

// Default for mutator exports where arity cannot be inspected:
// factory-pattern CallExpression initializers (e.g. `axios.create({...})`)
// and external re-exports. In both cases, the AST cannot reveal the returned
// callable's arity, so we assume the orval standard contract:
// a single-arg mutator invoked as `customInstance({ url, method, data, ... })`.
// `generateMutator` swaps in the fetch contract for fetch clients.
// See https://github.com/orval-labs/orval/issues/3402 and
// https://github.com/orval-labs/orval/issues/2342.
function standardMutatorInfo(): GeneratorMutatorParsingInfo {
  return { numberOfParams: 1, isArityUnknown: true };
}

function unwrapExpression(expression: Expression): Expression {
  let current = expression;
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSTypeAssertion' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSInstantiationExpression' ||
    current.type === 'ParenthesizedExpression'
  ) {
    current = current.expression;
  }
  return current;
}

function withoutThis(params: ParamPattern[]): ParamPattern[] {
  const first = params.at(0);
  return first?.type === 'Identifier' && first.name === 'this'
    ? params.slice(1)
    : params;
}

function countParams(params: ParamPattern[]): number {
  return withoutThis(params).length;
}

/** Keeps only the arity, for a function that callers see with another type. */
function withUnknownSignature(
  info: GeneratorMutatorParsingInfo | undefined,
): GeneratorMutatorParsingInfo | undefined {
  if (!info) return undefined;
  const {
    rejectsSecondArg: _rejectsSecondArg,
    hasOptionalSecondArg: _hasOptionalSecondArg,
    requiresThirdArg: _requiresThirdArg,
    thirdArgHeadersType: _thirdArgHeadersType,
    ...rest
  } = info;
  return rest;
}

const getUnionMembers = (type: TSType): TSType[] =>
  type.type === 'TSUnionType' ? type.types.flatMap(getUnionMembers) : [type];

const acceptsUndefined = (type: TSType): boolean =>
  getUnionMembers(type).some(
    ({ type: kind }) =>
      kind === 'TSUndefinedKeyword' ||
      kind === 'TSVoidKeyword' ||
      kind === 'TSAnyKeyword' ||
      kind === 'TSUnknownKeyword',
  );

/** The name of a type reference, next to `undefined` and `null` at most. */
function getTypeName(type: TSType | undefined): string | undefined {
  const [only, ...others] = type
    ? getUnionMembers(type).filter(
        ({ type: kind }) =>
          kind !== 'TSUndefinedKeyword' && kind !== 'TSNullKeyword',
      )
    : [];
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  return only?.type === 'TSTypeReference' &&
    others.length === 0 &&
    only.typeName.type === 'Identifier'
    ? only.typeName.name
    : undefined;
}

/** The type of a member of a type literal, or of a type that the file declares. */
function getMemberType(
  ast: Program,
  type: TSType,
  member: string,
): TSType | undefined {
  const typeName = getTypeName(type);
  const declarations = typeName
    ? ast.body.flatMap((statement) => {
        const declaration =
          statement.type === 'ExportNamedDeclaration'
            ? statement.declaration
            : statement;
        if (
          declaration?.type === 'TSInterfaceDeclaration' &&
          declaration.id.name === typeName
        ) {
          return declaration.body.body;
        }
        return declaration?.type === 'TSTypeAliasDeclaration' &&
          declaration.id.name === typeName &&
          declaration.typeAnnotation.type === 'TSTypeLiteral'
          ? declaration.typeAnnotation.members
          : [];
      })
    : getUnionMembers(type).flatMap((part) =>
        part.type === 'TSTypeLiteral' ? part.members : [],
      );
  for (const declaration of declarations) {
    if (
      declaration.type === 'TSPropertySignature' &&
      declaration.key.type === 'Identifier' &&
      declaration.key.name === member
    ) {
      return declaration.typeAnnotation?.typeAnnotation;
    }
  }
}

/** What the second and the third parameter declare, see the result type. */
function inspectOptionalArgs(
  ast: Program,
  params: ParamPattern[],
): Omit<GeneratorMutatorParsingInfo, 'numberOfParams'> {
  const [, second, third] = withoutThis(params) as (ParamPattern | undefined)[];
  const isOptional = (param: ParamPattern) =>
    param.type === 'AssignmentPattern' ||
    param.type === 'RestElement' ||
    ('optional' in param && !!param.optional);

  const thirdPattern = third?.type === 'AssignmentPattern' ? third.left : third;
  const thirdType =
    thirdPattern &&
    thirdPattern.type !== 'RestElement' &&
    'typeAnnotation' in thirdPattern
      ? thirdPattern.typeAnnotation?.typeAnnotation
      : undefined;
  const headersType =
    thirdType && getTypeName(getMemberType(ast, thirdType, 'headers'));
  return {
    ...(second && isOptional(second) ? { hasOptionalSecondArg: true } : {}),
    ...(third && !isOptional(third) && thirdType && !acceptsUndefined(thirdType)
      ? { requiresThirdArg: true }
      : {}),
    ...(headersType ? { thirdArgHeadersType: headersType } : {}),
  };
}

function inspectFunctionDeclaration(
  ast: Program,
  fn: FunctionNode,
): GeneratorMutatorParsingInfo | undefined {
  const info = inspectFunctionLike(ast, fn);
  // The overloads of a default export can have another name than `fn`, or none.
  const isDefault = ast.body.some(
    (statement) =>
      statement.type === 'ExportDefaultDeclaration' &&
      statement.declaration === fn,
  );
  const isOverloaded = ast.body.some((statement) => {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;
    return (
      declaration?.type === 'TSDeclareFunction' &&
      (declaration.id?.name === fn.id?.name ||
        (isDefault && statement.type === 'ExportDefaultDeclaration'))
    );
  });
  // Callers see the overloads, not the parameters of the implementation.
  return isOverloaded ? withUnknownSignature(info) : info;
}

function inspectFunctionLike(
  ast: Program,
  fn: FunctionNode | ArrowFunctionExpression,
): GeneratorMutatorParsingInfo {
  const info = { ...inspectArity(fn), ...inspectOptionalArgs(ast, fn.params) };
  return info.numberOfParams === 1 && fn.params.at(-1)?.type !== 'RestElement'
    ? { ...info, rejectsSecondArg: true }
    : info;
}

function inspectArity(
  fn: FunctionNode | ArrowFunctionExpression,
): GeneratorMutatorParsingInfo {
  const numberOfParams = countParams(fn.params);

  if (
    fn.type === 'ArrowFunctionExpression' &&
    fn.body.type !== 'BlockStatement'
  ) {
    const body = unwrapExpression(fn.body);
    if (body.type === 'ArrowFunctionExpression') {
      return {
        numberOfParams,
        returnNumberOfParams: countParams(body.params),
      };
    }
    return { numberOfParams };
  }

  const statements = fn.body?.type === 'BlockStatement' ? fn.body.body : [];
  const returnStatement = statements.find(
    (statement) => statement.type === 'ReturnStatement',
  );
  if (!returnStatement?.argument) {
    return { numberOfParams };
  }

  const returned = unwrapExpression(returnStatement.argument);
  if (
    returned.type === 'ArrowFunctionExpression' ||
    returned.type === 'FunctionExpression'
  ) {
    return {
      numberOfParams,
      returnNumberOfParams: countParams(returned.params),
    };
  }

  if (returned.type === 'CallExpression') {
    const firstArg = returned.arguments.at(0);
    if (firstArg && firstArg.type !== 'SpreadElement') {
      const unwrappedArg = unwrapExpression(firstArg);
      if (unwrappedArg.type === 'ArrowFunctionExpression') {
        return {
          numberOfParams,
          returnNumberOfParams: countParams(unwrappedArg.params),
        };
      }
    }
  }

  return { numberOfParams };
}

function inspectExpression(
  ast: Program,
  expression: Expression,
  visited = new Set<string>(),
): GeneratorMutatorParsingInfo | undefined {
  const unwrapped = unwrapExpression(expression);

  // An assertion can give the function a type that takes more arguments.
  if (unwrapped !== expression) {
    return withUnknownSignature(inspectExpression(ast, unwrapped, visited));
  }

  if (unwrapped.type === 'Identifier') {
    return parseFunction(ast, unwrapped.name, visited);
  }

  // Init is a factory CallExpression — see standardMutatorInfo() above.
  if (unwrapped.type === 'CallExpression') {
    return standardMutatorInfo();
  }

  if (
    unwrapped.type === 'ArrowFunctionExpression' ||
    unwrapped.type === 'FunctionExpression'
  ) {
    return inspectFunctionLike(ast, unwrapped);
  }

  return undefined;
}

function parseFunction(
  ast: Program,
  funcName: string,
  visited = new Set<string>(),
): GeneratorMutatorParsingInfo | undefined {
  if (visited.has(funcName)) {
    return undefined;
  }
  visited.add(funcName);

  for (const childNode of ast.body) {
    const decl =
      childNode.type === 'ExportNamedDeclaration' &&
      childNode.exportKind !== 'type'
        ? childNode.declaration
        : childNode.type === 'ExportDefaultDeclaration'
          ? childNode.declaration
          : childNode;

    if (!decl) {
      continue;
    }

    if (decl.type === 'FunctionDeclaration' && decl.id?.name === funcName) {
      return inspectFunctionDeclaration(ast, decl);
    }

    if (decl.type === 'VariableDeclaration' && !decl.declare) {
      const declarator = decl.declarations.find(
        (d) => d.id.type === 'Identifier' && d.id.name === funcName,
      );
      if (declarator) {
        const info = declarator.init
          ? inspectExpression(ast, declarator.init, visited)
          : undefined;
        return declarator.id.typeAnnotation ? withUnknownSignature(info) : info;
      }
    }
  }

  return undefined;
}

function parseBundledFile(
  Parser: typeof import('acorn').Parser,
  file: string,
  name: string,
): GeneratorMutatorParsingInfo | undefined {
  try {
    // `file` is esbuild's bundled output, not the user's source. esbuild may
    // emit any modern syntax (notably dynamic `import()`), so we parse with
    // the latest ecmaVersion. See https://github.com/orval-labs/orval/issues/1634.
    const ast = Parser.parse(file, {
      ecmaVersion: 'latest',
      sourceType: 'module',
    });

    const foundExport = ast.body
      .filter((x) => x.type === 'ExportNamedDeclaration')
      .map((declaration) => ({
        declaration,
        specifier: declaration.specifiers.find(
          (specifier) =>
            specifier.exported.type === 'Identifier' &&
            specifier.exported.name === name &&
            specifier.local.type === 'Identifier',
        ),
      }))
      .find((item) => item.specifier);

    const foundSpecifier = foundExport?.specifier;

    if (foundExport && foundSpecifier && 'name' in foundSpecifier.local) {
      const exportedFuncName = foundSpecifier.local.name;

      const mutatorInfo = parseBundledFunction(ast, exportedFuncName);
      if (mutatorInfo) {
        return mutatorInfo;
      }

      if (
        foundExport.declaration.source ||
        isBundledImportedBinding(ast, exportedFuncName)
      ) {
        return standardMutatorInfo();
      }
    }
  } catch {
    return;
  }
}

function isBundledImportedBinding(ast: AcornProgram, name: string): boolean {
  return ast.body.some((node) => {
    if (node.type !== 'ImportDeclaration') {
      return false;
    }

    return node.specifiers.some(
      (specifier) => 'name' in specifier.local && specifier.local.name === name,
    );
  });
}

function parseBundledFunction(
  ast: AcornProgram,
  funcName: string,
): GeneratorMutatorParsingInfo | undefined {
  const node = ast.body.find((childNode) => {
    if (childNode.type === 'VariableDeclaration') {
      return childNode.declarations.find(
        (d) => d.id.type === 'Identifier' && d.id.name === funcName,
      );
    }
    if (
      childNode.type === 'FunctionDeclaration' &&
      childNode.id.name === funcName
    ) {
      return childNode;
    }
  });

  if (!node) {
    return;
  }

  if (node.type === 'FunctionDeclaration') {
    const returnStatement = node.body.body.find(
      (b) => b.type === 'ReturnStatement',
    );

    if (returnStatement?.argument && 'params' in returnStatement.argument) {
      return {
        numberOfParams: node.params.length,
        returnNumberOfParams: returnStatement.argument.params.length,
      };
    } else if (returnStatement?.argument?.type === 'CallExpression') {
      const arrowFn = returnStatement.argument.arguments.at(0);
      if (arrowFn?.type === 'ArrowFunctionExpression') {
        return {
          numberOfParams: node.params.length,
          returnNumberOfParams: arrowFn.params.length,
        };
      }
    }
    return {
      numberOfParams: node.params.length,
    };
  }

  const declaration =
    'declarations' in node
      ? node.declarations.find(
          (d) => d.id.type === 'Identifier' && d.id.name === funcName,
        )
      : undefined;

  if (declaration?.init) {
    if ('name' in declaration.init) {
      return parseBundledFunction(ast, declaration.init.name);
    }

    if (declaration.init.type === 'CallExpression') {
      return standardMutatorInfo();
    }

    if (
      'body' in declaration.init &&
      'params' in declaration.init &&
      declaration.init.body.type === 'ArrowFunctionExpression'
    ) {
      return {
        numberOfParams: declaration.init.params.length,
        returnNumberOfParams: declaration.init.body.params.length,
      };
    }

    const returnStatement =
      'body' in declaration.init &&
      'body' in declaration.init.body &&
      Array.isArray(declaration.init.body.body)
        ? declaration.init.body.body.find((b) => b.type === 'ReturnStatement')
        : undefined;

    if ('params' in declaration.init) {
      if (returnStatement?.argument && 'params' in returnStatement.argument) {
        return {
          numberOfParams: declaration.init.params.length,
          returnNumberOfParams: returnStatement.argument.params.length,
        };
      } else if (
        returnStatement?.argument?.type === 'CallExpression' &&
        returnStatement.argument.arguments[0]?.type ===
          'ArrowFunctionExpression'
      ) {
        const arrowFn = returnStatement.argument.arguments[0];
        return {
          numberOfParams: declaration.init.params.length,
          returnNumberOfParams: arrowFn.params.length,
        };
      }

      return {
        numberOfParams: declaration.init.params.length,
      };
    }
  }
}
