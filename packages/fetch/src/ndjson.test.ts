import { runInNewContext } from 'node:vm';

import type { ResReqTypesValue } from '@orval/core';
import { describe, expect, it, vi } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { toCommonJsScript } from '../../core/src/test-utils/typescript';
import {
  getNdJsonEntryType,
  getNdJsonMode,
  getResponseDateDeserializer,
  isContentTypeNdJson,
  isIterableStream,
  NDJSON_CONTENT_TYPE_REGEX,
} from './response-helpers';
import { NDJSON_STREAM_HELPER } from './runtime';

const responseType = (
  overrides: Partial<ResReqTypesValue> = {},
): ResReqTypesValue => ({
  key: '200',
  value: 'LogEntry',
  contentType: 'application/x-ndjson',
  hasReadonlyProps: false,
  imports: [],
  isEnum: false,
  isRef: true,
  schemas: [],
  type: 'object',
  dependencies: [],
  ...overrides,
});

const makeVerbOptions = (
  success: ResReqTypesValue[],
  overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
) =>
  createTestGeneratorVerbOptions({
    response: {
      contentTypes: success.map(({ contentType }) => contentType),
      types: { success },
    },
    ...overrides,
  });

const toNdJsonStream = (() => {
  const exports: { toNdJsonStream?: unknown } = {};
  const script = toCommonJsScript(
    NDJSON_STREAM_HELPER.replace('const ', 'export const '),
  );
  runInNewContext(script, {
    exports,
    module: { exports },
    Error,
    JSON,
    Object,
    TextDecoder,
  });
  return exports.toNdJsonStream as <T>(
    response: Response,
    reviver?: (key: string, value: unknown) => unknown,
  ) => Response & AsyncIterable<T>;
})();

const collect = async (stream: AsyncIterable<unknown>) => {
  const entries: unknown[] = [];
  for await (const entry of stream) entries.push(entry);
  return entries;
};

const streamOf = (chunks: Uint8Array[], cancel?: () => void) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (!cancel) controller.close();
    },
    ...(cancel ? { cancel } : {}),
  });

describe('toNdJsonStream', () => {
  it('parses lines split anywhere, even inside a character', async () => {
    const bytes = new TextEncoder().encode(
      '{"a":"é"}\r\n\n{"a":"2"}\n  \n{"a":"3"}',
    );
    const chunks = [...bytes].map((byte) => Uint8Array.of(byte));

    await expect(
      collect(toNdJsonStream(new Response(streamOf(chunks)))),
    ).resolves.toEqual([{ a: 'é' }, { a: '2' }, { a: '3' }]);
  });

  it('applies the reviver and yields nothing for an empty body', async () => {
    const reviver = (key: string, value: unknown) =>
      key === 'n' ? Number(value) : value;

    await expect(
      collect(toNdJsonStream(new Response('{"n":"1"}\n'), reviver)),
    ).resolves.toEqual([{ n: 1 }]);
    await expect(
      collect(toNdJsonStream(new Response(null, { status: 204 }))),
    ).resolves.toEqual([]);
  });

  it('keeps the response readable without iterating it', async () => {
    const response = new Response('{"a":1}\n');
    const stream = toNdJsonStream(response);

    expect(stream).toBe(response);
    await expect(stream.text()).resolves.toBe('{"a":1}\n');
  });

  it.each([
    ['{"title":"no"}', { title: 'no' }],
    ['plain', 'plain'],
  ])('throws status and info for an error body %s', async (body, info) => {
    await expect(
      collect(toNdJsonStream(new Response(body, { status: 500 }))),
    ).rejects.toMatchObject({ status: 500, info });
  });

  it('rejects on a malformed line', async () => {
    await expect(
      collect(toNdJsonStream(new Response('{"a":1}\n{oops\n'))),
    ).rejects.toThrow(SyntaxError);
  });

  it('cancels the body when the consumer stops early', async () => {
    const cancel = vi.fn();
    const chunk = new TextEncoder().encode('{"a":1}\n{"a":2}\n');

    for await (const entry of toNdJsonStream(
      new Response(streamOf([chunk], cancel)),
    )) {
      expect(entry).toEqual({ a: 1 });
      break;
    }
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('getNdJsonMode', () => {
  const ndjson = responseType();
  const json = responseType({ contentType: 'application/json' });
  const defaultNdjson = responseType({ key: 'default' });
  const ndjsonWithJson = responseType({
    additionalRepresentations: [
      { contentType: 'application/json', originalSchema: undefined },
    ],
  });
  const jsonWithNdjson = responseType({
    contentType: 'application/json',
    additionalRepresentations: [
      { contentType: 'application/x-ndjson', originalSchema: undefined },
    ],
  });
  const defaultJson = responseType({
    key: 'default',
    contentType: 'application/json',
  });
  const empty = responseType({ key: '204', value: 'void', contentType: '' });

  it.each([
    ['ndjson only', [ndjson], [], 'stream'],
    ['ndjson and a bodyless success', [ndjson, empty], [], 'stream'],
    ['ndjson with a JSON error', [ndjson], [json], 'stream'],
    ['both as success', [ndjson, json], [], 'mixed'],
    ['ndjson only as an error', [json], [ndjson], undefined],
    ['an ndjson default only', [], [defaultNdjson], 'stream'],
    ['a default with both', [], [defaultNdjson, defaultJson], 'mixed'],
    ['a JSON success and ndjson default', [json], [defaultNdjson], undefined],
    ['a reference with ndjson first', [ndjsonWithJson], [], 'mixed'],
    ['a reference with JSON first', [jsonWithNdjson], [], 'mixed'],
  ])('%s', (_name, success, errors, expected) => {
    const { response } = createTestGeneratorVerbOptions({
      response: { types: { success, errors } },
    });
    expect(getNdJsonMode(response)).toBe(expected);
  });
});

it('ignores an ndjson default when a declared 2xx has no schema', () => {
  const { response } = createTestGeneratorVerbOptions({
    response: {
      types: { success: [], errors: [responseType({ key: 'default' })] },
      originalSchema: {
        200: { description: '', content: { 'application/json': {} } },
        default: { description: '' },
      },
    },
  });
  expect(getNdJsonMode(response)).toBeUndefined();
});

describe('getResponseDateDeserializer', () => {
  const dated = (contentType: string, key = '200') =>
    responseType({
      key,
      contentType,
      value: 'Dated',
      isRef: false,
      originalSchema: {
        type: 'object',
        properties: { at: { type: 'string', format: 'date-time' } },
      },
    });
  const context = createTestContextSpec({
    output: { override: { useDatesTransform: true } },
  });
  const deserializer = (
    success: ResReqTypesValue[],
    errors: ResReqTypesValue[] = [],
  ) => {
    const verbOptions = createTestGeneratorVerbOptions({
      response: {
        contentTypes: [...success, ...errors].map((entry) => entry.contentType),
        definition: { success: 'Dated', errors: 'Dated' },
        types: { success, errors },
      },
    });
    return getResponseDateDeserializer(
      {
        ...verbOptions,
        override: { ...verbOptions.override, useDatesTransform: true },
      },
      context,
    );
  };

  it('converts the dates of a JSON success beside an ndjson error', () => {
    expect(
      deserializer(
        [dated('application/json')],
        [dated('application/ndjson', '500')],
      )?.implementation,
    ).toContain('new Date(');
  });

  it('leaves an ndjson stream alone', () => {
    expect(deserializer([dated('application/ndjson')])).toBeUndefined();
  });
});

describe('NDJSON_CONTENT_TYPE_REGEX', () => {
  const [, source, flags] =
    /^\/(.*)\/(\w*)$/.exec(NDJSON_CONTENT_TYPE_REGEX) ?? [];
  const regex = new RegExp(source, flags);

  it.each([
    'application/x-ndjson',
    'application/ndjson; charset=utf-8',
    'Application/ND-JSON ;charset=utf-8',
    'application/x-ndjson\t;charset=utf-8',
    'application/jsonl',
    'application/json-seq',
    'application/vnd.example+json-seq; charset=utf-8',
    'text/vnd.example+json-seq; charset=utf-8',
    'text/json-seq',
    'text/plain; profile=a/b+json-seq',
    'application/+json-seq',
    'application/json; profile="https://example.test/ndjson"',
    'application/vnd.ndjson+json',
    'application/x-ndjson-seq',
    'application/json',
  ])('agrees with isContentTypeNdJson on %s', (contentType) => {
    expect(regex.test(contentType)).toBe(isContentTypeNdJson(contentType));
  });
});

describe('ndjson response detection', () => {
  it.each([
    ['application/x-ndjson', true],
    ['application/ndjson', true],
    ['Application/ND-JSON; charset=utf-8', true],
    ['application/jsonl', true],
    ['application/json-seq', true],
    ['application/vnd.example+json-seq', true],
    ['text/vnd.example+json-seq', true],
    ['text/json-seq', false],
    ['application/+json-seq', false],
    ['application/json', false],
  ])('%s -> %s', (contentType, expected) => {
    expect(isContentTypeNdJson(contentType)).toBe(expected);
  });

  it('streams RFC 7464 record-separator-delimited json-seq records (#5081)', async () => {
    const withNewlines = new TextEncoder().encode(
      '\x1e{"at":"1"}\n\x1e{"at":"2"}\n',
    );
    const rsOnly = new TextEncoder().encode('\x1e{"at":"1"}\x1e{"at":"2"}');

    await expect(
      collect(
        toNdJsonStream(
          new Response(
            streamOf([...withNewlines].map((b) => Uint8Array.of(b))),
          ),
        ),
      ),
    ).resolves.toEqual([{ at: '1' }, { at: '2' }]);

    await expect(
      collect(toNdJsonStream(new Response(streamOf([rsOnly])))),
    ).resolves.toEqual([{ at: '1' }, { at: '2' }]);
  });

  it('keeps newlines inside json-seq records (#5081)', async () => {
    const bytes = new TextEncoder().encode(
      '\x1e{\n"at":"1"\n}\n\x1e{\r\n  "at": "2"\r\n}\n',
    );

    for (const chunks of [[bytes], [...bytes].map((b) => Uint8Array.of(b))]) {
      await expect(
        collect(toNdJsonStream(new Response(streamOf(chunks)))),
      ).resolves.toEqual([{ at: '1' }, { at: '2' }]);
    }
  });

  it.each([
    ['a compact record', ['\x1e{"at":"1"}\n']],
    ['a record with newlines', ['\x1e{\n"at":"1"\n}\n']],
    ['a record split across chunks', ['\x1e{\n', '"at":"1"', '\n}', '\n']],
  ])('yields %s while the json-seq stream stays open', async (_, chunks) => {
    const cancel = vi.fn();
    const entries: unknown[] = [];
    for await (const entry of toNdJsonStream(
      new Response(
        streamOf(
          chunks.map((chunk) => new TextEncoder().encode(chunk)),
          cancel,
        ),
      ),
    )) {
      entries.push(entry);
      break;
    }

    expect(entries).toEqual([{ at: '1' }]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('parses a multiline json-seq record once', async () => {
    const record = [
      { at: 'a "quoted" ] } \\', nested: [{ b: [1, {}] }, []] },
      { at: '[{' },
    ];
    const lines = `\x1e${JSON.stringify(record, null, 2)}\n`.split(/(?<=\n)/);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const entries = await collect(
        toNdJsonStream(
          new Response(
            streamOf(lines.map((line) => new TextEncoder().encode(line))),
          ),
        ),
      );

      expect(entries).toEqual([record]);
      expect(parse).toHaveBeenCalledOnce();
    } finally {
      parse.mockRestore();
    }
  });

  it('is iterable only without a mutator and other success types', () => {
    const context = createTestContextSpec();
    const mutator = {
      name: 'mutator',
      path: './mutator',
      default: false,
      hasErrorType: false,
      errorTypeName: '',
      hasSecondArg: false,
      hasThirdArg: false,
      isHook: false,
    };
    const ndjson = makeVerbOptions([responseType()]);
    const mixed = makeVerbOptions([
      responseType(),
      responseType({ contentType: 'application/json' }),
    ]);
    const mutated = makeVerbOptions([responseType()], { mutator });

    expect(getNdJsonEntryType(ndjson)).toBe('LogEntry');
    expect(getNdJsonEntryType(mutated)).toBeUndefined();
    expect(isIterableStream(ndjson, context)).toBe(true);
    expect(isIterableStream(mixed, context)).toBe(false);
    expect(isIterableStream(mutated, context)).toBe(false);
  });

  it('reads the entry type of a default response without a 2xx one', () => {
    const fallback = responseType({ key: 'default' });
    const withErrors = (success: ResReqTypesValue[]) =>
      createTestGeneratorVerbOptions({
        response: { types: { success, errors: [fallback] } },
      });
    const defaultOnly = withErrors([]);
    const withJson = withErrors([
      responseType({ contentType: 'application/json' }),
    ]);

    expect(getNdJsonEntryType(defaultOnly)).toBe('LogEntry');
    expect(isIterableStream(defaultOnly)).toBe(true);
    expect(getNdJsonEntryType(withJson)).toBeUndefined();
    expect(isIterableStream(withJson)).toBe(false);
  });
});
