import { describe, expect, it } from 'vite-plus/test';

import {
  getOptionalKeys,
  getUndeclaredRequiredKeys,
  withRequiredKeys,
} from './required';

describe('getUndeclaredRequiredKeys', () => {
  it('leaves out the keys of the own properties', () => {
    expect(
      getUndeclaredRequiredKeys({
        required: ['id', 'name'],
        properties: { name: {} },
      }),
    ).toEqual(['id']);
  });

  it('ignores a required that is not an array', () => {
    expect(getUndeclaredRequiredKeys({ required: true })).toEqual([]);
  });
});

describe('getOptionalKeys', () => {
  it('collects the optional keys of nested members and ends on a cycle', () => {
    const loop: Record<string, unknown> = { properties: { a: {} } };
    loop.allOf = [
      {
        oneOf: [
          { properties: { b: {} } },
          { anyOf: [{ $ref: 'loop' }, { $ref: 'missing' }] },
        ],
      },
      { required: ['d'], properties: { c: {}, d: {} } },
    ];
    const keys = getOptionalKeys(loop, (member) => {
      if (typeof member !== 'object') return undefined;
      if (!('$ref' in member)) return member;
      return member.$ref === 'loop' ? loop : undefined;
    });
    expect([...keys].toSorted()).toEqual(['a', 'b', 'c']);
  });
});

describe('withRequiredKeys', () => {
  it('adds the keys once and leaves the schema alone', () => {
    const schema = { required: ['id'] };
    expect(withRequiredKeys(schema, ['id', 'name'])).toEqual({
      required: ['id', 'name'],
    });
    expect(schema).toEqual({ required: ['id'] });
  });
});
