import { type GetterProps, GetterPropType } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  getQueryKeyBodyObject,
  getQueryKeyHeaderNames,
  getQueryKeyHeadersObject,
  getQueryKeyProps,
} from './query-key-headers';

const headers = {
  schema: { name: 'ListPetsHeaders', model: '', imports: [] },
  deps: [],
  isOptional: true,
  paramNames: ['Authorization', 'X-Tenant', "X-Owner's"],
};

const props: GetterProps = [
  {
    name: 'petId',
    definition: 'petId: string',
    implementation: 'petId: string',
    default: undefined,
    required: true,
    type: GetterPropType.PARAM,
  },
  {
    name: 'headers',
    definition: 'headers?: ListPetsHeaders',
    implementation: 'headers?: ListPetsHeaders',
    default: undefined,
    required: false,
    type: GetterPropType.HEADER,
  },
];

describe('getQueryKeyHeaderNames', () => {
  it('matches case-insensitively and keeps the declared names', () => {
    expect(getQueryKeyHeaderNames(headers, ['x-TENANT', 'X-Unknown'])).toEqual([
      'X-Tenant',
    ]);
  });

  it('allows no header without an allowlist or header params', () => {
    expect(getQueryKeyHeaderNames(headers)).toEqual([]);
    expect(getQueryKeyHeaderNames(undefined, ['X-Tenant'])).toEqual([]);
  });
});

describe('getQueryKeyProps', () => {
  it('drops the headers prop when no header is allowed', () => {
    expect(getQueryKeyProps(props, headers, [])).toEqual([props[0]]);
  });

  it('narrows the headers prop to the allowed names', () => {
    const [petId, narrowed] = getQueryKeyProps(props, headers, ['X-Tenant']);

    expect(petId).toEqual(props[0]);
    expect(narrowed.implementation).toBe(
      "headers?: Pick<ListPetsHeaders, 'X-Tenant'>",
    );
    expect(narrowed.definition).toBe(narrowed.implementation);
  });

  it('makes the allowed names optional for a partial key', () => {
    const [, partial] = getQueryKeyProps(props, headers, ['X-Tenant'], true);

    expect(partial.implementation).toBe(
      "headers?: Partial<Pick<ListPetsHeaders, 'X-Tenant'>>",
    );
  });
});

describe('getQueryKeyBodyObject', () => {
  it('leaves out only an undefined body', () => {
    expect(getQueryKeyBodyObject('pet')).toBe(
      'pet !== undefined ? { body: pet } : {}',
    );
  });
});

describe('getQueryKeyHeadersObject', () => {
  it('escapes the header names', () => {
    expect(getQueryKeyHeadersObject(["X-Owner's"], 'headers')).toBe(
      String.raw`{ headers: { ...(headers?.['X-Owner\'s'] !== undefined ? { ['X-Owner\'s']: headers?.['X-Owner\'s'] } : {}) } }`,
    );
  });
});
