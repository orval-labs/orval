import { describe, expect, it } from 'vite-plus/test';

import { renameFormIdentifier } from './body';

describe('renameFormIdentifier', () => {
  const rename = (form: string) =>
    renameFormIdentifier(form, 'options', '_options');

  it('renames references', () => {
    expect(rename('if (options.a) fn(options);')).toBe(
      'if (_options.a) fn(_options);',
    );
  });

  it('leaves properties and longer identifiers', () => {
    expect(rename('x.options + optionsList + $options')).toBe(
      'x.options + optionsList + $options',
    );
  });

  it('leaves string and template text', () => {
    expect(
      rename("formData.append(`my options`, options['my options']);"),
    ).toBe("formData.append(`my options`, _options['my options']);");
    expect(
      rename(String.raw`fn("a \" options", 'it\'s options', options)`),
    ).toBe(String.raw`fn("a \" options", 'it\'s options', _options)`);
  });

  it.each([
    [`((v) => v.replace(/'/g, ""))(options.tag)`],
    [String.raw`((v) => v.replace(/[/'\]]\/"/g, ''))(options.tag)`],
    ["/* it's options */ fn(options.tag)"],
    [`((v) => v.replace(/* c */ /'/g, ""))(options.tag)`],
    [`((v) => { return /* c */ /'/g.test(v); })(options.tag)`],
    [`((v) => { return // c\n /'/g.test(v); })(options.tag)`],
    ["// it's options\nfn(options.tag)"],
  ])('renames references after a quote in a regex or comment: %s', (form) => {
    expect(rename(form)).toBe(form.replace('options.tag', '_options.tag'));
  });

  it('reads a slash after a value as a division', () => {
    expect(rename("a / options.b + 'x/options' + (c) / options.d")).toBe(
      "a / _options.b + 'x/options' + (c) / _options.d",
    );
  });

  it.each(['/*', 'a/*', '/[', String.raw`\/`, '=/[', '=/a\n', '= ', ' /'])(
    'stays fast on repeated %j',
    (part) => {
      const start = performance.now();
      rename(`/${part.repeat(100_000)}`);
      expect(performance.now() - start).toBeLessThan(2000);
    },
  );

  it.each(['++', '--'])('reads a slash after %s as a division', (operator) => {
    expect(rename(`((v) => v${operator} / 2 + '/s')(options.rate)`)).toBe(
      `((v) => v${operator} / 2 + '/s')(_options.rate)`,
    );
  });

  it('reads a slash after a non-null assertion as a division', () => {
    expect(rename("(v! / 2 + '/s')(options.rate) + !/'/.test(options.a)")).toBe(
      "(v! / 2 + '/s')(_options.rate) + !/'/.test(_options.a)",
    );
  });

  it('renames references in template expressions', () => {
    expect(rename('`options ${fn(`options ${options}`)}`')).toBe(
      '`options ${fn(`options ${_options}`)}`',
    );
  });
});
