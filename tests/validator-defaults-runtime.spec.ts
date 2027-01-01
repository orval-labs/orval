import { Schema as S } from 'effect';
import * as v from 'valibot';
import { describe, expect, it } from 'vite-plus/test';

import { GetGizmoResponse as effectSchema } from './generated/effect/defaults/defaults';
import { GetGizmoResponse as valibotSchema } from './generated/valibot/defaults/defaults';
import { GetGizmoResponse as zodSchema } from './generated/zod/required-default-values/required-default-values';

// All three schemas are generated from zod-required-default-values.yaml.
describe.each([
  ['zod', (input: unknown) => zodSchema.parse(input)],
  ['valibot', (input: unknown) => v.parse(valibotSchema, input)],
  ['effect', (input: unknown) => S.decodeUnknownSync(effectSchema)(input)],
])('default values (%s)', (_name, parse) => {
  it('fills in every missing property', () => {
    expect(parse({})).toEqual({
      booleanFlag: false,
      number: 10.11,
      integer: 10,
      nullableString: 'hello',
    });
  });

  it('keeps the given values and fills in the rest', () => {
    expect(parse({ booleanFlag: true, number: 1 })).toEqual({
      booleanFlag: true,
      number: 1,
      integer: 10,
      nullableString: 'hello',
    });
  });

  it('keeps an explicit null', () => {
    expect(parse({ nullableString: null })).toEqual({
      booleanFlag: false,
      number: 10.11,
      integer: 10,
      nullableString: null,
    });
  });

  it('rejects a value of the wrong type', () => {
    expect(() => parse({ booleanFlag: 'x' })).toThrow();
  });

  it('rejects a fraction for an integer', () => {
    expect(() => parse({ integer: 1.5 })).toThrow();
  });
});
