import { describe, expect, it } from 'vite-plus/test';

import { blankStringsAndComments } from './code-text';

const holdsName = (code: string) =>
  /(?<![\w$.])encodeDate(?![\w$])/.test(blankStringsAndComments(code));

describe('blankStringsAndComments', () => {
  it.each([
    ['a single-quoted string', `const a = 'encodeDate';`],
    ['a double-quoted string', `const a = "it's encodeDate";`],
    ['a URL', 'const a = `https://x.test/encodeDate`;'],
    ['a line comment', `// don't call encodeDate\nconst a = 1;`],
    ['a block comment', '/** Uses `encodeDate` for dates. */\nconst a = 1;'],
    ['template text', 'const a = `/${id}/encodeDate/${id}`;'],
    ['an escaped interpolation', 'const a = `\\${encodeDate(b)}`;'],
    ['nested template text', 'const a = `/${b ? `encodeDate/${b}` : 1}`;'],
    ['a regular expression', `const a = /["'\`]encodeDate/.test(b);`],
    ['a string type', `type A = 'encodeDate' | \`encodeDate\${B}\`;`],
    [
      'class methods',
      `get(): void;\nget(a?: string) { return this.http.get('/encodeDate'); }`,
    ],
  ])('blanks the name in %s', (_, code) => {
    expect(holdsName(code)).toBe(false);
  });

  it.each([
    ['a call', `const a = encodeDate(b);`],
    ['a function passed by reference', `const a = b.map(encodeDate);`],
    ['the object of a member', `const a = encodeDate.encode(b);`],
    ['an interpolation', 'const a = `/things/${encodeDate(b)}`;'],
    ['a nested interpolation', 'const a = `/${b ? `x/${encodeDate(b)}` : 1}`;'],
    [
      'code after quotes in comments and regular expressions',
      `// don't\nconst a = /['"\`/*]/.test(b) ? encodeDate(b) : "it's";`,
    ],
    ['code after a division', `const a = b / 2; const c = encodeDate(b) / 2;`],
    ['code after a generic arrow function', `<T>(a: T) => encodeDate(a);`],
    ['code after non-ASCII text', `const a = 'é😀日本'; encodeDate(a);`],
    ['class methods', 'get(a: Date) { return this.b(`/${encodeDate(a)}`); }'],
    ['code that does not parse', `const a = 'encodeDate' +;`],
  ])('keeps the name in %s', (_, code) => {
    expect(holdsName(code)).toBe(true);
  });

  it('keeps a longer name whole', () => {
    expect(holdsName('encodeDateTime(a); $encodeDate(b);')).toBe(false);
  });

  it('changes only the strings and comments', () => {
    expect(blankStringsAndComments('a("b", `c${d}e`); // f\ng();')).toBe(
      'a( ,  d );  \ng();',
    );
  });
});
