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
// the raw requests with handwritten ones.

const CLIENT_TIMEOUT = 2000;
const TEST_TIMEOUT = 5000;

/** The operations of `specifications/wire-contract.yaml`, in every client. */
interface Api {
  getItem: (id: string) => Promise<unknown>;
  getDay: (day: Date) => Promise<unknown>;
  getEvent: (at: Date) => Promise<unknown>;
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
  getDays: (params: { since?: Date; days?: Date[] }) => Promise<unknown>;
  getInstants: (params: { at?: Date; times?: Date[] }) => Promise<unknown>;
  createDocument: (body: DocumentBody) => Promise<unknown>;
  replaceDocument: (body: DocumentBody) => Promise<unknown>;
  updateDocument: (body: DocumentBody) => Promise<unknown>;
  deleteDocuments: (body: { ids?: number[] }) => Promise<unknown>;
  sendText: (body: string) => Promise<unknown>;
  sendMixed: (body: { name?: string } | Blob) => Promise<unknown>;
  submitForm: (body: {
    text?: string;
    count?: number;
    flag?: boolean;
    tag?: string[];
    omitted?: string;
  }) => Promise<unknown>;
  upload: (body: {
    title?: string;
    count?: number;
    tag?: string[];
    file?: Blob;
  }) => Promise<unknown>;
  putBinary: (body: Blob) => Promise<unknown>;
  getWithHeaders: (headers?: {
    'X-Text'?: string;
    'X-Count'?: number;
    'X-Flag'?: boolean;
    'X-Day'?: Date;
    'X-At'?: Date;
    'X-Days'?: Date[];
    'X-List'?: string[];
  }) => Promise<unknown>;
  postWithHeader: (
    body: { name?: string },
    headers: { 'X-Request-Id': string },
  ) => Promise<unknown>;
  deleteWithHeader: (headers: { 'X-Request-Id': string }) => Promise<unknown>;
}

/** One value, or a value per client where they differ by design. */
type PerClient<T> = T | { fetch: T; axios: T };

/** An array for a repeated header, `undefined` for an absent one. */
type HeaderValue = string | string[] | undefined;

type Part = [
  name: string,
  value: string | { filename: string; type: string; bytes: number[] },
];

/** A request body, and how to read the captured bytes to compare them. */
type WireBody =
  | { json: unknown }
  | { text: string }
  | { bytes: number[] }
  | { multipart: Part[] };

interface WireCase {
  name: string;
  call: (api: Api) => Promise<unknown>;
  /** `GET` by default. */
  method?: string;
  /** The raw request target. */
  expected: PerClient<string>;
  /** By lowercase name. */
  headers?: Record<string, PerClient<HeaderValue>>;
  body?: WireBody;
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
  {
    name: 'path: date-only',
    call: (api) => api.getDay(instant),
    expected: '/days/2024-05-06',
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
  {
    name: 'path: date-time',
    call: (api) => api.getEvent(instant),
    expected: '/events/2024-05-06T07:08:09.000Z',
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
  {
    name: 'path: date-time',
    call: (api) => api.getEvent(instant),
    expected: '/events/2024-05-06T07%3A08%3A09.000Z',
  },
];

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
    name: 'query: empty form array, explode false (#5178)',
    call: (api) => api.getCsv({ csv: [] }),
    expected: '/csv',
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
    name: 'query: empty arrays next to one with items (#5178)',
    call: (api) => api.search({ ids: ['1'], tags: [], words: [] }),
    expected: { fetch: '/search?ids=1', axios: '/search?ids%5B%5D=1' },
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
    name: 'query: date-only (#5177)',
    call: (api) => api.getDays({ since: instant }),
    expected: '/days?since=2024-05-06',
  },
  {
    name: 'query: date-only array (#5177)',
    call: (api) => api.getDays({ days: [instant, nextInstant] }),
    expected: {
      fetch: '/days?days=2024-05-06&days=2024-05-07',
      axios: '/days?days%5B%5D=2024-05-06&days%5B%5D=2024-05-07',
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

const documentBody = {
  title: 'Zoë 世界',
  count: 0,
  active: false,
  tags: ['b', 'a'],
  author: { name: 'Ada' },
  note: null,
};
type DocumentBody = typeof documentBody;

const documentCase = {
  expected: '/documents',
  headers: { 'content-type': 'application/json' },
  body: { json: documentBody },
};
// Not valid UTF-8.
const binary = new Uint8Array([0x00, 0xff, 0x80, 0x41]);

// Left out: an optional JSON body that the caller omits, because the fetch
// client still sends `Content-Type: application/json` (#5183).
//
// Where an operation takes JSON or binary, the fetch client leaves the
// `Content-Type` of a `Blob` to its `type`.
const bodyCases: WireCase[] = [
  {
    ...documentCase,
    name: 'body: JSON object, POST',
    method: 'POST',
    call: (api) => api.createDocument(structuredClone(documentBody)),
  },
  {
    ...documentCase,
    name: 'body: JSON object, PUT',
    method: 'PUT',
    call: (api) => api.replaceDocument(structuredClone(documentBody)),
  },
  {
    ...documentCase,
    name: 'body: JSON object, PATCH',
    method: 'PATCH',
    call: (api) => api.updateDocument(structuredClone(documentBody)),
  },
  {
    name: 'body: JSON object, DELETE',
    method: 'DELETE',
    call: (api) => api.deleteDocuments({ ids: [0, 2] }),
    expected: '/documents',
    headers: { 'content-type': 'application/json' },
    body: { json: { ids: [0, 2] } },
  },
  {
    name: 'body: JSON string (#5082)',
    method: 'POST',
    call: (api) => api.sendText('text'),
    expected: '/text',
    headers: { 'content-type': 'application/json' },
    body: { text: '"text"' },
  },
  {
    name: 'body: JSON object where the operation also takes binary (#5000)',
    method: 'POST',
    call: (api) => api.sendMixed({ name: 'Ada' }),
    expected: '/mixed',
    headers: { 'content-type': 'application/json' },
    body: { json: { name: 'Ada' } },
  },
  {
    name: 'body: typed Blob where the operation also takes JSON',
    method: 'POST',
    call: (api) =>
      api.sendMixed(new Blob([binary], { type: 'application/octet-stream' })),
    expected: '/mixed',
    headers: { 'content-type': 'application/octet-stream' },
    body: { bytes: [0x00, 0xff, 0x80, 0x41] },
  },
  {
    name: 'body: form-urlencoded',
    method: 'POST',
    call: (api) =>
      api.submitForm({
        text: 'a b&c=d+é',
        count: 0,
        flag: false,
        tag: ['b', 'a'],
      }),
    expected: '/form',
    headers: {
      'content-type': {
        fetch: 'application/x-www-form-urlencoded',
        axios: 'application/x-www-form-urlencoded;charset=utf-8',
      },
    },
    body: {
      text: 'text=a+b%26c%3Dd%2B%C3%A9&count=0&flag=false&tag=b&tag=a',
    },
  },
  {
    name: 'body: multipart',
    method: 'POST',
    call: (api) =>
      api.upload({
        title: 'Zoë & co',
        count: 0,
        tag: ['b', 'a'],
        file: new File([binary], 'a.bin', { type: 'application/octet-stream' }),
      }),
    expected: '/upload',
    headers: {
      'content-type': expect.stringMatching(
        /^multipart\/form-data; boundary=[^;\s]+$/,
      ) as string,
    },
    body: {
      multipart: [
        ['title', 'Zoë & co'],
        ['count', '0'],
        ['tag', 'b'],
        ['tag', 'a'],
        [
          'file',
          {
            filename: 'a.bin',
            type: 'application/octet-stream',
            bytes: [0x00, 0xff, 0x80, 0x41],
          },
        ],
      ],
    },
  },
  {
    name: 'body: octet-stream',
    method: 'PUT',
    call: (api) => api.putBinary(new Blob([binary])),
    expected: '/binary',
    headers: { 'content-type': 'application/octet-stream' },
    body: { bytes: [0x00, 0xff, 0x80, 0x41] },
  },
];

// Axios sends an array as one header line per item, which HTTP treats as the
// same list.
const headerCases: WireCase[] = [
  {
    name: 'header: string with a space and a colon',
    call: (api) => api.getWithHeaders({ 'X-Text': 'a b: c;d=e,f' }),
    expected: '/headers',
    headers: { 'x-text': 'a b: c;d=e,f' },
  },
  {
    name: 'header: zero',
    call: (api) => api.getWithHeaders({ 'X-Count': 0 }),
    expected: '/headers',
    headers: { 'x-count': '0' },
  },
  {
    name: 'header: false (#5182)',
    call: (api) => api.getWithHeaders({ 'X-Flag': false }),
    expected: '/headers',
    headers: { 'x-flag': 'false' },
  },
  {
    name: 'header: date-only and date-time (#5151)',
    call: (api) => api.getWithHeaders({ 'X-Day': instant, 'X-At': instant }),
    expected: '/headers',
    headers: { 'x-day': '2024-05-06', 'x-at': '2024-05-06T07:08:09.000Z' },
  },
  {
    name: 'header: date-only array (#5151)',
    call: (api) => api.getWithHeaders({ 'X-Days': [instant, nextInstant] }),
    expected: '/headers',
    headers: {
      'x-days': {
        fetch: '2024-05-06,2024-05-07',
        axios: ['2024-05-06', '2024-05-07'],
      },
    },
  },
  {
    name: 'header: array',
    call: (api) => api.getWithHeaders({ 'X-List': ['a', 'b'] }),
    expected: '/headers',
    headers: { 'x-list': { fetch: 'a,b', axios: ['a', 'b'] } },
  },
  {
    name: 'header: omitted',
    call: (api) => api.getWithHeaders(),
    expected: '/headers',
    headers: { 'x-text': undefined, 'x-count': undefined, 'x-list': undefined },
  },
  {
    name: 'header: undefined next to a value',
    call: (api) => api.getWithHeaders({ 'X-Text': undefined, 'X-Count': 5 }),
    expected: '/headers',
    headers: { 'x-text': undefined, 'x-count': '5' },
  },
  {
    name: 'header: next to a JSON body',
    method: 'POST',
    call: (api) =>
      api.postWithHeader({ name: 'Ada' }, { 'X-Request-Id': 'r-1' }),
    expected: '/headers',
    headers: { 'x-request-id': 'r-1', 'content-type': 'application/json' },
    body: { json: { name: 'Ada' } },
  },
  {
    name: 'header: DELETE without a body',
    method: 'DELETE',
    call: (api) => api.deleteWithHeader({ 'X-Request-Id': 'r-1' }),
    expected: '/headers',
    headers: { 'x-request-id': 'r-1', 'content-type': undefined },
    body: { text: '' },
  },
];

const cases = [...pathCases, ...queryCases, ...bodyCases, ...headerCases];

interface KyOptions {
  prefix: string;
  timeout: number;
  retry: number;
}

type KyModule = {
  [K in keyof Api]: Api[K] extends (...args: infer Args) => infer Result
    ? (...args: [...Args, options?: KyOptions]) => Result
    : never;
};

const variants = [
  { name: 'fetch', client: 'fetch', cases },
  { name: 'axios', client: 'axios', cases },
  { name: 'ky', client: 'fetch', httpClient: 'ky', cases },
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
  {
    name: 'ky with urlEncodeParameters',
    client: 'fetch',
    httpClient: 'ky',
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
          ...('httpClient' in variant && { httpClient: variant.httpClient }),
          headers: true,
          urlEncodeParameters:
            'urlEncodeParameters' in variant && variant.urlEncodeParameters,
          // Types the date and date-time parameters as `Date`.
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

// `ky` uses the fetch request builder (`client: 'fetch'`, `httpClient: 'ky'`)
// and passes `options` as each function's trailing argument.
const connectKy = ({ name }: Variant, baseUrl: string): Api => {
  const mod = modules.get(name) as KyModule;
  const options: KyOptions = {
    prefix: baseUrl,
    timeout: CLIENT_TIMEOUT,
    retry: 0,
  };
  return {
    getItem: (id) => mod.getItem(id, options),
    getDay: (day) => mod.getDay(day, options),
    getEvent: (at) => mod.getEvent(at, options),
    getScalars: (params) => mod.getScalars(params, options),
    getRepeated: (params) => mod.getRepeated(params, options),
    getCsv: (params) => mod.getCsv(params, options),
    search: (params) => mod.search(params, options),
    getDeep: (params) => mod.getDeep(params, options),
    getFormObject: (params) => mod.getFormObject(params, options),
    getDays: (params) => mod.getDays(params, options),
    getInstants: (params) => mod.getInstants(params, options),
    createDocument: (body) => mod.createDocument(body, options),
    replaceDocument: (body) => mod.replaceDocument(body, options),
    updateDocument: (body) => mod.updateDocument(body, options),
    deleteDocuments: (body) => mod.deleteDocuments(body, options),
    sendText: (body) => mod.sendText(body, options),
    sendMixed: (body) => mod.sendMixed(body, options),
    submitForm: (body) => mod.submitForm(body, options),
    upload: (body) => mod.upload(body, options),
    putBinary: (body) => mod.putBinary(body, options),
    getWithHeaders: (headers) => mod.getWithHeaders(headers, options),
    postWithHeader: (body, headers) =>
      mod.postWithHeader(body, headers, options),
    deleteWithHeader: (headers) => mod.deleteWithHeader(headers, options),
  };
};

const connect = (variant: Variant, baseUrl: string) => {
  if (variant.client === 'axios') return connectAxios(variant, baseUrl);
  if ('httpClient' in variant) return connectKy(variant, baseUrl);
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

const readHeader = (
  { headers }: CapturedRequest,
  name: string,
): HeaderValue => {
  const values = headers.filter(
    (_, index) => index % 2 === 1 && headers[index - 1]?.toLowerCase() === name,
  );
  return values.length > 1 ? values : values[0];
};

/** Reads the captured body in the form of the expected one. */
const readBody = async (request: CapturedRequest, expected: WireBody) => {
  const { body } = request;
  if ('bytes' in expected) return { bytes: [...body] };
  try {
    if ('json' in expected)
      return { json: JSON.parse(body.toString()) as unknown };
    if ('multipart' in expected) {
      const contentType = String(readHeader(request, 'content-type'));
      const form = await new Response(new Uint8Array(body), {
        headers: { 'content-type': contentType },
      }).formData();
      const parts = [...form].map(async ([name, value]) => [
        name,
        typeof value === 'string'
          ? value
          : {
              filename: value.name,
              type: value.type,
              bytes: [...new Uint8Array(await value.arrayBuffer())],
            },
      ]);
      return { multipart: await Promise.all(parts) };
    }
  } catch {
    // The comparison then shows the body as text.
  }
  return { text: body.toString() };
};

const forClient = <T>(value: PerClient<T>, client: Variant['client']): T =>
  typeof value === 'object' && value !== null && 'fetch' in value
    ? value[client]
    : value;

const expectRequest = async (
  { client }: Variant,
  {
    method = 'GET',
    expected,
    headers = {},
    body,
  }: Omit<WireCase, 'name' | 'call'>,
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

  const observed = wireCase.close().map(async (request) => ({
    request: `${request.method} ${request.target}`,
    headers: Object.fromEntries(
      Object.keys(headers).map((name) => [name, readHeader(request, name)]),
    ),
    body: body && (await readBody(request, body)),
  }));
  expect(
    await Promise.all(observed),
    failure && `the client failed: ${String(failure.error)}`,
  ).toEqual([
    {
      request: `${method} ${forClient(expected, client)}`,
      headers: Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
          name,
          forClient(value, client),
        ]),
      ),
      body,
    },
  ]);
  if (failure) throw failure.error;
};

describe.each(variants)('$name', (variant) => {
  test.each<WireCase>(variant.cases)(
    '$name',
    async ({ call, ...expected }) => {
      await expectRequest(variant, expected, (baseUrl) =>
        call(connect(variant, baseUrl)),
      );
    },
    TEST_TIMEOUT,
  );
});

test(
  'axios: the instance decides the array format (#5007)',
  async () => {
    await expectRequest(
      variants[1],
      { expected: '/csv?csv=a&csv=b' },
      (baseUrl) =>
        connectAxios(variants[1], baseUrl, {
          paramsSerializer: { indexes: null },
        }).getCsv({ csv: ['a', 'b'] }),
    );
  },
  TEST_TIMEOUT,
);
