import { describe, expect, it } from 'vite-plus/test';

import {
  getBaseArgs,
  getFunctionArgs,
  hasAnyFunction,
  hasBaseFunction,
  isFunction,
  type ZodValidationSchemaDefinition,
} from './ir';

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

describe('hasAnyFunction', () => {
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

  it('should return undefined when only a later function matches', () => {
    expect(getBaseArgs(definition, 'min')).toBeUndefined();
  });
});
