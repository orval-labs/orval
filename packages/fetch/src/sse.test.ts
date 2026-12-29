import { runInNewContext } from 'node:vm';

import {
  type ContextSpec,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getResReqTypes,
  GetterPropType,
  PropertySortOrder,
  type ResReqTypesValue,
  Verbs,
} from '@orval/core';
import { describe, expect, it, vi } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  toCommonJsScript,
  typeCheck,
} from '../../core/src/test-utils/typescript';
import {
  generateFetchHeader,
  generateRequestFunction,
  getFetchResponseValidationImports,
} from './index';
import {
  formatSseDataParseMode,
  getSseDataParseMode,
  isContentTypeEventStream,
  isEventStreamResponse,
} from './response-helpers';
import { RUNTIME_TEMPLATE, SSE_STREAM_HELPER } from './runtime';
import {
  generateFetchExtraFiles,
  generateSharedClient,
  generateSharedRequestFunction,
} from './shared-runtime-style';
import { typeCheckFiles } from './test-utils';

const sseSuccessType = (
  overrides: Partial<ResReqTypesValue> = {},
): ResReqTypesValue => ({
  key: '200',
  value: 'GameState',
  contentType: 'text/event-stream',
  hasReadonlyProps: false,
  imports: [{ name: 'GameState' }],
  isEnum: false,
  isRef: true,
  schemas: [],
  type: 'object',
  dependencies: [],
  ...overrides,
});

const jsonErrorType = (
  overrides: Partial<ResReqTypesValue> = {},
): ResReqTypesValue => ({
  key: '400',
  value: 'ErrorResponse',
  contentType: 'application/json',
  hasReadonlyProps: false,
  imports: [{ name: 'ErrorResponse' }],
  isEnum: false,
  isRef: true,
  schemas: [],
  type: 'object',
  dependencies: [],
  ...overrides,
});

// `oneOf: [GameStatus (string enum), GameState]`, as the resolver emits it.
const gameStatusOrStateType = () =>
  sseSuccessType({
    value: 'GameStatus | GameState',
    imports: [{ name: 'GameStatus' }, { name: 'GameState' }],
    isRef: false,
    type: 'object',
    originalSchema: {
      oneOf: [
        { $ref: '#/components/schemas/GameStatus' },
        { $ref: '#/components/schemas/GameState' },
      ],
    },
  });

const makeContext = (
  runtimeImplementationStyle: 'inline' | 'shared' = 'inline',
  overrides: {
    useDatesTransform?: boolean;
    includeSchemaInArguments?: boolean;
    mutator?: ContextSpec['output']['override']['mutator'];
    schemas?: ContextSpec['output']['schemas'];
  } = {},
): ContextSpec =>
  createTestContextSpec({
    spec: {
      paths: {
        '/games/{id}/state': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'text/event-stream': {
                    schema: { $ref: '#/components/schemas/GameState' },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        responses: {
          EmptyAccepted: {
            description: 'Accepted without body',
          },
        },
        schemas: {
          GameState: {
            type: 'object',
            properties: {
              turn: { type: 'number' },
              updatedAt: { type: 'string', format: 'date-time' },
            },
            required: ['turn'],
          },
          ErrorResponse: {
            type: 'object',
            properties: {
              message: { type: 'string' },
            },
            required: ['message'],
          },
          GameStatus: { type: 'string', enum: ['idle', 'running'] },
        },
      },
    },
    output: {
      target: '/proj/src/api/endpoints.ts',
      propertySortOrder: PropertySortOrder.ALPHABETICAL,
      ...(overrides.schemas === undefined
        ? {}
        : { schemas: overrides.schemas }),
      override: {
        ...(overrides.useDatesTransform ? { useDatesTransform: true } : {}),
        ...(overrides.includeSchemaInArguments
          ? { includeSchemaInArguments: true }
          : {}),
        ...(overrides.mutator ? { mutator: overrides.mutator } : {}),
        fetch: {
          runtimeImplementationStyle,
          runtimeOutputPath: '/proj/src/api/runtime.ts',
          clientConfigOutputPath: '/proj/src/api/client-config.ts',
        },
      },
    },
  });

const makeVerbOptions = (
  overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
): GeneratorVerbOptions => {
  const { override, ...rest } = overrides;
  return createTestGeneratorVerbOptions({
    verb: Verbs.GET,
    route: '/games/${id}/state',
    pathRoute: '/games/{id}/state',
    operationId: 'getGameState',
    operationName: 'getGameState',
    typeName: 'getGameState',
    props: [
      {
        name: 'id',
        definition: 'id: string',
        implementation: 'id: string',
        default: false,
        required: true,
        type: GetterPropType.PARAM,
      },
    ],
    response: {
      definition: { success: 'GameState', errors: '' },
      contentTypes: ['text/event-stream'],
      imports: [{ name: 'GameState' }],
      types: {
        success: [sseSuccessType()],
        errors: [],
      },
    },
    ...rest,
    override: {
      requestOptions: true,
      formUrlEncoded: false,
      fetch: {
        includeHttpResponseReturnType: true,
        forceSuccessResponse: false,
        runtimeValidation: { enabled: false, strategy: 'throw' },
      },
      ...override,
    },
  });
};

const makeOptions = (
  context: ContextSpec,
  verbOptions?: Pick<GeneratorVerbOptions, 'route' | 'pathRoute'>,
): GeneratorOptions =>
  createTestGeneratorOptions({
    route: verbOptions?.route ?? '/games/${id}/state',
    pathRoute: verbOptions?.pathRoute ?? '/games/{id}/state',
    context,
  });

const assembleInlineModule = (
  verbOptions: GeneratorVerbOptions,
  context: ContextSpec,
  hoistHeadersHelper = true,
): string => {
  const rawImplementation = generateRequestFunction(
    verbOptions,
    makeOptions(context, verbOptions),
    { hoistHeadersHelper },
  );
  const header = generateFetchHeader({
    title: 'gameApi',
    clientImplementation: rawImplementation,
    output: context.output,
    verbOptions: { [verbOptions.operationName]: verbOptions },
    isRequestOptions: verbOptions.override.requestOptions !== false,
    isMutator: Boolean(verbOptions.mutator),
    isGlobalMutator: false,
    provideIn: false,
    hasAwaitedType: false,
  });
  const headerImpl =
    typeof header === 'string' ? header : header.implementation;
  const transformed =
    typeof header !== 'string' && header.transformClientImplementation
      ? header.transformClientImplementation(rawImplementation)
      : rawImplementation;
  return `export type GameState = { turn: number; label?: string };
export type ErrorResponse = { message: string };
${headerImpl}
${transformed}`;
};

const createChunkedSseResponse = (
  chunks: (string | Uint8Array)[],
  init: { status?: number; headers?: Record<string, string> } = {},
) => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === 'string' ? encoder.encode(chunk) : chunk,
        );
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: init.status ?? 200,
    headers: {
      'content-type': 'text/event-stream',
      ...init.headers,
    },
  });
};

const loadGeneratedModule = (
  source: string,
  sandbox: Record<string, unknown>,
): Record<string, unknown> => {
  const exports: Record<string, unknown> = {};
  const module = { exports };
  const script = toCommonJsScript(source);
  runInNewContext(script, {
    exports,
    module,
    Headers,
    Response,
    ReadableStream,
    TextDecoder,
    TextEncoder,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    ...sandbox,
  });
  return module.exports;
};

const loadRuntimeClient = (
  style: 'inline' | 'shared',
  verbOptions: GeneratorVerbOptions,
  fetchMock: typeof globalThis.fetch,
  timers?: {
    setTimeout?: typeof globalThis.setTimeout;
    clearTimeout?: typeof globalThis.clearTimeout;
  },
  globals: Record<string, unknown> = {},
): Record<string, unknown> => {
  const sandbox = {
    ...globals,
    fetch: fetchMock,
    ...(timers?.setTimeout ? { setTimeout: timers.setTimeout } : {}),
    ...(timers?.clearTimeout ? { clearTimeout: timers.clearTimeout } : {}),
  };

  if (style === 'inline') {
    const context = makeContext('inline');
    const source = assembleInlineModule(verbOptions, context);
    return loadGeneratedModule(source, sandbox);
  }

  const context = makeContext('shared');
  const runtimeMod = loadGeneratedModule(RUNTIME_TEMPLATE, sandbox);
  const client = generateSharedClient(
    verbOptions,
    makeOptions(context, verbOptions),
  );
  const strippedImpl = `type GameState = { turn: number; label?: string };
type ErrorResponse = { message: string };
${client.implementation}`;
  return loadGeneratedModule(strippedImpl, {
    ...sandbox,
    execute: runtimeMod.execute,
    serializeQuery: runtimeMod.serializeQuery,
  });
};

describe('SSE detection helpers (#4610)', () => {
  it('detects text/event-stream case-insensitively and ignores parameters', () => {
    expect(isContentTypeEventStream('text/event-stream')).toBe(true);
    expect(isContentTypeEventStream('TEXT/EVENT-STREAM')).toBe(true);
    expect(isContentTypeEventStream('text/event-stream; charset=utf-8')).toBe(
      true,
    );
    expect(isContentTypeEventStream('application/json')).toBe(false);
    expect(isContentTypeEventStream('application/x-ndjson')).toBe(false);
    expect(isContentTypeEventStream('text/plain')).toBe(false);
  });

  it('requires text/event-stream to be the only success content type', () => {
    expect(isEventStreamResponse(makeVerbOptions().response)).toBe(true);

    // SSE success + JSON error still counts as SSE-only success
    expect(
      isEventStreamResponse(
        makeVerbOptions({
          response: {
            definition: { success: 'GameState', errors: 'ErrorResponse' },
            contentTypes: ['text/event-stream', 'application/json'],
            types: {
              success: [sseSuccessType()],
              errors: [jsonErrorType()],
            },
          },
        }).response,
      ),
    ).toBe(true);

    // Mixed success content types (SSE + JSON) must NOT use the SSE-only path
    expect(
      isEventStreamResponse(
        makeVerbOptions({
          response: {
            definition: { success: 'GameState', errors: '' },
            contentTypes: ['text/event-stream', 'application/json'],
            types: {
              success: [
                sseSuccessType({
                  additionalRepresentations: [
                    { contentType: 'application/json' },
                  ],
                }),
              ],
              errors: [],
            },
          },
        }).response,
      ),
    ).toBe(false);

    expect(
      isEventStreamResponse(
        makeVerbOptions({
          response: {
            definition: { success: 'GameState', errors: '' },
            contentTypes: ['text/event-stream', 'application/json'],
            types: {
              success: [
                sseSuccessType(),
                {
                  ...sseSuccessType(),
                  key: '201',
                  contentType: 'application/json',
                },
              ],
              errors: [],
            },
          },
        }).response,
      ),
    ).toBe(false);
  });

  it('enables SSE when paired with a bodyless 204 and disables SSE when paired with schema-less text/plain', () => {
    const context = makeContext('inline');
    // 200 text/event-stream + bodyless 204 (represented internally as void / application/json)
    const sseWith204 = makeVerbOptions({
      response: {
        definition: { success: 'GameState | void', errors: '' },
        contentTypes: ['text/event-stream', 'application/json'],
        imports: [{ name: 'GameState' }],
        types: {
          success: [
            sseSuccessType(),
            {
              key: '204',
              value: 'void',
              contentType: 'application/json',
              hasReadonlyProps: false,
              imports: [],
              isEnum: false,
              isRef: false,
              schemas: [],
              type: 'unknown',
              dependencies: [],
            },
          ],
          errors: [],
        },
        originalSchema: {
          '200': {
            description: 'Stream',
            content: {
              'text/event-stream': {
                schema: { $ref: '#/components/schemas/GameState' },
              },
            },
          },
          '204': {
            description: 'No Content',
          },
        },
      },
    });
    expect(isEventStreamResponse(sseWith204.response, context)).toBe(true);
    const inlineWith204 = assembleInlineModule(sseWith204, context);
    expect(inlineWith204).toContain('stream: AsyncIterable<GameState>');
    expect(inlineWith204).toContain('data: void');
    expect(inlineWith204).toContain('createEventStream<GameState>');
    expect(
      typeCheck(
        { '/proj/endpoints.ts': inlineWith204 },
        {
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            lib: ['es2022', 'dom', 'dom.iterable'],
            types: [],
          },
        },
      ),
    ).toEqual([]);

    const sharedWith204 = generateSharedRequestFunction(
      sseWith204,
      makeOptions(makeContext('shared'), sseWith204),
    );
    expect(sharedWith204).toContain("responseType: 'sse'");
    expect(sharedWith204).toContain('EventStream<GameState>');
    expect(sharedWith204).toContain('noContentStatuses: [204]');

    // 200 with text/event-stream AND schema-less text/plain must NOT be SSE-only
    const sseWithSchemalessText = makeVerbOptions({
      response: {
        definition: { success: 'GameState', errors: '' },
        contentTypes: ['text/event-stream'],
        imports: [{ name: 'GameState' }],
        types: {
          success: [sseSuccessType()],
          errors: [],
        },
        originalSchema: {
          '200': {
            description: 'Mixed',
            content: {
              'text/event-stream': {
                schema: { $ref: '#/components/schemas/GameState' },
              },
              'text/plain': {},
            },
          },
        },
      },
    });
    expect(isEventStreamResponse(sseWithSchemalessText.response, context)).toBe(
      false,
    );
    const inlineMixed = assembleInlineModule(sseWithSchemalessText, context);
    expect(inlineMixed).not.toContain('createEventStream');
    const sharedMixed = generateSharedRequestFunction(
      sseWithSchemalessText,
      makeOptions(makeContext('shared'), sseWithSchemalessText),
    );
    expect(sharedMixed).not.toContain("responseType: 'sse'");
  });

  it('avoids local identifier collisions when an OpenAPI parameter is named retryDelay', () => {
    const context = makeContext('inline');
    const collidingVerb = makeVerbOptions({
      route: '/games/${retryDelay}/state',
      pathRoute: '/games/{retryDelay}/state',
      props: [
        {
          name: 'retryDelay',
          definition: 'retryDelay: number',
          implementation: 'retryDelay: number',
          default: false,
          required: true,
          type: GetterPropType.PARAM,
        },
      ],
    });
    const moduleSource = assembleInlineModule(collidingVerb, context);
    expect(moduleSource).toContain('retryDelay: _sseRetryDelay');

    const consumer = `import { getGameState } from './endpoints';
async function run(signal: AbortSignal) {
  const { stream } = await getGameState(42, { signal, retryDelay: 250, maxRetryDelay: 1000 });
  for await (const state of stream) {
    void state.turn;
  }
}
void run;`;

    expect(
      typeCheck(
        {
          '/proj/endpoints.ts': moduleSource,
          '/proj/consumer.ts': consumer,
        },
        {
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            lib: ['es2022', 'dom', 'dom.iterable'],
            types: [],
          },
        },
      ),
    ).toEqual([]);
  });

  it('renames the function-local SSE helper when an OpenAPI parameter is named createEventStream', () => {
    const context = makeContext('inline');
    const collidingVerb = makeVerbOptions({
      route: '/games/${createEventStream}/state',
      pathRoute: '/games/{createEventStream}/state',
      props: [
        {
          name: 'createEventStream',
          definition: 'createEventStream: string',
          implementation: 'createEventStream: string',
          default: false,
          required: true,
          type: GetterPropType.PARAM,
        },
      ],
    });
    const moduleSource = assembleInlineModule(collidingVerb, context, false);
    const helperName = /const (createEventStream\d+) = \(\(\) => \{/.exec(
      moduleSource,
    )?.[1];
    expect(helperName).toBeDefined();
    expect(moduleSource).toContain(`${helperName}<GameState>(res,`);
    expect(moduleSource).not.toContain('const createEventStream = (() => {');

    const consumer = `import { getGameState } from './endpoints';
async function run() {
  const { stream } = await getGameState('g1');
  for await (const state of stream) {
    void state.turn;
  }
}
void run;`;

    expect(
      typeCheck(
        {
          '/proj/endpoints.ts': moduleSource,
          '/proj/consumer.ts': consumer,
        },
        {
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            lib: ['es2022', 'dom', 'dom.iterable'],
            types: [],
          },
        },
      ),
    ).toEqual([]);
  });

  it('selects the SSE data decode mode from the declared event schema', () => {
    const modeOf = (...success: ResReqTypesValue[]) =>
      getSseDataParseMode(
        makeVerbOptions({
          response: {
            definition: {
              success: success.map(({ value }) => value).join(' | '),
              errors: '',
            },
            contentTypes: ['text/event-stream'],
            imports: [],
            types: { success, errors: [] },
          },
        }).response,
      );
    const stringType: Partial<ResReqTypesValue> = {
      imports: [],
      isRef: false,
      type: 'string',
    };

    // Typed JSON payloads reject invalid JSON instead of yielding a string.
    expect(modeOf(sseSuccessType())).toBe('json');
    expect(modeOf(sseSuccessType({ value: 'GameState | null' }))).toBe('json');
    expect(
      modeOf(sseSuccessType({ value: 'number', isRef: false, type: 'number' })),
    ).toBe('json');
    // A nested `string` is part of a JSON value, not an event type of its own.
    expect(
      modeOf(sseSuccessType({ value: '(string | number)[]', type: 'array' })),
    ).toBe('json');
    expect(modeOf(sseSuccessType({ value: '{ label: string | null }' }))).toBe(
      'json',
    );

    // Text payloads are never JSON-parsed, however the string type is spelled.
    expect(modeOf(sseSuccessType({ ...stringType, value: 'string' }))).toBe(
      'text',
    );
    expect(
      modeOf(sseSuccessType({ ...stringType, value: '(string | null)' })),
    ).toBe('text');
    expect(
      modeOf(sseSuccessType({ ...stringType, value: "'idle' | 'running'" })),
    ).toBe('text');
    // A `$ref` to a string enum is named, so only its schema type shows it.
    expect(
      modeOf(
        sseSuccessType({
          value: 'GameStatus',
          imports: [{ name: 'GameStatus' }],
          isEnum: true,
          type: 'string',
        }),
      ),
    ).toBe('text');
    expect(
      modeOf(
        sseSuccessType({
          value: 'GetGameState200',
          isRef: false,
          type: 'enum',
          originalSchema: { type: 'string', enum: ['idle', 'running'] },
        }),
      ),
    ).toBe('text');
    expect(
      modeOf(
        sseSuccessType({
          value: 'GetGameState200',
          isRef: false,
          type: 'enum',
          originalSchema: { type: 'integer', enum: [1, 2] },
        }),
      ),
    ).toBe('json');

    // Schema-less and string-or-JSON payloads fall back to the raw text.
    expect(
      modeOf(
        sseSuccessType({ value: 'unknown', isRef: false, type: 'unknown' }),
      ),
    ).toBe('auto');
    expect(modeOf(sseSuccessType({ value: 'GameState | string' }))).toBe(
      'auto',
    );

    // Each status decodes its own event type, so a 201 string stream never
    // turns `data: 123` into a number.
    expect(
      modeOf(
        sseSuccessType(),
        sseSuccessType({ ...stringType, key: '201', value: 'string' }),
      ),
    ).toEqual({ '200': 'json', '201': 'text' });
    expect(
      modeOf(
        sseSuccessType(),
        sseSuccessType({ ...stringType, key: '2xx', value: 'unknown' }),
      ),
    ).toEqual({ '200': 'json', '2XX': 'auto' });
    expect(modeOf(sseSuccessType(), sseSuccessType({ key: '201' }))).toBe(
      'json',
    );
    expect(formatSseDataParseMode('text')).toBe("'text'");
    expect(formatSseDataParseMode({ '200': 'json', '2XX': 'auto' })).toBe(
      "{ 200: 'json', '2XX': 'auto' }",
    );
  });

  it('decodes a string payload as JSON when the event declares it', () => {
    const entry = sseSuccessType({
      imports: [],
      isRef: false,
      type: 'string',
      value: 'string',
    });
    const modeOf = (marker: Record<string, unknown>) =>
      getSseDataParseMode(
        makeVerbOptions({
          response: {
            definition: { success: 'string', errors: '' },
            contentTypes: ['text/event-stream'],
            imports: [],
            types: { success: [entry], errors: [] },
            originalSchema: {
              [entry.key]: {
                description: '',
                content: {
                  [entry.contentType]: {
                    schema: { type: 'string' },
                    ...marker,
                  },
                },
              },
            },
          },
        }).response,
      );

    expect(modeOf({ 'x-orval-sse-json': true })).toBe('json');
    expect(modeOf({})).toBe('text');
  });

  it('keeps raw text decoding for a oneOf with a $ref string enum alternative', () => {
    const response = makeVerbOptions({
      response: {
        definition: { success: 'GameStatus | GameState', errors: '' },
        contentTypes: ['text/event-stream'],
        imports: [{ name: 'GameStatus' }, { name: 'GameState' }],
        types: {
          success: [gameStatusOrStateType()],
          errors: [],
        },
      },
    }).response;

    expect(getSseDataParseMode(response, makeContext('inline'))).toBe('auto');
    // Two object alternatives still decode as strict JSON.
    expect(
      getSseDataParseMode(
        makeVerbOptions({
          response: {
            definition: { success: 'GameState | ErrorResponse', errors: '' },
            contentTypes: ['text/event-stream'],
            imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
            types: {
              success: [
                sseSuccessType({
                  value: 'GameState | ErrorResponse',
                  isRef: false,
                  originalSchema: {
                    oneOf: [
                      { $ref: '#/components/schemas/GameState' },
                      { $ref: '#/components/schemas/ErrorResponse' },
                    ],
                  },
                }),
              ],
              errors: [],
            },
          },
        }).response,
        makeContext('inline'),
      ),
    ).toBe('json');
  });
});

describe('OpenAPI 3.2 itemSchema and schema-less SSE (#4610)', () => {
  it('resolves itemSchema on text/event-stream responses', () => {
    const context = makeContext('inline');
    const types = getResReqTypes(
      [
        [
          '200',
          {
            description: 'OK',
            content: {
              'text/event-stream': {
                itemSchema: { $ref: '#/components/schemas/GameState' },
              } as never,
            },
          },
        ],
      ],
      'getGameStateResponse',
      context,
    );

    expect(types).toHaveLength(1);
    expect(types[0].value).toBe('GameState');
    expect(types[0].contentType).toBe('text/event-stream');
  });

  it('preserves schema-less text/event-stream responses as unknown', () => {
    const context = makeContext('inline');
    const types = getResReqTypes(
      [
        [
          '200',
          {
            description: 'OK',
            content: {
              'text/event-stream': {},
            },
          },
        ],
      ],
      'getGameStateResponse',
      context,
    );

    expect(types).toHaveLength(1);
    expect(types[0].value).toBe('unknown');
    expect(types[0].contentType).toBe('text/event-stream');
  });

  it.each(['application/x-ndjson', 'application/ndjson'])(
    'resolves itemSchema on %s responses (#5080)',
    (contentType) => {
      const context = makeContext('inline');
      const types = getResReqTypes(
        [
          [
            '200',
            {
              description: 'OK',
              content: {
                [contentType]: {
                  itemSchema: { $ref: '#/components/schemas/GameState' },
                } as never,
              },
            },
          ],
        ],
        'getGameStateResponse',
        context,
      );

      expect(types).toHaveLength(1);
      expect(types[0].value).toBe('GameState');
      expect(types[0].contentType).toBe(contentType);
    },
  );

  it('does not apply itemSchema fallback to non-SSE media types', () => {
    const context = makeContext('inline');
    const types = getResReqTypes(
      [
        [
          '200',
          {
            description: 'OK',
            content: {
              'application/json': {
                itemSchema: { $ref: '#/components/schemas/GameState' },
              } as never,
            },
          },
        ],
      ],
      'getGameStateResponse',
      context,
    );

    expect(types).toHaveLength(0);
  });
});

describe('SSE code generation and type-checking (#4610)', () => {
  it('generates inline SSE streaming code, hoists runtime once, and type-checks strictly', () => {
    const context = makeContext('inline');
    const verbOptions = makeVerbOptions();
    const rawImplementation = generateRequestFunction(
      verbOptions,
      makeOptions(context),
      { hoistHeadersHelper: true },
    );

    expect(rawImplementation).toContain('if (!res.ok)');
    expect(rawImplementation).toContain('stream: AsyncIterable<GameState>');
    expect(rawImplementation).toContain("Accept: 'text/event-stream'");
    expect(rawImplementation).toContain('createEventStream<GameState>');

    const moduleSource = assembleInlineModule(verbOptions, context);
    expect(moduleSource).toContain('const createEventStream =');
    expect(moduleSource).not.toContain('orval:fetch-sse');

    const consumer = `import { getGameState } from './endpoints';
async function run(signal: AbortSignal) {
  const { stream, status, headers } = await getGameState('g1', {
    signal,
    retryDelay: 500,
    maxRetryDelay: 5000,
  });
  const _status: 200 = status;
  const _headers: Headers = headers;
  void _status;
  void _headers;
  for await (const state of stream) {
    const _turn: number = state.turn;
    void _turn;
  }
}
void run;`;

    expect(
      typeCheck(
        {
          '/proj/endpoints.ts': moduleSource,
          '/proj/consumer.ts': consumer,
        },
        {
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            lib: ['es2022', 'dom', 'dom.iterable'],
            types: [],
          },
        },
      ),
    ).toEqual([]);
  });

  it('does not hoist SSE helper on non-SSE files', () => {
    const context = makeContext('inline');
    const verbOptions = makeVerbOptions({
      response: {
        definition: { success: 'GameState', errors: '' },
        contentTypes: ['application/json'],
        types: {
          success: [sseSuccessType({ contentType: 'application/json' })],
          errors: [],
        },
      },
    });
    const moduleSource = assembleInlineModule(verbOptions, context);
    expect(moduleSource).not.toContain('createEventStream');
  });

  it('generates bare AsyncIterable<T> when includeHttpResponseReturnType is false', () => {
    const inlineContext = makeContext('inline');
    const sharedContext = makeContext('shared');
    const verbOptions = makeVerbOptions({
      override: {
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: false, strategy: 'throw' },
        },
      },
    });

    const inlineCode = assembleInlineModule(verbOptions, inlineContext);
    expect(inlineCode).toContain('Promise<AsyncIterable<GameState>>');
    expect(inlineCode).toContain('return _sseStream;');

    const sharedCode = generateSharedRequestFunction(
      verbOptions,
      makeOptions(sharedContext),
    );
    expect(sharedCode).toContain('execute<AsyncIterable<GameState>>');
    expect(sharedCode).toContain('returnData: true');
  });

  it('skips Zod validation for SSE events', () => {
    const context = makeContext('inline', {
      useDatesTransform: true,
      schemas: { path: '/proj/src/schemas', type: 'zod', splitByTags: false },
    });
    const verbOptions = makeVerbOptions({
      override: {
        useDatesTransform: true,
        fetch: {
          includeHttpResponseReturnType: true,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
    });

    expect(
      getFetchResponseValidationImports(verbOptions, makeOptions(context)),
    ).toBeUndefined();
    const inlineCode = generateRequestFunction(
      verbOptions,
      makeOptions(context),
    );
    expect(inlineCode).not.toContain('GameState.parse(');
  });

  it('streams a custom mutator SSE operation from the Response it resolves to (#4611)', () => {
    const mutator = {
      name: 'customFetch',
      path: './custom-fetch',
      default: false,
      hasErrorType: false,
      errorTypeName: '',
      hasSecondArg: true,
      hasThirdArg: false,
      isHook: false,
      bodyTypeName: '',
    };
    const inlineContext = makeContext('inline', {
      useDatesTransform: true,
      includeSchemaInArguments: true,
      mutator,
      schemas: { path: '/proj/src/schemas', type: 'zod', splitByTags: false },
    });
    const sharedContext = makeContext('shared', {
      useDatesTransform: true,
      includeSchemaInArguments: true,
      mutator,
      schemas: { path: '/proj/src/schemas', type: 'zod', splitByTags: false },
    });
    const verbOptions = makeVerbOptions({
      mutator,
      response: {
        definition: { success: 'GameState', errors: '' },
        contentTypes: ['text/event-stream'],
        imports: [{ name: 'GameState' }],
        types: {
          success: [sseSuccessType()],
          errors: [],
        },
      },
      override: {
        useDatesTransform: true,
        includeSchemaInArguments: true,
        fetch: {
          includeHttpResponseReturnType: true,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
    });

    // The mutator resolves to the raw Response, so no schema is handed to it
    // and the schema import stays type-only.
    expect(
      getFetchResponseValidationImports(
        verbOptions,
        makeOptions(inlineContext),
      ),
    ).toBeUndefined();

    const inlineCode = generateRequestFunction(
      verbOptions,
      makeOptions(inlineContext),
    );
    expect(inlineCode).toContain('await customFetch<Response>(url, ');
    expect(inlineCode).toContain(
      'createEventStream<GameState>(res, _sseFetch, _sseUrl, _sseInit',
    );
    expect(inlineCode).not.toContain('customFetch<getGameStateResponse>');
    expect(inlineCode).not.toContain('schema: GameState');

    const sharedClient = generateSharedClient(
      verbOptions,
      makeOptions(sharedContext),
    );
    expect(sharedClient.implementation).toContain("responseType: 'sse'");
    expect(sharedClient.implementation).not.toContain('schema: GameState');
    expect(sharedClient.imports).not.toContainEqual(
      expect.objectContaining({ name: 'GameState', values: true }),
    );
  });

  it('generates shared-runtime SSE client and type-checks with runtime.ts', async () => {
    const context = makeContext('shared');
    const verbOptions = makeVerbOptions();
    const client = generateSharedClient(verbOptions, makeOptions(context));

    expect(client.implementation).toContain("accept: 'text/event-stream'");
    expect(client.implementation).toContain("responseType: 'sse'");
    expect(client.implementation).toContain('EventStream<GameState>');
    expect(client.implementation).toContain('options?: SseCallOptions');

    const imports = client.imports
      .filter((imp) => imp.importPath)
      .map(
        ({ name, values, importPath }) =>
          `import ${values ? '' : 'type '}{ ${name} } from '${importPath}';`,
      )
      .join('\n');
    const extraFiles = await generateFetchExtraFiles(
      { getGameState: verbOptions },
      context.output,
      context,
    );
    const files = Object.fromEntries(
      extraFiles.map(({ path, content }) => [path, content]),
    );
    files['/proj/src/api/endpoints.ts'] = `${imports}
export type GameState = { turn: number };
${client.implementation}`;
    files['/proj/src/consumer.ts'] =
      `import { getGameState } from './api/endpoints';
async function run(signal: AbortSignal) {
  const { stream, status, headers } = await getGameState('g1', {
    signal,
    retryDelay: 250,
    maxRetryDelay: 2000,
  });
  const _status: 200 = status;
  const _headers: Headers = headers;
  void _status;
  void _headers;
  for await (const state of stream) {
    const _turn: number = state.turn;
    void _turn;
  }
}
void run;`;

    expect(
      typeCheckFiles(files, [
        'lib.es2022.d.ts',
        'lib.dom.d.ts',
        'lib.dom.iterable.d.ts',
      ]),
    ).toEqual([]);
  });
});

describe.each(['inline', 'shared'] as const)(
  'SSE runtime execution (%s mode) (#4610)',
  (style) => {
    it('parses WHATWG SSE events: data, multi-line data, event, comments, BOM, CR/LF/CRLF, and split chunks', async () => {
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse([
            // Leading UTF-8 BOM + comment + simple JSON event (LF)
            '\uFEFF: keep-alive comment\n',
            'event: state\n',
            'data: {"turn":1}\n\n',
            // Multi-line data joined with \n + leading single space stripped (CRLF split across chunks)
            'data: {\r',
            '\n',
            '',
            'data:  "turn": 2,\r',
            'data: "label": "  kept"\r',
            'data: }\r\r',
            // Bare empty `data:` is intentionally skipped for typed/JSON SSE payloads
            // (distinct from WHATWG EventSource dispatching an empty string).
            'data:\n\n',
            // CR-only line endings
            'data: {"turn":3}\r\r',
            // Incomplete trailing event without blank line is discarded on EOF
            'data: {"turn":999}',
          ]),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & {
            retryDelay?: number;
            maxRetryDelay?: number;
          },
        ) => Promise<{
          status: number;
          headers: Headers;
          stream: AsyncIterable<unknown>;
        }>;
      };

      const { stream, status } = await mod.getGameState('abc', {
        retryDelay: 0,
      });
      expect(status).toBe(200);

      const events: unknown[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(events).toEqual([
        { turn: 1 },
        { turn: 2, label: '  kept' },
        { turn: 3 },
      ]);

      // Verify Accept header set and retryDelay/maxRetryDelay stripped from RequestInit
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [firstUrl, firstInit] = fetchMock.mock.calls[0];
      expect(firstUrl).toBe('/games/abc/state');
      expect(firstInit).not.toHaveProperty('retryDelay');
      expect(firstInit).not.toHaveProperty('maxRetryDelay');
      expect(new Headers(firstInit?.headers).get('accept')).toBe(
        'text/event-stream',
      );
    });

    it('reconnects with Last-Event-ID, honours server retry:, and backs off up to maxRetryDelay', async () => {
      const delays: number[] = [];
      const fakeSetTimeout = ((cb: () => void, ms: number) => {
        delays.push(ms);
        queueMicrotask(cb);
        return delays.length;
      }) as unknown as typeof globalThis.setTimeout;
      const fakeClearTimeout =
        vi.fn() as unknown as typeof globalThis.clearTimeout;

      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        // Attempt 1: sends id=evt-1 and server retry=150, ignores invalid retry and NUL id
        .mockResolvedValueOnce(
          createChunkedSseResponse([
            'id: evt-1\nretry: 150\nretry: invalid\nid: bad\0id\ndata: {"turn":1}\n\n',
          ]),
        )
        // Attempt 2 (reconnect): network failure -> backoff doubles 150 -> 300
        .mockRejectedValueOnce(new Error('network drop'))
        // Attempt 3 (reconnect): 503 -> backoff doubles 300 -> capped at maxRetryDelay (400)
        .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
        // Attempt 4 (reconnect): succeeds, sends empty id: (resets Last-Event-ID) + event 2
        .mockResolvedValueOnce(
          createChunkedSseResponse(['id:\ndata: {"turn":2}\n\n']),
        )
        // Attempt 5 (reconnect): 204 stops reconnecting (no Last-Event-ID after reset)
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock, {
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
      }) as {
        getGameState: (
          id: string,
          options?: RequestInit & {
            retryDelay?: number;
            maxRetryDelay?: number;
          },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', {
        headers: { Authorization: 'Bearer tok' },
        retryDelay: 50,
        maxRetryDelay: 400,
      });

      const events: { turn: number }[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(events).toEqual([{ turn: 1 }, { turn: 2 }]);
      // Delays: 150 (honoured server retry), 300 (after network error),
      // 400 (capped at maxRetryDelay after 503), 150 (reset to server baseDelay after event 2)
      expect(delays).toEqual([150, 300, 400, 150]);

      // Attempt 2..4 must send Last-Event-ID: evt-1 and keep Authorization header
      const reconnectHeaders = new Headers(fetchMock.mock.calls[1][1]?.headers);
      expect(reconnectHeaders.get('last-event-id')).toBe('evt-1');
      expect(reconnectHeaders.get('authorization')).toBe('Bearer tok');

      // Attempt 5 after empty `id:` must NOT send Last-Event-ID
      const finalHeaders = new Headers(fetchMock.mock.calls[4][1]?.headers);
      expect(finalHeaders.get('last-event-id')).toBeNull();
    });

    it('stops both an active stream and pending reconnects when signal aborts', async () => {
      const controller = new AbortController();
      const encoder = new TextEncoder();

      // Open stream that emits one event and then stays open until aborted
      const openStream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(encoder.encode('data: {"turn":1}\n\n'));
        },
      });
      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        new Response(openStream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & {
            retryDelay?: number;
            maxRetryDelay?: number;
          },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', {
        signal: controller.signal,
        retryDelay: 10,
      });

      const received: { turn: number }[] = [];
      for await (const event of stream) {
        received.push(event);
        controller.abort();
      }

      expect(received).toEqual([{ turn: 1 }]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('cancels a pending reconnect timer immediately on signal abort', async () => {
      const controller = new AbortController();
      let cleared = false;
      let capturedOnTimer: (() => void) | undefined;
      const fakeSetTimeout = ((cb: () => void) => {
        capturedOnTimer = cb;
        // Abort while sleeping in reconnect delay
        queueMicrotask(() => controller.abort());
        return 42;
      }) as unknown as typeof globalThis.setTimeout;
      const fakeClearTimeout = ((id: unknown) => {
        if (id === 42) cleared = true;
      }) as typeof globalThis.clearTimeout;

      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock, {
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
      }) as {
        getGameState: (
          id: string,
          options?: RequestInit & {
            retryDelay?: number;
            maxRetryDelay?: number;
          },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', {
        signal: controller.signal,
        retryDelay: 60000,
      });

      const received: { turn: number }[] = [];
      for await (const event of stream) {
        received.push(event);
      }

      expect(received).toEqual([{ turn: 1 }]);
      expect(capturedOnTimer).toBeDefined();
      expect(cleared).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('handles initial non-2xx responses for both forceSuccessResponse=false and true', async () => {
      const verbWithErrors = makeVerbOptions({
        response: {
          definition: { success: 'GameState', errors: 'ErrorResponse' },
          contentTypes: ['text/event-stream', 'application/json'],
          types: {
            success: [sseSuccessType()],
            errors: [jsonErrorType()],
          },
        },
      });

      const fetchMockReturn = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'bad id' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
        );
      const modReturn = loadRuntimeClient(
        style,
        verbWithErrors,
        fetchMockReturn,
      ) as {
        getGameState: (id: string) => Promise<{
          status: number;
          data?: { message: string };
        }>;
      };

      const errRes = await modReturn.getGameState('bad');
      expect(errRes.status).toBe(400);
      expect(errRes.data).toEqual({ message: 'bad id' });

      const verbThrow = makeVerbOptions({
        response: verbWithErrors.response,
        override: {
          fetch: {
            includeHttpResponseReturnType: true,
            forceSuccessResponse: true,
            runtimeValidation: { enabled: false, strategy: 'throw' },
          },
        },
      });
      const fetchMockThrow = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'forbidden' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          }),
        );
      const modThrow = loadRuntimeClient(style, verbThrow, fetchMockThrow) as {
        getGameState: (id: string) => Promise<unknown>;
      };

      await expect(modThrow.getGameState('bad')).rejects.toMatchObject({
        status: 403,
        info: { message: 'forbidden' },
      });
    });

    it('cancels the underlying reader and stops reconnecting when consumer breaks early', async () => {
      const cancelSpy = vi.fn();
      const encoder = new TextEncoder();
      const openStream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(
            encoder.encode('data: {"turn":1}\n\ndata: {"turn":2}\n\n'),
          );
        },
        cancel() {
          cancelSpy();
        },
      });

      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        new Response(openStream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const received: { turn: number }[] = [];
      for await (const event of stream) {
        received.push(event);
        break;
      }

      expect(received).toEqual([{ turn: 1 }]);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('cancels response bodies when dropping 204 and non-2xx reconnect responses', async () => {
      const cancel503 = vi.fn();
      const cancel204 = vi.fn();
      const stream503 = new ReadableStream<Uint8Array>({
        cancel() {
          cancel503();
        },
      });
      const stream204 = new ReadableStream<Uint8Array>({
        cancel() {
          cancel204();
        },
      });
      const resp204 = {
        ok: true,
        status: 204,
        headers: new Headers(),
        body: stream204,
      } as unknown as Response;

      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(
          new Response(stream503, {
            status: 503,
            headers: { 'content-type': 'text/plain' },
          }),
        )
        .mockResolvedValueOnce(resp204);

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const received: { turn: number }[] = [];
      for await (const event of stream) {
        received.push(event);
      }

      expect(received).toEqual([{ turn: 1 }]);
      expect(cancel503).toHaveBeenCalledTimes(1);
      expect(cancel204).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('stops without retrying and cancels body when 200 response is not text/event-stream', async () => {
      const cancelHtml = vi.fn();
      const htmlStream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(
            new TextEncoder().encode('<html><body>Login</body></html>'),
          );
        },
        cancel() {
          cancelHtml();
        },
      });

      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        new Response(htmlStream, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<unknown> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const received: unknown[] = [];
      for await (const event of stream) {
        received.push(event);
      }

      expect(received).toEqual([]);
      expect(cancelHtml).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('accepts Content-Type text/event-stream with parameters and handles long lines split across many chunks', async () => {
      const longLabel = 'x'.repeat(2000);
      const fullPayload = `data: ${JSON.stringify({ turn: 7, label: longLabel })}\n\n`;
      const chunks: string[] = [];
      for (let i = 0; i < fullPayload.length; i += 17) {
        chunks.push(fullPayload.slice(i, i + 17));
      }

      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(chunks, {
            headers: { 'content-type': 'TEXT/EVENT-STREAM; charset=utf-8' },
          }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{
          stream: AsyncIterable<{ turn: number; label: string }>;
        }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const received: { turn: number; label: string }[] = [];
      for await (const event of stream) {
        received.push(event);
      }

      expect(received).toEqual([{ turn: 7, label: longLabel }]);
    });

    it('handles undeclared non-2xx responses safely for both plain-text and JSON bodies', async () => {
      const verbNoDeclaredErrors = makeVerbOptions();

      // Plain-text 500 with forceSuccessResponse=false must not throw SyntaxError
      const fetchPlain500 = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response('Internal Server Error', {
            status: 500,
            headers: { 'content-type': 'text/plain' },
          }),
        );
      const modPlain = loadRuntimeClient(
        style,
        verbNoDeclaredErrors,
        fetchPlain500,
      ) as {
        getGameState: (
          id: string,
        ) => Promise<{ status: number; data?: unknown }>;
      };
      const plainRes = await modPlain.getGameState('g1');
      expect(plainRes.status).toBe(500);
      expect(plainRes.data).toBe('Internal Server Error');

      // JSON 500 with forceSuccessResponse=false parses JSON cleanly
      const fetchJson500 = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'boom' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          }),
        );
      const modJson = loadRuntimeClient(
        style,
        verbNoDeclaredErrors,
        fetchJson500,
      ) as {
        getGameState: (
          id: string,
        ) => Promise<{ status: number; data?: unknown }>;
      };
      const jsonRes = await modJson.getGameState('g1');
      expect(jsonRes.status).toBe(500);
      expect(jsonRes.data).toEqual({ message: 'boom' });

      // Plain-text 500 with forceSuccessResponse=true throws Error with string info
      const verbThrow = makeVerbOptions({
        override: {
          fetch: {
            includeHttpResponseReturnType: true,
            forceSuccessResponse: true,
            runtimeValidation: { enabled: false, strategy: 'throw' },
          },
        },
      });
      const fetchThrowPlain500 = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response('Gateway Timeout', {
            status: 504,
            headers: { 'content-type': 'text/plain' },
          }),
        );
      const modThrow = loadRuntimeClient(
        style,
        verbThrow,
        fetchThrowPlain500,
      ) as {
        getGameState: (id: string) => Promise<unknown>;
      };
      await expect(modThrow.getGameState('g1')).rejects.toMatchObject({
        status: 504,
        info: 'Gateway Timeout',
      });
    });

    it('replays a POST SSE request only with reconnect: true, preserving method, headers, and body', async () => {
      const postVerb = makeVerbOptions({
        verb: Verbs.POST,
        operationId: 'streamChat',
        operationName: 'streamChat',
        typeName: 'streamChat',
        route: '/chat/stream',
        pathRoute: '/chat/stream',
        props: [
          {
            name: 'chatRequest',
            definition: 'chatRequest: { prompt: string }',
            implementation: 'chatRequest: { prompt: string }',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        body: {
          definition: '{ prompt: string }',
          implementation: 'chatRequest',
          imports: [],
          schemas: [],
          originalSchema: { content: {} },
          contentType: 'application/json',
          isOptional: false,
        },
      });

      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['id: msg-1\ndata: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":2}\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const mod = loadRuntimeClient(style, postVerb, fetchMock) as {
        streamChat: (
          chatRequest: { prompt: string },
          options?: RequestInit & { retryDelay?: number; reconnect?: boolean },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      // By default a dropped POST stream ends instead of resending the request.
      const noReplayFetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['id: msg-1\ndata: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":2}\n\n']),
        );
      const noReplayMod = loadRuntimeClient(style, postVerb, noReplayFetch) as {
        streamChat: (
          chatRequest: { prompt: string },
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };
      const noReplay = await noReplayMod.streamChat(
        { prompt: 'hello' },
        { retryDelay: 0 },
      );
      const noReplayEvents: { turn: number }[] = [];
      for await (const event of noReplay.stream) {
        noReplayEvents.push(event);
      }
      expect(noReplayEvents).toEqual([{ turn: 1 }]);
      expect(noReplayFetch).toHaveBeenCalledTimes(1);

      const { stream } = await mod.streamChat(
        { prompt: 'hello' },
        { retryDelay: 0, reconnect: true },
      );
      const received: { turn: number }[] = [];
      for await (const event of stream) {
        received.push(event);
      }

      expect(received).toEqual([{ turn: 1 }, { turn: 2 }]);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const [, firstInit] = fetchMock.mock.calls[0];
      expect(firstInit?.method).toBe('POST');
      expect(firstInit?.body).toBe(JSON.stringify({ prompt: 'hello' }));
      const firstHeaders = new Headers(firstInit?.headers);
      expect(firstHeaders.get('content-type')).toBe('application/json');
      expect(firstHeaders.get('accept')).toBe('text/event-stream');

      const [, secondInit] = fetchMock.mock.calls[1];
      expect(secondInit?.method).toBe('POST');
      expect(secondInit?.body).toBe(JSON.stringify({ prompt: 'hello' }));
      const secondHeaders = new Headers(secondInit?.headers);
      expect(secondHeaders.get('content-type')).toBe('application/json');
      expect(secondHeaders.get('accept')).toBe('text/event-stream');
      expect(secondHeaders.get('last-event-id')).toBe('msg-1');
    });

    it('decodes undeclared 502 text/plain and malformed JSON errors safely even when JSON 400 is declared', async () => {
      const verbWithDeclaredJson400 = makeVerbOptions({
        response: {
          definition: { success: 'GameState', errors: 'ErrorResponse' },
          contentTypes: ['text/event-stream', 'application/json'],
          imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
          types: {
            success: [sseSuccessType()],
            errors: [jsonErrorType()],
          },
        },
      });

      // Declared JSON 400 + runtime undeclared 502 text/plain (forceSuccessResponse=false)
      const fetch502Text = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response('Bad Gateway', {
            status: 502,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        );
      const modReturn = loadRuntimeClient(
        style,
        verbWithDeclaredJson400,
        fetch502Text,
      ) as {
        getGameState: (
          id: string,
        ) => Promise<{ status: number; data?: unknown }>;
      };
      const res502 = await modReturn.getGameState('g1');
      expect(res502.status).toBe(502);
      expect(res502.data).toBe('Bad Gateway');

      // Declared JSON 400 + runtime application/problem+json & malformed JSON fallback
      const fetchProblemAndBadJson = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'problem' }), {
            status: 400,
            headers: { 'content-type': 'application/problem+json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response('not-valid-json', {
            status: 500,
            headers: { 'content-type': 'application/json' },
          }),
        );
      const modJson = loadRuntimeClient(
        style,
        verbWithDeclaredJson400,
        fetchProblemAndBadJson,
      ) as {
        getGameState: (
          id: string,
        ) => Promise<{ status: number; data?: unknown }>;
      };
      expect(await modJson.getGameState('g1')).toMatchObject({
        status: 400,
        data: { message: 'problem' },
      });
      expect(await modJson.getGameState('g1')).toMatchObject({
        status: 500,
        data: 'not-valid-json',
      });

      // Declared JSON 400 + runtime undeclared 502 text/plain (forceSuccessResponse=true)
      const verbThrow = makeVerbOptions({
        response: verbWithDeclaredJson400.response,
        override: {
          fetch: {
            includeHttpResponseReturnType: true,
            forceSuccessResponse: true,
            runtimeValidation: { enabled: false, strategy: 'throw' },
          },
        },
      });
      const fetch502Throw = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response('Bad Gateway', {
            status: 502,
            headers: { 'content-type': 'text/plain' },
          }),
        );
      const modThrow = loadRuntimeClient(style, verbThrow, fetch502Throw) as {
        getGameState: (id: string) => Promise<unknown>;
      };
      await expect(modThrow.getGameState('g1')).rejects.toMatchObject({
        status: 502,
        info: 'Bad Gateway',
      });
    });

    it.each([
      ['256 KB', 256 * 1024],
      ['1 MB', 1024 * 1024],
    ])(
      'parses a %s SSE line split into 256-byte chunks without quadratic rescans',
      async (_label, size) => {
        const largeLabel = 'a'.repeat(size);
        const payload = `data: ${JSON.stringify({ turn: 9, label: largeLabel })}\n\n`;
        const chunks: string[] = [];
        for (let i = 0; i < payload.length; i += 256) {
          chunks.push(payload.slice(i, i + 256));
        }

        const fetchMock = vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValueOnce(createChunkedSseResponse(chunks))
          .mockResolvedValueOnce(new Response(null, { status: 204 }));

        const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
          getGameState: (
            id: string,
            options?: RequestInit & { retryDelay?: number },
          ) => Promise<{
            stream: AsyncIterable<{ turn: number; label: string }>;
          }>;
        };

        const start = performance.now();
        const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
        const received: { turn: number; label: string }[] = [];
        for await (const event of stream) {
          received.push(event);
        }
        const elapsedMs = performance.now() - start;

        expect(received).toHaveLength(1);
        expect(received[0].turn).toBe(9);
        expect(received[0].label.length).toBe(largeLabel.length);
        // Generous wall-clock ceiling: single-pass parsing takes well under a
        // second, while re-flattening the buffer per chunk takes ~8s at 1 MB.
        expect(elapsedMs).toBeLessThan(5000);
      },
    );

    it('avoids local variable collisions when an OpenAPI path param is named stream', async () => {
      const verbWithStreamParam = makeVerbOptions({
        route: '/games/${stream}/events',
        pathRoute: '/games/{stream}/events',
        props: [
          {
            name: 'stream',
            definition: 'stream: string',
            implementation: 'stream: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
        ],
        params: [
          {
            name: 'stream',
            definition: 'stream: string',
            implementation: 'stream: string',
            default: false,
            required: true,
            imports: [],
          },
        ],
      });
      const context = makeContext(style);
      const files: Record<string, string> = {};
      if (style === 'inline') {
        files['/proj/src/api/endpoints.ts'] = assembleInlineModule(
          verbWithStreamParam,
          context,
        );
      } else {
        const client = generateSharedClient(
          verbWithStreamParam,
          makeOptions(context, verbWithStreamParam),
        );
        const imports = client.imports
          .filter((imp) => imp.importPath)
          .map(
            ({ name, values, importPath }) =>
              `import ${values ? '' : 'type '}{ ${name} } from '${importPath}';`,
          )
          .join('\n');
        const extraFiles = await generateFetchExtraFiles(
          { getGameState: verbWithStreamParam },
          context.output,
          context,
        );
        for (const { path, content } of extraFiles) {
          files[path] = content;
        }
        files['/proj/src/api/endpoints.ts'] = `${imports}
export type GameState = { turn: number };
${client.implementation}`;
      }
      const diagnostics = typeCheckFiles(files, [
        'lib.es2022.d.ts',
        'lib.dom.d.ts',
        'lib.dom.iterable.d.ts',
      ]);
      expect(diagnostics).toEqual([]);
    });

    it('returns data: undefined for declared bodyless 201 alongside 200 SSE', async () => {
      const verbWith201 = makeVerbOptions({
        response: {
          imports: [{ name: 'GameState' }],
          definition: {
            success: 'GameState | void',
            errors: '',
          },
          isBlob: false,
          types: {
            success: [
              {
                value: 'GameState',
                imports: [{ name: 'GameState' }],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
                key: '200',
                contentType: 'text/event-stream',
              },
              {
                value: 'void',
                imports: [],
                schemas: [],
                type: 'unknown',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
                key: '201',
                contentType: 'application/json',
              },
            ],
            errors: [],
          },
          contentTypes: ['text/event-stream', 'application/json'],
          originalSchema: {
            '200': {
              description: 'SSE stream',
              content: {
                'text/event-stream': {
                  itemSchema: { $ref: '#/components/schemas/GameState' },
                },
              },
            },
            '201': {
              description: 'Accepted without body',
            },
          } as GeneratorVerbOptions['response']['originalSchema'],
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 201 }));
      const mod = loadRuntimeClient(style, verbWith201, fetchMock) as {
        getGameState: (
          id: string,
        ) => Promise<{ status: number; data?: unknown; stream?: unknown }>;
      };
      const result = await mod.getGameState('g1');
      expect(result.status).toBe(201);
      expect('data' in result).toBe(true);
      expect(result.data).toBeUndefined();
      expect('stream' in result).toBe(false);
    });

    it('omits caller Last-Event-ID on reconnect after server sends empty id: reset', async () => {
      const seenHeaders: Array<string | null> = [];
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockImplementationOnce(async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return createChunkedSseResponse(['id:\ndata: {"turn":1}\n\n']);
        })
        .mockImplementationOnce(async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return new Response(null, { status: 204 });
        });

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };
      const { stream } = await mod.getGameState('g1', {
        retryDelay: 0,
        headers: { 'Last-Event-ID': 'caller-initial-id' },
      });
      const events: { turn: number }[] = [];
      for await (const ev of stream) {
        events.push(ev);
      }
      expect(events).toEqual([{ turn: 1 }]);
      expect(seenHeaders).toEqual(['caller-initial-id', null]);
    });

    it('handles $ref bodyless 201 and bodyless 2XX fallback while preserving 200 SSE', async () => {
      const verbWithRefAnd2xx = makeVerbOptions({
        response: {
          imports: [{ name: 'GameState' }],
          definition: {
            success: 'GameState | void',
            errors: '',
          },
          isBlob: false,
          types: {
            success: [
              {
                value: 'GameState',
                imports: [{ name: 'GameState' }],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
                key: '200',
                contentType: 'text/event-stream',
              },
              {
                value: 'EmptyAcceptedResponse',
                imports: [],
                schemas: [],
                type: 'unknown',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
                key: '201',
                contentType: 'application/json',
              },
              {
                value: 'void',
                imports: [],
                schemas: [],
                type: 'unknown',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
                key: '2XX',
                contentType: 'application/json',
              },
            ],
            errors: [],
          },
          contentTypes: ['text/event-stream', 'application/json'],
          originalSchema: {
            '200': {
              description: 'SSE stream',
              content: {
                'text/event-stream': {
                  itemSchema: { $ref: '#/components/schemas/GameState' },
                },
              },
            },
            '201': {
              $ref: '#/components/responses/EmptyAccepted',
            },
            '2XX': {
              description: 'Other empty 2xx response',
            },
          } as GeneratorVerbOptions['response']['originalSchema'],
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 201 }))
        .mockResolvedValueOnce(new Response(null, { status: 202 }))
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":5}\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = loadRuntimeClient(style, verbWithRefAnd2xx, fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{
          status: number;
          data?: unknown;
          stream?: AsyncIterable<{ turn: number }>;
        }>;
      };

      const res201 = await mod.getGameState('g1');
      expect(res201.status).toBe(201);
      expect('data' in res201).toBe(true);
      expect(res201.data).toBeUndefined();
      expect('stream' in res201).toBe(false);

      const res202 = await mod.getGameState('g1');
      expect(res202.status).toBe(202);
      expect('data' in res202).toBe(true);
      expect(res202.data).toBeUndefined();
      expect('stream' in res202).toBe(false);

      const res200 = await mod.getGameState('g1', { retryDelay: 0 });
      expect(res200.status).toBe(200);
      expect(res200.stream).toBeDefined();
      if (!res200.stream) throw new Error('expected stream');
      const events: { turn: number }[] = [];
      for await (const ev of res200.stream) {
        events.push(ev);
      }
      expect(events).toEqual([{ turn: 5 }]);
    });

    it('discards an uncommitted id: when a connection drops before dispatch', async () => {
      const seenHeaders: Array<string | null> = [];
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockImplementationOnce(async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return createChunkedSseResponse([
            'id: A\ndata: {"turn":1}\n\nid: B\n',
          ]);
        })
        .mockImplementationOnce(async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return createChunkedSseResponse(['data: {"turn":2}\n\n']);
        })
        .mockImplementationOnce(async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return new Response(null, { status: 204 });
        });

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };
      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events: { turn: number }[] = [];
      for await (const ev of stream) {
        events.push(ev);
      }
      expect(events).toEqual([{ turn: 1 }, { turn: 2 }]);
      expect(seenHeaders).toEqual([null, 'A', 'A']);
    });

    it('prefers SSE over NDJSON when an error response declares application/x-ndjson', async () => {
      const verbWithNdjsonError = makeVerbOptions({
        response: {
          imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
          definition: { success: 'GameState', errors: 'ErrorResponse' },
          isBlob: false,
          types: {
            success: [sseSuccessType()],
            errors: [jsonErrorType({ contentType: 'application/x-ndjson' })],
          },
          contentTypes: ['text/event-stream', 'application/x-ndjson'],
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":7}\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = loadRuntimeClient(style, verbWithNdjsonError, fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{
          status: number;
          stream: AsyncIterable<{ turn: number }>;
        }>;
      };
      const res = await mod.getGameState('g1', { retryDelay: 0 });
      expect(res.status).toBe(200);
      const events: { turn: number }[] = [];
      for await (const ev of res.stream) {
        events.push(ev);
      }
      expect(events).toEqual([{ turn: 7 }]);
    });

    it('emits AsyncIterable<T1 | T2> in bare mode for multiple SSE success statuses', async () => {
      const verbMultiBare = makeVerbOptions({
        override: {
          fetch: {
            includeHttpResponseReturnType: false,
            forceSuccessResponse: false,
            runtimeValidation: { enabled: false, strategy: 'throw' },
          },
        },
        response: {
          imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
          definition: {
            success: 'GameState | ErrorResponse',
            errors: '',
          },
          isBlob: false,
          types: {
            success: [
              sseSuccessType({ key: '200', value: 'GameState' }),
              sseSuccessType({ key: '201', value: 'ErrorResponse' }),
            ],
            errors: [],
          },
          contentTypes: ['text/event-stream'],
        },
      });
      const context = makeContext(style);
      const files: Record<string, string> = {};
      if (style === 'inline') {
        const source = assembleInlineModule(verbMultiBare, context);
        expect(source).toContain('AsyncIterable<GameState | ErrorResponse>');
        files['/proj/src/api/endpoints.ts'] = source;
      } else {
        const client = generateSharedClient(
          verbMultiBare,
          makeOptions(context, verbMultiBare),
        );
        expect(client.implementation).toContain(
          'AsyncIterable<GameState | ErrorResponse>',
        );
        const imports = client.imports
          .filter((imp) => imp.importPath)
          .map(
            ({ name, values, importPath }) =>
              `import ${values ? '' : 'type '}{ ${name} } from '${importPath}';`,
          )
          .join('\n');
        const extraFiles = await generateFetchExtraFiles(
          { getGameState: verbMultiBare },
          context.output,
          context,
        );
        for (const { path, content } of extraFiles) {
          files[path] = content;
        }
        files['/proj/src/api/endpoints.ts'] = `${imports}
export type GameState = { turn: number };
export type ErrorResponse = { message: string };
${client.implementation}`;
      }
      const diagnostics = typeCheckFiles(files, [
        'lib.es2022.d.ts',
        'lib.dom.d.ts',
        'lib.dom.iterable.d.ts',
      ]);
      expect(diagnostics).toEqual([]);
    });

    it('rejects with status and decoded info on HTTP 400 in bare SSE mode (includeHttpResponseReturnType: false)', async () => {
      const bareVerb = makeVerbOptions({
        override: {
          fetch: {
            includeHttpResponseReturnType: false,
            forceSuccessResponse: false,
            runtimeValidation: { enabled: false, strategy: 'throw' },
          },
        },
        response: {
          definition: { success: 'GameState', errors: 'ErrorResponse' },
          contentTypes: ['text/event-stream', 'application/json'],
          imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
          types: {
            success: [sseSuccessType()],
            errors: [jsonErrorType()],
          },
        },
      });
      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'invalid stream id' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const mod = loadRuntimeClient(style, bareVerb, fetchMock) as {
        getGameState: (id: string) => Promise<AsyncIterable<{ turn: number }>>;
      };

      await expect(mod.getGameState('bad')).rejects.toMatchObject({
        status: 400,
        info: { message: 'invalid stream id' },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('encodes non-ASCII Last-Event-ID (e.g. 雪) as UTF-8 ByteString on reconnect', async () => {
      const seenHeaders: Array<string | null> = [];
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockImplementationOnce(async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return createChunkedSseResponse(['id: 雪\ndata: {"turn":1}\n\n']);
        })
        .mockImplementationOnce(async (_url, init) => {
          // Verify Headers construction accepts the UTF-8 ByteString without throwing TypeError
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return createChunkedSseResponse(['data: {"turn":2}\n\n']);
        })
        .mockImplementationOnce(async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).get('Last-Event-ID'));
          return new Response(null, { status: 204 });
        });

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events: { turn: number }[] = [];
      for await (const ev of stream) {
        events.push(ev);
      }

      const expectedByteString = Array.from(
        new TextEncoder().encode('雪'),
        (byte) => String.fromCharCode(byte),
      ).join('');
      expect(events).toEqual([{ turn: 1 }, { turn: 2 }]);
      expect(seenHeaders).toEqual([
        null,
        expectedByteString,
        expectedByteString,
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('stops cleanly without yielding events when a reconnect returns a different 2xx status than the initial response', async () => {
      const cancel201 = vi.fn();
      const stream201 = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"turn":99}\n\n'));
        },
        cancel() {
          cancel201();
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n'], { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(stream201, {
            status: 201,
            headers: { 'content-type': 'text/event-stream' },
          }),
        );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events: { turn: number }[] = [];
      for await (const ev of stream) {
        events.push(ev);
      }

      expect(events).toEqual([{ turn: 1 }]);
      expect(cancel201).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('terminates cleanly when a reconnect returns a declared bodyless 205 even with Content-Type: text/event-stream', async () => {
      const cancel205 = vi.fn();
      const stream205 = new ReadableStream<Uint8Array>({
        cancel() {
          cancel205();
        },
      });
      const resp205 = {
        ok: true,
        status: 205,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: stream205,
      } as unknown as Response;

      const verbWith205 = makeVerbOptions({
        response: {
          imports: [{ name: 'GameState' }],
          definition: { success: 'GameState | void', errors: '' },
          isBlob: false,
          types: {
            success: [
              sseSuccessType(),
              {
                key: '205',
                value: 'void',
                contentType: 'application/json',
                hasReadonlyProps: false,
                imports: [],
                isEnum: false,
                isRef: false,
                schemas: [],
                type: 'unknown',
                dependencies: [],
              },
            ],
            errors: [],
          },
          contentTypes: ['text/event-stream', 'application/json'],
          originalSchema: {
            '200': {
              description: 'SSE stream',
              content: {
                'text/event-stream': {
                  schema: { $ref: '#/components/schemas/GameState' },
                },
              },
            },
            '205': {
              description: 'Reset Content without body',
            },
          } as GeneratorVerbOptions['response']['originalSchema'],
        },
      });

      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(resp205);

      const mod = loadRuntimeClient(style, verbWith205, fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events: { turn: number }[] = [];
      for await (const ev of stream) {
        events.push(ev);
      }

      expect(events).toEqual([{ turn: 1 }]);
      expect(cancel205).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('rejects and cancels reader when an unterminated SSE line exceeds 16 MiB', async () => {
      const cancelSpy = vi.fn();
      const oneMbChunk = new TextEncoder().encode('a'.repeat(1024 * 1024));
      let sent = 0;
      const hugeLineStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent < 20) {
            sent++;
            controller.enqueue(oneMbChunk);
          }
        },
        cancel() {
          cancelSpy();
        },
      });

      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        new Response(hugeLineStream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      await expect(async () => {
        for await (const _ev of stream) {
          // should reject before yielding
        }
      }).rejects.toThrow(/SSE line buffer limit exceeded/);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects and cancels reader when pending SSE event data lines exceed 16 MiB without blank line', async () => {
      const cancelSpy = vi.fn();
      const oneMbDataLine = new TextEncoder().encode(
        `data: ${'x'.repeat(1024 * 1024)}\n`,
      );
      let sent = 0;
      const hugeEventStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent < 17) {
            sent++;
            controller.enqueue(oneMbDataLine);
          } else {
            controller.close();
          }
        },
        cancel() {
          cancelSpy();
        },
      });

      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        new Response(hugeEventStream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      await expect(async () => {
        for await (const _ev of stream) {
          // should reject before yielding
        }
      }).rejects.toThrow(/SSE event data buffer limit exceeded/);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('throws SyntaxError on invalid JSON for typed object SSE streams and does not reconnect', async () => {
      const cancelSpy = vi.fn();
      const badJsonStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"turn":1}\n\ndata: plain-text\n\n',
            ),
          );
        },
        cancel() {
          cancelSpy();
        },
      });

      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        new Response(badJsonStream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );

      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const received: { turn: number }[] = [];
      await expect(async () => {
        for await (const ev of stream) {
          received.push(ev);
        }
      }).rejects.toMatchObject({ name: 'SyntaxError' });
      expect(received).toEqual([{ turn: 1 }]);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('yields raw text cleanly for string and schema-less unknown SSE streams', async () => {
      const stringVerb = makeVerbOptions({
        response: {
          definition: { success: 'string', errors: '' },
          contentTypes: ['text/event-stream'],
          imports: [],
          types: {
            success: [
              sseSuccessType({
                value: 'string',
                imports: [],
                isRef: false,
                type: 'string',
              }),
            ],
            errors: [],
          },
        },
      });
      const fetchString = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse([
            'data: plain-text\n\ndata: 123\n\ndata: {"turn":1}\n\n',
          ]),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const modString = loadRuntimeClient(style, stringVerb, fetchString) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<string> }>;
      };
      const stringRes = await modString.getGameState('g1', { retryDelay: 0 });
      const stringEvents: string[] = [];
      for await (const ev of stringRes.stream) {
        stringEvents.push(ev);
      }
      expect(stringEvents).toEqual(['plain-text', '123', '{"turn":1}']);

      const unknownVerb = makeVerbOptions({
        response: {
          definition: { success: 'unknown', errors: '' },
          contentTypes: ['text/event-stream'],
          imports: [],
          types: {
            success: [
              sseSuccessType({
                value: 'unknown',
                imports: [],
                isRef: false,
                type: 'unknown',
              }),
            ],
            errors: [],
          },
        },
      });
      const fetchUnknown = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse([
            'data: {"turn":1}\n\ndata: plain-text\n\n',
          ]),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const modUnknown = loadRuntimeClient(
        style,
        unknownVerb,
        fetchUnknown,
      ) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<unknown> }>;
      };
      const unknownRes = await modUnknown.getGameState('g1', { retryDelay: 0 });
      const unknownEvents: unknown[] = [];
      for await (const ev of unknownRes.stream) {
        unknownEvents.push(ev);
      }
      expect(unknownEvents).toEqual([{ turn: 1 }, 'plain-text']);
    });

    it('yields raw text for a named string enum SSE stream instead of throwing a parse error', async () => {
      const enumVerb = makeVerbOptions({
        response: {
          definition: { success: 'GameStatus', errors: '' },
          contentTypes: ['text/event-stream'],
          imports: [{ name: 'GameStatus' }],
          types: {
            success: [
              sseSuccessType({
                value: 'GameStatus',
                imports: [{ name: 'GameStatus' }],
                isEnum: true,
                type: 'string',
              }),
            ],
            errors: [],
          },
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: idle\n\ndata: running\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = loadRuntimeClient(style, enumVerb, fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<string> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events: string[] = [];
      for await (const ev of stream) {
        events.push(ev);
      }
      expect(events).toEqual(['idle', 'running']);
    });

    it('dispatches an empty data field for text streams but skips it for JSON streams and comment-only frames', async () => {
      const stringVerb = makeVerbOptions({
        response: {
          definition: { success: 'string', errors: '' },
          contentTypes: ['text/event-stream'],
          imports: [],
          types: {
            success: [
              sseSuccessType({
                value: 'string',
                imports: [],
                isRef: false,
                type: 'string',
              }),
            ],
            errors: [],
          },
        },
      });
      const frames = [
        'data: a\n\ndata:\n\n: keepalive\n\ndata\n\nevent: ping\n\ndata: b\n\n',
      ];
      const fetchString = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(createChunkedSseResponse(frames))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const modString = loadRuntimeClient(style, stringVerb, fetchString) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<string> }>;
      };
      const stringEvents: string[] = [];
      const stringRes = await modString.getGameState('g1', { retryDelay: 0 });
      for await (const ev of stringRes.stream) {
        stringEvents.push(ev);
      }
      expect(stringEvents).toEqual(['a', '', '', 'b']);

      const fetchJson = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse([
            'data: {"turn":1}\n\ndata:\n\n: keepalive\n\ndata: {"turn":2}\n\n',
          ]),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const modJson = loadRuntimeClient(
        style,
        makeVerbOptions(),
        fetchJson,
      ) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };
      const jsonEvents: { turn: number }[] = [];
      const jsonRes = await modJson.getGameState('g1', { retryDelay: 0 });
      for await (const ev of jsonRes.stream) {
        jsonEvents.push(ev);
      }
      expect(jsonEvents).toEqual([{ turn: 1 }, { turn: 2 }]);
    });

    it('selects the data decode mode from the status the stream opened with', async () => {
      const verbMixed = makeVerbOptions({
        response: {
          imports: [{ name: 'GameState' }],
          definition: { success: 'GameState | string', errors: '' },
          isBlob: false,
          types: {
            success: [
              sseSuccessType({ key: '200', value: 'GameState' }),
              sseSuccessType({
                key: '201',
                value: 'string',
                imports: [],
                isRef: false,
                type: 'string',
              }),
            ],
            errors: [],
          },
          contentTypes: ['text/event-stream'],
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: 123\n\ndata: {"turn":1}\n\n'], {
            status: 201,
          }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = loadRuntimeClient(style, verbMixed, fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ status: number; stream: AsyncIterable<unknown> }>;
      };

      const created = await mod.getGameState('g1', { retryDelay: 0 });
      expect(created.status).toBe(201);
      const createdEvents: unknown[] = [];
      for await (const ev of created.stream) {
        createdEvents.push(ev);
      }
      expect(createdEvents).toEqual(['123', '{"turn":1}']);

      const ok = await mod.getGameState('g1', { retryDelay: 0 });
      expect(ok.status).toBe(200);
      const okEvents: unknown[] = [];
      for await (const ev of ok.stream) {
        okEvents.push(ev);
      }
      expect(okEvents).toEqual([{ turn: 1 }]);

      const context = makeContext(style);
      const files: Record<string, string> = {};
      if (style === 'inline') {
        const source = assembleInlineModule(verbMixed, context);
        expect(source).toContain("{ 200: 'json', 201: 'text' }");
        files['/proj/src/api/endpoints.ts'] = source;
      } else {
        const client = generateSharedClient(
          verbMixed,
          makeOptions(context, verbMixed),
        );
        expect(client.implementation).toContain(
          "sseDataParseMode: { 200: 'json', 201: 'text' }",
        );
        const imports = client.imports
          .filter((imp) => imp.importPath)
          .map(
            ({ name, values, importPath }) =>
              `import ${values ? '' : 'type '}{ ${name} } from '${importPath}';`,
          )
          .join('\n');
        const extraFiles = await generateFetchExtraFiles(
          { getGameState: verbMixed },
          context.output,
          context,
        );
        for (const { path, content } of extraFiles) {
          files[path] = content;
        }
        files['/proj/src/api/endpoints.ts'] = `${imports}
export type GameState = { turn: number };
${client.implementation}`;
      }
      expect(
        typeCheckFiles(files, [
          'lib.es2022.d.ts',
          'lib.dom.d.ts',
          'lib.dom.iterable.d.ts',
        ]),
      ).toEqual([]);
    });

    it('yields bare string events for a oneOf with a $ref string enum alternative', async () => {
      const verbUnion = makeVerbOptions({
        response: {
          definition: { success: 'GameStatus | GameState', errors: '' },
          contentTypes: ['text/event-stream'],
          imports: [{ name: 'GameStatus' }, { name: 'GameState' }],
          types: {
            success: [gameStatusOrStateType()],
            errors: [],
          },
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: idle\n\ndata: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = loadRuntimeClient(style, verbUnion, fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<unknown> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events: unknown[] = [];
      for await (const ev of stream) {
        events.push(ev);
      }
      expect(events).toEqual(['idle', { turn: 1 }]);
    });

    it('decodes a declared application/x-ndjson error body to its declared type', async () => {
      const verbWithNdjsonError = makeVerbOptions({
        response: {
          imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
          definition: { success: 'GameState', errors: 'ErrorResponse' },
          isBlob: false,
          types: {
            success: [sseSuccessType()],
            errors: [jsonErrorType({ contentType: 'application/x-ndjson' })],
          },
          contentTypes: ['text/event-stream', 'application/x-ndjson'],
        },
      });
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response('{"message":"bad"}\n', {
            status: 400,
            headers: { 'content-type': 'application/x-ndjson' },
          }),
        )
        .mockResolvedValueOnce(
          new Response('', {
            status: 400,
            headers: { 'content-type': 'application/x-ndjson' },
          }),
        );
      const mod = loadRuntimeClient(style, verbWithNdjsonError, fetchMock) as {
        getGameState: (
          id: string,
        ) => Promise<{ status: number; data?: unknown }>;
      };

      const res = await mod.getGameState('g1');
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ message: 'bad' });
      // An empty error body decodes as `{}`, as for JSON error bodies.
      const empty = await mod.getGameState('g1');
      expect(empty.data).toEqual({});
    });

    it.each([false, true])(
      'emits data error envelope and type-checks strictly for SSE success + application/x-ndjson error (forceSuccessResponse=%s)',
      async (forceSuccessResponse) => {
        const verbWithNdjsonError = makeVerbOptions({
          override: {
            fetch: {
              includeHttpResponseReturnType: true,
              forceSuccessResponse,
              runtimeValidation: { enabled: false, strategy: 'throw' },
            },
          },
          response: {
            imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
            definition: { success: 'GameState', errors: 'ErrorResponse' },
            isBlob: false,
            types: {
              success: [sseSuccessType()],
              errors: [jsonErrorType({ contentType: 'application/x-ndjson' })],
            },
            contentTypes: ['text/event-stream', 'application/x-ndjson'],
          },
        });

        const context = makeContext(style);
        const files: Record<string, string> = {};
        if (style === 'inline') {
          const source = assembleInlineModule(verbWithNdjsonError, context);
          expect(source).not.toContain('TypedResponse<ErrorResponse>');
          expect(source).toContain('data: ErrorResponse');
          files['/proj/src/api/endpoints.ts'] = source;
        } else {
          const client = generateSharedClient(
            verbWithNdjsonError,
            makeOptions(context, verbWithNdjsonError),
          );
          expect(client.implementation).not.toContain('Stream<ErrorResponse>');
          expect(client.imports.some((imp) => imp.name === 'Stream')).toBe(
            false,
          );
          const imports = client.imports
            .filter(
              (imp) =>
                imp.importPath && client.implementation.includes(imp.name),
            )
            .map(
              ({ name, values, importPath }) =>
                `import ${values ? '' : 'type '}{ ${name} } from '${importPath}';`,
            )
            .join('\n');
          const extraFiles = await generateFetchExtraFiles(
            { getGameState: verbWithNdjsonError },
            context.output,
            context,
          );
          for (const { path, content } of extraFiles) {
            files[path] = content;
          }
          files['/proj/src/api/endpoints.ts'] = `${imports}
export type GameState = { turn: number };
export type ErrorResponse = { message: string };
${client.implementation}`;
        }

        files['/proj/src/consumer.ts'] = forceSuccessResponse
          ? `import { getGameState } from './api/endpoints';
async function run() {
  const res = await getGameState('g1');
  const _status: 200 = res.status;
  void _status;
  for await (const state of res.stream) {
    const _turn: number = state.turn;
    void _turn;
  }
}
void run;`
          : `import { getGameState } from './api/endpoints';
async function run() {
  const res = await getGameState('g1');
  if (res.status === 400) {
    const _msg: string = res.data.message;
    void _msg;
  } else {
    for await (const state of res.stream) {
      const _turn: number = state.turn;
      void _turn;
    }
  }
}
void run;`;

        expect(
          typeCheck(files, {
            compilerOptions: {
              strict: true,
              noUncheckedIndexedAccess: true,
              exactOptionalPropertyTypes: true,
              noUnusedLocals: true,
              noUnusedParameters: true,
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'Bundler',
              lib: ['es2022', 'dom', 'dom.iterable'],
              types: [],
            },
          }),
        ).toEqual([]);
      },
    );
  },
);

describe('OpenAPI 3.2 itemSchema precedence for text/event-stream', () => {
  it('prefers itemSchema over schema when both are declared on text/event-stream', () => {
    const context = makeContext('inline');
    const types = getResReqTypes(
      [
        [
          '200',
          {
            description: 'OK',
            content: {
              'text/event-stream': {
                schema: { type: 'array', items: { type: 'string' } },
                itemSchema: { $ref: '#/components/schemas/GameState' },
              } as never,
            },
          },
        ],
      ],
      'getGameState',
      context,
    );
    expect(types[0]?.value).toBe('GameState');
  });

  it('preserves itemSchema as originalSchema on referenced component responses', () => {
    const context = makeContext('inline');
    context.spec.components = {
      ...context.spec.components,
      responses: {
        GameStateStream: {
          description: 'OK',
          content: {
            'text/event-stream': {
              itemSchema: { $ref: '#/components/schemas/GameState' },
            } as never,
          },
        },
      },
    };
    const types = getResReqTypes(
      [['200', { $ref: '#/components/responses/GameStateStream' }]],
      'getGameState',
      context,
    );
    expect(types[0]?.originalSchema).toEqual({
      $ref: '#/components/schemas/GameState',
    });
  });
});

describe('createEventStream fatal decode errors', () => {
  it('rejects without reconnecting when a reviver throws undefined', async () => {
    const { createEventStream } = loadGeneratedModule(
      `${SSE_STREAM_HELPER}\nexport { createEventStream };`,
      {},
    ) as {
      createEventStream: (
        response: Response,
        fetchFn: typeof globalThis.fetch,
        url: string,
        init: RequestInit,
        sseOptions: { retryDelay?: number },
        reviver: (key: string, value: unknown) => unknown,
      ) => AsyncIterable<unknown>;
    };
    const cancelSpy = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"turn":1}\n\n'));
      },
      cancel() {
        cancelSpy();
      },
    });
    // A terminal 204 ends the iterator if the fatal guard ever regresses.
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));

    const stream = createEventStream(
      new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
      fetchMock,
      '/games/g1/state',
      {},
      { retryDelay: 0 },
      () => {
        throw undefined;
      },
    );
    let rejected = false;
    try {
      for await (const _event of stream) {
        // a fatal decode error never yields
      }
    } catch (err) {
      rejected = true;
      expect(err).toBeUndefined();
    }
    expect(rejected).toBe(true);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('createEventStream review round 4', () => {
  type CreateEventStream = (
    response: Response,
    fetchFn: typeof globalThis.fetch,
    url: string,
    init: RequestInit,
    sseOptions: {
      retryDelay?: number;
      maxRetryDelay?: number;
      reconnect?: boolean;
    },
    reviver?: (key: string, value: unknown) => unknown,
    isNoContentStatus?: (status: number) => boolean,
    parseModes?: 'json' | 'text' | 'auto',
  ) => AsyncIterable<unknown>;
  const load = (sandbox: Record<string, unknown> = {}) =>
    (
      loadGeneratedModule(
        `${SSE_STREAM_HELPER}\nexport { createEventStream };`,
        sandbox,
      ) as { createEventStream: CreateEventStream }
    ).createEventStream;
  const collect = async (stream: AsyncIterable<unknown>) => {
    const events: unknown[] = [];
    for await (const event of stream) events.push(event);
    return events;
  };

  it('rejects in auto mode when the reviver throws, but keeps the text fallback for invalid JSON', async () => {
    const createEventStream = load();
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const throwing = createEventStream(
      createChunkedSseResponse(['data: {"turn":1}\n\n']),
      fetchMock,
      '/s',
      {},
      { retryDelay: 0 },
      () => {
        throw undefined;
      },
      undefined,
      'auto',
    );
    let rejected = false;
    try {
      await collect(throwing);
    } catch (err) {
      rejected = true;
      expect(err).toBeUndefined();
    }
    expect(rejected).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    const reviver = vi.fn((_key: string, value: unknown) => value);
    const fallback = createEventStream(
      createChunkedSseResponse(['data: not json\n\n', 'data: {"turn":2}\n\n']),
      fetchMock,
      '/s',
      {},
      { reconnect: false },
      reviver,
      undefined,
      'auto',
    );
    expect(await collect(fallback)).toEqual(['not json', { turn: 2 }]);
  });

  it('does not reconnect when the request body is a consumed ReadableStream, even with reconnect: true', async () => {
    const createEventStream = load();
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const stream = createEventStream(
      createChunkedSseResponse(['data: {"turn":1}\n\n']),
      fetchMock,
      '/s',
      { method: 'POST', body: new ReadableStream<Uint8Array>() },
      { retryDelay: 0, reconnect: true },
    );
    expect(await collect(stream)).toEqual([{ turn: 1 }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clamps reconnect delays to the 2^31 - 1 ms timer limit', async () => {
    const delays: number[] = [];
    const fakeSetTimeout = (cb: () => void, ms: number) => {
      delays.push(ms);
      cb();
      return 0;
    };
    const createEventStream = load({
      setTimeout: fakeSetTimeout,
      clearTimeout: vi.fn(),
    });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const stream = createEventStream(
      createChunkedSseResponse(['retry: 99999999999\ndata: {"turn":1}\n\n']),
      fetchMock,
      '/s',
      {},
      { retryDelay: 0, maxRetryDelay: 1e12 },
    );
    expect(await collect(stream)).toEqual([{ turn: 1 }]);
    expect(delays).toEqual([2147483647]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects when a stream that cannot reconnect fails mid-read', async () => {
    const createEventStream = load();
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    const failure = new TypeError('network error');
    const encoder = new TextEncoder();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) {
          controller.enqueue(encoder.encode('data: {"turn":1}\n\n'));
        } else {
          controller.error(failure);
        }
      },
    });
    const stream = createEventStream(
      new Response(body, {
        headers: { 'content-type': 'text/event-stream' },
      }),
      fetchMock,
      '/s',
      { method: 'POST' },
      { retryDelay: 0 },
    );
    const events: unknown[] = [];
    await expect(
      (async () => {
        for await (const event of stream) events.push(event);
      })(),
    ).rejects.toBe(failure);
    expect(events).toEqual([{ turn: 1 }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('SSE event decoding and custom mutators (#4611)', () => {
  const datedEventType = () =>
    sseSuccessType({
      originalSchema: { $ref: '#/components/schemas/GameState' },
    });

  const makeDatedVerbOptions = (
    overrides: Parameters<typeof createTestGeneratorVerbOptions>[0] = {},
  ) =>
    makeVerbOptions({
      response: {
        definition: { success: 'GameState', errors: '' },
        contentTypes: ['text/event-stream'],
        imports: [{ name: 'GameState' }],
        types: { success: [datedEventType()], errors: [] },
      },
      ...overrides,
      override: {
        useDatesTransform: true,
        fetch: {
          includeHttpResponseReturnType: true,
          forceSuccessResponse: false,
          runtimeValidation: { enabled: false, strategy: 'throw' },
        },
        ...overrides.override,
      },
    });

  const customFetchMutator = {
    name: 'customFetch',
    path: './custom-fetch',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: true,
    hasThirdArg: false,
    isHook: false,
    bodyTypeName: '',
  };
  const hookMutator = {
    ...customFetchMutator,
    name: 'useCustomFetch',
    path: './use-custom-fetch',
    isHook: true,
  };

  // `Date` built inside the sandbox fails `instanceof Date` here.
  const isDate = (value: unknown) =>
    Object.prototype.toString.call(value) === '[object Date]';

  const collect = async <T>(stream: AsyncIterable<T>) => {
    const events: T[] = [];
    for await (const event of stream) events.push(event);
    return events;
  };

  const loadSharedClient = (
    verbOptions: GeneratorVerbOptions,
    context: ContextSpec,
    sandbox: Record<string, unknown>,
    mutator?: (url: string, init: RequestInit) => Promise<unknown>,
  ) => {
    const runtimeMod = loadGeneratedModule(RUNTIME_TEMPLATE, sandbox) as {
      execute: (args: unknown, config?: unknown) => Promise<unknown>;
      serializeQuery: unknown;
    };
    const client = generateSharedClient(
      verbOptions,
      makeOptions(context, verbOptions),
    );
    return loadGeneratedModule(
      `type GameState = { turn: number; updatedAt?: Date };
${client.implementation}`,
      {
        ...sandbox,
        execute: (args: unknown) =>
          runtimeMod.execute(args, mutator ? { mutator } : undefined),
        serializeQuery: runtimeMod.serializeQuery,
      },
    );
  };

  it('generates a per-event date deserializer in both styles', () => {
    const verbOptions = makeDatedVerbOptions();

    const inlineCode = generateRequestFunction(
      verbOptions,
      makeOptions(makeContext('inline', { useDatesTransform: true })),
    );
    expect(inlineCode).toContain(
      'const deserializeGetGameStateResponse = (data: GameState): GameState =>',
    );
    expect(inlineCode).toContain(
      ', undefined, undefined, undefined, deserializeGetGameStateResponse);',
    );

    const sharedCode = generateSharedRequestFunction(
      verbOptions,
      makeOptions(makeContext('shared', { useDatesTransform: true })),
    );
    expect(sharedCode).toContain(
      'deserializeResponseDates: (data) => deserializeGetGameStateResponse(data as Parameters<typeof deserializeGetGameStateResponse>[0])',
    );
  });

  it('builds the deserializer from the stream schema alone when a bodyless 204 is declared', () => {
    const verbOptions = makeDatedVerbOptions({
      response: {
        definition: { success: 'GameState | void', errors: '' },
        contentTypes: ['text/event-stream'],
        imports: [{ name: 'GameState' }],
        types: {
          success: [
            datedEventType(),
            sseSuccessType({
              key: '204',
              value: 'void',
              contentType: '',
              imports: [],
              isRef: false,
            }),
          ],
          errors: [],
        },
      },
    });

    const inlineCode = generateRequestFunction(
      verbOptions,
      makeOptions(makeContext('inline', { useDatesTransform: true })),
    );
    expect(inlineCode).toContain(
      'const deserializeGetGameStateResponse = (data: GameState): GameState =>',
    );
  });

  describe.each(['inline', 'shared'] as const)('%s runtime', (style) => {
    const loadClient = (
      verbOptions: GeneratorVerbOptions,
      sandbox: Record<string, unknown>,
      options: {
        mutator?: typeof customFetchMutator;
        sharedMutator?: (url: string, init: RequestInit) => Promise<unknown>;
      } = {},
    ) => {
      const context = makeContext(style, {
        useDatesTransform: true,
        ...(options.mutator ? { mutator: options.mutator } : {}),
      });
      return style === 'inline'
        ? loadGeneratedModule(
            assembleInlineModule(verbOptions, context),
            sandbox,
          )
        : loadSharedClient(
            verbOptions,
            context,
            sandbox,
            options.sharedMutator,
          );
    };

    it('decodes date-time fields of each event', async () => {
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse([
            'data: {"turn":1,"updatedAt":"2026-01-02T03:04:05.000Z"}\n\n',
            'data: {"turn":2}\n\n',
          ]),
        )
        .mockResolvedValue(new Response(null, { status: 204 }));
      const mod = loadClient(makeDatedVerbOptions(), {
        fetch: fetchMock,
      }) as {
        getGameState: (
          id: string,
          options?: { retryDelay?: number },
        ) => Promise<{
          stream: AsyncIterable<{ turn: number; updatedAt?: Date }>;
        }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events = await collect(stream);

      expect(events).toHaveLength(2);
      expect(isDate(events[0].updatedAt)).toBe(true);
      expect(events[0].updatedAt?.toISOString()).toBe(
        '2026-01-02T03:04:05.000Z',
      );
      expect(events[1]).toEqual({ turn: 2 });
    });

    it('routes the request and its reconnects through the custom mutator', async () => {
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        // The first connection drops after one event, so the stream reconnects.
        .mockResolvedValueOnce(
          createChunkedSseResponse([
            'id: e1\ndata: {"turn":1,"updatedAt":"2026-01-02T03:04:05.000Z"}\n\n',
          ]),
        )
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":2}\n\n']),
        )
        .mockResolvedValue(new Response(null, { status: 204 }));
      const customFetch = vi.fn(async (url: string, init?: RequestInit) =>
        fetchMock(`https://api.example.com${url}`, {
          ...init,
          headers: { ...(init?.headers as object), Authorization: 'Bearer t' },
        }),
      );
      const mod = loadClient(
        makeDatedVerbOptions({ mutator: customFetchMutator }),
        { fetch: fetchMock, customFetch },
        { mutator: customFetchMutator, sharedMutator: customFetch },
      ) as {
        getGameState: (
          id: string,
          options?: { retryDelay?: number },
        ) => Promise<{
          status: number;
          stream: AsyncIterable<{ turn: number; updatedAt?: Date }>;
        }>;
      };

      const { status, stream } = await mod.getGameState('g1', {
        retryDelay: 0,
      });
      expect(status).toBe(200);
      const events = await collect(stream);

      expect(events.map(({ turn }) => turn)).toEqual([1, 2]);
      expect(isDate(events[0].updatedAt)).toBe(true);
      expect(customFetch).toHaveBeenCalledTimes(3);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      for (const [url, init] of fetchMock.mock.calls) {
        expect(url).toBe('https://api.example.com/games/g1/state');
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe('Bearer t');
        expect(headers.get('accept')).toBe('text/event-stream');
      }
      expect(
        new Headers(fetchMock.mock.calls[1][1]?.headers).get('last-event-id'),
      ).toBe('e1');
    });

    it('hands the operation security to a three-argument custom mutator', async () => {
      const security = [{ BearerAuth: [] }];
      const mutator = { ...customFetchMutator, hasThirdArg: true };
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValue(new Response(null, { status: 204 }));
      const customFetch = vi.fn(
        async (url: string, init?: RequestInit, _meta?: unknown) =>
          fetchMock(url, init),
      );
      const mod = loadClient(
        makeDatedVerbOptions({
          mutator,
          originalOperation: { security },
          override: {
            useDatesTransform: true,
            fetch: {
              includeHttpResponseReturnType: true,
              forceSuccessResponse: false,
              runtimeValidation: { enabled: false, strategy: 'throw' },
              includeSecurity: true,
            },
          },
        }),
        { fetch: fetchMock, customFetch },
        { mutator, sharedMutator: customFetch },
      ) as {
        getGameState: (
          id: string,
          options?: { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<unknown> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      await collect(stream);

      expect(customFetch).toHaveBeenCalled();
      for (const [, , meta] of customFetch.mock.calls) {
        expect(meta).toMatchObject({ security });
      }
    });

    it('rejects when the custom mutator resolves to a parsed body instead of the Response', async () => {
      const customFetch = vi.fn(async () => ({ turn: 1 }));
      const mod = loadClient(
        makeDatedVerbOptions({ mutator: customFetchMutator }),
        { customFetch },
        { mutator: customFetchMutator, sharedMutator: customFetch },
      ) as { getGameState: (id: string) => Promise<unknown> };

      await expect(mod.getGameState('g1')).rejects.toThrow(
        /must resolve to the raw Response for a text\/event-stream operation/,
      );
    });

    it('rejects a Response-shaped parsed result that has no body methods', async () => {
      const customFetch = vi.fn(async () => ({
        status: 200,
        ok: true,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        data: { turn: 1 },
      }));
      const mod = loadClient(
        makeDatedVerbOptions({ mutator: customFetchMutator }),
        { customFetch },
        { mutator: customFetchMutator, sharedMutator: customFetch },
      ) as { getGameState: (id: string) => Promise<unknown> };

      await expect(mod.getGameState('g1')).rejects.toThrow(
        /must resolve to the raw Response for a text\/event-stream operation/,
      );
    });

    it.each([
      [
        'read',
        async (res: Response) => {
          await res.text();
          return res;
        },
      ],
      [
        'locked',
        async (res: Response) => {
          res.body?.getReader();
          return res;
        },
      ],
    ])(
      'rejects a Response whose body the mutator already %s',
      async (_state, consume) => {
        const customFetch = vi.fn(async () =>
          consume(createChunkedSseResponse(['data: {"turn":1}\n\n'])),
        );
        const mod = loadClient(
          makeDatedVerbOptions({ mutator: customFetchMutator }),
          { customFetch },
          { mutator: customFetchMutator, sharedMutator: customFetch },
        ) as { getGameState: (id: string) => Promise<unknown> };

        await expect(mod.getGameState('g1')).rejects.toThrow(
          /must resolve to the raw Response for a text\/event-stream operation/,
        );
        expect(customFetch).toHaveBeenCalledTimes(1);
      },
    );

    it('accepts a bodyless Response from the mutator', async () => {
      const customFetch = vi.fn(
        async () => new Response(null, { status: 204 }),
      );
      const mod = loadClient(
        makeDatedVerbOptions({ mutator: customFetchMutator }),
        { customFetch },
        { mutator: customFetchMutator, sharedMutator: customFetch },
      ) as {
        getGameState: (id: string) => Promise<{ status: number }>;
      };

      await expect(mod.getGameState('g1')).resolves.toMatchObject({
        status: 204,
      });
    });

    it('ends the stream instead of retrying when a reconnect breaks the mutator contract', async () => {
      const customFetch = vi
        .fn<(url: string, init?: RequestInit) => Promise<unknown>>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValue({ turn: 2 });
      const mod = loadClient(
        makeDatedVerbOptions({ mutator: customFetchMutator }),
        { customFetch },
        { mutator: customFetchMutator, sharedMutator: customFetch },
      ) as {
        getGameState: (
          id: string,
          options?: { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      const events: { turn: number }[] = [];
      await expect(
        (async () => {
          for await (const event of stream) events.push(event);
        })(),
      ).rejects.toThrow(/must resolve to the raw Response/);
      expect(events).toEqual([{ turn: 1 }]);
      expect(customFetch).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['response', '_sseFetch', '_sseInit'])(
    'does not shadow a mutator named %s',
    async (name) => {
      const mutator = { ...customFetchMutator, name };
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValue(new Response(null, { status: 204 }));
      const customFetch = vi.fn((url: string, init?: RequestInit) =>
        fetchMock(url, init),
      );
      const context = makeContext('inline', {
        useDatesTransform: true,
        mutator,
      });
      const mod = loadGeneratedModule(
        assembleInlineModule(makeDatedVerbOptions({ mutator }), context),
        { fetch: fetchMock, [name]: customFetch },
      ) as {
        getGameState: (
          id: string,
          options?: { retryDelay?: number },
        ) => Promise<{ stream: AsyncIterable<{ turn: number }> }>;
      };

      const { stream } = await mod.getGameState('g1', { retryDelay: 0 });
      await expect(collect(stream)).resolves.toEqual([{ turn: 1 }]);
      expect(customFetch).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps the plain request and the client-config options for an inferred shared mutator', () => {
    const mutator = { ...customFetchMutator, inferred: true };
    const context = makeContext('shared', { mutator });
    const verbOptions = makeDatedVerbOptions({ mutator });
    const options = makeOptions(context, verbOptions);

    const client = generateSharedClient(verbOptions, options);
    expect(client.implementation).toContain('options?: CallOptions');
    expect(client.implementation).not.toContain('SseCallOptions');
    expect(client.implementation).not.toContain("responseType: 'sse'");
    expect(client.imports).toContainEqual(
      expect.objectContaining({
        name: 'CallOptions',
        importPath: './client-config',
      }),
    );
  });

  it('streams through a hook mutator in the inline style', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        createChunkedSseResponse([
          'data: {"turn":1,"updatedAt":"2026-01-02T03:04:05.000Z"}\n\n',
        ]),
      )
      .mockResolvedValue(new Response(null, { status: 204 }));
    const fetcher = vi.fn((url: string, init?: RequestInit) =>
      fetchMock(url, init),
    );
    const useCustomFetch = vi.fn(() => fetcher);
    const context = makeContext('inline', {
      useDatesTransform: true,
      mutator: hookMutator,
    });
    const mod = loadGeneratedModule(
      assembleInlineModule(
        makeDatedVerbOptions({ mutator: hookMutator }),
        context,
      ),
      { fetch: fetchMock, useCustomFetch },
    ) as {
      useGetGameStateHook: () => (
        id: string,
        options?: { retryDelay?: number },
      ) => Promise<{
        stream: AsyncIterable<{ turn: number; updatedAt?: Date }>;
      }>;
    };

    const getGameState = mod.useGetGameStateHook();
    const { stream } = await getGameState('g1', { retryDelay: 0 });
    const events = await collect(stream);

    expect(useCustomFetch).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(events).toHaveLength(1);
    expect(isDate(events[0].updatedAt)).toBe(true);
  });

  it('type-checks an inline mutator SSE operation with per-event dates strictly', () => {
    const context = makeContext('inline', {
      useDatesTransform: true,
      mutator: customFetchMutator,
    });
    const moduleSource = assembleInlineModule(
      makeDatedVerbOptions({ mutator: customFetchMutator }),
      context,
    ).replace(
      'export type GameState = { turn: number; label?: string };',
      `import { customFetch } from './custom-fetch';
export type GameState = { turn: number; updatedAt?: Date };`,
    );
    const mutatorSource = `export const customFetch = async <T>(
  url: string,
  init?: Omit<RequestInit, 'body'> & { body?: unknown; baseUrl?: string },
): Promise<T> => {
  const res = await fetch(\`\${init?.baseUrl ?? ''}\${url}\`, init as RequestInit);
  if (res.headers.get('content-type')?.startsWith('text/event-stream')) {
    return res as T;
  }
  return (await res.json()) as T;
};`;
    const consumer = `import { getGameState } from './endpoints';
async function run(signal: AbortSignal) {
  const { stream } = await getGameState('g1', {
    signal,
    baseUrl: 'https://api.example.com',
    retryDelay: 500,
  });
  for await (const state of stream) {
    const _updatedAt: Date | undefined = state.updatedAt;
    void _updatedAt;
  }
}
void run;`;

    expect(
      typeCheck(
        {
          '/proj/custom-fetch.ts': mutatorSource,
          '/proj/endpoints.ts': moduleSource,
          '/proj/consumer.ts': consumer,
        },
        {
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            lib: ['es2022', 'dom', 'dom.iterable'],
            types: [],
          },
        },
      ),
    ).toEqual([]);
  });

  it('ends the stream without reconnecting when the event decoder throws', async () => {
    const { createEventStream } = loadGeneratedModule(
      `${SSE_STREAM_HELPER}\nexport { createEventStream };`,
      {},
    ) as {
      createEventStream: (
        response: Response,
        fetchFn: typeof globalThis.fetch,
        url: string,
        init: RequestInit,
        sseOptions: { retryDelay?: number },
        reviver: undefined,
        isNoContentStatus: undefined,
        parseModes: undefined,
        transformEvent: (data: unknown) => unknown,
      ) => AsyncIterable<unknown>;
    };
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const decodeError = new RangeError('bad date');

    const stream = createEventStream(
      createChunkedSseResponse([
        'data: {"turn":1}\n\n',
        'data: {"turn":2}\n\n',
      ]),
      fetchMock,
      '/games/g1/state',
      {},
      { retryDelay: 0 },
      undefined,
      undefined,
      undefined,
      () => {
        throw decodeError;
      },
    );

    await expect(collect(stream)).rejects.toBe(decodeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards RequestInit to a hook mutator when hasSecondArg is false', async () => {
    const unknownArityHookMutator = { ...hookMutator, hasSecondArg: false };
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        createChunkedSseResponse([
          'id: e1\ndata: {"turn":1,"updatedAt":"2026-01-02T03:04:05.000Z"}\n\n',
        ]),
      )
      .mockResolvedValue(new Response(null, { status: 204 }));
    const fetcher = vi.fn((url: string, init?: RequestInit) =>
      fetchMock(url, init),
    );
    const useCustomFetch = vi.fn(() => fetcher);
    const context = makeContext('inline', {
      useDatesTransform: true,
      mutator: unknownArityHookMutator,
    });
    const moduleSource = assembleInlineModule(
      makeDatedVerbOptions({ mutator: unknownArityHookMutator }),
      context,
    );

    const mod = loadGeneratedModule(moduleSource, {
      fetch: fetchMock,
      useCustomFetch,
    }) as {
      useGetGameStateHook: () => (
        id: string,
        options?: { retryDelay?: number },
      ) => Promise<{
        stream: AsyncIterable<{ turn: number; updatedAt?: Date }>;
      }>;
    };

    const getGameState = mod.useGetGameStateHook();
    const { stream } = await getGameState('g1', { retryDelay: 0 });
    const events = await collect(stream);

    expect(events).toHaveLength(1);
    expect(isDate(events[0].updatedAt)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('accept')).toBe(
      'text/event-stream',
    );
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('last-event-id'),
    ).toBe('e1');

    const strictSource = moduleSource.replace(
      'export type GameState = { turn: number; label?: string };',
      `import { useCustomFetch } from './use-custom-fetch';
export type GameState = { turn: number; updatedAt?: Date };`,
    );
    expect(
      typeCheck(
        {
          '/proj/use-custom-fetch.ts': `export const useCustomFetch = () => {
  const fetcher = async (url: string, init?: RequestInit) => fetch(url, init);
  return fetcher;
};`,
          '/proj/endpoints.ts': strictSource,
        },
        {
          compilerOptions: {
            strict: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            lib: ['es2022', 'dom', 'dom.iterable'],
            types: [],
          },
        },
      ),
    ).toEqual([]);
  });

  it('decodes SSE event dates when an error response uses NDJSON', () => {
    const context = makeContext('inline', { useDatesTransform: true });
    const verbOptions = makeDatedVerbOptions({
      response: {
        definition: { success: 'GameState', errors: 'unknown' },
        contentTypes: ['text/event-stream', 'application/x-ndjson'],
        imports: [{ name: 'GameState' }],
        types: {
          success: [datedEventType()],
          errors: [
            {
              key: '400',
              value: 'unknown',
              contentType: 'application/x-ndjson',
              imports: [],
              schemas: [],
              type: 'unknown',
              isEnum: false,
              isRef: false,
              hasReadonlyProps: false,
              dependencies: [],
              example: undefined,
              examples: undefined,
            },
          ],
        },
      },
    });

    const inlineCode = generateRequestFunction(
      verbOptions,
      makeOptions(context),
    );
    expect(inlineCode).toContain('deserializeGetGameStateResponse');
  });

  it('keeps shared-runtime SSE streaming when an operation-only inferred mutator is ignored', () => {
    const context = makeContext('shared', { useDatesTransform: true });
    const verbOptions = makeDatedVerbOptions({
      mutator: { ...customFetchMutator, inferred: true },
    });

    const client = generateSharedClient(verbOptions, makeOptions(context));

    expect(client.implementation).toContain("responseType: 'sse'");
    expect(client.implementation).toContain('deserializeGetGameStateResponse');
    expect(client.imports).toContainEqual(
      expect.objectContaining({ name: 'SseCallOptions' }),
    );
  });
});

describe('SSE retry policy: retryInitial, shouldRetry and onRetry (#4753)', () => {
  type RetryOptions = {
    retryDelay?: number;
    maxRetryDelay?: number;
    reconnect?: boolean;
    retryInitial?: boolean;
    shouldRetry?: (response: Response, attempt: number) => boolean;
    onRetry?: (error: unknown, attempt: number) => void;
  };
  type Helper = ((
    response: Response,
    fetchFn: typeof globalThis.fetch,
    url: string,
    init: RequestInit,
    sseOptions?: RetryOptions,
  ) => AsyncIterable<unknown>) & {
    connect: (
      fetchFn: typeof globalThis.fetch,
      url: string,
      init: RequestInit,
      sseOptions?: RetryOptions,
    ) => Promise<Response>;
  };
  const load = () =>
    (
      loadGeneratedModule(
        `${SSE_STREAM_HELPER}\nexport { createEventStream };`,
        {},
      ) as { createEventStream: Helper }
    ).createEventStream;
  const collect = async (stream: AsyncIterable<unknown>) => {
    const events: unknown[] = [];
    for await (const event of stream) events.push(event);
    return events;
  };

  it('keeps reconnecting on a 4xx when shouldRetry allows it and reports each failure', async () => {
    const createEventStream = load();
    const notFound = new Response('missing', { status: 404 });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(notFound)
      .mockResolvedValueOnce(createChunkedSseResponse(['data: {"turn":2}\n\n']))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const onRetry = vi.fn();
    const shouldRetry = vi.fn(() => true);
    const events = await collect(
      createEventStream(
        createChunkedSseResponse(['data: {"turn":1}\n\n']),
        fetchMock,
        '/s',
        {},
        { retryDelay: 0, shouldRetry, onRetry },
      ),
    );
    expect(events).toEqual([{ turn: 1 }, { turn: 2 }]);
    expect(shouldRetry).toHaveBeenCalledWith(notFound, 1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(notFound, 1);
  });

  it('still ends on a reconnect 404 by default, and an error thrown by shouldRetry ends the stream with it', async () => {
    const createEventStream = load();
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => new Response(null, { status: 404 }));
    expect(
      await collect(
        createEventStream(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
          fetchMock,
          '/s',
          {},
          { retryDelay: 0 },
        ),
      ),
    ).toEqual([{ turn: 1 }]);

    const refused = new Error('refused');
    await expect(
      collect(
        createEventStream(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
          fetchMock,
          '/s',
          {},
          {
            retryDelay: 0,
            shouldRetry: () => {
              throw refused;
            },
          },
        ),
      ),
    ).rejects.toBe(refused);
  });

  it('reports network errors and dropped bodies, counting consecutive failures until an event arrives', async () => {
    const createEventStream = load();
    const networkError = new TypeError('network error');
    const readError = new TypeError('connection reset');
    const encoder = new TextEncoder();
    let pulls = 0;
    const dropping = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) {
          controller.enqueue(encoder.encode('data: {"turn":2}\n\n'));
        } else {
          controller.error(readError);
        }
      },
    });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(dropping, {
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const attempts: [unknown, number][] = [];
    const events = await collect(
      createEventStream(
        createChunkedSseResponse(['data: {"turn":1}\n\n']),
        fetchMock,
        '/s',
        {},
        {
          retryDelay: 0,
          onRetry: (error, attempt) => attempts.push([error, attempt]),
        },
      ),
    );
    expect(events).toEqual([{ turn: 1 }, { turn: 2 }]);
    expect(attempts).toHaveLength(3);
    expect(attempts[0]).toEqual([networkError, 1]);
    expect((attempts[1][0] as Response).status).toBe(503);
    expect(attempts[1][1]).toBe(2);
    // The event received on the third connection restarts the count.
    expect(attempts[2]).toEqual([readError, 1]);
  });

  it('connect fetches once without retryInitial', async () => {
    const { connect } = load();
    const unavailable = new Response(null, { status: 503 });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(unavailable);
    expect(await connect(fetchMock, '/s', {}, { retryDelay: 0 })).toBe(
      unavailable,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('connect retries the first request with retryInitial until it is ok', async () => {
    const { connect } = load();
    const ok = createChunkedSseResponse([]);
    const failure = new TypeError('offline');
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(ok);
    const onRetry = vi.fn();
    expect(
      await connect(
        fetchMock,
        '/s',
        {},
        {
          retryDelay: 0,
          retryInitial: true,
          shouldRetry: (response) => response.status === 404,
          onRetry,
        },
      ),
    ).toBe(ok);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onRetry).toHaveBeenNthCalledWith(1, failure, 1);
    expect(onRetry.mock.calls[1][1]).toBe(2);
  });

  it('connect returns the response shouldRetry declines, and stops when aborted', async () => {
    const { connect } = load();
    const forbidden = new Response('no', { status: 403 });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(forbidden);
    expect(
      await connect(fetchMock, '/s', {}, { retryDelay: 0, retryInitial: true }),
    ).toBe(forbidden);
    expect(await forbidden.text()).toBe('no');

    const controller = new AbortController();
    const reason = new Error('stop');
    const failing = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => new Response(null, { status: 503 }));
    await expect(
      connect(
        failing,
        '/s',
        { signal: controller.signal },
        {
          retryDelay: 60_000,
          retryInitial: true,
          onRetry: () => controller.abort(reason),
        },
      ),
    ).rejects.toBe(reason);
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('skips the retry callbacks when the signal aborts while a reconnect is in flight', async () => {
    const createEventStream = load();
    const controller = new AbortController();
    const cancel = vi.fn();
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => {
        controller.abort();
        return new Response(new ReadableStream<Uint8Array>({ cancel }), {
          status: 503,
        });
      });
    const shouldRetry = vi.fn(() => {
      throw new Error('must not be called');
    });
    const onRetry = vi.fn();
    const events = await collect(
      createEventStream(
        createChunkedSseResponse(['data: {"turn":1}\n\n']),
        fetchMock,
        '/s',
        { signal: controller.signal },
        { retryDelay: 0, shouldRetry, onRetry },
      ),
    );
    expect(events).toEqual([{ turn: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(shouldRetry).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('skips onRetry when shouldRetry aborts the signal', async () => {
    const { connect } = load();
    const controller = new AbortController();
    const unavailable = new Response(null, { status: 503 });
    const onRetry = vi.fn();
    expect(
      await connect(
        vi.fn<typeof globalThis.fetch>().mockResolvedValue(unavailable),
        '/s',
        { signal: controller.signal },
        {
          retryDelay: 0,
          retryInitial: true,
          shouldRetry: () => {
            controller.abort();
            return true;
          },
          onRetry,
        },
      ),
    ).toBe(unavailable);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('reaches the real globals when a mutator import shadows WeakMap or Promise', async () => {
    const { createEventStream } = loadGeneratedModule(
      `const WeakMap = () => { throw new Error('shadowed WeakMap'); };
const Promise = () => { throw new Error('shadowed Promise'); };
${SSE_STREAM_HELPER}
export { createEventStream };`,
      {},
    ) as { createEventStream: Helper };
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(createChunkedSseResponse(['data: {"turn":1}\n\n']))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const options: RetryOptions = { retryDelay: 0, retryInitial: true };
    const res = await createEventStream.connect(fetchMock, '/s', {}, options);
    expect(
      await collect(createEventStream(res, fetchMock, '/s', {}, options)),
    ).toEqual([{ turn: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('connect cancels the response body when shouldRetry throws', async () => {
    const { connect } = load();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const thrown = new Error('give up');
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(body, { status: 503 }));
    await expect(
      connect(
        fetchMock,
        '/s',
        {},
        {
          retryDelay: 0,
          retryInitial: true,
          shouldRetry: () => {
            throw thrown;
          },
        },
      ),
    ).rejects.toBe(thrown);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps counting from the initial retries until the stream yields an event', async () => {
    const createEventStream = load();
    const readError = new TypeError('connection reset');
    const failingBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(readError);
      },
    });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(failingBody, {
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
      .mockResolvedValueOnce(createChunkedSseResponse(['data: {"turn":1}\n\n']))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const attempts: number[] = [];
    const options: RetryOptions = {
      retryDelay: 0,
      retryInitial: true,
      onRetry: (_error, attempt) => attempts.push(attempt),
    };
    const res = await createEventStream.connect(fetchMock, '/s', {}, options);
    const events = await collect(
      createEventStream(res, fetchMock, '/s', {}, options),
    );
    expect(events).toEqual([{ turn: 1 }]);
    // 503 on connect, read failure before any event, then 503 after an event.
    expect(attempts).toEqual([1, 2, 1]);
  });

  describe.each(['inline', 'shared'] as const)('%s client', (style) => {
    it('retries the first connection when retryInitial is set', async () => {
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & RetryOptions,
        ) => Promise<{ status: number; stream: AsyncIterable<unknown> }>;
      };
      const onRetry = vi.fn();
      const { status, stream } = await mod.getGameState('g1', {
        retryDelay: 0,
        retryInitial: true,
        onRetry,
      });
      expect(status).toBe(200);
      expect(await collect(stream)).toEqual([{ turn: 1 }]);
      expect(onRetry).toHaveBeenCalledTimes(1);
      const init = fetchMock.mock.calls[0][1];
      for (const key of ['retryInitial', 'shouldRetry', 'onRetry']) {
        expect(init).not.toHaveProperty(key);
      }
    });
  });
});

describe('SSE connection callbacks: onOpen and onDisconnect (#4772)', () => {
  type ConnectionOptions = {
    retryDelay?: number;
    reconnect?: boolean;
    onRetry?: (error: unknown, attempt: number) => void;
    onOpen?: (response: Response) => void;
    onDisconnect?: (error?: unknown) => void;
  };
  type Helper = (
    response: Response,
    fetchFn: typeof globalThis.fetch,
    url: string,
    init: RequestInit,
    sseOptions?: ConnectionOptions,
  ) => AsyncIterable<unknown>;
  const load = () =>
    (
      loadGeneratedModule(
        `${SSE_STREAM_HELPER}\nexport { createEventStream };`,
        {},
      ) as { createEventStream: Helper }
    ).createEventStream;
  const collect = async (stream: AsyncIterable<unknown>) => {
    const events: unknown[] = [];
    for await (const event of stream) events.push(event);
    return events;
  };

  it('reports each opened stream and a clean server close before reconnecting', async () => {
    const createEventStream = load();
    const first = createChunkedSseResponse(['data: {"turn":1}\n\n']);
    const second = createChunkedSseResponse(['data: {"turn":2}\n\n']);
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const calls: unknown[][] = [];
    const events = await collect(
      createEventStream(
        first,
        fetchMock,
        '/s',
        {},
        {
          retryDelay: 0,
          onOpen: (response) => calls.push(['open', response]),
          onDisconnect: (...args) => calls.push(['disconnect', ...args]),
          onRetry: (error, attempt) => calls.push(['retry', error, attempt]),
        },
      ),
    );
    expect(events).toEqual([{ turn: 1 }, { turn: 2 }]);
    // A clean close is not a failure: onDisconnect gets no error and onRetry
    // is not called.
    expect(calls).toEqual([
      ['open', first],
      ['disconnect', undefined],
      ['open', second],
      ['disconnect', undefined],
    ]);
  });

  it('passes the read error to onDisconnect before onRetry', async () => {
    const createEventStream = load();
    const readError = new TypeError('connection reset');
    const encoder = new TextEncoder();
    let pulls = 0;
    const dropping = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) {
          controller.enqueue(encoder.encode('data: {"turn":1}\n\n'));
        } else {
          controller.error(readError);
        }
      },
    });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const calls: unknown[][] = [];
    await collect(
      createEventStream(
        new Response(dropping, {
          headers: { 'content-type': 'text/event-stream' },
        }),
        fetchMock,
        '/s',
        {},
        {
          retryDelay: 0,
          onDisconnect: (...args) => calls.push(['disconnect', ...args]),
          onRetry: (error, attempt) => calls.push(['retry', error, attempt]),
        },
      ),
    );
    expect(calls).toEqual([
      ['disconnect', readError],
      ['retry', readError, 1],
    ]);
  });

  it('does not open or disconnect for failed reconnects, or disconnect when it cannot reconnect', async () => {
    const createEventStream = load();
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const onOpen = vi.fn();
    const onDisconnect = vi.fn();
    await collect(
      createEventStream(
        createChunkedSseResponse(['data: {"turn":1}\n\n']),
        fetchMock,
        '/s',
        {},
        { retryDelay: 0, onOpen, onDisconnect },
      ),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledTimes(1);

    onOpen.mockClear();
    onDisconnect.mockClear();
    await collect(
      createEventStream(
        createChunkedSseResponse(['data: {"turn":1}\n\n']),
        fetchMock,
        '/s',
        {},
        { retryDelay: 0, reconnect: false, onOpen, onDisconnect },
      ),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it('ends the stream with an error thrown by onOpen or onDisconnect', async () => {
    const createEventStream = load();
    const cancel = vi.fn();
    const refused = new Error('refused');
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    await expect(
      collect(
        createEventStream(
          new Response(new ReadableStream<Uint8Array>({ cancel }), {
            headers: { 'content-type': 'text/event-stream' },
          }),
          fetchMock,
          '/s',
          {},
          {
            retryDelay: 0,
            onOpen: () => {
              throw refused;
            },
          },
        ),
      ),
    ).rejects.toBe(refused);
    expect(cancel).toHaveBeenCalledTimes(1);

    await expect(
      collect(
        createEventStream(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
          fetchMock,
          '/s',
          {},
          {
            retryDelay: 0,
            onDisconnect: () => {
              throw refused;
            },
          },
        ),
      ),
    ).rejects.toBe(refused);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ends the stream without waiting for a cancel that stays pending', async () => {
    const createEventStream = load();
    // A cloned body only finishes cancelling once its unread sibling is
    // cancelled too, as when a mutator keeps the original of a cloned response.
    const original = createChunkedSseResponse(['data: {"turn":1}\n\n']);
    const clone = original.clone();
    const refused = new Error('refused');
    await expect(
      collect(
        createEventStream(
          clone,
          vi.fn<typeof globalThis.fetch>(),
          '/s',
          {},
          {
            retryDelay: 0,
            onOpen: () => {
              throw refused;
            },
          },
        ),
      ),
    ).rejects.toBe(refused);
    await original.body?.cancel();
  });

  describe.each(['inline', 'shared'] as const)('%s client', (style) => {
    it('passes onOpen and onDisconnect to the stream, not to fetch', async () => {
      const fetchMock = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          createChunkedSseResponse(['data: {"turn":1}\n\n']),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = loadRuntimeClient(style, makeVerbOptions(), fetchMock) as {
        getGameState: (
          id: string,
          options?: RequestInit & ConnectionOptions,
        ) => Promise<{ status: number; stream: AsyncIterable<unknown> }>;
      };
      const onOpen = vi.fn();
      const onDisconnect = vi.fn();
      const { stream } = await mod.getGameState('g1', {
        retryDelay: 0,
        onOpen,
        onDisconnect,
      });
      expect(await collect(stream)).toEqual([{ turn: 1 }]);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onDisconnect).toHaveBeenCalledWith(undefined);
      const init = fetchMock.mock.calls[0][1];
      for (const key of ['onOpen', 'onDisconnect']) {
        expect(init).not.toHaveProperty(key);
      }
    });
  });
});

describe.each(['inline', 'shared'] as const)(
  'ndjson error responses (%s)',
  (style) => {
    type Client = {
      getGameState: (id: string) => Promise<{
        status: number;
        data?: unknown;
        stream: AsyncIterable<unknown>;
      }>;
    };
    const ndjson = (overrides: Partial<ResReqTypesValue> = {}) =>
      sseSuccessType({ contentType: 'application/ndjson', ...overrides });
    const makeNdJsonVerbOptions = (
      success: ResReqTypesValue[],
      errors: ResReqTypesValue[],
    ) =>
      makeVerbOptions({
        response: {
          definition: { success: 'GameState', errors: 'ErrorResponse' },
          contentTypes: [...success, ...errors].map((r) => r.contentType),
          imports: [{ name: 'GameState' }, { name: 'ErrorResponse' }],
          types: { success, errors },
        },
      });
    const respond = (body: string, status: number, contentType: string) =>
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        new Response(body, {
          status,
          headers: { 'content-type': contentType },
        }),
      );
    const request = (
      verbOptions: GeneratorVerbOptions,
      ...response: Parameters<typeof respond>
    ) =>
      (
        loadRuntimeClient(style, verbOptions, respond(...response)) as Client
      ).getGameState('g1');

    const withJsonError = makeNdJsonVerbOptions([ndjson()], [jsonErrorType()]);

    it('decodes a declared JSON error into data', async () => {
      const result = await request(
        withJsonError,
        '{"message":"no"}',
        400,
        'application/json',
      );

      expect(result).toMatchObject({ status: 400, data: { message: 'no' } });
      expect(result).not.toHaveProperty('stream');
    });

    it('returns the text of a declared error that is not valid JSON', async () => {
      await expect(
        request(withJsonError, '<html>', 400, 'application/json'),
      ).resolves.toMatchObject({ status: 400, data: '<html>' });
    });

    it('keeps the stream of a success and of an undeclared error', async () => {
      const success = await request(
        withJsonError,
        '{"turn":1}\n',
        200,
        'application/ndjson',
      );
      const undeclared = await request(
        withJsonError,
        '{"message":"down"}',
        503,
        'application/json',
      );

      expect(success).not.toHaveProperty('data');
      const entries: unknown[] = [];
      for await (const entry of success.stream) entries.push(entry);
      expect(entries).toEqual([{ turn: 1 }]);
      expect(undeclared).not.toHaveProperty('data');
      await expect(
        undeclared.stream[Symbol.asyncIterator]().next(),
      ).rejects.toMatchObject({ status: 503, info: { message: 'down' } });
    });

    it.each([
      ['text/plain', ''],
      ['application/json', {}],
    ])('returns an empty %s error as %o', async (contentType, data) => {
      const verbOptions = makeNdJsonVerbOptions(
        [ndjson()],
        [jsonErrorType({ contentType, value: 'string', imports: [] })],
      );

      const result = await request(verbOptions, '', 400, contentType);
      expect(result.data).toEqual(data);
    });

    it('rejects when the reviver throws, but keeps invalid JSON as text', async () => {
      const verbOptions: GeneratorVerbOptions = {
        ...withJsonError,
        fetchReviver: {
          name: 'reviver',
          path: './reviver',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        },
      };
      const call = (body: string) =>
        (
          loadRuntimeClient(
            style,
            verbOptions,
            respond(body, 400, 'application/json'),
            undefined,
            {
              reviver: () => {
                throw new SyntaxError('from the reviver');
              },
            },
          ) as Client
        ).getGameState('g1');

      await expect(call('{"message":"no"}')).rejects.toThrow(
        'from the reviver',
      );
      await expect(call('<html>')).resolves.toMatchObject({ data: '<html>' });
    });

    it('returns a declared binary error as a Blob', async () => {
      const binary = (key: string) =>
        jsonErrorType({
          key,
          value: 'Blob',
          contentType: 'application/octet-stream',
          imports: [],
        });
      const verbOptions = makeNdJsonVerbOptions(
        [ndjson()],
        [binary('400'), binary('500'), jsonErrorType({ key: '500' })],
      );

      for (const status of [400, 500]) {
        const { data } = await request(
          verbOptions,
          'bytes',
          status,
          'application/octet-stream',
        );
        expect(data).toBeInstanceOf(Blob);
        await expect((data as Blob).text()).resolves.toBe('bytes');
      }
      await expect(
        request(verbOptions, '{"message":"no"}', 500, 'application/json'),
      ).resolves.toMatchObject({ data: { message: 'no' } });
    });

    it('types and returns the text of an ndjson error of a mixed default', async () => {
      const verbOptions = makeNdJsonVerbOptions(
        [],
        [ndjson({ key: 'default' }), jsonErrorType({ key: 'default' })],
      );
      const context = makeContext(style);
      const source =
        style === 'inline'
          ? assembleInlineModule(verbOptions, context)
          : generateSharedClient(verbOptions, makeOptions(context, verbOptions))
              .implementation;

      expect(source).toContain(
        style === 'inline'
          ? 'stream: TypedResponse<GameState> & AsyncIterable<GameState>'
          : 'default: NdJsonStream<GameState> | string | ErrorResponse',
      );
      if (style === 'inline') expect(source).toContain('data: string');
      await expect(
        request(verbOptions, '{"a":1}\n{"a":2}\n', 500, 'application/ndjson'),
      ).resolves.toMatchObject({ status: 500, data: '{"a":1}\n{"a":2}\n' });
    });
  },
);
