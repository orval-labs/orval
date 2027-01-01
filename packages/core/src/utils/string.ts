import { keyword } from 'esutils';

import type { NormalizedOverrideOutput } from '../types';
import {
  isBoolean,
  isFunction,
  isNumber,
  isObject,
  isString,
} from './assertion';

/**
 * Renders a document-supplied `const` or enum member as an inert literal.
 *
 * A schema's declared `type` and the value its `const` carries both come from
 * the document and nothing makes them agree, so the branch has to be on the
 * value's own JavaScript type. Deciding from the declared type instead lets an
 * `object`-typed schema carry a string payload that is spliced in raw and then
 * evaluated as an expression when the generated module loads.
 *
 * @param value - The value to render. Any JSON-representable value.
 * @returns A literal that stays inert in both value and type position.
 * @example
 * toJsLiteral("it's") // returns "'it\\'s'"
 * toJsLiteral(42) // returns "42"
 * toJsLiteral({ a: 1 }) // returns '{"a":1}'
 */
export function toJsLiteral(value: unknown): string {
  if (isString(value)) {
    return `'${jsStringLiteralEscape(value)}'`;
  }

  // `Number.isFinite` because YAML spells `NaN` and `Infinity` as scalars and
  // neither is a legal TypeScript literal type; `JSON.stringify` renders both
  // as `null`, which is inert and valid wherever this lands.
  if ((isNumber(value) && Number.isFinite(value)) || isBoolean(value)) {
    return String(value);
  }

  return toStructuralLiteral(value);
}

type LiteralTypeOptions = Pick<
  NormalizedOverrideOutput,
  'useReadonly' | 'useReadonlyArrays' | 'suppressReadonlyModifier'
>;

/** Render a const in type position, where object and tuple modifiers are independent. */
export function toTypeLiteral(
  value: unknown,
  options: LiteralTypeOptions,
  schemaReadOnly = false,
): string {
  return Array.isArray(value) || isObject(value)
    ? toStructuralLiteral(value, options, schemaReadOnly)
    : toJsLiteral(value);
}

/**
 * `JSON.stringify` for structural values, except that `__proto__` is emitted as
 * a computed key.
 *
 * A document parsed with `JSON.parse` can carry a real own `__proto__`
 * property, and `JSON.stringify` renders it as a plain key. In an object
 * literal that key is the prototype setter, not a data property (Annex B.3.1),
 * so the constant would silently lose the property and take the document's
 * value as its prototype instead. `['__proto__']` is the only form that stays
 * an own property, and it is valid in type position as well as value position.
 *
 * Without type modifiers, output is byte-identical to `JSON.stringify` for
 * values without a `__proto__` key.
 */
function toStructuralLiteral(
  value: unknown,
  options?: LiteralTypeOptions,
  schemaReadOnly = false,
): string {
  if (Array.isArray(value)) {
    const readonly =
      options?.useReadonlyArrays ||
      (schemaReadOnly &&
        options?.useReadonly &&
        !options.suppressReadonlyModifier);
    return `${readonly ? 'readonly ' : ''}[${value.map((item) => toStructuralLiteral(item, options)).join(',')}]`;
  }

  if (isObject(value)) {
    const entries = Object.entries(value)
      // `JSON.stringify` omits keys whose value is `undefined`; match it.
      .filter(([, entryValue]) => entryValue !== undefined)
      .map(([key, entryValue]) => {
        const serializedKey = JSON.stringify(key);
        const safeKey =
          key === '__proto__' ? `[${serializedKey}]` : serializedKey;
        return `${options?.useReadonly ? 'readonly ' : ''}${safeKey}:${toStructuralLiteral(entryValue, options)}`;
      });
    return `{${entries.join(',')}}`;
  }

  return JSON.stringify(value);
}

/**
 * Converts data to a string representation suitable for code generation.
 * Handles strings, numbers, booleans, functions, arrays, and objects.
 *
 * @param data - The data to stringify. Can be a string, array, object, number, boolean, function, null, or undefined.
 * @returns A string representation of the data, `null` for null, or undefined if data is undefined.
 * @example
 * stringify('hello') // returns "'hello'"
 * stringify(42) // returns "42"
 * stringify([1, 2, 3]) // returns "[1, 2, 3]"
 * stringify({ a: 1, b: 'test' }) // returns "{ a: 1, b: 'test', }"
 */
export function stringify(data?: unknown): string | undefined {
  if (data === undefined) {
    return;
  }

  if (data === null) {
    return 'null';
  }

  if (isString(data)) {
    return `'${jsStringLiteralEscape(data)}'`;
  }

  if (isNumber(data) || isBoolean(data) || isFunction(data)) {
    return String(data);
  }

  if (Array.isArray(data)) {
    return `[${data.map((item: unknown) => stringify(item as string | unknown[] | Record<string, unknown>)).join(', ')}]`;
  }

  const entries = Object.entries(data);
  // An empty object must still be a literal: returning '' left a hole in the
  // enclosing literal, e.g. a `{ items: {} }` default became `{ items: , }`.
  if (entries.length === 0) {
    return '{}';
  }

  let result = '';
  for (const [index, [key, value]] of entries.entries()) {
    const strValue = stringify(
      value as string | unknown[] | Record<string, unknown>,
    );
    // `__proto__` must be emitted as a computed key, otherwise the object
    // literal sets the prototype instead of creating a data property (this
    // holds for both the bare and quoted forms, per Annex B.3.1).
    // Non-identifier keys (dashes, spaces, quotes) must be quoted to stay valid
    // TS, and escaped in case the key itself contains a quote or backslash.
    const safeKey =
      key === '__proto__'
        ? `['${jsStringLiteralEscape(key)}']`
        : keyword.isIdentifierNameES5(key)
          ? key
          : `'${jsStringLiteralEscape(key)}'`;
    if (entries.length === 1) {
      result = `{ ${safeKey}: ${strValue}, }`;
    } else if (!index) {
      result = `{ ${safeKey}: ${strValue}, `;
    } else if (entries.length - 1 === index) {
      result += `${safeKey}: ${strValue}, }`;
    } else {
      result += `${safeKey}: ${strValue}, `;
    }
  }
  return result;
}

/**
 * Sanitizes a string value by removing or replacing special characters and ensuring
 * it conforms to JavaScript identifier naming rules if needed.
 *
 * @param value - The string value to sanitize.
 * @param options - Configuration options for sanitization:
 *   - `whitespace` - Replacement string for whitespace characters, or `true` to keep them.
 *   - `underscore` - Replacement string for underscores, or `true` to keep them.
 *   - `dot` - Replacement string for dots, or `true` to keep them.
 *   - `dash` - Replacement string for dashes, or `true` to keep them.
 *   - `es5keyword` - If true, prefixes the value with underscore if it's an ES5 keyword.
 *   - `es5IdentifierName` - If true, ensures the value is a valid ES5 identifier name.
 *   - `special` - If true, preserves special characters that would otherwise be removed.
 * @returns The sanitized string value.
 * @example
 * sanitize('hello-world', { dash: '_' }) // returns "hello_world"
 * sanitize('class', { es5keyword: true }) // returns "_class"
 * sanitize('123abc', { es5IdentifierName: true }) // returns "N123abc"
 */
export function sanitize(
  value: string,
  options?: {
    whitespace?: string | true;
    underscore?: string | true;
    dot?: string | true;
    dash?: string | true;
    es5keyword?: boolean;
    es5IdentifierName?: boolean;
    special?: boolean;
  },
) {
  const {
    whitespace = '',
    underscore = '',
    dot = '',
    dash = '',
    es5keyword = false,
    es5IdentifierName = false,
    special = false,
  } = options ?? {};
  let newValue = value;

  if (!special) {
    newValue = newValue.replaceAll(/[!"`'#%&,:;<>=@{}~$()*+/\\?[\]^|]/g, '');
  }

  if (whitespace !== true) {
    newValue = newValue.replaceAll(/[\s]/g, whitespace);
  }

  if (underscore !== true) {
    newValue = newValue.replaceAll(/['_']/g, underscore);
  }

  if (dot !== true) {
    newValue = newValue.replaceAll(/[.]/g, dot);
  }

  if (dash !== true) {
    newValue = newValue.replaceAll(/[-]/g, dash);
  }

  if (es5keyword) {
    newValue = keyword.isKeywordES5(newValue, true) ? `_${newValue}` : newValue;
  }

  if (es5IdentifierName) {
    if (/^[0-9]/.test(newValue)) {
      newValue = `N${newValue}`;
    } else {
      newValue = keyword.isIdentifierNameES5(newValue)
        ? newValue
        : `_${newValue}`;
    }
  }

  return newValue;
}

/**
 * Converts an array of objects to a comma-separated string representation.
 * Optionally extracts a nested property from each object using a dot-notation path.
 *
 * @param props - Array of objects to convert to string.
 * @param path - Optional dot-notation path to extract a property from each object (e.g., "user.name").
 * @returns A comma-separated string of values, with each value on a new line indented.
 * @example
 * toObjectString([{ name: 'John' }, { name: 'Jane' }], 'name')
 * // returns "John,\n    Jane,"
 * toObjectString(['a', 'b', 'c'])
 * // returns "a,\n    b,\n    c,"
 */
export function toObjectString<T>(props: T[], path?: keyof T) {
  if (props.length === 0) {
    return '';
  }

  const arrayOfString = isString(path)
    ? props.map((prop) => {
        let obj: unknown = prop;
        for (const key of path.split('.')) {
          obj =
            obj && (isObject(obj) || Array.isArray(obj))
              ? (obj as Record<string, unknown>)[key]
              : undefined;
        }
        return obj as string;
      })
    : props;

  return arrayOfString.join(',\n    ') + ',';
}

const NUMBERS = {
  '0': 'zero',
  '1': 'one',
  '2': 'two',
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '7': 'seven',
  '8': 'eight',
  '9': 'nine',
};

/**
 * Converts a number to its word representation by translating each digit to its word form.
 *
 * @param num - The number to convert to words.
 * @returns A string containing the word representation of each digit concatenated together.
 * @example
 * getNumberWord(123) // returns "onetwothree"
 * getNumberWord(42) // returns "fourtwo"
 */
export function getNumberWord(num: number) {
  // oxlint-disable-next-line typescript/no-misused-spread -- digits 0-9 only, no unicode concerns
  const arrayOfNumber = [...num.toString()] as (keyof typeof NUMBERS)[];
  return arrayOfNumber.reduce((acc, n) => acc + NUMBERS[n], '');
}

/**
 * Escapes a specific character in a string by prefixing all of its occurrences with a backslash.
 *
 * @param str - The string to escape, or null.
 * @param char - The character to escape. Defaults to single quote (').
 * @returns The escaped string, or null if the input is null.
 * @example
 * escape("don't") // returns "don\'t"
 * escape("it's John's") // returns "it\'s John\'s"
 * escape('say "hello"', '"') // returns 'say \\"hello\\"'
 * escape("a'''b", "'") // returns "a\'\'\'b"
 */
export function escape(str: string | null, char = "'") {
  return str?.replaceAll(char, `\\${char}`);
}

/**
 * Escapes regular expression metacharacters in a string so it can be safely
 * embedded inside a RegExp pattern.
 *
 * @param value - The raw string value to escape for regex usage.
 * @returns The escaped string.
 * @example
 * escapeRegExp('foo$bar') // returns 'foo\\$bar'
 */
export function escapeRegExp(value: string) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * The RegExp source of a schema's `pattern`. A slash belongs to the pattern,
 * as in `^https?://`, unless an unescaped one at each end delimits it.
 *
 * @example
 * getPatternSource('/^[a-z]+$/') // returns "^[a-z]+$"
 * getPatternSource('^https?://') // returns "^https?://"
 */
export function getPatternSource(pattern: string) {
  return /^\/((?:[^\\]|\\.)+)\/$/s.exec(pattern)?.[1] ?? pattern;
}

/**
 * Escape all characters not included in SingleStringCharacters and
 * DoubleStringCharacters on
 * http://www.ecma-international.org/ecma-262/5.1/#sec-7.8.4
 *
 * Based on https://github.com/joliss/js-string-escape/blob/master/index.js
 *
 * @param input String to escape
 */
export function jsStringEscape(input: string) {
  return input.replaceAll(/["'\\\n\r\u2028\u2029/*]/g, (character) => {
    switch (character) {
      case '"':
      case "'":
      case '\\':
      case '/':
      case '*': {
        return '\\' + character;
      }
      // Four possible LineTerminator characters need to be escaped:
      case '\n': {
        return String.raw`\n`;
      }
      case '\r': {
        return String.raw`\r`;
      }
      case '\u2028': {
        return String.raw`\u2028`;
      }
      case '\u2029': {
        return String.raw`\u2029`;
      }
      default: {
        return '';
      }
    }
  });
}

/**
 * Escape a string for embedding inside a single-quoted JS string literal.
 *
 * Unlike {@link jsStringEscape}, this escapes only what a string literal
 * actually needs: backslashes, single quotes, and line terminators. It
 * deliberately does NOT escape `/` or `*`, which are meaningless inside a
 * string literal, so escaping them produces "useless escapes" that round-trip
 * to the same value but trip ESLint's `no-useless-escape` in generated code
 * (e.g. RegExp pattern literals, see #3337).
 *
 * Use {@link jsStringEscape} instead when the value is embedded in a JS comment,
 * where the comment delimiters must be neutralized.
 *
 * @param input String to escape
 */
export function jsStringLiteralEscape(input: string) {
  return input.replaceAll(/['\\\n\r\u2028\u2029]/g, (character) => {
    switch (character) {
      case "'":
      case '\\': {
        return '\\' + character;
      }
      case '\n': {
        return String.raw`\n`;
      }
      case '\r': {
        return String.raw`\r`;
      }
      case '\u2028': {
        return String.raw`\u2028`;
      }
      case '\u2029': {
        return String.raw`\u2029`;
      }
      default: {
        return '';
      }
    }
  });
}

/**
 * Deduplicates a TypeScript union type string.
 * Handles types like "A | B | B" → "A | B" and "null | null" → "null".
 * Only splits on top-level | (not inside {} () [] <> or string literals).
 */
export function dedupeUnionType(unionType: string): string {
  return splitUnionType(unionType).join(' | ');
}

export function splitUnionType(unionType: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quote = ''; // current open quote char, or '' if outside string
  let escaped = false; // true if previous char was unescaped \ inside string

  for (let i = 0; i < unionType.length; i++) {
    const c = unionType[i];

    // Copy a /* ... */ comment through untouched, so quotes, brackets and | inside
    // JSDoc (e.g. "the event's ID") are never read as code.
    if (!quote && c === '/' && unionType[i + 1] === '*') {
      const end = unionType.indexOf('*/', i + 2);
      const stop = end < 0 ? unionType.length : end + 2;
      current += unionType.slice(i, stop);
      i = stop - 1;
      continue;
    }

    if (!escaped && (c === "'" || c === '"' || c === '`')) {
      if (!quote) quote = c;
      else if (quote === c) quote = '';
    }

    if (!quote) {
      if ('{([<'.includes(c)) depth++;
      if ('})]>'.includes(c)) depth--;
      if (c === '|' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += c;
    escaped = !!quote && !escaped && c === '\\';
  }
  if (current.trim()) parts.push(current.trim());

  return [...new Set(parts)];
}
