import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  dynamicImport,
  type FetchOptions,
  type OpenApiDocument,
  type OutputOptions,
  type OverrideOutput,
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

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const stream = (
  operationId: string,
  schema: object,
  otherResponses: object = {},
) => ({
  get: {
    operationId,
    responses: {
      200: {
        description: 'The events.',
        content: { 'text/event-stream': { schema } },
      },
      ...otherResponses,
    },
  },
});

const job = { $ref: '#/components/schemas/Job' };

const spec = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '0.0.0' },
  paths: {
    '/jobs': stream('watchJobs', job),
    '/other-jobs': stream('watchOtherJobs', job),
    '/text': stream('watchText', { type: 'string' }),
    '/any': stream('watchAny', {}),
    '/statuses': stream('watchStatuses', job, {
      201: {
        description: 'The events as text.',
        content: { 'text/event-stream': { schema: { type: 'string' } } },
      },
    }),
  },
  components: {
    schemas: {
      Job: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'integer' },
          at: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
} as unknown as OpenApiDocument;

type StreamResponse = { stream: AsyncIterable<unknown> };
type Client = Record<
  'watchJobs' | 'watchOtherJobs' | 'watchText' | 'watchAny',
  (options?: object) => Promise<StreamResponse>
>;

const respond = (...bodies: string[]) => {
  const fetchMock = vi.fn();
  for (const body of bodies) {
    fetchMock.mockResolvedValueOnce(
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    );
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

/** Reads every event, without a reconnect when the server closes the stream. */
const read = async (
  request: (options?: object) => Promise<StreamResponse>,
  options: object = { reconnect: false },
) => {
  const events: unknown[] = [];
  const { stream } = await request(options);
  for await (const event of stream) events.push(event);
  return events;
};

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(
    path.resolve(import.meta.dirname, '../../../tests/.orval-sse-event-'),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(workspace, { recursive: true, force: true });
});

const assertEqual = `type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(_?: T) => {};
`;

describe.each(['inline', 'shared'] as const)(
  'fetch sseEvent with %s runtime',
  (runtimeImplementationStyle) => {
    const generate = async (
      fetch: FetchOptions,
      override: OverrideOutput = {},
      output: Partial<OutputOptions> = {},
    ) => {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './client.ts',
            schemas: './model',
            client: 'fetch',
            ...output,
            override: {
              header: false,
              zod: { version: 4 } as ZodOptions,
              ...override,
              fetch: { runtimeImplementationStyle, ...fetch },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
    };

    const load = () => dynamicImport<Client>('./client.ts', workspace, false);

    const diagnose = (consumer: string) =>
      typeCheck(
        { 'consumer.ts': consumer },
        {
          cwd: workspace,
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes: true,
            noUncheckedIndexedAccess: true,
            noUnusedLocals: true,
            skipLibCheck: true,
            types: [],
            lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            module: 'ESNext',
            moduleResolution: 'Bundler',
            target: 'ES2022',
          },
        },
      );

    it("yields the name, data and last ID of each event with 'full'", async () => {
      await generate({ sseEvent: 'full' });
      const { watchJobs } = await load();
      respond(
        [
          'data: {"id":1}',
          'event: created\nid: a\ndata: {"id":2}',
          'event: deleted\ndata: {"id":2}',
          'id\ndata: {"id":3}',
          '',
        ].join('\n\n'),
      );
      await expect(read(watchJobs)).resolves.toStrictEqual([
        { event: 'message', data: { id: 1 } },
        { event: 'created', data: { id: 2 }, id: 'a' },
        { event: 'deleted', data: { id: 2 }, id: 'a' },
        { event: 'message', data: { id: 3 }, id: '' },
      ]);
    });

    it("yields an event with an empty data with 'full'", async () => {
      await generate({ sseEvent: 'full' });
      const { watchJobs, watchText, watchAny } = await load();
      // Without a `data` field there is no event to dispatch.
      const body = 'event: heartbeat\ndata:\n\nevent: ignored\n\n';

      respond(body);
      await expect(read(watchJobs)).resolves.toStrictEqual([
        { event: 'heartbeat', data: undefined },
      ]);
      for (const watch of [watchText, watchAny]) {
        respond(body);
        await expect(read(watch)).resolves.toStrictEqual([
          { event: 'heartbeat', data: '' },
        ]);
      }
    });

    it('keeps the last ID across a reconnect', async () => {
      await generate({ sseEvent: 'full' });
      const { watchJobs } = await load();
      const fetchMock = respond(
        'id: a\ndata: {"id":1}\n\n',
        'data: {"id":2}\n\n',
      );
      fetchMock.mockResolvedValue(new Response(undefined, { status: 204 }));
      await expect(read(watchJobs, { retryDelay: 0 })).resolves.toStrictEqual([
        { event: 'message', data: { id: 1 }, id: 'a' },
        { event: 'message', data: { id: 2 }, id: 'a' },
      ]);
    });

    it.each([undefined, 'data'] as const)(
      'yields only the data with %s',
      async (sseEvent) => {
        await generate(sseEvent ? { sseEvent } : {});
        const { watchJobs } = await load();
        respond(
          'event: created\ndata: {"id":1}\n\nevent: heartbeat\ndata:\n\n',
        );
        await expect(read(watchJobs)).resolves.toStrictEqual([{ id: 1 }]);
      },
    );

    it('can be set for one operation', async () => {
      await generate(
        {},
        { operations: { watchJobs: { fetch: { sseEvent: 'full' } } } },
      );
      const { watchJobs, watchOtherJobs } = await load();
      respond('data: {"id":1}\n\n');
      await expect(read(watchJobs)).resolves.toStrictEqual([
        { event: 'message', data: { id: 1 } },
      ]);
      respond('data: {"id":1}\n\n');
      await expect(read(watchOtherJobs)).resolves.toStrictEqual([{ id: 1 }]);
    });

    it('converts and validates only the data', async () => {
      await generate(
        { sseEvent: 'full', runtimeValidation: { streamEvents: true } },
        { useDates: true, useDatesTransform: true },
        { schemas: { path: './model', type: 'zod' } },
      );
      const { watchJobs } = await load();
      const at = '2026-01-02T03:04:05Z';
      const body = `event: heartbeat\ndata:\n\nevent: created\ndata: {"id":1,"at":"${at}"}\n\n`;

      respond(body);
      await expect(read(watchJobs)).resolves.toStrictEqual([
        { event: 'heartbeat', data: undefined },
        { event: 'created', data: { id: 1, at: new Date(at) } },
      ]);
      respond(`${body}data: {"id":"one"}\n\n`);
      await expect(read(watchJobs)).rejects.toMatchObject({ name: 'ZodError' });
    });

    it('converts the dates of the data without validation', async () => {
      await generate(
        { sseEvent: 'full' },
        { useDates: true, useDatesTransform: true },
      );
      const { watchJobs } = await load();
      respond('data:\n\ndata: {"id":1,"at":"2026-01-02T03:04:05Z"}\n\n');
      await expect(read(watchJobs)).resolves.toStrictEqual([
        { event: 'message', data: undefined },
        {
          event: 'message',
          data: { id: 1, at: new Date('2026-01-02T03:04:05Z') },
        },
      ]);
    });

    it('streams full events through a custom mutator', async () => {
      await writeFile(
        path.join(workspace, 'mutator.ts'),
        `export const customFetch = async <T>(url: string, options: RequestInit): Promise<T> =>
  (await fetch(url, options)) as T;
`,
      );
      await generate(
        { sseEvent: 'full' },
        { mutator: { path: './mutator.ts', name: 'customFetch' } },
      );
      const { watchJobs } = await load();
      respond('event: created\ndata: {"id":1}\n\n');
      await expect(read(watchJobs)).resolves.toStrictEqual([
        { event: 'created', data: { id: 1 } },
      ]);
    });

    it.each([
      ['an envelope', true, '(await watchJobs()).stream'],
      ['a bare stream', false, 'await watchJobs()'],
    ])(
      'types full events of %s',
      async (_, includeHttpResponseReturnType, events) => {
        await generate({
          sseEvent: 'full',
          includeHttpResponseReturnType,
          forceSuccessResponse: true,
        });
        const text = events.replace('watchJobs', 'watchText');
        expect(
          diagnose(`import { watchJobs, watchText } from './client';
import type { Job } from './model';

${assertEqual}
for await (const event of ${events}) {
  assert<Equal<typeof event, { event: string; data: Job | undefined; id?: string }>>();
}
for await (const event of ${text}) {
  assert<Equal<typeof event, { event: string; data: string; id?: string }>>();
}
`),
        ).toEqual([]);
      },
    );

    it('types the data of each status by how it is decoded', async () => {
      await generate({ sseEvent: 'full', forceSuccessResponse: true });
      expect(
        diagnose(`import { watchStatuses } from './client';
import type { Job } from './model';

${assertEqual}
const response = await watchStatuses();
if (response.status === 201) {
  for await (const { data } of response.stream) assert<Equal<typeof data, string>>();
} else {
  for await (const { data } of response.stream) assert<Equal<typeof data, Job | undefined>>();
}
`),
      ).toEqual([]);
    });

    it('types the data of a bare stream with several statuses', async () => {
      await generate({
        sseEvent: 'full',
        includeHttpResponseReturnType: false,
      });
      expect(
        diagnose(`import { watchStatuses } from './client';
import type { Job } from './model';

${assertEqual}
for await (const { data } of await watchStatuses()) {
  assert<Equal<typeof data, Job | string | undefined>>();
}
`),
      ).toEqual([]);
    });

    it('makes full events readonly with useReadonly', async () => {
      await generate(
        { sseEvent: 'full', forceSuccessResponse: true },
        { useReadonly: true },
      );
      expect(
        diagnose(`import { watchText } from './client';

${assertEqual}
for await (const event of (await watchText()).stream) {
  assert<Equal<typeof event, { readonly event: string; readonly data: string; readonly id?: string }>>();
}
`),
      ).toEqual([]);
    });
  },
);
