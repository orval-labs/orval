import { describe, expect, it } from 'vite-plus/test';

import {
  getBaseArgs,
  getFunctionArgs,
  hasAnyFunction,
  hasBaseFunction,
  isFunction,
  isNamed,
  type ZodFunctionEntry,
  type ZodValidationSchemaDefinition,
} from './ir';
import { isUnionEntry } from './json-input';

const definition: ZodValidationSchemaDefinition = {
  functions: [
    ['string', undefined],
    ['min', 'nameMin'],
    ['min', 'otherMin'],
    ['nullable', undefined],
  ],
  consts: [],
};

describe('isFunction', () => {
  it('should be true for the name of the entry', () => {
    expect(isFunction(['min', 'nameMin'], 'min')).toBe(true);
  });

  it('should be false for another name', () => {
    expect(isFunction(['min', 'nameMin'], 'max')).toBe(false);
  });

  it('should not compile with a misspelled name', () => {
    // @ts-expect-error -- `nulable` is not a function name
    expect(isFunction(['nullable', undefined], 'nulable')).toBe(false);
  });
});

describe('isUnionEntry', () => {
  it('should tell a plain union from a discriminated one by name', () => {
    const plain = ['anyOf', []] as const;
    const discriminated = ['anyOf::discriminator::kind', []] as const;

    expect(isFunction(plain, 'anyOf')).toBe(true);
    expect(isFunction(discriminated, 'anyOf')).toBe(false);
    expect(isFunction(discriminated, 'anyOf::discriminator::kind')).toBe(true);
    expect(isUnionEntry(plain)).toBe(true);
    expect(isUnionEntry(discriminated)).toBe(true);
  });

  it('should be false for a name that only starts like a union', () => {
    expect(isUnionEntry(['anyOfExtra', []])).toBe(false);
    expect(isUnionEntry(['oneOfExtra::discriminator::kind', []])).toBe(false);
  });
});

describe('ZodFunctionEntry', () => {
  it('should keep each argument with its name', () => {
    // @ts-expect-error -- `string` has no argument
    const entry: ZodFunctionEntry<'min' | 'string'> = ['string', 'a bound'];

    expect(isFunction(entry, 'string')).toBe(true);
  });
});

describe('isNamed', () => {
  it('should compare the first item of any array', () => {
    expect(isNamed(['refine', [], 'more'], 'refine')).toBe(true);
    expect(isNamed([], 'refine')).toBe(false);
  });
});

describe('hasAnyFunction', () => {
  it('should match a name other than the first one asked for', () => {
    expect(hasAnyFunction(definition, ['optional', 'nullable'])).toBe(true);
  });

  it('should look at every function', () => {
    expect(hasAnyFunction(definition, ['nullable', 'nullish'])).toBe(true);
    expect(hasAnyFunction(definition, ['optional', 'nullish'])).toBe(false);
  });
});

describe('hasBaseFunction', () => {
  it('should look at the first function alone', () => {
    expect(hasBaseFunction(definition, 'string')).toBe(true);
    expect(hasBaseFunction(definition, 'nullable')).toBe(false);
    expect(hasBaseFunction({ functions: [] }, 'string')).toBe(false);
  });
});

describe('getFunctionArgs', () => {
  it('should return the arguments of the first match', () => {
    expect(getFunctionArgs(definition, 'min')).toBe('nameMin');
  });

  it('should return undefined when the function is absent', () => {
    expect(getFunctionArgs(definition, 'max')).toBeUndefined();
  });

  it.each([false, 0, '', null])('should keep the literal %o', (literal) => {
    const functions: ZodValidationSchemaDefinition['functions'] = [
      ['literal', literal],
    ];

    expect(getFunctionArgs({ functions }, 'literal')).toBe(literal);
    expect(getBaseArgs({ functions }, 'literal')).toBe(literal);
  });

  it('should not compile for a function without arguments', () => {
    // @ts-expect-error -- `nullable` has no arguments
    expect(getFunctionArgs(definition, 'nullable')).toBeUndefined();
  });
});

describe('getBaseArgs', () => {
  it('should return the arguments of the base function', () => {
    const base: ZodValidationSchemaDefinition = {
      functions: [['instanceof', 'Blob']],
      consts: [],
    };

    expect(getBaseArgs(base, 'instanceof')).toBe('Blob');
  });

  it('should return undefined for a definition without functions', () => {
    expect(getBaseArgs({ functions: [] }, 'min')).toBeUndefined();
  });

  it('should not compile for an object, which may have no arguments', () => {
    const functions: ZodValidationSchemaDefinition['functions'] = [
      ['object', undefined],
    ];

    expect(isFunction(functions[0], 'object')).toBe(true);
    // @ts-expect-error -- `object` may be pushed without properties
    expect(getBaseArgs({ functions }, 'object')).toBeUndefined();
  });

  it('should return undefined when only a later function matches', () => {
    expect(getBaseArgs(definition, 'min')).toBeUndefined();
  });
});
