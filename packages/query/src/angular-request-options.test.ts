import {
  type GeneratorMutator,
  type GeneratorVerbOptions,
  GetterPropType,
  OutputClient,
  OutputHttpClient,
  Verbs,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
  type TestOverride,
} from '../../core/src/test-utils';
import { generateQuery, generateQueryHeader } from './index';

const normalize = (code: string) =>
  code.replaceAll(/\s+/g, ' ').replaceAll(/\( | \)/g, (s) => s.trim());

const filterParam = {
  name: 'params',
  definition: 'params?: ListItemsParams',
  implementation: 'params?: ListItemsParams',
  default: false,
  required: false,
  type: GetterPropType.QUERY_PARAM,
} as const;

const headerParam = {
  name: 'headers',
  definition: 'headers?: ListItemsHeaders',
  implementation: 'headers?: ListItemsHeaders',
  default: false,
  required: false,
  type: GetterPropType.HEADER,
} as const;

const schema = (name: string) =>
  ({
    schema: { name, model: '', imports: [] },
    deps: [],
    isOptional: true,
  }) as unknown as NonNullable<GeneratorVerbOptions['queryParams']>;

const withParams = {
  props: [filterParam],
  queryParams: schema('ListItemsParams'),
};
const withHeaders = {
  props: [headerParam],
  headers: schema('ListItemsHeaders'),
};

const generate = async (
  verbOptions: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  override: TestOverride = {},
  { angular = '22.3.4' } = {},
) => {
  const verb = createTestGeneratorVerbOptions({
    verb: Verbs.GET,
    route: '/items',
    pathRoute: '/items',
    operationName: 'listItems',
    typeName: 'listItems',
    ...verbOptions,
    override: {
      ...override,
      query: {
        signal: true,
        useQuery: verbOptions.verb === undefined,
        useMutation: verbOptions.verb !== undefined,
        ...override.query,
      },
    },
  });
  const options = createTestGeneratorOptions({
    route: '/items',
    pathRoute: '/items',
    context: {
      output: {
        client: OutputClient.ANGULAR_QUERY,
        httpClient: OutputHttpClient.ANGULAR,
        packageJson: { dependencies: { '@angular/core': angular } },
      },
    },
  });
  const { implementation } = await generateQuery(
    verb,
    options,
    OutputClient.ANGULAR_QUERY,
  );
  const header = generateQueryHeader({
    title: '',
    isRequestOptions: override.requestOptions !== false,
    isMutator: !!verb.mutator,
    isGlobalMutator: false,
    provideIn: 'root',
    hasAwaitedType: true,
    output: options.context.output,
    spec: options.context.spec,
    verbOptions: { listItems: verb },
    clientImplementation: implementation,
  } as Parameters<typeof generateQueryHeader>[0]);
  return {
    implementation: normalize(implementation),
    header: normalize(
      typeof header === 'string' ? header : header.implementation,
    ),
  };
};

describe('angular-query per-call HttpClient options (#4920)', () => {
  it('replaces the `fetch` option of the hooks with `http`', async () => {
    const { implementation } = await generate();

    expect(implementation).toContain(', http?: HttpClientOptions}');
    expect(implementation).toContain(
      'const {query: queryOptions, http: httpOptions} = options ?? {};',
    );
    expect(implementation).not.toContain('fetch');
  });

  it('takes the options in the request function and passes them to HttpClient', async () => {
    const { implementation } = await generate();

    expect(implementation).toContain(
      'const listItems = (http: HttpClient, options?: HttpClientOptions & { signal?: AbortSignal | null }): Promise<',
    );
    expect(implementation).toContain('(url, options);');
  });

  it('puts the media type and the response type over the per-call options', async () => {
    const { implementation } = await generate({
      response: {
        imports: [],
        schemas: [],
        contentTypes: ['text/plain'],
        isBlob: false,
        definition: { success: 'string', errors: 'unknown' },
        types: {
          success: [
            {
              key: '200',
              value: 'string',
              contentType: 'text/plain',
              originalSchema: { type: 'string' },
            },
          ],
          errors: [],
        },
      } as unknown as GeneratorVerbOptions['response'],
    });

    expect(implementation).toContain(
      "http.get(url, { ...options, responseType: 'text' });",
    );
  });

  it('merges http.params over the query parameters', async () => {
    const { implementation, header } = await generate(withParams);

    expect(implementation).toContain(
      'const httpParams = new HttpParams({ fromObject: filterParams({ ...params, ...paramsToObject(options?.params) }, new Set<string>([])) });',
    );
    expect(implementation).toContain(
      '(url, { ...options, params: httpParams });',
    );
    expect(header).toContain(
      'function paramsToObject(params: object | undefined): object {',
    );
  });

  it('merges http.headers over the header parameters', async () => {
    const { implementation } = await generate(withHeaders);

    expect(implementation).toContain(
      '(merged.has(key) ? merged : merged.set(key, value)), options?.headers instanceof HttpHeaders ? options.headers : new HttpHeaders(options?.headers)) });',
    );
  });

  it('passes the options to a mutation, also without query.signal', async () => {
    const { implementation } = await generate(
      { verb: Verbs.POST },
      { query: { signal: false } },
    );

    expect(implementation).toContain(
      'const listItems = (http: HttpClient, options?: HttpClientOptions): Promise<',
    );
    expect(implementation).toContain('(url, undefined, options);');
    expect(implementation).toContain(
      'const {mutation: mutationOptions, http: httpOptions} = options',
    );
    expect(implementation).toContain(
      ': {mutation: { mutationKey, }, http: undefined};',
    );
    expect(implementation).toContain('return listItems(http, httpOptions)');
  });

  it('passes the options to a query without query.signal', async () => {
    const { implementation } = await generate({}, { query: { signal: false } });

    expect(implementation).toContain('listItems(http, httpOptions);');
  });

  it('takes no options with requestOptions: false', async () => {
    const { implementation, header } = await generate(withParams, {
      requestOptions: false,
    });

    expect(implementation).toContain(
      'options?: { signal?: AbortSignal | null }): Promise<',
    );
    expect(implementation).toContain('{ params: httpParams });');
    expect(implementation).toContain(
      'params ? new HttpParams({ fromObject: filterParams(params, new Set<string>([])) }) : undefined;',
    );
    expect(implementation).not.toContain('httpOptions');
    expect(header).not.toContain('HttpClientOptions');
    expect(header).not.toContain('paramsToObject');
  });

  it('declares the type that the installed Angular version supports', async () => {
    const angular22 = await generate();
    expect(angular22.header).toContain(
      "type HttpClientOptions = Omit<HttpClientCommonOptions, 'observe' | 'responseType'>;",
    );

    const angular21 = await generate({}, {}, { angular: '21.2.0' });
    expect(angular21.header).toContain('interface HttpClientOptions {');
    expect(angular21.header).toContain('readonly withCredentials?: boolean;');
    expect(angular21.header).toContain('ReadonlyArray<string | number');
    expect(angular21.header).not.toContain('reportUploadProgress');
    expect(angular21.header).not.toContain('HttpClientCommonOptions');
    expect(angular21.header).not.toMatch(/readonly (signal|observe)/);
  });
});

const itemBody = {
  definition: 'Item',
  implementation: 'item',
  contentType: 'application/json',
  imports: [],
  schemas: [],
  isOptional: false,
  originalSchema: {},
  default: undefined,
  formData: '',
  formUrlEncoded: '',
} as unknown as GeneratorVerbOptions['body'];

describe('angular-query static request options (#4920)', () => {
  it('puts the static options under the per-call options', async () => {
    const { implementation } = await generate(
      {},
      { requestOptions: { withCredentials: true, timeout: 5000 } },
    );

    expect(implementation).toContain(
      '(url, { withCredentials: true, timeout: 5000, ...options });',
    );
  });

  it('leaves out the keys that the generated request sets or cannot take', async () => {
    const { implementation } = await generate(
      { verb: Verbs.POST },
      {
        requestOptions: {
          context: 'context',
          observe: 'response',
          responseType: 'blob',
          signal: null,
          body: 'static',
          withCredentials: true,
        },
      },
    );

    expect(implementation).toContain(
      '(url, undefined, { withCredentials: true, ...options });',
    );
  });

  it('keeps a static body only for a DELETE operation without its own', async () => {
    const requestOptions = { body: 'static' };
    const without = await generate({ verb: Verbs.DELETE }, { requestOptions });
    expect(without.implementation).toContain(
      "(url, { body: 'static', ...options });",
    );

    const declared = await generate(
      { verb: Verbs.DELETE, body: itemBody },
      { requestOptions },
    );
    expect(declared.implementation).not.toContain("'static'");
  });

  it('lets the headers of a call replace the static headers', async () => {
    const requestOptions = { headers: { 'X-App': 'orval' } };

    const plain = await generate({}, { requestOptions });
    expect(plain.implementation).toContain(
      "(url, { headers: { 'X-App': 'orval', }, ...options });",
    );

    const declared = await generate(withHeaders, { requestOptions });
    expect(declared.implementation).toContain(
      "{ ...(options?.headers ? {} : { 'X-App': 'orval', }) }",
    );
    expect(declared.implementation).not.toContain("{ headers: { 'X-App'");
  });

  it('merges the static params under the query parameters', async () => {
    const requestOptions = { params: { format: 'full' } };

    const plain = await generate({}, { requestOptions });
    expect(plain.implementation).toContain(
      "(url, { params: { format: 'full', }, ...options });",
    );

    const declared = await generate(withParams, { requestOptions });
    expect(declared.implementation).toContain(
      "filterParams({ ...{ format: 'full', }, ...params, ...paramsToObject(options?.params) },",
    );
    expect(declared.implementation).toContain(
      '(url, { ...options, params: httpParams });',
    );
  });
});

describe('angular-query locked request options (#4920)', () => {
  it('puts the locked options over the per-call and static options', async () => {
    const { implementation } = await generate(withParams, {
      requestOptions: { withCredentials: false, timeout: 5000 },
      lockedRequestOptions: { withCredentials: true },
    });

    expect(implementation).toContain(
      '(url, { timeout: 5000, ...options, withCredentials: true, params: httpParams });',
    );
  });

  it('omits the locked keys from the per-call type', async () => {
    const { implementation } = await generate(
      {},
      { lockedRequestOptions: { withCredentials: true, headers: {} } },
    );
    const type = "Omit<NonNullable<HttpClientOptions>, 'withCredentials'>";

    expect(implementation).toContain(`, http?: ${type}}`);
    expect(implementation).toContain(
      `options?: ${type} & { signal?: AbortSignal | null }`,
    );
  });

  it('sets the locked headers after every other header', async () => {
    const { implementation } = await generate(withHeaders, {
      requestOptions: { headers: { 'x-tenant': 'static' } },
      lockedRequestOptions: {
        headers: { 'X-Tenant': 'locked', 'X-Tags': ['a', 'b'] },
      },
    });

    expect(implementation).toContain(
      "new HttpHeaders(options?.headers)).set('X-Tenant', 'locked').set('X-Tags', ['a', 'b']) });",
    );
  });

  it('sets the locked headers of an operation without other headers', async () => {
    const lockedRequestOptions = { headers: { 'X-Tenant': 'locked' } };

    const perCall = await generate({}, { lockedRequestOptions });
    expect(perCall.implementation).toContain(
      "(url, { ...options, headers: (options?.headers instanceof HttpHeaders ? options.headers : new HttpHeaders(options?.headers)).set('X-Tenant', 'locked') });",
    );

    const withStatic = await generate(
      {},
      { lockedRequestOptions, requestOptions: { headers: { 'X-App': 'a' } } },
    );
    expect(withStatic.implementation).toContain(
      "new HttpHeaders(options?.headers ?? { 'X-App': 'a', })).set('X-Tenant', 'locked') });",
    );
  });
});

const createMutator = (hasThirdArg: boolean): GeneratorMutator => ({
  name: 'customClient',
  path: './custom-client',
  default: false,
  hasErrorType: false,
  errorTypeName: '',
  hasSecondArg: true,
  hasThirdArg,
  isHook: false,
});

describe('angular-query mutators (#4920)', () => {
  const twoArguments = { mutator: createMutator(false) };
  const threeArguments = { mutator: createMutator(true) };

  it('gives a mutator with two arguments the HttpClient and no request option', async () => {
    const { implementation, header } = await generate(twoArguments, {
      requestOptions: { withCredentials: true },
    });

    expect(implementation).toContain(
      'const listItems = (http: SecondParameter<typeof customClient>, signal?: AbortSignal) => {',
    );
    expect(implementation).toContain("method: 'GET', signal }, http);");
    expect(implementation).toContain('const {query: queryOptions} = options');
    expect(implementation).toContain('listItems(http, signal);');
    expect(implementation).not.toContain('request');
    expect(implementation).not.toContain('withCredentials');
    expect(header).not.toContain('ThirdParameter');
  });

  it('types the request option from the third argument and forwards it', async () => {
    const { implementation, header } = await generate(threeArguments);

    expect(implementation).toContain(
      'const listItems = (http: SecondParameter<typeof customClient>, options?: ThirdParameter<typeof customClient>, signal?: AbortSignal) => {',
    );
    expect(implementation).toContain(
      "method: 'GET', signal }, http, options);",
    );
    expect(implementation).toContain(
      ', request?: ThirdParameter<typeof customClient>}',
    );
    expect(implementation).toContain(
      'const {query: queryOptions, request: requestOptions} = options ?? {};',
    );
    expect(implementation).toContain(
      'listItems(http, requestOptions, signal);',
    );
    expect(header).toContain(
      'type ThirdParameter<T extends (...args: never[]) => unknown> = globalThis.Parameters<T>[2];',
    );
  });

  it('forwards the request option of a mutation', async () => {
    const { implementation } = await generate({
      verb: Verbs.POST,
      ...threeArguments,
    });

    expect(implementation).toContain(
      'const {mutation: mutationOptions, request: requestOptions} = options',
    );
    expect(implementation).toContain(
      ': {mutation: { mutationKey, }, request: undefined};',
    );
    expect(implementation).toContain('return listItems(http, requestOptions)');
  });

  it('merges the static and the locked options into the third argument', async () => {
    const { implementation } = await generate(threeArguments, {
      requestOptions: { timeout: 5000, tenant: 'static' },
      lockedRequestOptions: { tenant: 'locked' },
    });
    const type =
      "Omit<NonNullable<ThirdParameter<typeof customClient>>, 'tenant'>";

    expect(implementation).toContain(`options?: ${type}, signal?`);
    expect(implementation).toContain(`request?: ${type}}`);
    expect(implementation).toContain(
      "http, { timeout: 5000, ...options, tenant: 'locked' });",
    );
  });

  it('keeps the other headers next to the locked ones', async () => {
    const { implementation, header } = await generate(
      { ...withHeaders, ...threeArguments },
      { lockedRequestOptions: { headers: { 'X-Tenant': 'locked' } } },
    );

    expect(implementation).toContain(
      '{ ...options, headers: mergeHeaders(options?.headers,',
    );
    expect(header).toContain('function mergeHeaders<');
  });

  it('passes the HttpClient to a mutator with requestOptions: false', async () => {
    const { implementation, header } = await generate(threeArguments, {
      requestOptions: false,
    });

    expect(implementation).toContain(
      'const listItems = (http: SecondParameter<typeof customClient>, signal?: AbortSignal) => {',
    );
    expect(implementation).toContain("method: 'GET', signal }, http);");
    expect(implementation).toContain('listItems(http, signal);');
    expect(header).toContain('type SecondParameter<');
  });
});

describe('angular-query cancellation (#4920)', () => {
  it('passes the signal of TanStack Query after the per-call options', async () => {
    const { implementation } = await generate();
    expect(implementation).toContain(
      'listItems(http, { ...httpOptions, signal });',
    );
  });

  it.each([{ requestOptions: true }, { requestOptions: false }])(
    'rejects with the reason of an aborted signal ($requestOptions)',
    async (override) => {
      const { implementation } = await generate({}, override);
      expect(implementation).toContain(
        '=> { if (options?.signal?.aborted) { return Promise.reject(options.signal.reason); }',
      );
    },
  );
});
