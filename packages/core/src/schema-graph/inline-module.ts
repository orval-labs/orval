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

const IMPORT_CLAUSE = /^[ \t]*import\s+(?:type\s+)?([^;'"]+?)\s+from\s+['"]/gm;

// A declaration at the start of a line, which is where the generators put
// every constant, type and function of a module.
const DECLARATION =
  /^(?:export\s+)?(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|type|interface|enum|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm;

// The names an import clause binds, such as `A, { b as c, type D }`.
const getBoundNames = (clause: string): string[] =>
  clause
    .replaceAll(/[{}]/g, ',')
    .split(',')
    .flatMap((part) => {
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

// Blank out comments so import-like text inside them binds nothing, while
// leaving strings and regex literals (and the // in a path) alone. A slash
// opens a regex only where an expression can start, so division is not
// mistaken for one.
const stripComments = (content: string): string => {
  let out = '';
  let quote: string | undefined;
  let regexAllowed = true;
  let afterDot = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    const next = content[i + 1];
    if (quote) {
      out += c;
      if (c === '\\' && next) {
        out += next;
        i++;
      } else if (c === quote || (quote !== '`' && LINE_TERMINATORS.has(c))) {
        quote = undefined;
        regexAllowed = false;
      }
    } else if (c === "'" || c === '"' || c === '`') {
      quote = c;
      afterDot = false;
      out += c;
    } else if (c === '/' && next === '*') {
      const end = content.indexOf('*/', i + 2);
      const stop = end === -1 ? content.length : end + 2;
      out += content.slice(i, stop).replaceAll(/[^\n\r\u2028\u2029]/g, ' ');
      i = stop - 1;
    } else if (c === '/' && next === '/') {
      let stop = i;
      while (stop < content.length && !LINE_TERMINATORS.has(content[stop])) {
        stop++;
      }
      out += ' '.repeat(stop - i);
      i = stop - 1;
    } else if (c === '/' && regexAllowed) {
      let stop = i + 1;
      let inClass = false;
      let classChars = 0;
      while (stop < content.length && !LINE_TERMINATORS.has(content[stop])) {
        const ch = content[stop];
        if (ch === '\\') stop++;
        else if (ch === '[' && !inClass) {
          inClass = true;
          classChars = 0;
          if (content[stop + 1] === '^') stop++;
        } else if (ch === ']' && inClass && classChars > 0) inClass = false;
        else if (ch === '/' && !inClass) break;
        else if (inClass) classChars++;
        stop++;
      }
      if (content[stop] === '/') {
        stop++;
        while (stop < content.length && /[a-z]/i.test(content[stop])) stop++;
      }
      out += content.slice(i, stop);
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
    } else if (IDENTIFIER_START.test(c)) {
      let stop = i + 1;
      while (stop < content.length && IDENTIFIER_PART.test(content[stop])) {
        stop++;
      }
      const word = content.slice(i, stop);
      out += word;
      i = stop - 1;
      regexAllowed = !afterDot && REGEX_AFTER_KEYWORD.has(word);
      afterDot = false;
    } else if (/[0-9]/.test(c)) {
      let stop = i + 1;
      while (stop < content.length && /[\w$.]/.test(content[stop])) stop++;
      out += content.slice(i, stop);
      i = stop - 1;
      regexAllowed = false;
      afterDot = false;
    } else {
      out += c;
      if (/\s/.test(c)) {
        // Whitespace changes nothing about what can follow.
      } else if (c === '.' && next !== '.') {
        afterDot = true;
        regexAllowed = false;
      } else if ((c === '+' && next === '+') || (c === '-' && next === '-')) {
        out += next;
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
