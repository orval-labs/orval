import { describe, expect, it } from 'vite-plus/test';

import { renameFormIdentifier } from './verbs-options';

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

  it('renames references in template expressions', () => {
    expect(rename('`options ${fn(`options ${options}`)}`')).toBe(
      '`options ${fn(`options ${_options}`)}`',
    );
  });
});
