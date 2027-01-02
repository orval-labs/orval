import { describe, expect, it } from 'vite-plus/test';

import { mergeAllOfObjects, planAllOf } from './all-of';
import type { PropertyRename, ZodValidationSchemaDefinition } from './ir';

const definition = (
  ...functions: ZodValidationSchemaDefinition['functions']
): ZodValidationSchemaDefinition => ({ functions, consts: [] });

const text = definition(['string', undefined]);
const count = definition(['number', undefined]);

const renames = [
  { from: 'first_name', to: 'firstName', required: true },
] satisfies PropertyRename[];

const renamed = definition(
  ['object', { first_name: text }],
  ['renameKeys', renames],
);

describe('planAllOf', () => {
  it('does not merge objects that keep their keys outside strict mode', () => {
    const plan = planAllOf(
      [
        definition(['object', { a: text }]),
        definition(['object', { b: text }]),
      ],
      false,
    );

    expect(plan.renameMerge).toBe(false);
    expect(plan.mergesObjects).toBe(false);
  });

  it('merges objects in strict mode', () => {
    const plan = planAllOf([definition(['object', { a: text }])], true);

    expect(plan.renameMerge).toBe(false);
    expect(plan.mergesObjects).toBe(true);
  });

  it('flattens a nested allOf', () => {
    const first = definition(['object', { a: text }]);
    const second = definition(['object', { b: text }]);
    const third = definition(['object', { c: text }]);

    const plan = planAllOf(
      [definition(['allOf', [first, second]]), third],
      false,
    );

    expect(plan.flatParts).toEqual([first, second, third]);
  });

  it('merges renamed keys next to an open part', () => {
    const plan = planAllOf(
      [renamed, definition(['looseObject', { note: text }])],
      false,
    );

    expect(plan.renameMerge).toBe(true);
    expect(plan.mergesObjects).toBe(true);
  });

  it('keeps the intersection when merging renamed keys would lose a declaration', () => {
    const plan = planAllOf(
      [renamed, definition(['looseObject', { first_name: count }])],
      false,
    );

    expect(plan.renameMerge).toBe(false);
    expect(plan.mergesObjects).toBe(false);
  });
});

describe('mergeAllOfObjects', () => {
  it('merges no object when a part is not a plain object', () => {
    const parts = [definition(['object', { a: text }]), text];

    expect(mergeAllOfObjects(parts)).toEqual({ parts, merged: null });
  });
});
