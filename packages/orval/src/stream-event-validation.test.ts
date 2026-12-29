import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  dynamicImport,
  type OpenApiDocument,
  type OverrideOutput,
  type RuntimeValidation,
  type ZodOptions,
} from '@orval/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const stream = (
  operationId: string,
  contentType: string,
  schema: object,
  otherResponses: object = {},
) => {
  const success = {
    description: 'The events.',
    content: { [contentType]: { schema } },
  };
  return {
    get: { operationId, responses: { 200: success, ...otherResponses } },
  };
};

const progress = { $ref: '#/components/schemas/Progress' };
const progressOrDone = {
  oneOf: [progress, { $ref: '#/components/schemas/Done' }],
};

const spec = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '0.0.0' },
  paths: {
    '/sse': stream('watchProgress', 'text/event-stream', progress),
    '/ndjson': stream('listProgress', 'application/x-ndjson', progress, {
      404: {
        description: 'Not found.',
        content: { 'application/json': { schema: { type: 'object' } } },
      },
    }),
    '/sse-statuses': stream('watchStatuses', 'text/event-stream', progress, {
      201: {
        description: 'The events.',
        content: { 'text/event-stream': { schema: progress } },
      },
    }),
    '/sse-uuid': stream('watchIds', 'text/event-stream', {
      type: 'string',
      format: 'uuid',
    }),
    '/sse-union': stream('watchUnion', 'text/event-stream', progressOrDone),
    '/ndjson-union': stream(
      'listUnion',
      'application/x-ndjson',
      progressOrDone,
    ),
    '/sse-list': stream('watchList', 'text/event-stream', {
      type: 'array',
      items: progress,
    }),
    '/sse-error': stream('watchErrors', 'text/event-stream', {
      $ref: '#/components/schemas/Error',
    }),
    '/sse-text': stream('watchText', 'text/event-stream', { type: 'string' }),
  },
  components: {
    schemas: {
      Progress: {
        type: 'object',
        required: ['percent'],
        properties: {
          percent: { type: 'integer' },
          at: { type: 'string', format: 'date-time' },
        },
      },
      Done: {
        type: 'object',
        required: ['result'],
        properties: { result: { type: 'string' } },
      },
      Error: {
        type: 'object',
        required: ['code'],
        properties: { code: { type: 'integer' } },
      },
      ErrorSchema: { type: 'object', properties: { id: { type: 'string' } } },
    },
  },
} as unknown as OpenApiDocument;

type Client = Record<
  | 'watchProgress'
  | 'listProgress'
  | 'watchStatuses'
  | 'watchUnion'
  | 'listUnion'
  | 'watchList'
  | 'watchErrors'
  | 'watchText'
  | 'watchIds',
  () => Promise<{ stream: AsyncIterable<unknown> }>
>;

const respond = (contentType: string, body: string, status = 200) => {
  const fetchMock = vi.fn().mockImplementation(() =>
    Promise.resolve(
      new Response(body, {
        status,
        headers: { 'content-type': contentType },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const sse = (...events: string[]) =>
  events.map((event) => `data: ${event}\n\n`).join('');

const VALID = '{"percent":10}';
const INVALID = '{"percent":"ten"}';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(
    path.resolve(import.meta.dirname, '../../../tests/.orval-stream-events-'),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(workspace, { recursive: true, force: true });
});

const generate = async (
  schemaType: 'zod' | 'valibot' | 'effect',
  runtimeImplementationStyle: 'inline' | 'shared',
  runtimeValidation: RuntimeValidation,
  override: OverrideOutput = {},
) => {
  const options = await normalizeOptions(
    {
      input: { target: spec },
      output: {
        target: './client.ts',
        schemas: { path: './model', type: schemaType },
        client: 'fetch',
        override: {
          header: false,
          zod: { version: 4 } as ZodOptions,
          ...override,
          fetch: { runtimeValidation, runtimeImplementationStyle },
        },
      },
    },
    workspace,
  );
  await generateSpec(workspace, options);
  return dynamicImport<Client>('./client.ts', workspace, false);
};

/** Reads up to `limit` events, so an SSE stream that would reconnect ends. */
const read = async (
  request: Promise<{ stream: AsyncIterable<unknown> }>,
  limit: number,
) => {
  const events: unknown[] = [];
  const { stream } = await request;
  for await (const event of stream) {
    events.push(event);
    if (events.length === limit) break;
  }
  return events;
};

describe.each([
  ['zod', 'ZodError', 'inline'],
  ['valibot', 'StandardSchemaError', 'inline'],
  ['effect', 'StandardSchemaError', 'inline'],
  ['zod', 'ZodError', 'shared'],
  ['valibot', 'StandardSchemaError', 'shared'],
  ['effect', 'StandardSchemaError', 'shared'],
] as const)(
  'fetch runtimeValidation.streamEvents with %s schemas, %s error, %s runtime',
  (schemaType, errorName, style) => {
    it('validates each SSE event and ends the stream at an invalid one', async () => {
      const { watchProgress } = await generate(schemaType, style, {
        streamEvents: true,
      });

      respond('text/event-stream', sse(VALID, VALID));
      await expect(read(watchProgress(), 2)).resolves.toEqual([
        { percent: 10 },
        { percent: 10 },
      ]);

      const fetchMock = respond('text/event-stream', sse(VALID, INVALID));
      await expect(read(watchProgress(), 2)).rejects.toMatchObject({
        name: errorName,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('validates each NDJSON line and rejects at an invalid one', async () => {
      const { listProgress } = await generate(schemaType, style, {
        streamEvents: true,
      });

      // The last line has no newline, so it is read when the body ends.
      respond('application/x-ndjson', `${VALID}\n${VALID}`);
      await expect(read(listProgress(), 3)).resolves.toEqual([
        { percent: 10 },
        { percent: 10 },
      ]);

      respond('application/x-ndjson', `${VALID}\n${INVALID}\n`);
      await expect(read(listProgress(), 3)).rejects.toMatchObject({
        name: errorName,
      });

      respond('application/x-ndjson', `${VALID}\n${INVALID}`);
      await expect(read(listProgress(), 3)).rejects.toMatchObject({
        name: errorName,
      });
    });

    it('validates events that are one of several schemas', async () => {
      const { watchUnion, listUnion } = await generate(schemaType, style, {
        streamEvents: true,
      });
      const done = '{"result":"ok"}';
      const events = [{ percent: 10 }, { result: 'ok' }];

      respond('text/event-stream', sse(VALID, done, INVALID));
      await expect(read(watchUnion(), 2)).resolves.toEqual(events);
      await expect(read(watchUnion(), 3)).rejects.toMatchObject({
        name: errorName,
      });

      respond('application/x-ndjson', `${VALID}\n${done}\n`);
      await expect(read(listUnion(), 3)).resolves.toEqual(events);
      respond('application/x-ndjson', `${VALID}\n${INVALID}\n`);
      await expect(read(listUnion(), 3)).rejects.toMatchObject({
        name: errorName,
      });
    });

    it('validates events that are arrays of a schema', async () => {
      const { watchList } = await generate(schemaType, style, {
        streamEvents: true,
      });
      respond('text/event-stream', sse(`[${VALID}]`, `[${VALID},${INVALID}]`));
      await expect(read(watchList(), 1)).resolves.toEqual([[{ percent: 10 }]]);
      await expect(read(watchList(), 2)).rejects.toMatchObject({
        name: errorName,
      });
    });

    it('validates events of a schema named Error next to an ErrorSchema', async () => {
      const { watchErrors } = await generate(schemaType, style, {
        streamEvents: true,
      });
      respond('text/event-stream', sse('{"code":1}', '{"code":"one"}'));
      await expect(read(watchErrors(), 1)).resolves.toEqual([{ code: 1 }]);
      await expect(read(watchErrors(), 2)).rejects.toMatchObject({
        name: errorName,
      });
    });

    it('types the events as the schema output', async () => {
      await generate(schemaType, style, { streamEvents: true });
      const client = await readFile(path.join(workspace, 'client.ts'), 'utf8');
      const [sseType, ndJsonType] =
        style === 'inline'
          ? [
              'stream: AsyncIterable<ProgressOutput>',
              'stream: TypedResponse<ProgressOutput> & AsyncIterable<ProgressOutput>',
            ]
          : ['EventStream<ProgressOutput>', 'NdJsonStream<ProgressOutput>'];
      expect(client).toContain(sseType);
      expect(client).toContain(ndJsonType);
      expect(client).not.toMatch(/import type \{[^}]*\bProgress\b/);
    });
  },
);

describe.each(['inline', 'shared'] as const)(
  'fetch runtimeValidation of streams with %s runtime',
  (style) => {
    it('leaves events unvalidated without streamEvents', async () => {
      const { watchProgress, listProgress } = await generate(
        'zod',
        style,
        true,
      );
      respond('text/event-stream', sse(INVALID));
      await expect(read(watchProgress(), 1)).resolves.toEqual([
        { percent: 'ten' },
      ]);
      respond('application/x-ndjson', INVALID);
      await expect(read(listProgress(), 1)).resolves.toEqual([
        { percent: 'ten' },
      ]);
    });

    it("logs an invalid event before it throws with strategy: 'both'", async () => {
      const { watchProgress } = await generate('zod', style, {
        strategy: 'both',
        streamEvents: true,
      });
      const error = vi.spyOn(console, 'error').mockReturnValue();
      respond('text/event-stream', sse(INVALID));
      await expect(read(watchProgress(), 1)).rejects.toMatchObject({
        name: 'ZodError',
      });
      expect(error).toHaveBeenCalledWith(
        '[orval] watchProgress response validation failed',
        expect.objectContaining({ name: 'ZodError' }),
      );
    });

    it('keeps text events as text', async () => {
      const { watchText } = await generate('zod', style, {
        streamEvents: true,
      });
      respond('text/event-stream', sse('123'));
      await expect(read(watchText(), 1)).resolves.toEqual(['123']);
    });

    it('converts dates before it validates an event', async () => {
      const { watchProgress, listProgress } = await generate(
        'zod',
        style,
        { streamEvents: true },
        { useDates: true, useDatesTransform: true },
      );
      const line = '{"percent":10,"at":"2026-01-02T03:04:05Z"}';
      const event = { percent: 10, at: new Date('2026-01-02T03:04:05Z') };

      respond('text/event-stream', sse(line));
      await expect(read(watchProgress(), 1)).resolves.toEqual([event]);
      respond('application/x-ndjson', line);
      await expect(read(listProgress(), 1)).resolves.toEqual([event]);
    });

    it('returns a declared JSON error of an NDJSON stream as data', async () => {
      const { listProgress } = await generate('zod', style, {
        streamEvents: true,
      });
      respond('application/json', '{"title":"nope"}', 404);
      await expect(listProgress()).resolves.toMatchObject({
        status: 404,
        data: { title: 'nope' },
      });
    });

    it('leaves a stream declared for several statuses unvalidated', async () => {
      const { watchStatuses } = await generate(
        'zod',
        style,
        { streamEvents: true },
        { useDates: true, useDatesTransform: true },
      );
      respond(
        'text/event-stream',
        sse('{"percent":"ten","at":"2026-01-02T03:04:05Z"}'),
      );
      await expect(read(watchStatuses(), 1)).resolves.toMatchObject([
        { percent: 'ten' },
      ]);
    });

    it('does not take the type of a formatType for a schema', async () => {
      await writeFile(
        path.join(workspace, 'uuid.ts'),
        'export type UUID = string;\n',
      );
      const { watchIds } = await generate(
        'zod',
        style,
        { streamEvents: true },
        {
          formatType: {
            uuid: {
              type: 'UUID',
              import: { name: 'UUID', importPath: './uuid' },
              decode: '(id) => id',
            },
          },
        },
      );
      const id = '6f1c9a52-6b0e-4d5b-9a55-0c0d3f1f1a11';
      respond('text/event-stream', sse(id));
      await expect(read(watchIds(), 1)).resolves.toEqual([id]);
    });

    it('validates SSE events streamed through a custom mutator', async () => {
      await writeFile(
        path.join(workspace, 'mutator.ts'),
        `export const customFetch = async <T>(url: string, options: RequestInit): Promise<T> =>
  (await fetch(url, options)) as T;
`,
      );
      const { watchProgress } = await generate(
        'zod',
        style,
        { streamEvents: true },
        { mutator: { path: './mutator.ts', name: 'customFetch' } },
      );
      respond('text/event-stream', sse(VALID, INVALID));
      await expect(read(watchProgress(), 1)).resolves.toEqual([
        { percent: 10 },
      ]);
      await expect(read(watchProgress(), 2)).rejects.toMatchObject({
        name: 'ZodError',
      });
    });
  },
);
