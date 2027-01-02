import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import type { OpenApiSchemaObject } from '../types';
import { getDateEncoding, getDateFormats } from './path-parameters';

describe('getDateFormats', () => {
  const context = createTestContextSpec({ override: { useDates: true } });
  const date = { type: 'string', format: 'date' };

  it('finds a date', () => {
    expect([...getDateFormats(date as OpenApiSchemaObject, context)]).toEqual([
      'date',
    ]);
  });

  it.each([
    { ...date, enum: ['2026-01-01'] },
    { ...date, const: '2026-01-01' },
    { enum: ['2026-01-01'], allOf: [date] },
  ] as OpenApiSchemaObject[])(
    'has no date for the literals of %j',
    (schema) => {
      expect(getDateFormats(schema, context).size).toBe(0);
      expect(getDateEncoding(schema, context)).toBeUndefined();
    },
  );
});
