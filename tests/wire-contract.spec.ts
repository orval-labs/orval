import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import axios, { type AxiosInstance, type CreateAxiosDefaults } from 'axios';
import { generate } from 'orval';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vite-plus/test';

import { type CapturedRequest, startWireServer } from './wire-contract/server';

// Sends requests with the generated clients to a loopback server and compares
// the raw request targets with handwritten ones.

const CLIENT_TIMEOUT = 2000;
const TEST_TIMEOUT = 5000;

/** The operations of `specifications/wire-contract.yaml`, in both clients. */
interface Api {
  getItem: (id: string) => Promise<unknown>;
  getScalars: (params?: {
    q?: string | null;
    flag?: boolean;
    page?: number;
  }) => Promise<unknown>;
  getRepeated: (params: { tag: string[] }) => Promise<unknown>;
  getCsv: (params: { csv: string[] }) => Promise<unknown>;
  search: (params: {
    ids?: string[];
    tags?: string[];
    words?: string[];
  }) => Promise<unknown>;
  getDeep: (params: {
    filter: { status?: string; limit?: number };
  }) => Promise<unknown>;
  getFormObject: (params: {
    sort?: { by?: string; dir?: string };
    range?: { min?: number; max?: number };
  }) => Promise<unknown>;
  getInstants: (params: { at?: Date; times?: Date[] }) => Promise<unknown>;
}

interface WireCase {
  name: string;
  call: (api: Api) => Promise<unknown>;
  /** The raw request target, per client where they differ by design. */
  expected: string | { fetch: string; axios: string };
}

const instant = new Date('2024-05-06T07:08:09.000Z');
const nextInstant = new Date('2024-05-07T07:08:09.000Z');

const commonPathCases: WireCase[] = [
  {
    name: 'path: space',
    call: (api) => api.getItem('a b'),
    expected: '/items/a%20b',
  },
  {
    name: 'path: Unicode',
    call: (api) => api.getItem('é世'),
    expected: '/items/%C3%A9%E4%B8%96',
  },
];

// `urlEncodeParameters` is off by default. A path value then goes into the URL
// as it is, and only the URL parser encodes it.
const pathCases: WireCase[] = [
  ...commonPathCases,
  {
    name: 'path: slash',
    call: (api) => api.getItem('a/b'),
    expected: '/items/a/b',
  },
  {
    name: 'path: pre-encoded slash',
    call: (api) => api.getItem('a%2Fb'),
    expected: '/items/a%2Fb',
  },
  {
    name: 'path: pre-encoded space',
    call: (api) => api.getItem('hello%20world'),
    expected: '/items/hello%20world',
  },
];

const escapedPathCases: WireCase[] = [
  ...commonPathCases,
  {
    name: 'path: slash',
    call: (api) => api.getItem('a/b'),
    expected: '/items/a%2Fb',
  },
  {
    name: 'path: question mark',
    call: (api) => api.getItem('a?b'),
    expected: '/items/a%3Fb',
  },
  {
    name: 'path: hash',
    call: (api) => api.getItem('a#b'),
    expected: '/items/a%23b',
  },
  {
    name: 'path: percent sign',
    call: (api) => api.getItem('100%'),
    expected: '/items/100%25',
  },
  {
    name: 'path: pre-encoded slash',
    call: (api) => api.getItem('a%2Fb'),
    expected: '/items/a%252Fb',
  },
];

// Left out until the clients agree with the specification: `Date` path
// parameters and date-only query values (#5177), and empty arrays with
// `explode: false` (#5178).
//
// The targets are what the clients send on master. The axios client leaves
// `params` to the Axios instance, which ignores `style` and `explode` (#5007).
// The fetch client encodes the comma of a `form` value as `%2C` and leaves the
// brackets of a `deepObject` key as they are.
const queryCases: WireCase[] = [
  {
    name: 'query: reserved characters',
    call: (api) => api.getScalars({ q: 'a b&c=d/e?f#g+h%' }),
    expected: '/scalars?q=a+b%26c%3Dd%2Fe%3Ff%23g%2Bh%25',
  },
  {
    name: 'query: reserved characters that Axios keeps',
    call: (api) => api.getScalars({ q: 'a:b,c$d' }),
    expected: {
      fetch: '/scalars?q=a%3Ab%2Cc%24d',
      axios: '/scalars?q=a:b,c$d',
    },
  },
  {
    name: 'query: Unicode',
    call: (api) => api.getScalars({ q: 'é世' }),
    expected: '/scalars?q=%C3%A9%E4%B8%96',
  },
  {
    name: 'query: pre-encoded value',
    call: (api) => api.getScalars({ q: 'hello%20world' }),
    expected: '/scalars?q=hello%2520world',
  },
  {
    name: 'query: null',
    call: (api) => api.getScalars({ q: null }),
    expected: { fetch: '/scalars?q=null', axios: '/scalars' },
  },
  {
    name: 'query: omitted',
    call: (api) => api.getScalars(),
    expected: '/scalars',
  },
  {
    name: 'query: undefined',
    call: (api) => api.getScalars({ q: undefined }),
    expected: '/scalars',
  },
  {
    name: 'query: false',
    call: (api) => api.getScalars({ flag: false }),
    expected: '/scalars?flag=false',
  },
  {
    name: 'query: zero',
    call: (api) => api.getScalars({ page: 0 }),
    expected: '/scalars?page=0',
  },
  {
    name: 'query: false and zero next to an omitted value',
    call: (api) => api.getScalars({ q: undefined, flag: false, page: 0 }),
    expected: '/scalars?flag=false&page=0',
  },
  {
    name: 'query: empty string',
    call: (api) => api.getScalars({ q: '' }),
    expected: '/scalars?q=',
  },
  {
    name: 'query: form array, explode true',
    call: (api) => api.getRepeated({ tag: ['b', 'a', 'b'] }),
    expected: {
      fetch: '/repeated?tag=b&tag=a&tag=b',
      axios: '/repeated?tag%5B%5D=b&tag%5B%5D=a&tag%5B%5D=b',
    },
  },
  {
    name: 'query: form array with reserved characters, explode true',
    call: (api) => api.getRepeated({ tag: ['a&b', 'c d'] }),
    expected: {
      fetch: '/repeated?tag=a%26b&tag=c+d',
      axios: '/repeated?tag%5B%5D=a%26b&tag%5B%5D=c+d',
    },
  },
  {
    name: 'query: empty form array, explode true',
    call: (api) => api.getRepeated({ tag: [] }),
    expected: '/repeated',
  },
  {
    name: 'query: form array, explode false (#5007)',
    call: (api) => api.getCsv({ csv: ['a', 'b'] }),
    expected: {
      fetch: '/csv?csv=a%2Cb',
      axios: '/csv?csv%5B%5D=a&csv%5B%5D=b',
    },
  },
  {
    name: 'query: pipeDelimited',
    call: (api) => api.search({ tags: ['x', 'y'] }),
    expected: {
      fetch: '/search?tags=x%7Cy',
      axios: '/search?tags%5B%5D=x&tags%5B%5D=y',
    },
  },
  {
    name: 'query: spaceDelimited',
    call: (api) => api.search({ words: ['p', 'q'] }),
    expected: {
      fetch: '/search?words=p%20q',
      axios: '/search?words%5B%5D=p&words%5B%5D=q',
    },
  },
  {
    name: 'query: three array styles in one request (#4916)',
    call: (api) =>
      api.search({ ids: ['1', '2'], tags: ['x', 'y'], words: ['p', 'q'] }),
    expected: {
      fetch: '/search?ids=1%2C2&tags=x%7Cy&words=p%20q',
      axios:
        '/search?ids%5B%5D=1&ids%5B%5D=2&tags%5B%5D=x&tags%5B%5D=y&words%5B%5D=p&words%5B%5D=q',
    },
  },
  {
    name: 'query: array items with a space are encoded once (#4916)',
    call: (api) => api.search({ ids: ['a b', 'c'], tags: ['x y', 'z'] }),
    expected: {
      fetch: '/search?ids=a+b%2Cc&tags=x%20y%7Cz',
      axios: '/search?ids%5B%5D=a+b&ids%5B%5D=c&tags%5B%5D=x+y&tags%5B%5D=z',
    },
  },
  {
    name: 'query: deepObject',
    call: (api) => api.getDeep({ filter: { status: 'open', limit: 5 } }),
    expected: {
      fetch: '/deep?filter[status]=open&filter[limit]=5',
      axios: '/deep?filter%5Bstatus%5D=open&filter%5Blimit%5D=5',
    },
  },
  {
    name: 'query: form object, explode true',
    call: (api) => api.getFormObject({ sort: { by: 'name', dir: 'asc' } }),
    expected: {
      fetch: '/form-object?by=name&dir=asc',
      axios: '/form-object?sort%5Bby%5D=name&sort%5Bdir%5D=asc',
    },
  },
  {
    name: 'query: form object, explode false',
    call: (api) => api.getFormObject({ range: { min: 1, max: 5 } }),
    expected: {
      fetch: '/form-object?range=min%2C1%2Cmax%2C5',
      axios: '/form-object?range%5Bmin%5D=1&range%5Bmax%5D=5',
    },
  },
  {
    name: 'query: date-time',
    call: (api) => api.getInstants({ at: instant }),
    expected: {
      fetch: '/instants?at=2024-05-06T07%3A08%3A09.000Z',
      axios: '/instants?at=2024-05-06T07:08:09.000Z',
    },
  },
  {
    name: 'query: date-time array',
    call: (api) => api.getInstants({ times: [instant, nextInstant] }),
    expected: {
      fetch:
        '/instants?times=2024-05-06T07%3A08%3A09.000Z&times=2024-05-07T07%3A08%3A09.000Z',
      axios:
        '/instants?times%5B%5D=2024-05-06T07:08:09.000Z&times%5B%5D=2024-05-07T07:08:09.000Z',
    },
  },
];

const variants = [
  { name: 'fetch', client: 'fetch', cases: [...pathCases, ...queryCases] },
  { name: 'axios', client: 'axios', cases: [...pathCases, ...queryCases] },
  {
    name: 'fetch with urlEncodeParameters',
    client: 'fetch',
    urlEncodeParameters: true,
    cases: escapedPathCases,
  },
  {
    name: 'axios with urlEncodeParameters',
    client: 'axios',
    urlEncodeParameters: true,
    cases: escapedPathCases,
  },
] as const;

type Variant = (typeof variants)[number];

let dir: string | undefined;
const server = await startWireServer();
/** The generated module of each variant, by its name. */
const modules = new Map<string, unknown>();

beforeAll(async () => {
  dir = await mkdtemp(path.join(import.meta.dirname, '.tmp-wire-contract-'));
  for (const [index, variant] of variants.entries()) {
    const target = path.join(dir, `client-${index}.ts`);
    await generate(
      {
        input: path.join(
          import.meta.dirname,
          'specifications/wire-contract.yaml',
        ),
        output: {
          target,
          client: variant.client,
          urlEncodeParameters:
            'urlEncodeParameters' in variant && variant.urlEncodeParameters,
          // Types the date-time parameters as `Date`.
          override: { useDates: true },
        },
      },
      dir,
    );
    modules.set(variant.name, await import(pathToFileURL(target).href));
  }
}, 30_000);

const describeRequests = (requests: CapturedRequest[]) =>
  requests.map(({ method, target }) => `${method} ${target}`);

const expectNoUnexpectedRequests = () => {
  expect(
    describeRequests(server.takeUnexpected()),
    'requests outside an open case',
  ).toEqual([]);
};

afterEach(() => {
  vi.unstubAllGlobals();
  expectNoUnexpectedRequests();
});

afterAll(async () => {
  try {
    await server.close();
    expectNoUnexpectedRequests();
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const connectAxios = (
  { name }: Variant,
  baseUrl: string,
  config?: CreateAxiosDefaults,
) =>
  (
    modules.get(name) as { getWireContract: (instance: AxiosInstance) => Api }
  ).getWireContract(
    axios.create({
      baseURL: baseUrl,
      timeout: CLIENT_TIMEOUT,
      // Loopback only, also when the environment sets a proxy.
      proxy: false,
      ...config,
    }),
  );

const connect = (variant: Variant, baseUrl: string) => {
  if (variant.client === 'axios') return connectAxios(variant, baseUrl);
  // The generated fetch client requests a relative URL.
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
    realFetch(baseUrl + input, {
      ...init,
      signal: AbortSignal.timeout(CLIENT_TIMEOUT),
    }),
  );
  return modules.get(variant.name) as Api;
};

const expectRequest = async (
  expected: string,
  send: (baseUrl: string) => Promise<unknown>,
) => {
  const wireCase = server.openCase();
  let failure: { error: unknown } | undefined;
  try {
    await send(wireCase.baseUrl);
  } catch (error) {
    failure = { error };
    server.closeConnections();
  }

  expect(
    describeRequests(wireCase.close()),
    failure && `the client failed: ${String(failure.error)}`,
  ).toEqual([`GET ${expected}`]);
  if (failure) throw failure.error;
};

describe.each(variants)('$name', (variant) => {
  test.each<WireCase>(variant.cases)(
    '$name',
    async ({ call, expected }) => {
      await expectRequest(
        typeof expected === 'string' ? expected : expected[variant.client],
        (baseUrl) => call(connect(variant, baseUrl)),
      );
    },
    TEST_TIMEOUT,
  );
});

test(
  'axios: the instance decides the array format (#5007)',
  async () => {
    await expectRequest('/csv?csv=a&csv=b', (baseUrl) =>
      connectAxios(variants[1], baseUrl, {
        paramsSerializer: { indexes: null },
      }).getCsv({ csv: ['a', 'b'] }),
    );
  },
  TEST_TIMEOUT,
);
