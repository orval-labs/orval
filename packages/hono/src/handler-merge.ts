import type { HonoHandlerStrategy } from '@orval/core';
import {
  type ArrowFunctionExpression,
  type CallExpression,
  type Expression,
  type Function as FunctionNode,
  type ImportDeclaration,
  type ModuleExportName,
  type Node,
  type ObjectExpression,
  type ObjectProperty,
  parseSync,
  type Program,
} from 'oxc-parser';

/**
 * AST-based reconciliation of an existing hono handler file.
 *
 * The `smart` handler strategy regenerates only the regions orval owns — its own
 * imports (names + module specifier) and the `zValidator(...)` arguments of each
 * handler — while leaving every user-authored construct untouched: custom imports,
 * middleware passed to `factory.createHandlers(...)`, the `async (c) => { ... }`
 * body, and any top-level helpers, constants, types, or comments.
 *
 * We edit the original source text in place using node offsets from
 * oxc-parser (UTF-16 offsets into the JS string, like the TypeScript compiler
 * API's), so formatting and comments of untouched regions are preserved. On any
 * parse failure we return the source unchanged — user code is never destroyed by
 * a parser hiccup.
 */

type ValidatorTarget =
  | 'header'
  | 'param'
  | 'query'
  | 'json'
  | 'form'
  | 'response';

export interface DesiredValidator {
  target: ValidatorTarget;
  /** PascalCase zod schema identifier, e.g. `VerifyAccountResponse`. */
  schema: string;
  /** Whether an optional JSON body should accept empty payloads as `undefined`. */
  optional?: boolean;
}

export interface FullCallRenderOptions {
  body?: string;
  paramName?: string;
  functionName?: string;
  rawHandler?: string;
  zValidatorName: string;
  callee: string;
}

export interface DesiredHandler {
  /** e.g. `verifyAccountHandlers`. */
  handlerName: string;
  /** Validators required by the spec, in canonical order. */
  validators: DesiredValidator[];
  /** Full handler block, used only when the handler is missing and appended. */
  stub: string;
  /** Optional stub builder that honours the file's local `zValidator` and factory bindings. */
  renderStub?: (zValidatorName: string, callee: string) => string;
  /** Per-handler strategy in a multi-handler file. Defaults to `'smart'`. */
  strategy?: HonoHandlerStrategy;
  /** Context type identifier emitted when rebuilding this handler under `'full'`. */
  contextTypeName?: string;
  /** Rebuilds the handler wrapper under `'full'` in a mixed file. */
  renderFullCall?: (options: FullCallRenderOptions) => string;
}

interface OrvalImport {
  names: string[];
  /** Module specifier as orval would emit it (relative, extensionless). */
  module: string;
}

export interface DesiredImports {
  /** `createFactory` from `hono/factory`. */
  factory: OrvalImport;
  /** `zValidator` from the validator module; omitted when no validators exist. */
  validator?: OrvalImport;
  /** `<Op>Context` identifiers from the context module. */
  context: OrvalImport;
  /** zod schema identifiers from the zod module; omitted when none are needed. */
  zod?: OrvalImport;
}

const VALIDATOR_TARGETS = new Set<string>([
  'header',
  'param',
  'query',
  'json',
  'form',
  'response',
]);

interface Edit {
  start: number;
  end: number;
  text: string;
}

interface Parsed {
  program: Program;
  /** Text with every comment blanked out, at the same offsets. */
  code: string;
}

const parse = (source: string): Parsed | undefined => {
  const { program, comments, errors } = parseSync('handler.ts', source, {
    lang: 'ts',
    sourceType: 'module',
  });
  if (errors.length > 0) return undefined;
  let code = source;
  for (const { start, end } of comments) {
    code =
      code.slice(0, start) +
      source.slice(start, end).replaceAll(/[^\n]/g, ' ') +
      code.slice(end);
  }
  return { program, code };
};

/** `a?.b()` is wrapped in a `ChainExpression`; look through it. */
const unwrapChain = (node: Expression): Expression =>
  node.type === 'ChainExpression' ? node.expression : node;

const asCall = (node: Node): CallExpression | undefined => {
  const expression = unwrapChain(node as Expression);
  return expression.type === 'CallExpression' ? expression : undefined;
};

/** The text of a string literal or a substitution-free template literal. */
const stringValue = (node: Node | undefined): string | undefined => {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
};

/** The handler is the LAST function argument; earlier ones may be middleware. */
const findHandlerFunction = (
  args: readonly Node[],
): ArrowFunctionExpression | FunctionNode | undefined =>
  args.findLast(
    (arg): arg is ArrowFunctionExpression | FunctionNode =>
      arg.type === 'ArrowFunctionExpression' ||
      arg.type === 'FunctionExpression',
  );

type TerminalHandler =
  | {
      kind: 'plain-fn';
      paramName: string;
      functionName?: string;
      bodyRange: [number, number];
      isExpressionBody: boolean;
      preserveRange: [number, number];
    }
  | {
      kind: 'raw';
      isInlineFunction: boolean;
      range: [number, number];
    };

const isValidatorCall = (node: Node, zValidatorName: string): boolean => {
  const call = asCall(node);
  if (
    call?.callee.type !== 'Identifier' ||
    call.callee.name !== zValidatorName
  ) {
    return false;
  }
  const target = stringValue(call.arguments[0]);
  return target !== undefined && VALIDATOR_TARGETS.has(target);
};

const classifyTerminalHandler = (
  args: readonly Node[],
  zValidatorName: string,
): TerminalHandler | undefined => {
  const lastArg = args.at(-1);
  if (
    !lastArg ||
    lastArg.type === 'SpreadElement' ||
    isValidatorCall(lastArg, zValidatorName)
  ) {
    return undefined;
  }

  if (
    lastArg.type === 'ArrowFunctionExpression' ||
    lastArg.type === 'FunctionExpression'
  ) {
    const firstParam = lastArg.params.at(0);
    const isPlainParams =
      lastArg.params.length === 0 ||
      (lastArg.params.length === 1 && firstParam?.type === 'Identifier');

    if (isPlainParams && lastArg.body) {
      const paramName =
        firstParam?.type === 'Identifier' ? firstParam.name : 'c';
      const functionName =
        lastArg.type === 'FunctionExpression' && lastArg.id
          ? lastArg.id.name
          : undefined;
      const isBlockBody = lastArg.body.type === 'BlockStatement';
      return {
        kind: 'plain-fn',
        paramName,
        functionName,
        bodyRange: isBlockBody
          ? [lastArg.body.start + 1, lastArg.body.end - 1]
          : [lastArg.body.start, lastArg.body.end],
        isExpressionBody: !isBlockBody,
        preserveRange: [lastArg.body.start, lastArg.body.end],
      };
    }

    return {
      kind: 'raw',
      isInlineFunction: true,
      range: [lastArg.start, lastArg.end],
    };
  }

  if (lastArg.type === 'Identifier' || lastArg.type === 'MemberExpression') {
    return {
      kind: 'raw',
      isInlineFunction: false,
      range: [lastArg.start, lastArg.end],
    };
  }

  return undefined;
};

type AnyNode = Node & Record<string, unknown>;

const isNode = (value: unknown): value is AnyNode =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { type?: unknown }).type === 'string';

const childNodes = (node: AnyNode): AnyNode[] =>
  Object.entries(node).flatMap(([key, value]) => {
    if (key === 'type' || key === 'start' || key === 'end') return [];
    if (Array.isArray(value)) return value.filter(isNode);
    return isNode(value) ? [value] : [];
  });

/** Identifiers that a destructuring or plain binding pattern declares. */
const collectBindingNames = (pattern: unknown, into: Set<Node>): void => {
  if (!isNode(pattern)) return;
  switch (pattern.type) {
    case 'Identifier': {
      into.add(pattern);
      break;
    }
    case 'ObjectPattern': {
      for (const property of pattern.properties as AnyNode[]) {
        if (property.type === 'RestElement') {
          collectBindingNames(property.argument, into);
        } else {
          // In shorthand `{ X }` the key is the binding too.
          if (property.shorthand) collectBindingNames(property.key, into);
          collectBindingNames(property.value, into);
        }
      }
      break;
    }
    case 'ArrayPattern': {
      for (const element of pattern.elements as unknown[]) {
        collectBindingNames(element, into);
      }
      break;
    }
    case 'RestElement': {
      collectBindingNames(pattern.argument, into);
      break;
    }
    case 'AssignmentPattern': {
      collectBindingNames(pattern.left, into);
      break;
    }
    case 'TSParameterProperty': {
      collectBindingNames(pattern.parameter, into);
      break;
    }
  }
};

interface IdentifierNode {
  name: string;
  start: number;
  end: number;
  /** Set when the name is also a property key or the public name of an export. */
  shorthand?: 'property' | 'export';
}

/** The text that renames an identifier and keeps its key or public name. */
const renameText = ({ name, shorthand }: IdentifierNode, next: string) => {
  if (shorthand === 'property') return `${name}: ${next}`;
  if (shorthand === 'export') return `${next} as ${name}`;
  return next;
};

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

/** Nodes whose non-computed `key` is a property name, not a reference. */
const KEYED_MEMBER_TYPES = new Set([
  'Property',
  'MethodDefinition',
  'PropertyDefinition',
  'AccessorProperty',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
  'TSAbstractAccessorProperty',
  'TSPropertySignature',
  'TSMethodSignature',
]);

const namesOf = (pattern: unknown): string[] => {
  const nodes = new Set<Node>();
  collectBindingNames(pattern, nodes);
  return [...nodes].map((node) => (node as AnyNode & { name: string }).name);
};

/** `var` names declared in a function body, outside nested functions. */
const hoistedVarNames = (node: AnyNode, into: string[]): void => {
  for (const child of childNodes(node)) {
    if (FUNCTION_TYPES.has(child.type)) continue;
    if (child.type === 'VariableDeclaration' && child.kind === 'var') {
      for (const declarator of child.declarations as AnyNode[]) {
        into.push(...namesOf(declarator.id));
      }
    }
    hoistedVarNames(child, into);
  }
};

/** Block-scoped names declared directly in a list of statements. */
const lexicalNames = (statements: AnyNode[], into: string[]): void => {
  for (const statement of statements) {
    if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') {
      for (const declarator of statement.declarations as AnyNode[]) {
        into.push(...namesOf(declarator.id));
      }
    } else if (
      statement.type === 'FunctionDeclaration' ||
      statement.type === 'ClassDeclaration' ||
      statement.type === 'TSEnumDeclaration'
    ) {
      into.push(...namesOf(statement.id));
    }
  }
};

/**
 * The names a node declares for its own scope, or `undefined` when the node
 * opens no scope. The module scope is not tracked: it holds the imports being
 * renamed.
 */
const scopeNames = (node: AnyNode): string[] | undefined => {
  const names: string[] = [];
  if (FUNCTION_TYPES.has(node.type)) {
    for (const param of node.params as unknown[]) names.push(...namesOf(param));
    if (node.type === 'FunctionExpression') names.push(...namesOf(node.id));
    if (node.body) hoistedVarNames(node.body as AnyNode, names);
    return names;
  }
  switch (node.type) {
    case 'BlockStatement':
    case 'StaticBlock': {
      lexicalNames(node.body as AnyNode[], names);
      return names;
    }
    case 'SwitchStatement': {
      for (const switchCase of node.cases as AnyNode[]) {
        lexicalNames(switchCase.consequent as AnyNode[], names);
      }
      return names;
    }
    case 'ForStatement': {
      if (node.init) lexicalNames([node.init as AnyNode], names);
      return names;
    }
    case 'ForInStatement':
    case 'ForOfStatement': {
      lexicalNames([node.left as AnyNode], names);
      return names;
    }
    case 'CatchClause': {
      names.push(...namesOf(node.param));
      return names;
    }
    case 'ClassExpression': {
      names.push(...namesOf(node.id));
      return names;
    }
  }
  return undefined;
};

/**
 * The child nodes that only label something: `Ns.Name` members, the
 * non-computed keys of properties, methods, accessors and type members, the
 * public names of exports, and all names of a re-export.
 */
const labelsOf = (node: AnyNode): unknown[] => {
  switch (node.type) {
    case 'MemberExpression': {
      return node.computed ? [] : [node.property];
    }
    case 'TSQualifiedName': {
      return [node.right];
    }
    case 'ExportNamedDeclaration': {
      return node.source ? (node.specifiers as unknown[]) : [];
    }
    case 'ExportSpecifier':
    case 'ExportAllDeclaration': {
      return [node.exported];
    }
  }
  return KEYED_MEMBER_TYPES.has(node.type) && !node.computed ? [node.key] : [];
};

/**
 * Identifiers that refer to a module-level binding by name, for the schema
 * rename. Skips labels, declared names, and references a local declaration of
 * the same name shadows.
 */
const renamableIdentifiers = (
  program: Program,
  names: ReadonlySet<string>,
): IdentifierNode[] => {
  const excluded = new Set<Node>();
  const shorthands = new Map<Node, IdentifierNode['shorthand']>();
  const identifiers: IdentifierNode[] = [];
  const scopes: ReadonlySet<string>[] = [];

  const visit = (node: AnyNode): void => {
    switch (node.type) {
      case 'Identifier': {
        const { name, start, end } = node as AnyNode & IdentifierNode;
        if (
          names.has(name) &&
          !excluded.has(node) &&
          !scopes.some((scope) => scope.has(name))
        ) {
          identifiers.push({
            name,
            start,
            end,
            shorthand: shorthands.get(node),
          });
        }
        // A parameter's type annotation hangs off its identifier.
        break;
      }
      case 'ExportSpecifier': {
        // `export { X }` names the binding and the export with one token.
        const local = node.local as Node;
        if (local.start === (node.exported as Node).start) {
          shorthands.set(local, 'export');
        }
        break;
      }
      case 'VariableDeclarator': {
        collectBindingNames(node.id, excluded);
        break;
      }
      case 'CatchClause': {
        collectBindingNames(node.param, excluded);
        break;
      }
    }
    if (node.type === 'Property' && node.shorthand) {
      // `{ X }` (or `{ X = d }` in a pattern) names the key and the value with
      // one token.
      const value = node.value as AnyNode;
      shorthands.set(
        value.type === 'AssignmentPattern' ? (value.left as Node) : value,
        'property',
      );
    }
    // Functions and function-like type signatures declare their parameters.
    if (Array.isArray(node.params)) {
      for (const param of node.params) collectBindingNames(param, excluded);
    }

    const declared = scopeNames(node)?.filter((name) => names.has(name));
    if (declared?.length) scopes.push(new Set(declared));
    const labels = labelsOf(node);
    for (const child of childNodes(node)) {
      if (!labels.includes(child)) visit(child);
    }
    if (declared?.length) scopes.pop();
  };

  visit(program as AnyNode);
  return identifiers;
};

/**
 * Every identifier except labels. Ignores scopes, so a local declaration
 * counts as a use of an import with the same name: a stale import is reported
 * by TypeScript, a deleted one breaks the user's code.
 */
const usedIdentifiers = (
  program: Program,
): { name: string; start: number }[] => {
  const identifiers: { name: string; start: number }[] = [];
  const visit = (node: AnyNode): void => {
    if (node.type === 'Identifier') {
      identifiers.push(node as AnyNode & IdentifierNode);
    }
    const labels = labelsOf(node);
    for (const child of childNodes(node)) {
      if (!labels.includes(child)) visit(child);
    }
  };
  visit(program as AnyNode);
  return identifiers;
};

interface ParsedHandler {
  name: string;
  args: readonly Node[];
  start: number;
  end: number;
  argumentEnd: number;
  callee?: Expression;
}

const findHandlers = (program: Program): ParsedHandler[] => {
  const handlers: ParsedHandler[] = [];
  for (const statement of program.body) {
    // Handlers are emitted as `export const`; the declaration sits inside the
    // export.
    const variables =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement;
    if (variables?.type !== 'VariableDeclaration') continue;
    for (const declaration of variables.declarations) {
      if (declaration.id.type !== 'Identifier') continue;
      const name = declaration.id.name;
      if (!name.endsWith('Handlers')) continue;
      const init = declaration.init;
      if (!init) continue;
      const array = unwrapTransparent(init);
      if (
        array?.type === 'ArrayExpression' &&
        init.type === 'TSAsExpression' &&
        init.typeAnnotation.type === 'TSTypeReference' &&
        init.typeAnnotation.typeName.type === 'Identifier' &&
        init.typeAnnotation.typeName.name === 'const'
      ) {
        handlers.push({
          name,
          args: array.elements.filter((element) => element !== null),
          start: init.start,
          end: init.end,
          argumentEnd: array.end,
        });
        continue;
      }
      const call = asCall(init);
      const callee = call ? unwrapChain(call.callee) : undefined;
      if (
        call &&
        callee?.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'createHandlers'
      ) {
        handlers.push({
          name,
          args: call.arguments,
          start: call.start,
          end: call.end,
          argumentEnd: call.end,
          callee: call.callee,
        });
      }
    }
  }
  return handlers;
};

const findDeclaredTopLevelNames = (program: Program): Set<string> => {
  const names = new Set<string>();
  for (const statement of program.body) {
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration) {
        const decl = statement.declaration;
        if (decl.type === 'VariableDeclaration') {
          for (const declarator of decl.declarations) {
            for (const name of namesOf(declarator.id)) names.add(name);
          }
        } else if (
          (decl.type === 'FunctionDeclaration' ||
            decl.type === 'ClassDeclaration') &&
          decl.id
        ) {
          names.add(decl.id.name);
        }
      }
      for (const specifier of statement.specifiers) {
        names.add(exportName(specifier.exported));
      }
      continue;
    }

    if (statement.type === 'VariableDeclaration') {
      for (const declarator of statement.declarations) {
        for (const name of namesOf(declarator.id)) names.add(name);
      }
    } else if (
      (statement.type === 'FunctionDeclaration' ||
        statement.type === 'ClassDeclaration') &&
      statement.id
    ) {
      names.add(statement.id.name);
    }
  }
  return names;
};

const pickFreeIdentifier = (
  preferred: string,
  taken: ReadonlySet<string>,
): string => {
  if (!taken.has(preferred)) return preferred;
  let index = 1;
  while (taken.has(`orvalFactory${index === 1 ? '' : index}`)) {
    index += 1;
  }
  return `orvalFactory${index === 1 ? '' : index}`;
};

const resolveFactoryBinding = (
  source: string,
  program: Program,
  importDeclarations: ImportDeclaration[],
  factoryModule: string,
  handlers: ParsedHandler[],
  existingNames: ReadonlySet<string>,
): {
  callee: string;
  declaration?: string;
  needsCreateFactoryImport: boolean;
} => {
  const existingCallee = handlers.find((handler) => handler.callee)?.callee;
  if (existingCallee) {
    return {
      callee: source.slice(existingCallee.start, existingCallee.end),
      needsCreateFactoryImport: false,
    };
  }

  const localCreateFactory = localNameFor(
    importDeclarations,
    'createFactory',
    factoryModule,
  );
  const createFactoryName = localCreateFactory ?? 'createFactory';
  for (const statement of program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type !== 'Identifier' || !declarator.init) continue;
      const call = asCall(declarator.init);
      const callee = call ? unwrapChain(call.callee) : undefined;
      if (callee?.type === 'Identifier' && callee.name === createFactoryName) {
        return {
          callee: `${declarator.id.name}.createHandlers`,
          needsCreateFactoryImport: false,
        };
      }
    }
  }

  const reservedNames = new Set(existingNames);
  for (const declaration of importDeclarations) {
    for (const specifier of declaration.specifiers) {
      reservedNames.add(specifier.local.name);
    }
  }
  const factoryVar = pickFreeIdentifier('factory', reservedNames);
  return {
    callee: `${factoryVar}.createHandlers`,
    declaration: `const ${factoryVar} = ${createFactoryName}();`,
    needsCreateFactoryImport: localCreateFactory === undefined,
  };
};

export const hasAllDeclaredHandlers = (
  source: string,
  handlerNames: string[],
): boolean => {
  const parsed = parse(source);
  if (!parsed) return true;
  const declared = findDeclaredTopLevelNames(parsed.program);
  return handlerNames.every((name) => declared.has(name));
};

const exportName = (name: ModuleExportName): string =>
  name.type === 'Literal' ? name.value : name.name;

const namedSpecifiers = (declaration: ImportDeclaration) =>
  declaration.specifiers.filter(
    (specifier) => specifier.type === 'ImportSpecifier',
  );

const importedNames = (declaration: ImportDeclaration): string[] =>
  namedSpecifiers(declaration).map((specifier) => specifier.local.name);

const moduleText = (declaration: ImportDeclaration): string =>
  declaration.source.value;

/**
 * A "plain" named import — no default binding, no namespace (`* as x`), and no
 * aliases (`x as y`). Only plain named imports are safe for orval to rewrite;
 * default / namespace / aliased / mixed imports are user-authored and must be
 * left untouched.
 */
const isPlainNamedImport = (
  code: string,
  declaration: ImportDeclaration,
): boolean => {
  const specifiers = declaration.specifiers;
  if (specifiers.some((specifier) => specifier.type !== 'ImportSpecifier')) {
    return false;
  }
  // `import {} from 'x'` and the side-effect `import 'x'` both have no
  // specifiers; only the former has a named-import clause. `code` has its
  // comments blanked, so a `{` inside a comment does not count.
  if (
    specifiers.length === 0 &&
    !code.slice(declaration.start, declaration.source.start).includes('{')
  ) {
    return false;
  }
  // `x as x` is still an alias: the imported and local names are separate
  // tokens, whereas a plain `x` is a single token both refer to.
  return namedSpecifiers(declaration).every(
    (specifier) => specifier.imported.start === specifier.local.start,
  );
};

const setEquals = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value) => b.includes(value));

/**
 * The local binding name an imported symbol is bound to, honouring aliases —
 * e.g. `import { zValidator as zv }` → `'zv'`. Returns undefined when the symbol
 * is not imported. Used so a handler that aliases `zValidator` is detected and
 * its new validators are inserted under the same alias (never an unimported name).
 */
const localNameFor = (
  importDeclarations: ImportDeclaration[],
  importedName: string,
  module: string,
): string | undefined => {
  for (const declaration of importDeclarations) {
    if (moduleText(declaration) !== module) continue;
    for (const specifier of namedSpecifiers(declaration)) {
      if (exportName(specifier.imported) === importedName) {
        return specifier.local.name;
      }
    }
  }
  return undefined;
};

const renderImport = ({
  names,
  module,
  typeOnly,
}: OrvalImport & { typeOnly?: boolean }): string => {
  const keyword = typeOnly ? 'import type ' : 'import ';
  return names.length <= 1
    ? `${keyword}{ ${names.join('')} } from '${module}';`
    : `${keyword}{\n  ${names.join(',\n  ')}\n} from '${module}';`;
};

const lineStart = (source: string, position: number): number =>
  source.lastIndexOf('\n', position - 1) + 1;

/** Whether only whitespace sits between the line start and `position`. */
const startsLine = (source: string, position: number): boolean =>
  /^\s*$/.test(source.slice(lineStart(source, position), position));

export const reconcileHandlerFile = async (
  source: string,
  desired: {
    imports: DesiredImports;
    handlers: DesiredHandler[];
    /**
     * Whether the configured validator accepts Orval's `{ optional }` option
     * for JSON request bodies (`false` for `@hono/zod-validator`).
     */
    supportsOptionalJsonValidator?: boolean;
    useHandlerTuple?: boolean;
  },
): Promise<string> => {
  const parsed = parse(source);
  if (!parsed) return source;
  const { program, code } = parsed;

  const edits: Edit[] = [];
  const importDeclarations = program.body.filter(
    (statement): statement is ImportDeclaration =>
      statement.type === 'ImportDeclaration',
  );
  const handlers = findHandlers(program);
  const existingNames = findDeclaredTopLevelNames(program);
  const pendingInsertions: string[] = [];

  // Locate an orval-owned import by its module specifier (authoritative).
  const byModule = (module: string): ImportDeclaration | undefined =>
    module
      ? importDeclarations.find(
          (declaration) => moduleText(declaration) === module,
        )
      : undefined;

  // Fallback used only when the module specifier has moved: a PLAIN named import
  // whose names are EXACTLY `signature` (case-sensitive). This relocates an
  // orval import without the case-folding hazard of fuzzy name matching, which
  // could otherwise clobber an unrelated user import (e.g. `listPetsResponse`).
  const plainExact = (signature: string[]): ImportDeclaration | undefined =>
    signature.length === 0
      ? undefined
      : importDeclarations.find(
          (declaration) =>
            isPlainNamedImport(code, declaration) &&
            setEquals(importedNames(declaration), signature),
        );

  const removeImportEdit = (declaration: ImportDeclaration) => {
    let end = declaration.end;
    if (source.slice(end, end + 2) === '\r\n') end += 2;
    else if (source[end] === '\n') end += 1;
    edits.push({ start: declaration.start, end, text: '' });
  };

  // Schemas to take out of the imports that bind them now.
  const staleZodNames = new Set<string>();

  // Whether `name` is already bound as a bare identifier by some import (a named
  // import's local name, or a default import). Namespace imports do NOT bind
  // their members bare. Used to avoid duplicate imports when augmenting.
  const isImportedBare = (name: string): boolean =>
    importDeclarations.some((declaration) =>
      declaration.specifiers.some(
        (specifier) =>
          specifier.type !== 'ImportNamespaceSpecifier' &&
          specifier.local.name === name &&
          !staleZodNames.has(name),
      ),
    );

  /**
   * Reconcile an orval-owned import to `names`. We only rewrite/remove a PLAIN
   * named import whose names are ALL orval-owned (per `isOrvalName`). A
   * user-authored import (aliased / namespace / default / mixed) is never
   * rewritten; instead, when `augment` is provided, we add any orval name that
   * is genuinely needed as a bare reference but isn't yet importable bare — e.g.
   * a newly appended handler's context, or a newly-inserted validator's schema.
   */
  const reconcileImport = (
    existing: ImportDeclaration | undefined,
    names: string[],
    module: string,
    isOrvalName: (name: string) => boolean,
    augment?: (name: string) => boolean,
    collectRenames?: Map<string, string>,
    typeOnly?: boolean,
    renameTargets?: string[],
  ) => {
    if (!existing) {
      // Never insert a name that is already bound bare elsewhere (e.g. a default
      // or namespace import from another module) — that would create a duplicate
      // binding.
      const toInsert = (
        augment ? names.filter((name) => augment(name)) : names
      ).filter((name) => !isImportedBare(name));
      if (toInsert.length > 0) {
        pendingInsertions.push(
          renderImport({ names: toInsert, module, typeOnly }),
        );
      }
      return;
    }

    const isOurs =
      isPlainNamedImport(code, existing) &&
      importedNames(existing).every((name) => isOrvalName(name));
    if (!isOurs) {
      if (augment) {
        const missing = names.filter(
          (name) => augment(name) && !isImportedBare(name),
        );
        if (missing.length > 0) {
          pendingInsertions.push(
            renderImport({ names: missing, module, typeOnly }),
          );
        }
      }
      return;
    }

    if (names.length === 0) {
      removeImportEdit(existing);
      return;
    }

    if (
      setEquals(importedNames(existing), names) &&
      !names.some((name) => staleZodNames.has(name)) &&
      moduleText(existing) === module &&
      (existing.importKind === 'type') === Boolean(typeOnly)
    ) {
      return;
    }

    // Record the camelCase→PascalCase migrations this rewrite implies, so every
    // OTHER reference to the old binding (validator args, `z.infer<typeof X>` in
    // bodies, etc.) can be renamed too — not just the import itself.
    if (collectRenames) {
      const targets = renameTargets ?? names;
      for (const old of importedNames(existing)) {
        const next = targets.find(
          (name) => name !== old && name.toLowerCase() === old.toLowerCase(),
        );
        if (next) collectRenames.set(old, next);
      }
    }

    edits.push({
      start: existing.start,
      end: existing.end,
      text: renderImport({ names, module, typeOnly }),
    });
  };

  // --- validators first, so schema names referenced by reconciled validators
  // (newly inserted, or renamed camelCase → PascalCase) are known to the import
  // step below. The local name `zValidator` is bound to in the DESIRED validator
  // module (honours `import { zValidator as zv } from '<validatorModule>'`); a
  // zValidator imported from a different module is the user's own and ignored,
  // so new validators always route through orval's validator. ---
  const validatorModule = desired.imports.validator?.module ?? '';
  const zValidatorName = validatorModule
    ? (localNameFor(importDeclarations, 'zValidator', validatorModule) ??
      'zValidator')
    : 'zValidator';

  const objectBindings = collectTopLevelObjectBindings(program);
  const requiredSchemas = new Set<string>();
  const requiredContexts = new Set<string>();
  const removedRanges: [number, number][] = [];
  const replacedCallRanges: [number, number][] = [];
  const pendingFullReplacements: {
    callStart: number;
    callEnd: number;
    calleeText: string;
    terminal: TerminalHandler;
    renderFullCall: NonNullable<DesiredHandler['renderFullCall']>;
  }[] = [];
  let hasSkippedHandlers = false;

  for (const desiredHandler of desired.handlers) {
    const handlerStrategy = desiredHandler.strategy ?? 'smart';
    const parsed = handlers.find(
      (handler) => handler.name === desiredHandler.handlerName,
    );
    if (handlerStrategy === 'skip') {
      if (existingNames.has(desiredHandler.handlerName)) {
        hasSkippedHandlers = true;
      }
      continue;
    }

    if (!parsed) continue;

    if (handlerStrategy === 'full' && desiredHandler.renderFullCall) {
      const terminal = classifyTerminalHandler(parsed.args, zValidatorName);
      if (!terminal) continue;
      const calleeText = parsed.callee
        ? source.slice(parsed.callee.start, parsed.callee.end)
        : '';

      pendingFullReplacements.push({
        callStart: parsed.start,
        callEnd: parsed.end,
        calleeText,
        terminal,
        renderFullCall: desiredHandler.renderFullCall,
      });
      replacedCallRanges.push([parsed.start, parsed.end]);
      const preserveRange =
        terminal.kind === 'plain-fn' ? terminal.preserveRange : terminal.range;
      removedRanges.push(
        [parsed.start, preserveRange[0]],
        [preserveRange[1], parsed.end],
      );
      for (const validator of desiredHandler.validators) {
        requiredSchemas.add(validator.schema);
      }
      if (terminal.kind === 'plain-fn' && desiredHandler.contextTypeName) {
        requiredContexts.add(desiredHandler.contextTypeName);
      }
      continue;
    }

    reconcileValidators(
      source,
      code,
      parsed,
      desiredHandler.validators,
      edits,
      zValidatorName,
      requiredSchemas,
      removedRanges,
      objectBindings,
      desired.supportsOptionalJsonValidator ?? true,
    );
  }

  // Schema migrations (old camelCase → new PascalCase) implied by rewriting the
  // zod import; applied file-wide below so every reference is migrated.
  const schemaRenames = new Map<string, string>();

  const factoryBinding = desired.useHandlerTuple
    ? { callee: '', needsCreateFactoryImport: false, declaration: undefined }
    : resolveFactoryBinding(
        source,
        program,
        importDeclarations,
        desired.imports.factory.module,
        handlers,
        existingNames,
      );
  const toAppend = desired.handlers
    .filter((handler) => !existingNames.has(handler.handlerName))
    .map((handler) => ({
      handler,
      stub: handler.renderStub
        ? handler.renderStub(zValidatorName, factoryBinding.callee)
        : handler.stub,
    }));
  const appendedSchemas = toAppend.flatMap(({ handler }) =>
    handler.validators.map((validator) => validator.schema),
  );
  for (const schema of appendedSchemas) {
    requiredSchemas.add(schema);
  }

  // --- imports ---
  // A name needs a bare import when it is referenced unqualified in the body
  // (not as `Ns.Name`), is a schema a reconciled validator now references
  // (inserted or renamed), or is used by an appended handler stub. An import's
  // own names and the code of a removed validator / replaced wrapper are never
  // counted as a live usage.
  const isWithin = (
    { start }: { start: number },
    ranges: readonly (readonly [number, number])[],
  ): boolean => ranges.some(([from, to]) => start >= from && start < to);
  const importRanges = importDeclarations.map(
    ({ start, end }) => [start, end] as const,
  );
  const references = usedIdentifiers(program).filter(
    (identifier) => !isWithin(identifier, importRanges),
  );
  const survivingNames = new Set(
    references
      .filter((identifier) => !isWithin(identifier, removedRanges))
      .map(({ name }) => name),
  );
  const removedNames = new Set(
    references
      .filter((identifier) => isWithin(identifier, removedRanges))
      .map(({ name }) => name),
  );
  const referencedBare = (name: string): boolean => survivingNames.has(name);
  const inAppendedStub = (name: string): boolean =>
    toAppend.some((handler) => handler.stub.includes(name));
  const needsBareContext = (name: string): boolean =>
    referencedBare(name) || requiredContexts.has(name) || inAppendedStub(name);
  const needsBareZod = (name: string): boolean =>
    referencedBare(name) || requiredSchemas.has(name) || inAppendedStub(name);

  // Context types are orval-owned only where a handler references one bare (a
  // typed `async (c: XContext)`) or an appended stub uses it. Match by EXACT
  // orval name — never `endsWith('Context')`, which would clobber a user import
  // such as `getCommunityFilterContext`.
  const contextNames = desired.imports.context.names.filter((name) =>
    needsBareContext(name),
  );
  const activeZodNames = [
    ...new Set([...(desired.imports.zod?.names ?? []), ...appendedSchemas]),
  ];
  const activeZodLower = new Set(
    activeZodNames.map((name) => name.toLowerCase()),
  );

  const factoryModule = desired.imports.factory.module;
  const existingFactoryImport =
    byModule(factoryModule) ?? plainExact(['createFactory']);
  const needsFactoryDeclaration =
    toAppend.length > 0 && factoryBinding.declaration !== undefined;
  reconcileImport(
    existingFactoryImport,
    !desired.useHandlerTuple || existingFactoryImport
      ? desired.imports.factory.names
      : [],
    factoryModule,
    (name) => name === 'createFactory',
    needsFactoryDeclaration && factoryBinding.needsCreateFactoryImport
      ? () => true
      : undefined,
  );

  const needsValidatorImport =
    (desired.imports.validator?.names.length ?? 0) > 0 ||
    appendedSchemas.length > 0;
  const existingValidatorImport =
    byModule(validatorModule) ?? plainExact(['zValidator']);
  const keepExistingValidator =
    !needsValidatorImport &&
    existingValidatorImport !== undefined &&
    referencedBare(zValidatorName);
  const validatorTargetModule =
    validatorModule ||
    (existingValidatorImport ? moduleText(existingValidatorImport) : '');
  reconcileImport(
    existingValidatorImport,
    needsValidatorImport || keepExistingValidator ? ['zValidator'] : [],
    validatorTargetModule,
    (name) => name === 'zValidator',
    (name) =>
      needsValidatorImport &&
      validatorTargetModule !== '' &&
      localNameFor(importDeclarations, name, validatorTargetModule) ===
        undefined,
  );

  reconcileImport(
    byModule(desired.imports.context.module) ?? plainExact(contextNames),
    contextNames,
    desired.imports.context.module,
    (name) => desired.imports.context.names.includes(name),
    needsBareContext,
    undefined,
    // Context identifiers only appear in type positions (the typed
    // `async (c: XContext) => {}` handler callback), so the import is
    // emitted type-only.
    true,
  );

  const skippedSchemaLower = new Set(
    desired.handlers
      .filter(
        (handler) =>
          (handler.strategy ?? 'smart') === 'skip' &&
          existingNames.has(handler.handlerName),
      )
      .flatMap((handler) =>
        handler.validators.map((validator) => validator.schema.toLowerCase()),
      ),
  );
  const zodModule = desired.imports.zod?.module ?? '';
  const existingZodImport = byModule(zodModule) ?? plainExact(activeZodNames);
  const preservedZodNames =
    hasSkippedHandlers &&
    existingZodImport &&
    isPlainNamedImport(code, existingZodImport)
      ? importedNames(existingZodImport).filter(
          (name) =>
            !activeZodLower.has(name.toLowerCase()) &&
            (referencedBare(name) ||
              skippedSchemaLower.has(name.toLowerCase())),
        )
      : [];
  const preservedZodSet = new Set(preservedZodNames);
  const zodNames = [...activeZodNames, ...preservedZodNames];
  const zodImports = importDeclarations.filter(
    (declaration) => zodModule !== '' && moduleText(declaration) === zodModule,
  );
  for (const declaration of zodImports) {
    for (const specifier of namedSpecifiers(declaration)) {
      const { name } = specifier.local;
      const isTypeOnly =
        declaration.importKind === 'type' || specifier.importKind === 'type';
      // The zod file may no longer export a schema that only a removed
      // validator used.
      const isDropped =
        !activeZodLower.has(name.toLowerCase()) &&
        !skippedSchemaLower.has(name.toLowerCase()) &&
        !referencedBare(name) &&
        removedNames.has(name);
      // A new validator needs a value import, which also serves `typeof X`.
      if (isDropped || (isTypeOnly && requiredSchemas.has(name))) {
        staleZodNames.add(name);
      }
    }
  }
  const isOrvalZodName = (name: string): boolean =>
    activeZodLower.has(name.toLowerCase()) ||
    preservedZodSet.has(name) ||
    staleZodNames.has(name);
  // Any further import from the zod module keeps the names it has, so the first
  // one only gets the names that no other import binds.
  const otherZodNames = new Set<string>();
  for (const declaration of zodImports) {
    if (declaration === existingZodImport) continue;
    const existing = importedNames(declaration).filter(
      (name) => !staleZodNames.has(name),
    );
    const existingLower = new Set(existing.map((name) => name.toLowerCase()));
    const names = activeZodNames.filter((name) =>
      existingLower.has(name.toLowerCase()),
    );
    reconcileImport(
      declaration,
      names,
      zodModule,
      isOrvalZodName,
      undefined,
      schemaRenames,
      // A new validator needs a value import.
      declaration.importKind === 'type' &&
        !names.some((name) => requiredSchemas.has(name)),
    );
    for (const name of existing) {
      otherZodNames.add(schemaRenames.get(name) ?? name);
    }
  }
  reconcileImport(
    existingZodImport,
    zodNames.filter((name) => !otherZodNames.has(name)),
    zodModule,
    isOrvalZodName,
    needsBareZod,
    schemaRenames,
    undefined,
    activeZodNames,
  );
  // An import that also holds the user's own names or aliases, or a default
  // import, is not rewritten above, so only its stale names are taken out.
  for (const declaration of zodImports) {
    const specifiers = namedSpecifiers(declaration);
    const kept = specifiers.filter(
      ({ local }) => !staleZodNames.has(local.name),
    );
    if (
      kept.length === specifiers.length ||
      edits.some(({ start }) => start === declaration.start)
    ) {
      continue;
    }
    const end = specifiers[specifiers.length - 1].end;
    if (kept.length === 0) {
      const [first] = declaration.specifiers;
      if (first.type === 'ImportSpecifier') removeImportEdit(declaration);
      // `import x, { Stale } from`: keep the default import.
      else {
        edits.push({
          start: first.end,
          end: code.indexOf('}', end) + 1,
          text: '',
        });
      }
      continue;
    }
    edits.push({
      start: specifiers[0].start,
      end,
      text: kept.map(({ start, end }) => source.slice(start, end)).join(', '),
    });
  }

  const renamable =
    schemaRenames.size > 0
      ? renamableIdentifiers(program, new Set(schemaRenames.keys()))
      : [];

  const migrateSlice = (start: number, end: number): string => {
    const raw = source.slice(start, end);
    if (renamable.length === 0) return raw;
    const sliceEdits: Edit[] = [];
    const renamedInSlice = new Set<number>();
    for (const identifier of renamable) {
      const next = schemaRenames.get(identifier.name);
      if (
        next &&
        identifier.start >= start &&
        identifier.end <= end &&
        !renamedInSlice.has(identifier.start)
      ) {
        renamedInSlice.add(identifier.start);
        sliceEdits.push({
          start: identifier.start - start,
          end: identifier.end - start,
          text: renameText(identifier, next),
        });
      }
    }
    return sliceEdits.length > 0 ? applyEdits(raw, sliceEdits) : raw;
  };

  for (const replacement of pendingFullReplacements) {
    const text =
      replacement.terminal.kind === 'plain-fn'
        ? replacement.renderFullCall({
            body: replacement.terminal.isExpressionBody
              ? `\n  return ${migrateSlice(
                  replacement.terminal.bodyRange[0],
                  replacement.terminal.bodyRange[1],
                )};\n`
              : migrateSlice(
                  replacement.terminal.bodyRange[0],
                  replacement.terminal.bodyRange[1],
                ),
            paramName: replacement.terminal.paramName,
            functionName: replacement.terminal.functionName,
            zValidatorName,
            callee: replacement.calleeText,
          })
        : replacement.renderFullCall({
            rawHandler: migrateSlice(
              replacement.terminal.range[0],
              replacement.terminal.range[1],
            ),
            zValidatorName,
            callee: replacement.calleeText,
          });

    edits.push({
      start: replacement.callStart,
      end: replacement.callEnd,
      text,
    });
  }

  // Apply the schema migrations file-wide: rename every remaining reference to a
  // migrated schema (validator args, `z.infer<typeof X>` in bodies, helper code).
  // The import is rewritten above (its decl range is skipped here); ranges of
  // removed validators and replaced `full` calls are skipped too so edits do
  // not overlap.
  if (renamable.length > 0) {
    const inSkippedRange = (pos: number): boolean =>
      importDeclarations.some(
        (declaration) => pos >= declaration.start && pos < declaration.end,
      ) ||
      removedRanges.some(([start, end]) => pos >= start && pos < end) ||
      replacedCallRanges.some(([start, end]) => pos >= start && pos < end);

    const renamed = new Set<number>();
    for (const identifier of renamable) {
      const replacement = schemaRenames.get(identifier.name);
      // A shorthand `{ X }` yields its key and value as two identifiers over
      // the same range; rename that range once.
      if (
        replacement &&
        !inSkippedRange(identifier.start) &&
        !renamed.has(identifier.start)
      ) {
        renamed.add(identifier.start);
        edits.push({
          start: identifier.start,
          end: identifier.end,
          text: renameText(identifier, replacement),
        });
      }
    }
  }

  if (pendingInsertions.length > 0) {
    const lastImport = importDeclarations.at(-1);
    let insertPos = 0;
    if (lastImport) {
      // Guard the EOF case: when the last import has no trailing newline,
      // indexOf returns -1 and `+ 1` would prepend to the top of the file.
      const newline = source.indexOf('\n', lastImport.end);
      insertPos = newline === -1 ? source.length : newline + 1;
    }
    edits.push({
      start: insertPos,
      end: insertPos,
      text: pendingInsertions.map((line) => `${line}\n`).join(''),
    });
  }

  if (toAppend.length > 0) {
    const factoryPrefix =
      needsFactoryDeclaration && factoryBinding.declaration
        ? `\n${factoryBinding.declaration}\n`
        : '';
    edits.push({
      start: source.length,
      end: source.length,
      text: `${factoryPrefix}${toAppend.map((handler) => handler.stub).join('')}`,
    });
  }

  return applyEdits(source, edits);
};

const propertyKeyName = (node: Node): string | undefined => {
  if (node.type === 'Identifier') return node.name;
  return stringValue(node);
};

const unwrapTransparent = (node: Node | undefined): Node | undefined => {
  let current = node;
  while (current) {
    if (
      current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSTypeAssertion'
    ) {
      current = (current as AnyNode).expression as Node | undefined;
      continue;
    }
    return current;
  }
  return undefined;
};

const staticComputedKeyName = (node: Node): string | undefined =>
  stringValue(unwrapTransparent(node));

const isOptionalProperty = (
  property: ObjectExpression['properties'][number],
): property is ObjectProperty => {
  if (property.type !== 'Property') return false;
  const keyName = property.computed
    ? staticComputedKeyName(property.key)
    : propertyKeyName(property.key);
  return keyName === 'optional';
};

const isDynamicProperty = (
  property: ObjectExpression['properties'][number],
): boolean =>
  property.type === 'SpreadElement' ||
  (property.computed && staticComputedKeyName(property.key) === undefined);

const removePropertyEdits = (
  source: string,
  code: string,
  objectExpression: ObjectExpression,
  propIndex: number,
  firstKeptIndex: number,
): Edit[] => {
  const property = objectExpression.properties[propIndex];
  if (propIndex > firstKeptIndex) {
    const prevProp = objectExpression.properties[propIndex - 1];
    const commaIdx = code.lastIndexOf(',', property.start);
    if (commaIdx >= prevProp.end) {
      if (source.slice(commaIdx + 1, property.start).trim() !== '') {
        return [
          { start: commaIdx, end: commaIdx + 1, text: '' },
          { start: property.start, end: property.end, text: '' },
        ];
      }
      return [{ start: commaIdx, end: property.end, text: '' }];
    }
    return [{ start: prevProp.end, end: property.end, text: '' }];
  }

  const nextProp = objectExpression.properties[propIndex + 1];
  const commaIdx = code.indexOf(',', property.end);
  if (commaIdx !== -1 && commaIdx < nextProp.start) {
    let end = commaIdx + 1;
    while (
      end < nextProp.start &&
      (source[end] === ' ' || source[end] === '\t')
    ) {
      end += 1;
    }
    return [{ start: property.start, end, text: '' }];
  }
  return [{ start: property.start, end: nextProp.start, text: '' }];
};

const collectTopLevelObjectBindings = (program: Program): Set<string> => {
  const bindings = new Set<string>();
  for (const statement of program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type !== 'Identifier' || !declarator.init) continue;
      if (unwrapTransparent(declarator.init)?.type === 'ObjectExpression') {
        bindings.add(declarator.id.name);
      }
    }
  }
  return bindings;
};

const needsSpreadParens = (node: Node): boolean => {
  if (node.type === 'ParenthesizedExpression') return false;
  const unwrapped = unwrapTransparent(node);
  return !(
    unwrapped?.type === 'Identifier' ||
    unwrapped?.type === 'MemberExpression' ||
    unwrapped?.type === 'CallExpression'
  );
};

const removeTrailingArgEdits = (
  source: string,
  code: string,
  prevArg: Node,
  firstRemovedArg: Node,
  lastRemovedArg: Node,
): Edit[] => {
  const commaIdx = code.lastIndexOf(',', firstRemovedArg.start);
  if (
    commaIdx >= prevArg.end &&
    source.slice(commaIdx + 1, firstRemovedArg.start).trim() !== ''
  ) {
    return [
      { start: commaIdx, end: commaIdx + 1, text: '' },
      { start: firstRemovedArg.start, end: lastRemovedArg.end, text: '' },
    ];
  }
  return [{ start: prevArg.end, end: lastRemovedArg.end, text: '' }];
};

const reconcileValidatorOptional = (
  source: string,
  code: string,
  validator: CallExpression,
  wantOptional: boolean,
  edits: Edit[],
  removedRanges: [number, number][],
  objectBindings: ReadonlySet<string>,
) => {
  const args = validator.arguments;
  if (args.length < 2) return;

  const unwrapped2 = unwrapTransparent(args[2]);
  const unwrapped3 = unwrapTransparent(args[3]);
  const isNamedOptionsArg2 =
    args.length === 3 &&
    unwrapped2?.type === 'Identifier' &&
    objectBindings.has(unwrapped2.name);
  const optIndex =
    unwrapped2?.type === 'ObjectExpression'
      ? 2
      : unwrapped3?.type === 'ObjectExpression'
        ? 3
        : -1;
  const optArg =
    optIndex === -1
      ? undefined
      : ((optIndex === 2 ? unwrapped2 : unwrapped3) as ObjectExpression);

  const pushReplace = (edit: Edit) => {
    edits.push(edit);
    if (edit.end > edit.start) {
      removedRanges.push([edit.start, edit.end]);
    }
  };

  const setEffectiveOptional = (
    objectExpression: ObjectExpression,
    value: boolean,
  ) => {
    const lastDynamicIndex =
      objectExpression.properties.findLastIndex(isDynamicProperty);
    const optionalIndices: number[] = [];
    for (const [index, property] of objectExpression.properties.entries()) {
      if (isOptionalProperty(property)) {
        optionalIndices.push(index);
      }
    }

    const lastOptionalIndex = optionalIndices.at(-1);
    const keepIndex =
      lastOptionalIndex !== undefined && lastOptionalIndex > lastDynamicIndex
        ? lastOptionalIndex
        : -1;
    const indicesToRemove = optionalIndices.filter(
      (index) => index !== keepIndex,
    );

    const firstKeptIndex = objectExpression.properties.findIndex(
      (property, index) => index === keepIndex || !isOptionalProperty(property),
    );
    for (const propIndex of indicesToRemove) {
      for (const edit of removePropertyEdits(
        source,
        code,
        objectExpression,
        propIndex,
        firstKeptIndex,
      )) {
        pushReplace(edit);
      }
    }

    if (keepIndex !== -1) {
      const kept = objectExpression.properties[keepIndex] as ObjectProperty;
      if (
        kept.kind === 'init' &&
        !kept.method &&
        !kept.shorthand &&
        kept.value.type === 'Literal' &&
        kept.value.value === value
      ) {
        return;
      }
      pushReplace(
        kept.shorthand || kept.kind !== 'init' || kept.method
          ? {
              start: kept.start,
              end: kept.end,
              text: `optional: ${value}`,
            }
          : {
              start: kept.value.start,
              end: kept.value.end,
              text: String(value),
            },
      );
      return;
    }

    const lastProp = objectExpression.properties.at(-1);
    if (!lastProp) {
      const inner = source.slice(
        objectExpression.start + 1,
        objectExpression.end - 1,
      );
      if (inner.trim() === '') {
        pushReplace({
          start: objectExpression.start,
          end: objectExpression.end,
          text: `{ optional: ${value} }`,
        });
      } else {
        const leadingSpace = /\s$/.test(inner) ? '' : ' ';
        edits.push({
          start: objectExpression.end - 1,
          end: objectExpression.end - 1,
          text: `${leadingSpace}optional: ${value} `,
        });
      }
    } else {
      edits.push({
        start: lastProp.end,
        end: lastProp.end,
        text: `, optional: ${value}`,
      });
    }
  };

  const wrapNonLiteralOptionsArg = (arg: Node, value: boolean) => {
    const unwrapped = unwrapTransparent(arg);
    const isNullish =
      (unwrapped?.type === 'Identifier' && unwrapped.name === 'undefined') ||
      (unwrapped?.type === 'Literal' && unwrapped.value === null);
    if (isNullish) {
      pushReplace({
        start: arg.start,
        end: arg.end,
        text: `{ optional: ${value} }`,
      });
      return;
    }

    const wrapParens = needsSpreadParens(arg);
    edits.push(
      {
        start: arg.start,
        end: arg.start,
        text: wrapParens ? '{ ...(' : '{ ...',
      },
      {
        start: arg.end,
        end: arg.end,
        text: wrapParens ? `), optional: ${value} }` : `, optional: ${value} }`,
      },
    );
  };

  if (wantOptional) {
    if (optArg) {
      setEffectiveOptional(optArg, true);
      return;
    }

    if (isNamedOptionsArg2) {
      wrapNonLiteralOptionsArg(args[2], true);
      return;
    }

    if (args.length >= 4) {
      wrapNonLiteralOptionsArg(args[3], true);
      return;
    }

    if (args.length === 2 || args.length === 3) {
      const lastArg = args.at(-1);
      if (lastArg) {
        edits.push({
          start: lastArg.end,
          end: lastArg.end,
          text: ', { optional: true }',
        });
      }
    }
    return;
  }

  if (!optArg) {
    if (isNamedOptionsArg2) {
      wrapNonLiteralOptionsArg(args[2], false);
    } else if (args.length >= 4) {
      const isUndefinedArg3 =
        unwrapped3?.type === 'Identifier' && unwrapped3.name === 'undefined';
      if (!isUndefinedArg3) {
        wrapNonLiteralOptionsArg(args[3], false);
      }
    }
    return;
  }

  const optionalIndices: number[] = [];
  for (const [index, property] of optArg.properties.entries()) {
    if (isOptionalProperty(property)) {
      optionalIndices.push(index);
    }
  }

  const hasDynamic = optArg.properties.some(isDynamicProperty);
  if (hasDynamic) {
    setEffectiveOptional(optArg, false);
    return;
  }

  if (optionalIndices.length === 0) return;

  if (optionalIndices.length === optArg.properties.length) {
    const isUndefinedPlaceholder =
      optIndex === 3 &&
      unwrapped2?.type === 'Identifier' &&
      unwrapped2.name === 'undefined';
    const prevArg = isUndefinedPlaceholder ? args[1] : args[optIndex - 1];
    const firstRemoved = isUndefinedPlaceholder ? args[2] : args[optIndex];
    for (const edit of removeTrailingArgEdits(
      source,
      code,
      prevArg,
      firstRemoved,
      args[optIndex],
    )) {
      pushReplace(edit);
    }
    return;
  }

  const firstKeptIndex = optArg.properties.findIndex(
    (property) => !isOptionalProperty(property),
  );
  for (const propIndex of optionalIndices) {
    for (const edit of removePropertyEdits(
      source,
      code,
      optArg,
      propIndex,
      firstKeptIndex,
    )) {
      pushReplace(edit);
    }
  }
};

const renderValidatorCall = (
  zValidatorName: string,
  validator: DesiredValidator,
): string =>
  validator.optional
    ? `${zValidatorName}('${validator.target}', ${validator.schema}, { optional: true })`
    : `${zValidatorName}('${validator.target}', ${validator.schema})`;

const reconcileValidators = (
  source: string,
  code: string,
  handler: ParsedHandler,
  desiredValidators: DesiredValidator[],
  edits: Edit[],
  zValidatorName: string,
  requiredSchemas: Set<string>,
  removedRanges: [number, number][],
  objectBindings: ReadonlySet<string>,
  supportsOptionalJsonValidator: boolean,
) => {
  const existing: { target: string; arg: Node; call: CallExpression }[] = [];

  for (const arg of handler.args) {
    const validator = asCall(arg);
    if (
      validator?.callee.type === 'Identifier' &&
      validator.callee.name === zValidatorName
    ) {
      const target = stringValue(validator.arguments[0]);
      if (target !== undefined && VALIDATOR_TARGETS.has(target)) {
        existing.push({ target, arg, call: validator });
      }
    }
  }

  const desiredByTarget = new Map(
    desiredValidators.map((validator) => [validator.target, validator]),
  );
  const existingByTarget = new Set(existing.map((item) => item.target));

  // Remove validators the spec no longer requires. (Schema RENAMES — e.g.
  // camelCase→PascalCase — are handled by the file-wide rename pass driven by the
  // zod-import rewrite, so every reference is migrated, not just the arg here.)
  for (const item of existing) {
    const desired = desiredByTarget.get(item.target as ValidatorTarget);
    if (!desired) {
      const edit = removeArgumentEdit(source, item.arg);
      edits.push(edit);
      removedRanges.push([edit.start, edit.end]);
    } else if (item.target === 'json' && supportsOptionalJsonValidator) {
      reconcileValidatorOptional(
        source,
        code,
        item.call,
        Boolean(desired.optional),
        edits,
        removedRanges,
        objectBindings,
      );
    }
  }

  const missing = desiredValidators.filter(
    (validator) => !existingByTarget.has(validator.target),
  );
  if (missing.length > 0) {
    const insertPos = validatorInsertPos(source, handler);
    const text = missing
      .map((validator) => {
        requiredSchemas.add(validator.schema);
        return `  ${renderValidatorCall(zValidatorName, validator)},\n`;
      })
      .join('');
    edits.push({ start: insertPos, end: insertPos, text });
  }
};

/** Position to insert new validators before the trailing handler. */
const validatorInsertPos = (source: string, wrapper: ParsedHandler): number => {
  // A named trailing handler takes precedence over earlier inline middleware.
  const terminal = wrapper.args.at(-1);
  const handler =
    terminal?.type === 'Identifier' || terminal?.type === 'MemberExpression'
      ? terminal
      : findHandlerFunction(wrapper.args);
  if (handler) {
    // Insert at the handler's line start when it's on its own line; otherwise
    // (single-line `createHandlers(async (c) => {})`) insert right before it so
    // the validator isn't pushed to the start of the statement.
    const start = handler.start;
    return startsLine(source, start) ? lineStart(source, start) : start;
  }
  // No trailing handler found — insert just before the closing delimiter.
  return wrapper.argumentEnd - 1;
};

const removeArgumentEdit = (source: string, arg: Node): Edit => {
  const argStart = arg.start;
  const start = startsLine(source, argStart)
    ? lineStart(source, argStart)
    : argStart;

  const commaIdx = source.indexOf(',', arg.end);
  let end = commaIdx === -1 ? arg.end : commaIdx + 1;
  while (source[end] === ' ' || source[end] === '\t') end += 1;
  if (source.slice(end, end + 2) === '\r\n') end += 2;
  else if (source[end] === '\n') end += 1;

  return { start, end, text: '' };
};

const applyEdits = (source: string, edits: Edit[]): string => {
  let result = source;
  for (const edit of edits.toSorted(
    (a, b) => b.start - a.start || b.end - a.end,
  )) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
};

export interface ExtractedHandlerBody {
  body?: string;
  paramName?: string;
  functionName?: string;
  rawHandler?: string;
}

export const extractHandlerEntries = async (
  source: string,
): Promise<Map<string, ExtractedHandlerBody> | undefined> => {
  const program = parse(source)?.program;
  if (!program) return undefined;

  const entries = new Map<string, ExtractedHandlerBody>();
  for (const { name, args } of findHandlers(program)) {
    const terminal = classifyTerminalHandler(args, 'zValidator');
    if (!terminal) continue;
    if (terminal.kind === 'plain-fn') {
      const raw = source.slice(terminal.bodyRange[0], terminal.bodyRange[1]);
      entries.set(name, {
        body: terminal.isExpressionBody ? `\n  return ${raw};\n` : raw,
        paramName: terminal.paramName,
        functionName: terminal.functionName,
      });
    } else if (terminal.isInlineFunction) {
      entries.set(name, {
        rawHandler: source.slice(terminal.range[0], terminal.range[1]),
      });
    }
  }

  return entries;
};

/**
 * Extracts the inner body of each handler's `async (c) => { ... }` block, keyed
 * by handler name. Used by the `full` strategy to splice user bodies back into a
 * freshly-regenerated wrapper. Returns `undefined` when the source can't be
 * parsed — distinct from an empty map (parsed, no handlers) — so callers can
 * preserve the file instead of dropping its bodies.
 */
export const extractHandlerBodies = async (
  source: string,
): Promise<Map<string, string> | undefined> => {
  const entries = await extractHandlerEntries(source);
  if (!entries) return undefined;
  const bodies = new Map<string, string>();
  for (const [name, entry] of entries) {
    if (entry.body !== undefined) {
      bodies.set(name, entry.body);
    }
  }
  return bodies;
};
