import { parseSync, Visitor } from 'oxc-parser';

// Generated code can be a whole module or the methods of a class.
const WRAPPERS = [
  ['', ''],
  ['class Wrapper {\n', '\n}'],
] as const;

/**
 * Generated TypeScript with a space in place of each comment, string, regular
 * expression and static template text, so that a search for a name finds only
 * code. The code in a `${...}` stays. Code that does not parse is returned as
 * it is, because its strings and comments are not known.
 */
export function blankStringsAndComments(code: string): string {
  for (const [before, after] of WRAPPERS) {
    const source = before + code + after;
    const { program, comments, errors } = parseSync('source.ts', source, {
      lang: 'ts',
      sourceType: 'module',
    });
    if (errors.length > 0) continue;

    const ranges: { start: number; end: number }[] = [...comments];
    new Visitor({
      Literal: (node) => ranges.push(node),
      TemplateElement: (node) => ranges.push(node),
    }).visit(program);

    let text = '';
    let index = before.length;
    for (const { start, end } of ranges.toSorted((a, b) => a.start - b.start)) {
      text += `${source.slice(index, start)} `;
      index = end;
    }
    return text + source.slice(index, before.length + code.length);
  }
  return code;
}
