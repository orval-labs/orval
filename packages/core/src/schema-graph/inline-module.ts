import {
  generateImports,
  getReferencedIdentifiers,
} from '../generators/imports';
import type {
  GeneratorImport,
  NormalizedFormatTypeConfig,
  NormalizedOutputOptions,
  NormalizedOverrideOutput,
} from '../types';
import { escapeRegExp } from '../utils/string';

/** Whether `content` has an import declaration that binds `name`. */
export const createImportCheck =
  (content: string) =>
  (name: string): boolean =>
    new RegExp(
      String.raw`^[ \t]*import\s[^;]*?(?<![\w$])${escapeRegExp(name)}(?![\w$])[^;]*?\sfrom\s`,
      'm',
    ).test(stripComments(content));

// The clause may hold a string-named import, such as `{ "a-b" as c }`.
// It is matched word by word, so that a whitespace run splits only one way.
const IMPORT_CLAUSE =
  /^[ \t]*import\s+(?:type\s+)?((?:[^\s;'"]|'[^'\n]*'|"[^"\n]*")+(?:\s+(?:[^\s;'"]|'[^'\n]*'|"[^"\n]*")+)*?)\s+from\s+['"]/gm;

// A declaration at the start of a line, which is where the generators put
// every constant, type and function of a module.
const DECLARATION =
  /^(?:export\s+)?(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|type|interface|enum|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm;

// The names an import clause binds, such as `A, { b as c, type D }`.
// Commas inside a string-named import do not separate entries.
const splitClause = (clause: string): string[] => {
  const parts: string[] = [];
  let quote: string | undefined;
  let start = 0;
  for (let i = 0; i < clause.length; i++) {
    const c = clause[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === ',' || c === '{' || c === '}') {
      parts.push(clause.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(clause.slice(start));
  return parts;
};

const getBoundNames = (clause: string): string[] =>
  splitClause(clause).flatMap((part) => {
    const name = part
      .trim()
      .replace(/^type\s+/, '')
      .split(/\s+as\s+/)
      .pop()
      ?.trim();
    return name ? [name] : [];
  });

const LINE_TERMINATORS = new Set(['\n', '\r', '\u2028', '\u2029']);

// Keywords an expression, and so a regex literal, can follow.
const REGEX_AFTER_KEYWORD = new Set([
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

// Keywords whose parentheses a statement, and so a regex literal, can follow.
const PAREN_KEYWORD = new Set([
  'catch',
  'for',
  'if',
  'switch',
  'while',
  'with',
]);

const IDENTIFIER_START = /[\p{L}_$]/u;
const IDENTIFIER_PART = /[\p{L}\p{N}_$]/u;

// Blank out comments and the contents of string and template literals, so
// import-like text inside them binds nothing, while leaving the delimiters
// (an import path still reads as a string) and regex literals alone. A slash
// opens a regex only where an expression can start, so division is not
// mistaken for one. By default template expressions are blanked with the
// literal. Keep them when looking for calls such as path parameter encoders.
const blank = (segment: string): string =>
  segment.replaceAll(/[^\n\r\u2028\u2029]/g, ' ');

// The end of the quoted string starting at `start`, exclusive. Raw
// U+2028/U+2029 are valid inside a string; only CR and LF end it early.
// A backslash line continuation, CRLF included, is one escape.
const scanString = (content: string, start: number): number => {
  const quote = content[start];
  let i = start + 1;
  while (i < content.length) {
    const c = content[i];
    if (c === quote) return i + 1;
    if (c === '\n' || c === '\r') return i;
    if (c === '\\') {
      i++;
      if (content[i] === '\r' && content[i + 1] === '\n') i += 2;
      else if (i < content.length) i++;
    } else i++;
  }
  return i;
};

// The end of the regex literal starting at `start`, exclusive, flags
// included. The first unescaped `]` closes a class, even an empty one
// such as `[]`, `[^]` or `[\d]`.
const scanRegex = (
  content: string,
  start: number,
): { stop: number; closed: boolean } => {
  let i = start + 1;
  let inClass = false;
  while (i < content.length && !LINE_TERMINATORS.has(content[i])) {
    const c = content[i];
    if (c === '\\') i++;
    else if (c === '[' && !inClass) inClass = true;
    else if (c === ']' && inClass) inClass = false;
    else if (c === '/' && !inClass) break;
    i++;
  }
  if (content[i] !== '/') return { stop: i, closed: false };
  i++;
  while (i < content.length && /[a-z]/i.test(content[i])) i++;
  return { stop: i, closed: true };
};

type Frame = { kind: 'template' } | { kind: 'expression'; depth: number };

/**
 * Blank comments and literal contents when looking for generated code
 * references. With `keepTemplateExpressions`, code that ends in an open literal
 * is returned as it is: the scan lost track, and a name it blanked by mistake
 * would look unused.
 */
export const stripComments = (
  content: string,
  { keepTemplateExpressions = false } = {},
): string => {
  let out = '';
  const stack: Frame[] = [];
  // Whether each open brace is an object literal or a statement block.
  // A slash after an object divides (`<number>{} / 2`); a regex statement
  // can follow a block (`if (x) {} /re/.test(y)`).
  const braces: ('object' | 'block')[] = [];
  // Whether each open paren heads a control statement, after which a
  // regex statement can follow (`if (x) /re/.test(y)`), and whether it
  // heads a for statement, where `of` is a keyword an expression can
  // follow (`for (const x of /re/.source)`).
  const parens: {
    control: boolean;
    forHead: boolean;
    separatorSeen: boolean;
    braceDepth: number;
    bracketDepth: number;
  }[] = [];
  let brackets = 0;
  let regexAllowed = true;
  let afterDot = false;
  let prev: string | undefined;
  let prevPrev: string | undefined;
  let prevAfterDot = false;
  let hasOpenLiteral = false;
  const ternary: number[] = [];
  const classifyBrace = (): 'object' | 'block' => {
    if (
      prev === undefined ||
      prev === ';' ||
      prev === '{' ||
      prev === '}' ||
      prev === ')' ||
      prev === '=>' ||
      prev === 'value' ||
      prev === ']' ||
      prev === 'else' ||
      prev === 'do' ||
      prev === 'try' ||
      prev === 'finally' ||
      prev === 'catch'
    ) {
      return 'block';
    }
    if (prev === ':') return braces.at(-1) === 'object' ? 'object' : 'block';
    // After an identifier a brace opens a class, function or import
    // clause; after an operator or expression keyword it is an object.
    if (/^[A-Za-z_$][\w$]*$/.test(prev) && !REGEX_AFTER_KEYWORD.has(prev)) {
      return 'block';
    }
    return 'object';
  };
  const emit = (segment: string) => {
    const inLiteral = keepTemplateExpressions
      ? stack.at(-1)?.kind === 'template'
      : stack.length > 0;
    out += inLiteral ? blank(segment) : segment;
  };
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    const next = content[i + 1];
    const top = stack.at(-1);
    if (top?.kind === 'template') {
      if (c === '\\' && next) {
        emit(content.slice(i, i + 2));
        i++;
      } else if (c === '`') {
        stack.pop();
        out += stack.length > 0 ? ' ' : '`';
        regexAllowed = false;
        afterDot = false;
        prev = 'value';
      } else if (c === '$' && next === '{') {
        emit('${');
        stack.push({ kind: 'expression', depth: 1 });
        regexAllowed = true;
        afterDot = false;
        prev = '${';
        i++;
      } else {
        emit(c);
      }
    } else if (c === "'" || c === '"') {
      const stop = scanString(content, i);
      const segment = content.slice(i, stop);
      const closed = segment.length > 1 && segment.endsWith(c);
      if (!closed) hasOpenLiteral = true;
      emit(
        closed
          ? c +
              blank(segment.slice(1, -1)).replaceAll(/[\u2028\u2029]/g, ' ') +
              c
          : c + blank(segment.slice(1)).replaceAll(/[\u2028\u2029]/g, ' '),
      );
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
      prev = 'value';
    } else if (c === '`') {
      out += stack.length > 0 ? ' ' : '`';
      stack.push({ kind: 'template' });
      afterDot = false;
    } else if (c === '/' && next === '*') {
      const end = content.indexOf('*/', i + 2);
      const stop = end === -1 ? content.length : end + 2;
      out += blank(content.slice(i, stop));
      i = stop - 1;
    } else if (c === '/' && next === '/') {
      let stop = i;
      while (stop < content.length && !LINE_TERMINATORS.has(content[stop])) {
        stop++;
      }
      out += blank(content.slice(i, stop));
      i = stop - 1;
    } else if (c === '/' && regexAllowed) {
      const { stop, closed } = scanRegex(content, i);
      if (!closed) hasOpenLiteral = true;
      emit(content.slice(i, stop));
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
      prev = 'value';
    } else if (IDENTIFIER_START.test(c)) {
      let stop = i + 1;
      while (stop < content.length && IDENTIFIER_PART.test(content[stop])) {
        stop++;
      }
      const word = content.slice(i, stop);
      emit(word);
      i = stop - 1;
      // The `of` of a for head follows the loop variable or pattern, so
      // an expression, and a regex literal, can follow it. Only the first
      // separator counts: an identifier or member named `of` divides
      // instead (`of / 2`, `x.of / 2`, `for (const x of of / 2)`), as
      // does `of` opening a classic for head (`for (of / 2;;)`). A loop
      // variable named `of` is not the separator either
      // (`for (const of of /"/.source)`), but `using` alone is the loop
      // variable (`for (using of /"/.source)`), unlike `await using`,
      // where `of` can be the variable name.
      const frame = parens.at(-1);
      const binding =
        !prevAfterDot &&
        (prev === 'const' ||
          prev === 'let' ||
          prev === 'var' ||
          (prev === 'using' && prevPrev === 'await'));
      const separator =
        !afterDot &&
        !binding &&
        frame?.forHead === true &&
        !frame.separatorSeen &&
        frame.braceDepth === braces.length &&
        frame.bracketDepth === brackets &&
        prev !== undefined &&
        (/^[A-Za-z_$][\w$]*$/.test(prev) || prev === ']' || prev === '}');
      const forOf = word === 'of' && separator;
      if (separator && (word === 'of' || word === 'in')) {
        frame.separatorSeen = true;
      }
      regexAllowed = !afterDot && (REGEX_AFTER_KEYWORD.has(word) || forOf);
      prevPrev = prev;
      // A method can have the name of a statement (`list.with(0, 1) / 2`).
      if (afterDot && PAREN_KEYWORD.has(word)) prev = 'value';
      // `for await (...)` heads a statement as `for (...)` does.
      else if (word !== 'await' || prev !== 'for') prev = word;
      prevAfterDot = afterDot;
      afterDot = false;
    } else if (/[0-9]/.test(c)) {
      let stop = i + 1;
      while (stop < content.length && /[\w$.]/.test(content[stop])) stop++;
      emit(content.slice(i, stop));
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
      prev = 'value';
    } else {
      emit(c);
      if (c === '{') {
        braces.push(classifyBrace());
        if (top?.kind === 'expression') top.depth++;
        regexAllowed = true;
        afterDot = false;
        prev = '{';
      } else if (c === '}') {
        if (top?.kind === 'expression' && top.depth === 1) {
          // The brace closing a template expression; the template is a
          // value, so a slash after it divides.
          top.depth = 0;
          stack.pop();
          regexAllowed = false;
          prev = 'value';
        } else {
          if (top?.kind === 'expression') top.depth--;
          regexAllowed = braces.pop() === 'block';
          prev = '}';
        }
        afterDot = false;
      } else if (/\s/.test(c)) {
        // Whitespace changes nothing about what can follow.
      } else if (c === '(') {
        parens.push({
          control: prev !== undefined && PAREN_KEYWORD.has(prev),
          forHead: prev === 'for',
          separatorSeen: false,
          braceDepth: braces.length,
          bracketDepth: brackets,
        });
        regexAllowed = true;
        afterDot = false;
        prev = '(';
      } else if (c === ')') {
        regexAllowed = parens.pop()?.control ?? false;
        afterDot = false;
        prev = ')';
      } else if (c === '=' && next === '>') {
        emit(next);
        i++;
        regexAllowed = true;
        afterDot = false;
        prev = '=>';
      } else if (c === '?' && next !== '.' && next !== '?') {
        ternary.push(braces.length);
        regexAllowed = true;
        afterDot = false;
        prev = '?';
      } else if (c === ':') {
        if (ternary.at(-1) === braces.length) {
          ternary.pop();
          prev = '?:';
        } else prev = ':';
        regexAllowed = true;
        afterDot = false;
      } else if (c === '.' && next !== '.') {
        afterDot = true;
        regexAllowed = false;
        prev = '.';
      } else if (c === '[') {
        brackets++;
        regexAllowed = true;
        afterDot = false;
        prev = c;
      } else if (c === ']') {
        brackets = Math.max(0, brackets - 1);
        regexAllowed = false;
        afterDot = false;
        prev = c;
      } else if ((c === '+' && next === '+') || (c === '-' && next === '-')) {
        emit(next);
        i++;
        regexAllowed = false;
        afterDot = false;
        prev = 'value';
      } else if (
        c === '!' &&
        next !== '=' &&
        !regexAllowed &&
        prev !== 'of' &&
        /[\p{L}\p{N}_$)\]!]/u.test(content[i - 1])
      ) {
        // A `!` right after a value asserts that it is not null. After the
        // `of` of a loop it negates.
        afterDot = false;
        prev = 'value';
      } else {
        regexAllowed = c !== ']';
        afterDot = false;
        prev = c;
      }
    }
  }
  return keepTemplateExpressions && (hasOpenLiteral || stack.length > 0)
    ? content
    : out;
};

/**
 * The names the module scope of `content` holds: the ones its imports bind and
 * the ones it declares at the start of a line. A generator reads them to keep
 * the names it adds from clashing.
 */
export const getModuleIdentifiers = (content: string): Set<string> => {
  const code = stripComments(content);
  return new Set([
    ...[...code.matchAll(IMPORT_CLAUSE)].flatMap(([, clause]) =>
      getBoundNames(clause),
    ),
    ...[...code.matchAll(DECLARATION)].map(([, name]) => name),
  ]);
};

/** The `formatType` imports referenced by the generated code, as values. */
export const getReferencedFormatTypeImports = (
  code: string,
  override: Pick<NormalizedOverrideOutput, 'formatType'>,
  pick: (config: NormalizedFormatTypeConfig) => (GeneratorImport | undefined)[],
): GeneratorImport[] => {
  if (!override.formatType) return [];
  const identifiers = getReferencedIdentifiers(
    stripComments(code, { keepTemplateExpressions: true }),
  );
  return Object.values(override.formatType)
    .flatMap((config) => (config ? pick(config) : []))
    .filter((imp): imp is GeneratorImport => !!imp && identifiers.has(imp.name))
    .map((imp) => ({ ...imp, values: true }));
};

interface InlineModule {
  // The constants, which are scanned for the imports they need.
  components: string;
  // Written after the components, without a scan for imports.
  appendix?: string;
  output: Pick<NormalizedOutputOptions, 'override'>;
  // The part of the module written before the components.
  precedingContent: string;
  // The `formatType` imports the components may reference.
  pick: (config: NormalizedFormatTypeConfig) => (GeneratorImport | undefined)[];
  // The library's import line, empty when the module has it already.
  libraryImport: (isImported: (name: string) => boolean) => string;
}

/** The components below the imports they need that the module lacks. */
export const withInlineImports = (module: InlineModule): string => {
  const { components, output, pick, appendix } = module;
  const isImported = createImportCheck(module.precedingContent);
  const formatTypeImports = getReferencedFormatTypeImports(
    components,
    output.override,
    pick,
  ).filter(({ name }) => !isImported(name));
  const imports = [
    module.libraryImport(isImported),
    generateImports({ imports: formatTypeImports }),
  ]
    .filter(Boolean)
    .join('\n');
  return `${imports ? `${imports}\n\n` : ''}${components}\n\n${appendix ? `${appendix}\n\n` : ''}`;
};
