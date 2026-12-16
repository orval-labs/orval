import { generateImports } from '../generators/imports';
import { getReferencedFormatTypeImports } from '../getters/scalar';
import type {
  GeneratorImport,
  NormalizedFormatTypeConfig,
  NormalizedOutputOptions,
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
const IMPORT_CLAUSE =
  /^[ \t]*import\s+(?:type\s+)?((?:[^;'"]|'[^'\n]*'|"[^"\n]*")+?)\s+from\s+['"]/gm;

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

const IDENTIFIER_START = /[\p{L}_$]/u;
const IDENTIFIER_PART = /[\p{L}\p{N}_$]/u;

// Blank out comments and the contents of string and template literals, so
// import-like text inside them binds nothing, while leaving the delimiters
// (an import path still reads as a string) and regex literals alone. A slash
// opens a regex only where an expression can start, so division is not
// mistaken for one. Template expressions are blanked with the literal, but
// their braces, strings, comments and regexes are still tracked so a nested
// template or a `}` in a string does not end the literal early.
const blank = (segment: string): string =>
  segment.replaceAll(/[^\n\r\u2028\u2029]/g, ' ');

// The end of the quoted string starting at `start`, exclusive.
const scanString = (content: string, start: number): number => {
  const quote = content[start];
  let i = start + 1;
  while (i < content.length && !LINE_TERMINATORS.has(content[i])) {
    if (content[i] === '\\') i++;
    else if (content[i] === quote) return i + 1;
    i++;
  }
  return i;
};

// The end of the regex literal starting at `start`, exclusive, flags
// included. A `]` right after `[` or `[^` is a class member, not the close.
const scanRegex = (content: string, start: number): number => {
  let i = start + 1;
  let inClass = false;
  let classChars = 0;
  while (i < content.length && !LINE_TERMINATORS.has(content[i])) {
    const c = content[i];
    if (c === '\\') i++;
    else if (c === '[' && !inClass) {
      inClass = true;
      classChars = 0;
      if (content[i + 1] === '^') i++;
    } else if (c === ']' && inClass && classChars > 0) inClass = false;
    else if (c === '/' && !inClass) break;
    else if (inClass) classChars++;
    i++;
  }
  if (content[i] !== '/') return i;
  i++;
  while (i < content.length && /[a-z]/i.test(content[i])) i++;
  return i;
};

type Frame = { kind: 'template' } | { kind: 'expression'; depth: number };

const stripComments = (content: string): string => {
  let out = '';
  const stack: Frame[] = [];
  let regexAllowed = true;
  let afterDot = false;
  // Inside a template literal everything is blanked; at module level the
  // code itself is kept.
  const emit = (segment: string) => {
    out += stack.length > 0 ? blank(segment) : segment;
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
      } else if (c === '$' && next === '{') {
        emit('${');
        stack.push({ kind: 'expression', depth: 1 });
        regexAllowed = true;
        afterDot = false;
        i++;
      } else {
        emit(c);
      }
    } else if (c === "'" || c === '"') {
      const stop = scanString(content, i);
      const segment = content.slice(i, stop);
      const closed = segment.length > 1 && segment.endsWith(c);
      emit(
        closed
          ? c + blank(segment.slice(1, -1)) + c
          : c + blank(segment.slice(1)),
      );
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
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
      const stop = scanRegex(content, i);
      emit(content.slice(i, stop));
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
    } else if (IDENTIFIER_START.test(c)) {
      let stop = i + 1;
      while (stop < content.length && IDENTIFIER_PART.test(content[stop])) {
        stop++;
      }
      const word = content.slice(i, stop);
      emit(word);
      i = stop - 1;
      regexAllowed = !afterDot && REGEX_AFTER_KEYWORD.has(word);
      afterDot = false;
    } else if (/[0-9]/.test(c)) {
      let stop = i + 1;
      while (stop < content.length && /[\w$.]/.test(content[stop])) stop++;
      emit(content.slice(i, stop));
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
    } else {
      emit(c);
      if (top?.kind === 'expression' && (c === '{' || c === '}')) {
        top.depth += c === '{' ? 1 : -1;
        if (top.depth === 0) stack.pop();
        // A slash after a closing brace divides, as in `${ { a: 1 }.a / 2 }`.
        regexAllowed = c === '{';
        afterDot = false;
      } else if (/\s/.test(c)) {
        // Whitespace changes nothing about what can follow.
      } else if (c === '.' && next !== '.') {
        afterDot = true;
        regexAllowed = false;
      } else if ((c === '+' && next === '+') || (c === '-' && next === '-')) {
        emit(next);
        i++;
        regexAllowed = false;
        afterDot = false;
      } else {
        regexAllowed = c !== ')' && c !== ']';
        afterDot = false;
      }
    }
  }
  return out;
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
