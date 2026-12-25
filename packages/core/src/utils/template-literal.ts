/**
 * A lexer for the *source text* of a generated JavaScript template literal
 * (everything that goes between the backticks).
 *
 * Orval emits routes and URLs as template-literal source, mixing escaped
 * static text from the OpenAPI specification with `${...}` interpolations it
 * generates itself. Later passes need to rewrite only the interpolations
 * (URL-encoding a path parameter, rewriting it to an Angular signal call,
 * splitting a route into query-key segments) while leaving static text alone.
 *
 * Doing that with a regular expression is unsound: `\${foo}` is escaped static
 * text, `${foo}` is an interpolation, and `\\${foo}` is an escaped backslash
 * followed by a real interpolation. Character-adjacency lookbehinds such as
 * `(?<!\\)` get all three wrong for at least one input, and each new escaping
 * rule adds another way to get them wrong (#3703).
 *
 * This module replaces those heuristics with an actual scanner: it walks the
 * source once, consuming backslash escapes as indivisible pairs and matching
 * `${` to its closing `}` by brace depth (skipping over string literals inside
 * the expression). The result is an exact token list, so callers never have to
 * infer intent from neighbouring characters.
 */

export type TemplateLiteralPart =
  /** Static text, still in its escaped template-literal source form. */
  | { kind: 'literal'; source: string }
  /** The expression inside a `${...}` block, without the delimiters. */
  | { kind: 'expression'; source: string };

/**
 * Scans the expression that starts at `source[start]` (the `$` of a `${`) and
 * returns the index just past its closing `}`, or `-1` when the block is
 * unterminated. Nested braces and quoted strings inside the expression are
 * tracked so `${a ? '{' : '}'}` and `${ {a: 1}.a }` terminate correctly.
 */
function findExpressionEnd(source: string, start: number): number {
  let depth = 0;
  let index = start + 1; // at the `{`

  while (index < source.length) {
    const char = source[index];

    if (char === '\\') {
      index += 2;
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      index++;
      while (index < source.length && source[index] !== quote) {
        index += source[index] === '\\' ? 2 : 1;
      }
      // Skip the closing quote; if it is missing we fall out of the outer loop.
      index++;
      continue;
    }

    if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0) return index + 1;
    }

    index++;
  }

  return -1;
}

/**
 * Splits template-literal source into static and interpolated parts.
 *
 * Escapes are preserved verbatim in `literal` parts (the output is meant to be
 * spliced straight back into generated source), and an unterminated or
 * backslash-escaped `${` stays literal rather than being guessed at.
 */
export function parseTemplateLiteral(source: string): TemplateLiteralPart[] {
  const parts: TemplateLiteralPart[] = [];
  let literal = '';
  let index = 0;

  const flushLiteral = () => {
    if (literal) {
      parts.push({ kind: 'literal', source: literal });
      literal = '';
    }
  };

  while (index < source.length) {
    const char = source[index];

    // A backslash escape is one indivisible unit: `\${x}` is static text and
    // `\\${x}` is an escaped backslash followed by a real interpolation.
    if (char === '\\') {
      literal += source.slice(index, index + 2);
      index += 2;
      continue;
    }

    if (char === '$' && source[index + 1] === '{') {
      const end = findExpressionEnd(source, index);
      if (end !== -1) {
        flushLiteral();
        parts.push({
          kind: 'expression',
          source: source.slice(index + 2, end - 1),
        });
        index = end;
        continue;
      }
    }

    literal += char;
    index++;
  }

  flushLiteral();
  return parts;
}

/** Re-assembles parts produced by {@link parseTemplateLiteral} losslessly. */
export function stringifyTemplateLiteral(
  parts: readonly TemplateLiteralPart[],
): string {
  return parts
    .map((part) =>
      part.kind === 'literal' ? part.source : `\${${part.source}}`,
    )
    .join('');
}

/** The index just past the comment at `source[start]`, or `-1`. */
function findCommentEnd(source: string, start: number): number {
  const isLine = source.startsWith('//', start);
  if (!isLine && !source.startsWith('/*', start)) return -1;
  const end = source.indexOf(isLine ? '\n' : '*/', start + 2);
  if (end === -1) return source.length;
  return isLine ? end : end + 2;
}

// Enough to hold `return`, the character before it and a space.
const PRECEDING_CODE_LENGTH = 8;

/** Appends to the end of the code already read, which decides on a `/`. */
const appendPrecedingCode = (preceding: string, char: string): string =>
  char.trim() === ''
    ? preceding.endsWith(' ')
      ? preceding
      : `${preceding} `.slice(-PRECEDING_CODE_LENGTH)
    : (preceding + char).slice(-PRECEDING_CODE_LENGTH);

/**
 * Whether a `/` starts a regular expression rather than a division, judged by
 * the code before it. A postfix `++`, `--` or `!` ends a value.
 */
function isRegexStart(precedingCode: string): boolean {
  const preceding = precedingCode.trimEnd();
  if (/(?:\+\+|--|[\w$)\]]!)$/.test(preceding)) return false;
  return /(?:^|[(,=:[!&|?{;+\-*%~^<>]|(?:^|[^\w$.])(?:return|typeof))$/.test(
    preceding,
  );
}

/**
 * Scans the regular expression at `source[start]`. Its flags are left to the
 * caller, as they hold no quotes. An unterminated one ends at its line.
 */
function scanRegex(
  source: string,
  start: number,
): { end: number; isClosed: boolean } {
  let isInClass = false;
  let index = start + 1;
  while (index < source.length && source[index] !== '\n') {
    const char = source[index];
    if (char === '/' && !isInClass) return { end: index + 1, isClosed: true };
    if (char === '[') isInClass = true;
    else if (char === ']') isInClass = false;
    index += char === '\\' ? 2 : 1;
  }
  return { end: index, isClosed: false };
}

/**
 * Rewrites generated code outside its string literals, regular expressions
 * and comments. The expressions of a template literal are code as well; its
 * static text is not.
 */
export function mapCodeOutsideStrings(
  source: string,
  mapper: (code: string) => string,
): string {
  let result = '';
  let code = '';
  let index = 0;
  let noRegexBefore = 0;
  let precedingCode = '';

  while (index < source.length) {
    const quote = source[index];
    if (quote === '/') {
      let end = findCommentEnd(source, index);
      // A comment separates tokens like a space does.
      let skipped = ' ';
      if (end === -1 && index >= noRegexBefore && isRegexStart(precedingCode)) {
        skipped = '/';
        const regex = scanRegex(source, index);
        if (regex.isClosed) end = regex.end;
        // Not scanning the same line again keeps malformed input linear.
        else noRegexBefore = regex.end;
      }
      if (end !== -1) {
        result += mapper(code) + source.slice(index, end);
        code = '';
        precedingCode = appendPrecedingCode(precedingCode, skipped);
        index = end;
        continue;
      }
    }
    if (quote !== "'" && quote !== '"' && quote !== '`') {
      code += quote;
      precedingCode = appendPrecedingCode(precedingCode, quote);
      index++;
      continue;
    }

    const start = index + 1;
    let end = start;
    while (end < source.length && source[end] !== quote) {
      if (source[end] === '\\') {
        end += 2;
        continue;
      }
      const expressionEnd =
        quote === '`' && source.startsWith('${', end)
          ? findExpressionEnd(source, end)
          : -1;
      end = expressionEnd === -1 ? end + 1 : expressionEnd;
    }

    const text = source.slice(start, end);
    result += mapper(code) + quote;
    result +=
      quote === '`'
        ? mapTemplateExpressions(text, (expression) =>
            mapCodeOutsideStrings(expression, mapper),
          )
        : text;
    result += source.slice(end, end + 1);
    code = '';
    precedingCode = appendPrecedingCode(precedingCode, quote);
    index = end + 1;
  }

  return result + mapper(code);
}

/**
 * Rewrites every `${...}` expression in template-literal source, leaving
 * static text (including escaped `\${...}` sequences) untouched.
 *
 * Returning the expression unchanged is a no-op, so this is the safe
 * replacement for `route.replaceAll(TEMPLATE_TAG_REGEX, ...)`.
 */
export function mapTemplateExpressions(
  source: string,
  mapper: (expression: string) => string,
): string {
  return stringifyTemplateLiteral(
    parseTemplateLiteral(source).map((part) =>
      part.kind === 'expression'
        ? { kind: 'expression', source: mapper(part.source) }
        : part,
    ),
  );
}
