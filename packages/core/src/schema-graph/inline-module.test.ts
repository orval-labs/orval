import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import {
  createImportCheck,
  getModuleIdentifiers,
  stripComments,
  withInlineImports,
} from './inline-module';

describe('createImportCheck', () => {
  const isImported = createImportCheck(
    "import { Schema as S, type Effect } from 'effect';\nconst Date = 1;",
  );

  it('finds a name an import declaration binds', () => {
    expect(isImported('S')).toBe(true);
    expect(isImported('Effect')).toBe(true);
  });

  it('reads indented imports and ignores commented ones', () => {
    const check = createImportCheck(
      "  import type { Indented } from './a';\n/* import { Blocked } from './b'; */",
    );
    expect(check('Indented')).toBe(true);
    expect(check('Blocked')).toBe(false);
  });

  it('ignores a name outside the import, or only part of one', () => {
    expect(isImported('Date')).toBe(false);
    expect(isImported('Schema')).toBe(true);
    expect(isImported('Sche')).toBe(false);
  });
});

describe('withInlineImports', () => {
  const output = createTestContextSpec({
    output: {
      override: {
        formatType: {
          'date-time': {
            type: 'Dayjs',
            decodeImport: { name: 'decode', importPath: './codec' },
          },
        },
      },
    },
  }).output;
  const options = {
    components: 'export const A = decode(1);',
    output,
    pick: (config: {
      decodeImport?: { name: string; importPath?: string };
    }) => [config.decodeImport],
    libraryImport: () => "import * as v from 'valibot';",
  };

  it('puts the library and format type imports above the components', () => {
    expect(withInlineImports({ ...options, precedingContent: '' })).toBe(
      "import * as v from 'valibot';\nimport { decode } from './codec';\n\nexport const A = decode(1);\n\n",
    );
  });

  it('skips what the preceding content imports', () => {
    expect(
      withInlineImports({
        ...options,
        precedingContent: "import { decode } from './codec';",
        libraryImport: () => '',
      }),
    ).toBe('export const A = decode(1);\n\n');
  });
});

describe('getModuleIdentifiers', () => {
  it('reads the names imports bind', () => {
    const names = getModuleIdentifiers(
      [
        "import Default from './a';",
        "import * as Models from './b';",
        "import type * as Typed from './b';",
        "import { one, two as three, type Four } from './c';",
        'import type {',
        '  Five,',
        "} from './d';",
        "import Mixed, { six } from './e';",
        "import './effect-only';",
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual([
      'Default',
      'Five',
      'Four',
      'Mixed',
      'Models',
      'Typed',
      'one',
      'six',
      'three',
    ]);
  });

  it('reads the names declarations at the start of a line bind', () => {
    const names = getModuleIdentifiers(
      [
        'export const getPet = () => 1;',
        'type Assert<T> = T;',
        'export interface Pet {}',
        'export async function load() {}',
        'export enum Kind { A }',
        'declare const ambient: number;',
        'class Holder {}',
        '  const indented = 1;',
        'const used = () => { return other; };',
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual([
      'Assert',
      'Holder',
      'Kind',
      'Pet',
      'ambient',
      'getPet',
      'load',
      'used',
    ]);
  });

  it('reads indented imports and ignores imports in comments', () => {
    const names = getModuleIdentifiers(
      [
        "  import type { Indented } from './a';",
        '/*',
        "import type { Blocked } from './b';",
        '*/',
        "// import { Lined } from './c';",
        "import { Real } from './d'; // import { Trailing } from './e';",
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual(['Indented', 'Real']);
  });

  it('does not mistake regex literals or division for comments', () => {
    const names = getModuleIdentifiers(
      [
        String.raw`const star = /[/*]/;`,
        String.raw`const quote = /'/;`,
        String.raw`const slash = /\//;`,
        "const half = total / count; // import { Fake } from './b';",
        "import { Real } from './a';",
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual([
      'Real',
      'half',
      'quote',
      'slash',
      'star',
    ]);
  });

  it('ignores imports and declarations inside strings and templates', () => {
    const names = getModuleIdentifiers(
      [
        'const quoted = "/*";',
        "const lined = '//';",
        'const fake = `',
        "import { Fake } from './a';",
        'const alsoFake = 1;',
        '`;',
        "const nested = `${`inner /*`} tail ${'}'} ${ { a: 1 }.a / 2 }`;",
        "import { Real } from './b';",
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual([
      'Real',
      'fake',
      'lined',
      'nested',
      'quoted',
    ]);
    expect(
      createImportCheck('const s = `import { Fake } from "./a";`;')('Fake'),
    ).toBe(false);
  });

  it('reads string-named imports and regex classes with braces', () => {
    const names = getModuleIdentifiers(
      [
        String.raw`const closeFirst = /[]]/;`,
        String.raw`const negated = /[^]]/;`,
        String.raw`const slash = /[/]/;`,
        String.raw`const braces = /\{a,b\}/;`,
        "import { \"some-name\" as Renamed, 'a,b' as Comma } from './a';",
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual([
      'Comma',
      'Renamed',
      'braces',
      'closeFirst',
      'negated',
      'slash',
    ]);
  });

  it('ends line comments at every line terminator', () => {
    const names = getModuleIdentifiers(
      "// import { Lined } from './a';\rimport { AfterCR } from './b';\n" +
        "// import { Sep } from './c';\u2028import { AfterSep } from './d';\n" +
        "// import { Para } from './e';\u2029import { AfterPara } from './f';",
    );
    expect([...names].toSorted()).toEqual(['AfterCR', 'AfterPara', 'AfterSep']);
  });

  it('keeps raw line separators inside quoted strings', () => {
    const names = getModuleIdentifiers(
      "const sep = 'a\u2028/*';\n" +
        'const para = "b\u2029/*";\n' +
        "const joined = 'c\\\r\n/*';\n" +
        "import { Real } from './a';\n/* end */",
    );
    expect([...names].toSorted()).toEqual(['Real', 'joined', 'para', 'sep']);
    expect(
      createImportCheck(
        "const sep = 'a\u2028/*';\nimport { Real } from './a';",
      )('Real'),
    ).toBe(true);
  });

  it('closes regex classes at the first unescaped bracket', () => {
    const names = getModuleIdentifiers(
      [
        String.raw`const empty = /[]/; /* import { Fake1 } from './x'; */`,
        String.raw`const any = /[^]/; /* import { Fake2 } from './x'; */`,
        String.raw`const digit = /[\d]/; /* import { Fake3 } from './x'; */`,
        String.raw`const letter = /[x]/; /* import { Fake4 } from './x'; */`,
        "import { Real } from './a';",
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual([
      'Real',
      'any',
      'digit',
      'empty',
      'letter',
    ]);
  });

  it('tells object braces from block braces', () => {
    const names = getModuleIdentifiers(
      [
        'const ratio = <number>{} / 2; /*',
        "import { Fake1 } from './x';",
        '*/',
        'const picked = flag ? {} : {} / 2; /*',
        "import { Fake2 } from './x';",
        '*/',
        "if (flag) {} /[/*]/.test('x');",
        "if (flag) /[/*]/.test('y');",
        'function run() {}',
        "/[/*]/.test('z');",
        "import { Real } from './a';",
      ].join('\n'),
    );
    expect([...names].toSorted()).toEqual(['Real', 'picked', 'ratio', 'run']);
  });

  it('reads a long whitespace run after an import keyword in linear time', () => {
    const start = performance.now();
    const names = getModuleIdentifiers(
      `import ${' '.repeat(4000)}\nconst a = 1;`,
    );
    expect([...names]).toEqual(['a']);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('finds nothing in empty content', () => {
    expect(getModuleIdentifiers('').size).toBe(0);
  });
});

it('reads a declaration below a regular expression after a block', () => {
  const names = getModuleIdentifiers(
    'if (v) { v as T } /[`]/.test(v);\nexport const Foo = 1;',
  );
  expect([...names]).toEqual(['Foo']);
});

describe('stripComments with template expressions', () => {
  const holdsName = (code: string) =>
    stripComments(code, { keepTemplateExpressions: true }).includes('encode');

  it.each([
    ['template text', 'const a = `/${id}/encode/${id}`;'],
    ['an escaped expression', 'const a = `\\${encode(b)}`;'],
    ['the text of a nested template', 'const a = `/${b ? `encode/${b}` : 1}`;'],
    ['a comment with an apostrophe', "// don't encode\nconst a = 'encode';"],
  ])('blanks %s', (_, code) => {
    expect(holdsName(code)).toBe(false);
  });

  it.each([
    ['a nested template', 'const a = `/${b ? `x/${encode(b)}` : 1}`;'],
    [
      'code after quotes in a comment and a regular expression',
      "// don't\nconst a = /['\"`/*]/.test(b) ? encode(b) : 1;",
    ],
    ['class methods', 'get(a: Date) { return this.b(`/${encode(a)}`); }'],
  ])('keeps the expression in %s', (_, code) => {
    expect(holdsName(code)).toBe(true);
  });

  // Each slash divides. Read as the start of a regular expression, it would
  // take the closing brace of the template expression with it.
  it.each([
    ['a non-null assertion', 'v! / 2'],
    ['a non-null assertion on a call', 'f(v)! / 2'],
    ['two non-null assertions', 'v!! / 2'],
    ['a non-null assertion on a member', 'v.return! / 2'],
    ['a parenthesis', '(v) / 2'],
    ['a method named like a keyword', 'v.with(0, 1) / 2'],
    ['an increment', 'v++ / 2'],
    ['a decrement', 'v-- / 2'],
    ['a type assertion', 'v as number / 2'],
    ['an array type', 'v as number[] / 2'],
  ])('reads a slash after %s as a division', (_, expression) => {
    const code = `const url = \`/a/\${${expression}}/encode/b\`; use(Signal);`;
    const stripped = stripComments(code, { keepTemplateExpressions: true });
    expect(stripped).toContain('Signal');
    expect(stripped).not.toContain('encode');
  });

  it.each([
    ['a negation', '!/[`]/.test(v)'],
    ['a negation on a new line', 'v\n!/[`]/.test(v)'],
    ['a condition', 'if (v) /[`]/.test(v)'],
    ['a negation after a condition', 'if (v) !/[`]/.test(v)'],
    ['an inequality', 'v !== /[`]/'],
    ['return', '() => { return /[`]/.test(v); }'],
    ['a type assertion in a block', 'if (v) { v as T } /[`]/.test(v)'],
    ['a comment with as', '/* as block */ { v } /[`]/.test(v)'],
    ['a comparison with an assertion', 'v as any > /[`]/.test(v)'],
    ['a negation below a comment', 'v\n/* c */ !/[`]/.test(v)'],
    ['a negation in a spread', '({ ...!/[`]/.test(v) })'],
    ['a negation after for await', 'for await (v of w)!/[`]/.test(v)'],
    ['a negation after of', 'for (v of!/[`]/.test(v)) w()'],
    ['of in a for head', 'for (const x of /["]/.source) { Foo(); }'],
    ['of after a loop variable named of', 'for (of of /["]/.source) {}'],
    ['an arrow', '() => /[`]/.test(v)'],
  ])('reads a slash after %s as a regular expression', (_, expression) => {
    const code = `${expression}; use('encode', Signal);`;
    const stripped = stripComments(code, { keepTemplateExpressions: true });
    expect(stripped).toContain('Signal');
    expect(stripped).not.toContain('encode');
  });

  // A slash after an identifier named `of` divides, unless `of` is the
  // keyword of a for head. Read as a regex, it would swallow the comment
  // opener and leave the comment text visible.
  it.each([
    ['an identifier named of', 'const a = of / 2;'],
    ['a member named of', 'const a = x.of / 2;'],
    ['of starting a classic for head', 'for (of / 2;;) { break; }'],
    [
      'an identifier named of after the loop separator',
      'for (const x of of / 2 ? [1] : []) { Foo(x); }',
    ],
    [
      'an identifier named of after a for-in separator',
      'for (const x in of / 2 ? [1] : []) { Foo(x); }',
    ],
  ])('reads a slash after %s as a division', (_, expression) => {
    const code = `${expression} /* encode */ use(Signal);`;
    const stripped = stripComments(code, { keepTemplateExpressions: true });
    expect(stripped).toContain('Signal');
    expect(stripped).not.toContain('encode');
  });

  it.each([
    [
      'a const loop variable named of',
      'for (const of of /["]/.source) { Signal(); } const quote = /"/;',
    ],
    [
      'a let loop variable named of',
      'for (let of of /["]/.source) { Signal(); } const quote = /"/;',
    ],
    [
      'a var loop variable named of',
      'for (var of of /["]/.source) { Signal(); } const quote = /"/;',
    ],
    [
      'a loop variable named using',
      'for (using of /["]/.source) { Signal(); } const quote = /"/;',
    ],
    [
      'an await using loop variable named of',
      'for (await using of of /["]/.source) { Signal(); } const quote = /"/;',
    ],
    [
      'a member named const',
      'for (obj.const of /["]/.source) { Signal(); } const quote = /"/;',
    ],
    [
      'a member named let',
      'for (obj.let of /["]/.source) { Signal(); } const quote = /"/;',
    ],
    [
      'a member named var',
      'for (obj.var of /["]/.source) { Signal(); } const quote = /"/;',
    ],
  ])('keeps references after %s', (_, expression) => {
    const code = `${expression} /* encode */`;
    const stripped = stripComments(code, { keepTemplateExpressions: true });
    expect(stripped).toContain('Signal');
    expect(stripped).not.toContain('encode');
  });

  it.each([
    ['template', 'const a = `encode'],
    ['template expression', 'const a = `${b; encode'],
    ['string', "const a = 'encode\n;"],
  ])('keeps all the code when it ends in an open %s', (_, code) => {
    expect(stripComments(code, { keepTemplateExpressions: true })).toBe(code);
  });
});
