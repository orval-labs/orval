import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  type GeneratorVerbOptions,
  type OpenApiSchemaObject,
  OutputHttpClient,
} from '@orval/core';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { createTestGeneratorOptions } from '../../core/src/test-utils';
import { createFrameworkAdapter } from './frameworks';
import { generateQueryHeader } from './index';
import {
  DATE_STRUCTURAL_SHARING_HELPER,
  DATE_STRUCTURAL_SHARING_HELPER_NAME,
  shouldUseDateStructuralSharing,
} from './query-generator';
import { generateQueryOptions, QueryType } from './query-options';

const param = {
  name: 'petId',
  definition: 'petId: number',
  implementation: 'petId: number',
  default: undefined,
  required: true,
  imports: [],
};

describe('date-aware structuralSharing option (#4644)', () => {
  it('is emitted ahead of the caller spread so the caller can override it', () => {
    const out = generateQueryOptions({
      params: [param],
      options: { staleTime: 10000 },
      type: QueryType.QUERY,
      structuralSharing: DATE_STRUCTURAL_SHARING_HELPER_NAME,
    });

    expect(out).toContain(
      `structuralSharing: ${DATE_STRUCTURAL_SHARING_HELPER_NAME},`,
    );
    expect(out).toContain('staleTime: 10000');
    expect(out.indexOf('structuralSharing')).toBeLessThan(
      out.indexOf('...queryOptions'),
    );
  });

  it.each([
    ['a query without params', [], QueryType.QUERY],
    ['a suspense query', [param], QueryType.SUSPENSE_QUERY],
  ])('is emitted for %s', (_, params, type) => {
    const out = generateQueryOptions({
      params,
      type,
      structuralSharing: DATE_STRUCTURAL_SHARING_HELPER_NAME,
    });

    expect(out).toBe(
      ` structuralSharing: ${DATE_STRUCTURAL_SHARING_HELPER_NAME}, ...queryOptions`,
    );
  });

  it('is still emitted when the caller spread is disabled', () => {
    const out = generateQueryOptions({
      params: [param],
      options: false,
      type: QueryType.QUERY,
      structuralSharing: DATE_STRUCTURAL_SHARING_HELPER_NAME,
    });

    expect(out).toBe(
      `structuralSharing: ${DATE_STRUCTURAL_SHARING_HELPER_NAME},`,
    );
  });

  it('leaves the options untouched when not requested', () => {
    const out = generateQueryOptions({
      params: [],
      type: QueryType.QUERY,
    });

    expect(out).toBe('...queryOptions');
  });
});

describe('shouldUseDateStructuralSharing (#4644)', () => {
  const response = (
    schema: OpenApiSchemaObject,
  ): GeneratorVerbOptions['response'] => ({
    imports: [],
    definition: { success: 'Pet', errors: 'unknown' },
    types: {
      success: [
        {
          value: 'Pet',
          contentType: 'application/json',
          key: '200',
          type: 'object',
          isEnum: false,
          hasReadonlyProps: false,
          imports: [],
          schemas: [],
          isRef: false,
          dependencies: [],
          originalSchema: schema,
        },
      ],
      errors: [],
    },
    contentTypes: ['application/json'],
    isBlob: false,
    schemas: [],
  });
  const dated = response({
    type: 'object',
    required: ['createdAt'],
    properties: { createdAt: { type: 'string', format: 'date-time' } },
  });
  const { context } = createTestGeneratorOptions({
    context: {
      target: 'query-test',
      workspace: '/tmp',
      spec: { info: { title: 'Pets', version: '1.0.0' } },
      output: { tsconfig: {} },
    },
  });
  const v5 = createFrameworkAdapter({
    outputClient: 'react-query',
    queryVersion: 5,
  });
  const base = {
    operationName: 'getPet',
    response: dated,
    override: { useDatesTransform: true } as GeneratorVerbOptions['override'],
    context,
    adapter: v5,
  };

  it('applies to a v5 query whose response has dates to convert', () => {
    expect(shouldUseDateStructuralSharing(base)).toBe(true);
  });

  it.each([
    ['react-query', OutputHttpClient.FETCH, true],
    ['react-query', OutputHttpClient.KY, true],
    ['react-query', OutputHttpClient.ANGULAR, true],
    ['react-query', OutputHttpClient.AXIOS, false],
    ['angular-query', OutputHttpClient.FETCH, false],
  ] as const)(
    'follows the %s %s request on a referenced response with several media types',
    (outputClient, httpClient, expected) => {
      const [success] = dated.types.success;
      expect(
        shouldUseDateStructuralSharing({
          ...base,
          adapter: createFrameworkAdapter({ outputClient, queryVersion: 5 }),
          response: {
            ...dated,
            types: {
              success: [
                {
                  ...success,
                  additionalRepresentations: [
                    {
                      contentType: 'text/plain',
                      originalSchema: { type: 'string' },
                    },
                  ],
                },
              ],
              errors: [],
            },
          },
          context: {
            ...context,
            output: { ...context.output, httpClient },
          },
        }),
      ).toBe(expected);
    },
  );

  it('skips a response without dates', () => {
    expect(
      shouldUseDateStructuralSharing({
        ...base,
        response: response({
          type: 'object',
          properties: { name: { type: 'string' } },
        }),
      }),
    ).toBe(false);
  });

  it('skips when useDatesTransform is off', () => {
    expect(
      shouldUseDateStructuralSharing({
        ...base,
        override: {} as GeneratorVerbOptions['override'],
      }),
    ).toBe(false);
  });

  it('skips before TanStack Query v5', () => {
    expect(
      shouldUseDateStructuralSharing({
        ...base,
        adapter: createFrameworkAdapter({
          outputClient: 'react-query',
          queryVersion: 4,
        }),
      }),
    ).toBe(false);
  });

  it('skips Solid Query, which forces structuralSharing off', () => {
    expect(
      shouldUseDateStructuralSharing({
        ...base,
        adapter: createFrameworkAdapter({
          outputClient: 'solid-query',
          queryVersion: 5,
        }),
      }),
    ).toBe(false);
  });

  it('defers to a structuralSharing set in override.query.options', () => {
    expect(
      shouldUseDateStructuralSharing({
        ...base,
        options: { structuralSharing: false },
      }),
    ).toBe(false);
  });
});

describe('generateQueryHeader date-aware structuralSharing helper (#4644)', () => {
  const params = {
    title: 'Api',
    isMutator: false,
    isGlobalMutator: false,
    isRequestOptions: true,
    provideIn: false as const,
    hasAwaitedType: true,
    output: { httpClient: OutputHttpClient.AXIOS },
    verbOptions: {},
  };

  const render = (clientImplementation: string) => {
    const header = generateQueryHeader({
      ...params,
      clientImplementation,
    } as never);
    return typeof header === 'string' ? header : header.implementation;
  };

  it('declares the helper when a query references it', () => {
    expect(
      render(
        `return { queryKey, queryFn, structuralSharing: ${DATE_STRUCTURAL_SHARING_HELPER_NAME}, ...queryOptions }`,
      ),
    ).toContain(`const ${DATE_STRUCTURAL_SHARING_HELPER_NAME} = (`);
  });

  it('omits the helper when nothing references it', () => {
    expect(render('')).not.toContain(DATE_STRUCTURAL_SHARING_HELPER_NAME);
  });
});

describe('date-aware structuralSharing helper runtime (#4644)', () => {
  let dir: string;
  let share: (prev: unknown, next: unknown) => unknown;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'orval-structural-sharing-'));
    const file = path.join(dir, 'helper.ts');
    writeFileSync(
      file,
      `${DATE_STRUCTURAL_SHARING_HELPER}\nexport default ${DATE_STRUCTURAL_SHARING_HELPER_NAME};\n`,
    );
    share = (
      (await import(/* @vite-ignore */ file)) as { default: typeof share }
    ).default;
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const payload = () => ({
    id: 1,
    createdAt: new Date('2024-01-15T10:00:00.000Z'),
    tags: ['a', 'b'],
    owner: { name: 'x', birthday: new Date('1990-05-01T00:00:00.000Z') },
    events: [{ at: new Date('2024-02-01T00:00:00.000Z') }],
  });

  it('keeps the previous reference when only fresh but equal dates arrived', () => {
    const prev = payload();
    expect(share(prev, payload())).toBe(prev);
  });

  it('keeps unchanged branches and dates when another field changes', () => {
    const prev = payload();
    const next = { ...payload(), id: 2 };
    const result = share(prev, next) as ReturnType<typeof payload>;

    expect(result).not.toBe(prev);
    expect(result.id).toBe(2);
    expect(result.createdAt).toBe(prev.createdAt);
    expect(result.owner).toBe(prev.owner);
    expect(result.events).toBe(prev.events);
    expect(result.tags).toBe(prev.tags);
  });

  it('takes the new date when the instant changed', () => {
    const prev = payload();
    const next = payload();
    next.owner.birthday = new Date('1991-05-01T00:00:00.000Z');
    const result = share(prev, next) as ReturnType<typeof payload>;

    expect(result.owner).not.toBe(prev.owner);
    expect(result.owner.birthday).toBe(next.owner.birthday);
    expect(result.createdAt).toBe(prev.createdAt);
    expect(result.events).toBe(prev.events);
  });

  it('detects added, removed and reordered entries', () => {
    expect(share({ a: 1 }, { a: 1, b: undefined })).toEqual({
      a: 1,
      b: undefined,
    });
    const prevArray = [1, 2];
    expect(share(prevArray, [1])).toEqual([1]);
    expect(share(prevArray, [2, 1])).toEqual([2, 1]);
    expect(share({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 });
  });

  it('returns the new value for the first fetch and for non-plain objects', () => {
    const next = payload();
    expect(share(undefined, next)).toBe(next);

    const headers = new Map([['a', '1']]);
    expect(share(new Map([['a', '1']]), headers)).toBe(headers);
  });

  it('shares infinite query pages', () => {
    const prev = { pages: [payload(), payload()], pageParams: [0, 1] };
    const next = {
      pages: [payload(), payload(), payload()],
      pageParams: [0, 1, 2],
    };
    const result = share(prev, next) as typeof prev;

    expect(result).not.toBe(prev);
    expect(result.pages[0]).toBe(prev.pages[0]);
    expect(result.pages[1]).toBe(prev.pages[1]);
    expect(result.pages[2]).toBe(next.pages[2]);
  });

  it('returns an array with extra properties as is, like replaceEqualDeep', () => {
    const prev = Object.assign([1], { total: 1 });
    const next = Object.assign([1], { total: 2 });
    const result = share(prev, next) as typeof next;

    expect(result).toBe(next);
    expect(result.total).toBe(2);
  });
});
