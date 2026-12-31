import { describe, expect, it } from 'vite-plus/test';

import {
  dedupeUnionType,
  escape,
  escapeRegExp,
  getPatternSource,
  jsStringEscape,
  jsStringLiteralEscape,
  stringify,
  toJsLiteral,
  toTypeLiteral,
} from './string';

describe('dedupeUnionType', () => {
  describe('edge cases', () => {
    it('should handle empty string', () => {
      expect(dedupeUnionType('')).toBe('');
    });

    it('should handle single type', () => {
      expect(dedupeUnionType('Pet')).toBe('Pet');
    });

    it('should handle whitespace variations', () => {
      expect(dedupeUnionType('Pet|Pet')).toBe('Pet');
      expect(dedupeUnionType('Pet  |  Pet')).toBe('Pet');
      expect(dedupeUnionType('  Pet | Pet  ')).toBe('Pet');
    });

    it('should preserve order when removing duplicates', () => {
      expect(dedupeUnionType('A | B | A | C | B')).toBe('A | B | C');
    });
  });

  describe('comments', () => {
    const member = (eventType: string) =>
      `({\n  /** The event's ID. */\n  id: string;\n  team_id?: string | null;\n}) & {\n  event_type: '${eventType}';\n}`;

    it('should keep members whole when their JSDoc has an apostrophe', () => {
      const union = [
        member('a.created'),
        member('b.created'),
        member('a.created'),
      ].join(' | ');

      expect(dedupeUnionType(union)).toBe(
        [member('a.created'), member('b.created')].join(' | '),
      );
    });

    it('should never split on a | inside a comment', () => {
      expect(
        dedupeUnionType('/** a | b */ A | /** a | b */ B | /** a | b */ B'),
      ).toBe('/** a | b */ A | /** a | b */ B');
    });

    it('should ignore a bracket or a double quote inside a comment', () => {
      const withComment = '{ /** a <\' b, "1) first */ x: string | null }';

      expect(dedupeUnionType(`${withComment} | ${withComment}`)).toBe(
        withComment,
      );
    });

    it('should handle an empty or unterminated comment', () => {
      expect(dedupeUnionType('/**/ A | /**/ A')).toBe('/**/ A');
      expect(dedupeUnionType('/* A | A')).toBe('/* A | A');
    });

    it('should not start a comment inside a string literal', () => {
      expect(dedupeUnionType("'/*' | 'x' | '/*'")).toBe("'/*' | 'x'");
    });

    it('should not start a comment inside a template literal type', () => {
      expect(dedupeUnionType('`a/*` | A | `a/*`')).toBe('`a/*` | A');
    });
  });

  describe('nested structures', () => {
    it('should not corrupt objects with similar nested unions', () => {
      // If we incorrectly split on inner |, "{ a: 'x'" would appear twice and get deduped
      expect(dedupeUnionType("{ a: 'x' | 'y' } | { a: 'x' | 'z' }")).toBe(
        "{ a: 'x' | 'y' } | { a: 'x' | 'z' }",
      );
    });

    it('should not corrupt parenthesized unions with similar content', () => {
      // If we incorrectly split on inner |, "'a'" would appear twice and get deduped
      expect(dedupeUnionType("('a' | 'b')[] | ('a' | 'c')[]")).toBe(
        "('a' | 'b')[] | ('a' | 'c')[]",
      );
    });

    it('should not corrupt generics with similar type parameters', () => {
      // If we incorrectly split on inner |, "Array<'a'" would appear twice and get deduped
      expect(dedupeUnionType("Array<'a' | 'b'> | Array<'a' | 'c'>")).toBe(
        "Array<'a' | 'b'> | Array<'a' | 'c'>",
      );
    });

    it('should not corrupt tuples with similar element types', () => {
      // If we incorrectly split on inner |, "[string" would appear twice and get deduped
      expect(dedupeUnionType('[string | number] | [string | boolean]')).toBe(
        '[string | number] | [string | boolean]',
      );
    });

    it('should dedupe identical complex types', () => {
      expect(dedupeUnionType("{ a: 'x' | 'y' } | { a: 'x' | 'y' }")).toBe(
        "{ a: 'x' | 'y' }",
      );
      expect(dedupeUnionType("('a' | 'b')[] | ('a' | 'b')[]")).toBe(
        "('a' | 'b')[]",
      );
      expect(dedupeUnionType("Array<'a' | 'b'> | Array<'a' | 'b'>")).toBe(
        "Array<'a' | 'b'>",
      );
    });

    it('should not split on | inside string literals', () => {
      // If we incorrectly split inside the string, "'a" would appear twice and get deduped
      expect(dedupeUnionType("'a | a' | 'a | b'")).toBe("'a | a' | 'a | b'");
      expect(dedupeUnionType('"a | a" | "a | b"')).toBe('"a | a" | "a | b"');
      // Verify deduping still works for identical string literals
      expect(dedupeUnionType("'a | a' | 'a | a'")).toBe("'a | a'");
      // Without escape handling, \' would close the string, trapping | inside
      expect(dedupeUnionType(String.raw`'it\'s' | 'it\'s'`)).toBe(
        String.raw`'it\'s'`,
      );
    });

    it('should not be confused by unbalanced brackets inside string literals', () => {
      // The duplicate 'a' should be deduped. If the '(' inside the string
      // incorrectly affects bracket depth, deduping wouldn't happen.
      expect(dedupeUnionType("a | '(' | a")).toBe("a | '('");
      expect(dedupeUnionType("a | '{' | a")).toBe("a | '{'");
      expect(dedupeUnionType("a | '[' | a")).toBe("a | '['");
      expect(dedupeUnionType("a | '<' | a")).toBe("a | '<'");
    });
  });
});

describe('jsStringEscape', () => {
  describe('basic escaping', () => {
    it('should escape double quotes', () => {
      expect(jsStringEscape('say "hello"')).toBe(String.raw`say \"hello\"`);
    });

    it('should escape single quotes', () => {
      expect(jsStringEscape("don't")).toBe(String.raw`don\'t`);
    });

    it('should escape backslashes', () => {
      expect(jsStringEscape(String.raw`path\to\file`)).toBe(
        String.raw`path\\to\\file`,
      );
    });

    it('should escape multiple occurrences', () => {
      expect(jsStringEscape('"hello" and "world"')).toBe(
        String.raw`\"hello\" and \"world\"`,
      );
    });

    it('should escape forward slashes', () => {
      expect(jsStringEscape('path/to/file')).toBe(String.raw`path\/to\/file`);
    });

    it('should escape asterisks', () => {
      expect(jsStringEscape('hello*world')).toBe(String.raw`hello\*world`);
    });

    it('should escape comment start delimiter (/*)', () => {
      expect(jsStringEscape('/* comment */')).toBe(
        String.raw`\/\* comment \*\/`,
      );
    });

    it('should escape comment end delimiter (*/)', () => {
      expect(jsStringEscape('end */')).toBe(String.raw`end \*\/`);
    });
  });

  describe('line terminators', () => {
    it('should escape newline character', () => {
      expect(jsStringEscape('line1\nline2')).toBe(String.raw`line1\nline2`);
    });

    it('should escape carriage return character', () => {
      expect(jsStringEscape('line1\rline2')).toBe(String.raw`line1\rline2`);
    });

    it(String.raw`should escape line separator (\u2028)`, () => {
      expect(jsStringEscape('line1\u2028line2')).toBe(
        String.raw`line1\u2028line2`,
      );
    });

    it(String.raw`should escape paragraph separator (\u2029)`, () => {
      expect(jsStringEscape('line1\u2029line2')).toBe(
        String.raw`line1\u2029line2`,
      );
    });

    it(String.raw`should escape Windows line ending (\r\n)`, () => {
      expect(jsStringEscape('line1\r\nline2')).toBe(String.raw`line1\r\nline2`);
    });
  });

  describe('combined characters', () => {
    it('should escape multiple different characters', () => {
      expect(jsStringEscape('say "hello"\nand \'world\'')).toBe(
        String.raw`say \"hello\"\nand \'world\'`,
      );
    });

    it('should escape backslashes with quotes', () => {
      expect(jsStringEscape(String.raw`path\to\"file"`)).toBe(
        String.raw`path\\to\\\"file\"`,
      );
    });

    it('should escape all special characters together', () => {
      expect(jsStringEscape('"quotes"\n\r\u2028\u2029\\backslash/*')).toBe(
        String.raw`\"quotes\"\n\r\u2028\u2029\\backslash\/\*`,
      );
    });
  });

  describe('edge cases', () => {
    it('should handle empty string', () => {
      expect(jsStringEscape('')).toBe('');
    });

    it('should handle string with no special characters', () => {
      expect(jsStringEscape('hello world')).toBe('hello world');
    });

    it('should handle string with only special characters', () => {
      expect(jsStringEscape('"\'\\\n/*')).toBe(String.raw`\"\'\\\n\/\*`);
    });

    it('should handle string starting with special character', () => {
      expect(jsStringEscape('"hello')).toBe(String.raw`\"hello`);
    });

    it('should handle string ending with special character', () => {
      expect(jsStringEscape('hello"')).toBe(String.raw`hello\"`);
    });

    it('should handle consecutive special characters', () => {
      expect(jsStringEscape('""')).toBe(String.raw`\"\"`);
      expect(jsStringEscape("''")).toBe(String.raw`\'\'`);
      expect(jsStringEscape(String.raw`\\`)).toBe(String.raw`\\\\`);
      expect(jsStringEscape('\n\n')).toBe(String.raw`\n\n`);
      expect(jsStringEscape('/*')).toBe(String.raw`\/\*`);
      expect(jsStringEscape('*/')).toBe(String.raw`\*\/`);
    });
  });
});

describe('jsStringLiteralEscape', () => {
  describe('escapes only what a single-quoted string literal needs', () => {
    it('escapes single quotes', () => {
      expect(jsStringLiteralEscape("don't")).toBe(String.raw`don\'t`);
    });

    it('escapes backslashes', () => {
      expect(jsStringLiteralEscape(String.raw`path\to\file`)).toBe(
        String.raw`path\\to\\file`,
      );
    });

    it('escapes line terminators', () => {
      expect(jsStringLiteralEscape('line1\nline2')).toBe(
        String.raw`line1\nline2`,
      );
      expect(jsStringLiteralEscape('line1\rline2')).toBe(
        String.raw`line1\rline2`,
      );
      // Line/paragraph separators (U+2028/U+2029) escape to text.
      expect(jsStringLiteralEscape('\u2028\u2029')).toBe(
        String.raw`\u2028\u2029`,
      );
    });
  });

  describe('does NOT escape characters that are meaningless inside a string literal', () => {
    // These would produce `no-useless-escape` errors in generated code (#3337).
    it('does not escape asterisks', () => {
      expect(jsStringLiteralEscape('hello*world')).toBe('hello*world');
    });

    it('does not escape forward slashes', () => {
      expect(jsStringLiteralEscape('path/to/file')).toBe('path/to/file');
    });

    it('does not escape double quotes', () => {
      expect(jsStringLiteralEscape('say "hello"')).toBe('say "hello"');
    });

    it('does not escape comment delimiters', () => {
      expect(jsStringLiteralEscape('/* comment */')).toBe('/* comment */');
    });
  });

  describe('RegExp pattern (#3337)', () => {
    it('keeps a quantifier pattern free of useless escapes', () => {
      // `\d` survives the string-literal layer as `\\d`; `*` stays bare so the
      // generated `new RegExp('...')` does not trip `no-useless-escape`.
      const escaped = jsStringLiteralEscape(String.raw`^(0|[1-9]\d*)$`);
      expect(escaped).toBe(String.raw`^(0|[1-9]\\d*)$`);
      expect(escaped).not.toContain(String.raw`\*`);
    });
  });
});

describe('escape', () => {
  it('should escape a single occurrence of the character', () => {
    expect(escape("don't")).toBe(String.raw`don\'t`);
  });

  it('should escape all occurrences of the character', () => {
    expect(escape("it's John's car")).toBe(String.raw`it\'s John\'s car`);
  });

  it('should escape all occurrences of a custom character', () => {
    expect(escape('say "hello" and "goodbye"', '"')).toBe(
      String.raw`say \"hello\" and \"goodbye\"`,
    );
  });
});

describe('escapeRegExp', () => {
  it('escapes regex metacharacters without changing plain characters', () => {
    expect(escapeRegExp(String.raw`foo$bar.(baz)[qux]?`)).toBe(
      String.raw`foo\$bar\.\(baz\)\[qux\]\?`,
    );
  });
});

describe('stringify', () => {
  it('returns undefined for undefined', () => {
    expect(stringify()).toBeUndefined();
  });

  it('returns the null literal for null', () => {
    expect(stringify(null)).toBe('null');
  });

  describe('empty objects emit an object literal (#4244)', () => {
    it('stringifies an empty object as `{}`', () => {
      expect(stringify({})).toBe('{}');
    });

    it('keeps nested empty objects valid', () => {
      // An empty string here left a hole in the literal: `{ items: , }`.
      expect(stringify({ items: {} })).toBe('{ items: {}, }');
      expect(stringify([{}, { a: {} }])).toBe('[{}, { a: {}, }]');
    });
  });

  describe('string default values are JS-escaped (#3583)', () => {
    it('escapes backslashes so the value round-trips', () => {
      // Without escaping, `App\Models\Document` evaluates to `AppModelsDocument`.
      expect(stringify('App\\Models\\Document')).toBe(
        "'App\\\\Models\\\\Document'",
      );
    });

    it('escapes a trailing backslash so the literal stays terminated', () => {
      // Without escaping, the trailing `\'` escapes the closing quote and the
      // generated file fails to parse.
      expect(stringify('C:\\logs\\')).toBe("'C:\\\\logs\\\\'");
    });

    it('does not over-escape forward slashes (#3530 guard)', () => {
      expect(stringify('Asia/Tokyo')).toBe("'Asia/Tokyo'");
    });

    it('keeps escaping single quotes', () => {
      expect(stringify("it's")).toBe(String.raw`'it\'s'`);
    });
  });

  describe('object keys are quoted when not valid identifiers (#3583)', () => {
    it('quotes a non-identifier key', () => {
      expect(stringify({ 'foo-bar': 1 })).toBe("{ 'foo-bar': 1, }");
    });

    it('leaves a valid identifier key unquoted', () => {
      expect(stringify({ version: 1 })).toBe('{ version: 1, }');
    });

    it('emits __proto__ as a computed key so it is a data property, not a prototype setter', () => {
      // Both `{ __proto__: x }` and `{ '__proto__': x }` set the object's
      // prototype (Annex B.3.1); only the computed form `{ ['__proto__']: x }`
      // creates a normal own data property. Defaults arrive via spec parsing
      // (JSON.parse), which carries a real own `__proto__` property.
      // oxlint-disable-next-line typescript/no-unsafe-assignment
      const parsed = JSON.parse('{ "__proto__": "x" }');
      expect(stringify(parsed)).toBe("{ ['__proto__']: 'x', }");
    });
  });
});

describe('toJsLiteral', () => {
  it('quotes and escapes a string', () => {
    expect(toJsLiteral("it's")).toBe(String.raw`'it\'s'`);
    expect(toJsLiteral('a\nb')).toBe(String.raw`'a\nb'`);
    expect(toJsLiteral('back\\slash')).toBe(String.raw`'back\\slash'`);
  });

  // The declared schema `type` and the value a `const` carries both come from
  // the document and nothing makes them agree, so a string payload has to stay
  // quoted no matter what the schema claims the type is — otherwise it lands in
  // the generated module as a live expression (GHSA-x4fj-j9hr-ccr6).
  it('quotes a string payload that looks like an expression', () => {
    expect(toJsLiteral("require('node:fs')")).toBe(
      String.raw`'require(\'node:fs\')'`,
    );
  });

  it('emits numbers and booleans bare', () => {
    expect(toJsLiteral(42)).toBe('42');
    expect(toJsLiteral(0)).toBe('0');
    expect(toJsLiteral(true)).toBe('true');
    expect(toJsLiteral(false)).toBe('false');
  });

  it('renders non-finite numbers as null, since neither is a TS literal type', () => {
    expect(toJsLiteral(Number.NaN)).toBe('null');
    expect(toJsLiteral(Number.POSITIVE_INFINITY)).toBe('null');
  });

  it('serializes null, objects and arrays as JSON literals', () => {
    expect(toJsLiteral(null)).toBe('null');
    expect(toJsLiteral({ a: 1 })).toBe('{"a":1}');
    expect(toJsLiteral(['a', 'b'])).toBe('["a","b"]');
  });
});

describe('toTypeLiteral', () => {
  it('can make nested tuples readonly while keeping their object members writable', () => {
    const value = { ['__proto__']: [{ 'display-name': ['fixed'] }] };
    expect(toTypeLiteral(value, { useReadonlyArrays: true })).toBe(
      '{["__proto__"]:readonly [{"display-name":readonly ["fixed"]}]}',
    );
  });
});

describe('toJsLiteral __proto__ handling', () => {
  // `JSON.parse` creates a real own `__proto__` property, and `JSON.stringify`
  // renders it as a plain key. In an object literal that key is the prototype
  // setter, not a data property (Annex B.3.1), so the emitted constant would
  // lose the property and take the document's value as its prototype instead.
  it('emits a own __proto__ key as a computed key', () => {
    const parsed: unknown = JSON.parse('{"__proto__": {"polluted": 1}}');

    expect(toJsLiteral(parsed)).toBe('{["__proto__"]:{"polluted":1}}');
  });

  it('emits a nested __proto__ key as a computed key', () => {
    const parsed: unknown = JSON.parse(
      '{"a": {"__proto__": {"polluted": 1}}, "b": [{"__proto__": 2}]}',
    );

    expect(toJsLiteral(parsed)).toBe(
      '{"a":{["__proto__"]:{"polluted":1}},"b":[{["__proto__"]:2}]}',
    );
  });

  it('the emitted literal keeps __proto__ as an own property', () => {
    const parsed: unknown = JSON.parse('{"__proto__": {"polluted": 1}}');

    // oxlint-disable-next-line eslint/no-eval
    const rebuilt = eval(`(${toJsLiteral(parsed)})`) as object;

    expect(Object.hasOwn(rebuilt, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(rebuilt)).toBe(Object.prototype);
  });

  it.each([
    [{ a: 1, b: 'x' }],
    [{ nested: { deep: [1, 'two', true, null] } }],
    [[1, 'a', null, { b: 2 }]],
    [{ 'quote"key': 'quote"value' }],
    [{ 'proto-ish': '__proto__' }],
    [null],
    [{}],
    [[]],
  ])('matches JSON.stringify for %j (no __proto__ key)', (value) => {
    expect(toJsLiteral(value)).toBe(JSON.stringify(value));
  });

  it('omits undefined-valued keys, as JSON.stringify does', () => {
    expect(toJsLiteral({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it('renders a nested non-finite number as null, as JSON.stringify does', () => {
    expect(toJsLiteral({ a: Number.NaN, b: [Number.POSITIVE_INFINITY] })).toBe(
      '{"a":null,"b":[null]}',
    );
  });
});

describe('getPatternSource', () => {
  it.each([
    ['^https?://', '^https?://'],
    [String.raw`^https:\/\/`, String.raw`^https:\/\/`],
    ['^/', '^/'],
    ['/v1', '/v1'],
    ['/', '/'],
    ['//', '//'],
    [String.raw`/a\/`, String.raw`/a\/`],
  ])('keeps the slashes of %s', (pattern, expected) => {
    expect(getPatternSource(pattern)).toBe(expected);
  });

  it.each([
    ['/^[a-z]+$/', '^[a-z]+$'],
    ['/^https?:///', '^https?://'],
    [String.raw`/a\\/`, String.raw`a\\`],
  ])('strips the delimiters of %s', (pattern, expected) => {
    expect(getPatternSource(pattern)).toBe(expected);
  });
});
