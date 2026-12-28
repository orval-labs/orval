import type {
  GeneratorMutator,
  GeneratorVerbOptions,
  ResReqTypesValue,
} from '@orval/core';
import { OutputClient, OutputHttpClient } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  getAcceptResponseType,
  getAcceptTypeDefinition,
  getResponseAccept,
} from './accept';
import { generateQuery } from './index';

const success = (
  ...types: (Partial<ResReqTypesValue> | string)[]
): GeneratorVerbOptions['response'] =>
  ({
    imports: [],
    schemas: [],
    contentTypes: [],
    isBlob: false,
    definition: { success: 'Item | string', errors: 'unknown' },
    types: {
      success: types.map((type) => ({
        key: '200',
        value: 'Item',
        ...(typeof type === 'string' ? { contentType: type } : type),
      })) as ResReqTypesValue[],
      errors: [],
    },
  }) as GeneratorVerbOptions['response'];

const jsonOrText = success('application/json', 'text/plain');

const makeVerbOptions = (
  overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
) =>
  createTestGeneratorVerbOptions({
    verb: 'get',
    route: '/report',
    pathRoute: '/report',
    operationName: 'report',
    typeName: 'report',
    response: jsonOrText,
    ...overrides,
  });

const mutator: GeneratorMutator = {
  name: 'customClient',
  path: '/path/to/mutator.ts',
  default: false,
  hasErrorType: false,
  errorTypeName: '',
  hasSecondArg: true,
  hasThirdArg: false,
  isHook: false,
};

const angularContext = createTestContextSpec({
  output: { httpClient: OutputHttpClient.ANGULAR },
});

describe('getResponseAccept', () => {
  it.each([
    ['one media type', makeVerbOptions({ response: success('text/plain') })],
    [
      'one media type for several statuses',
      makeVerbOptions({
        response: success('application/json', {
          key: '201',
          contentType: 'application/json',
        }),
      }),
    ],
    [
      'a status without a body',
      makeVerbOptions({
        response: success('application/json', { key: '204', contentType: '' }),
      }),
    ],
    ['a custom mutator', makeVerbOptions({ mutator })],
  ])('leaves out an operation with %s', (_name, verbOptions) => {
    expect(getResponseAccept(verbOptions, angularContext)).toBeUndefined();
  });

  it('leaves out another httpClient', () => {
    expect(
      getResponseAccept(
        makeVerbOptions(),
        createTestContextSpec({
          output: { httpClient: OutputHttpClient.AXIOS },
        }),
      ),
    ).toBeUndefined();
  });

  it('includes the further media types of a $ref response', () => {
    const accept = getResponseAccept(
      makeVerbOptions({
        response: success({
          contentType: 'text/plain',
          additionalRepresentations: [{ contentType: 'application/json' }],
        }),
      }),
      angularContext,
    );

    expect([...(accept?.responseTypes.keys() ?? [])]).toEqual([
      'text/plain',
      'application/json',
    ]);
  });

  it.each([
    [['text/plain', 'application/json'], 'application/json'],
    [['text/plain', 'application/vnd.item+json'], 'application/vnd.item+json'],
    [['application/x-ndjson', 'application/json'], 'application/json'],
    [['image/png', 'text/plain'], 'image/png'],
  ])('asks for the default of %j', (contentTypes, defaultContentType) => {
    expect(
      getResponseAccept(
        makeVerbOptions({ response: success(...contentTypes) }),
        angularContext,
      )?.defaultContentType,
    ).toBe(defaultContentType);
  });

  it.each([
    [{ contentType: 'application/vnd.item+json' }, 'json'],
    [{ contentType: 'TEXT/CSV' }, 'text'],
    [{ contentType: 'application/xml' }, 'text'],
    [{ contentType: 'application/x-ndjson' }, 'text'],
    [
      { contentType: 'application/yaml', originalSchema: { type: 'string' } },
      'text',
    ],
    [{ contentType: 'application/pdf' }, 'blob'],
    [
      {
        contentType: 'text/csv',
        originalSchema: { type: 'string', format: 'binary' },
      },
      'blob',
    ],
    [{ contentType: 'application/vnd.unknown' }, 'blob'],
  ] as const)('reads %j as %s', (type, responseType) => {
    expect(
      getResponseAccept(
        makeVerbOptions({ response: success('application/json', type) }),
        angularContext,
      )?.responseTypes.get(type.contentType),
    ).toBe(responseType);
  });

  it.each([
    [
      'a component schema',
      {},
      createTestContextSpec({
        output: { httpClient: OutputHttpClient.ANGULAR },
        spec: { components: { schemas: { ReportAccept: { type: 'object' } } } },
      }),
    ],
    [
      'the enum of a query parameter named accept',
      {
        queryParams: {
          schema: { name: 'ReportParams', model: '', imports: [] },
          deps: [{ name: 'ReportAccept', model: '', imports: [] }],
          isOptional: true,
        },
      },
      angularContext,
    ],
  ])('does not reuse the name of %s', (_name, overrides, context) => {
    expect(
      getResponseAccept(makeVerbOptions(overrides), context)?.typeName,
    ).toBe('ReportAccept2');
  });
});

it('escapes a media type that holds a quote', () => {
  const accept = getResponseAccept(
    makeVerbOptions({ response: success('application/json', "text/a'b") }),
    angularContext,
  );

  expect(accept && getAcceptTypeDefinition(accept)).toBe(
    String.raw`export type ReportAccept = 'application/json' | 'text/a\'b';`,
  );
  expect(accept && getAcceptResponseType(accept).expression).toBe(
    String.raw`$accept === 'text/a\'b' ? 'text' : 'json'`,
  );
});

describe('angular-query output for several media types (#4930)', () => {
  const generate = async (
    overrides: Parameters<typeof makeVerbOptions>[0] = {},
    output: { tsconfig?: object } = {},
  ) => {
    const { implementation } = await generateQuery(
      makeVerbOptions({
        ...overrides,
        override: {
          ...overrides.override,
          query: { useQuery: true, signal: true, ...overrides.override?.query },
        },
      }),
      createTestGeneratorOptions({
        route: '/report',
        pathRoute: '/report',
        context: {
          output: {
            client: OutputClient.ANGULAR_QUERY,
            httpClient: OutputHttpClient.ANGULAR,
            ...output,
          },
        },
      }),
      OutputClient.ANGULAR_QUERY,
    );
    return implementation;
  };

  it('passes the option to the request and to the query key', async () => {
    const implementation = await generate();

    expect(implementation).toContain(
      "const $accept = options?.accept ?? 'application/json';",
    );
    expect(implementation).toContain(
      "http.request('GET', url, { headers: { Accept: $accept }, responseType: $responseType })",
    );
    expect(implementation).toContain(
      'report(http, { signal, ...fetchOptions, accept: options?.accept })',
    );
    expect(implementation).toContain('getReportQueryKey(options?.accept)');
    expect(implementation).toContain('): Promise<Item | string> =>');
  });

  it('keeps the JSON overload when every media type is JSON', async () => {
    const implementation = await generate({
      response: success('application/json', 'application/vnd.item+json'),
    });

    expect(implementation).toContain(
      'http.get<Item | string>(url, { headers: { Accept: $accept } })',
    );
    expect(implementation).not.toContain('$responseType');
  });

  it('still declares the options when the query signal is off', async () => {
    expect(
      await generate({ override: { query: { signal: false } } }),
    ).toContain(
      'options?: { signal?: AbortSignal | null; accept?: ReportAccept }',
    );
  });

  it('accepts undefined under exactOptionalPropertyTypes', async () => {
    expect(
      await generate(
        {},
        {
          tsconfig: { compilerOptions: { exactOptionalPropertyTypes: true } },
        },
      ),
    ).toContain(
      'options?: { signal?: AbortSignal | null; accept?: ReportAccept | undefined }',
    );
  });

  it('gives the hooks no option without request options', async () => {
    const implementation = await generate({
      override: { requestOptions: false },
    });

    expect(implementation).toContain('accept?: ReportAccept }');
    expect(implementation).not.toContain('options?.accept)');
    expect(implementation).toContain('getReportQueryKey()');
  });

  it('changes nothing for one media type', async () => {
    expect(
      await generate({ response: success('application/json') }),
    ).not.toMatch(/accept/i);
  });
});
