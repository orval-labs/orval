import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import type { GetterBody } from '../types';
import { getBody, renameBody } from './body';

const getOptionsBody = (
  encode: string,
  contentType = 'multipart/form-data',
): GetterBody => {
  const context = createTestContextSpec({
    spec: {
      components: {
        schemas: {
          Options: {
            type: 'object',
            required: ['my options'],
            properties: { 'my options': { type: 'string', format: 'date' } },
          },
        },
      },
    },
    override: { formatType: { date: { type: 'Day', encode } } },
  });
  return getBody({
    requestBody: {
      required: true,
      content: {
        [contentType]: { schema: { $ref: '#/components/schemas/Options' } },
      },
    },
    operationName: 'send',
    context,
  });
};

describe('renameBody', () => {
  it.each([
    '(v) => JSON.stringify({ options: v })',
    `(v) => v.replace(/'/g, "")`,
    `(v) => v.replace(/* it's */ /'/g, "")`,
    "(v) => v++ / 2 + '/s'",
    '(options) => `options ${options}`',
  ])('leaves the custom encoder %s as it is', (encode) => {
    const { formData } = renameBody(getOptionsBody(encode), '_options');

    expect(formData).toContain(encode);
    expect(formData).toContain('`my options`');
    expect(formData).toContain("(_options['my options'])");
  });

  it('renames url-encoded form code', () => {
    const { formData, formUrlEncoded } = renameBody(
      getOptionsBody(
        '(v) => ({ options: v }).options',
        'application/x-www-form-urlencoded',
      ),
      '_options',
    );

    expect(formData).toBeUndefined();
    expect(formUrlEncoded).toContain(
      "((v) => ({ options: v }).options)(_options['my options'])",
    );
  });

  it('can rename a body more than once', () => {
    const body = getOptionsBody('toDay');

    expect(renameBody(renameBody(body, '_options'), 'options')).toEqual(body);
  });

  it('keeps form code that a transformer changed', () => {
    const body = getOptionsBody('toDay');
    const edited = { ...body, formData: `log(options);\n${body.formData}` };

    expect(renameBody(edited, '_options').formData).toMatch(
      /^log\(_options\);\nconst formData/,
    );
    expect(renameBody({ ...body, formData: '' }, '_options').formData).toBe('');
  });
});
