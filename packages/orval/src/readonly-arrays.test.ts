import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import type {
  OpenApiDocument,
  OpenApiSchemaObject,
  OpenApiSchemasObject,
  OutputOptions,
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

const draftBody = {
  required: true,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/Draft' },
    },
  },
} as const;

const spec: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'Readonly arrays', version: '1' },
  paths: {
    '/draft': {
      post: {
        operationId: 'saveDraft',
        requestBody: draftBody,
        responses: {
          200: {
            description: 'Saved',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Draft' },
              },
            },
          },
          204: { description: 'Saved without a body' },
        },
      },
    },
    '/named': {
      post: {
        operationId: 'saveNamedDraft',
        requestBody: { $ref: '#/components/requestBodies/DraftBody' },
        responses: { 204: { description: 'Saved' } },
      },
    },
    '/items': {
      post: {
        operationId: 'saveItems',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'array',
                items: { $ref: '#/components/schemas/Item' },
              },
            },
          },
        },
        responses: { 204: { description: 'Saved' } },
      },
    },
  },
  components: {
    requestBodies: {
      DraftBody: draftBody,
    },
    schemas: {
      Item: {
        type: 'object',
        required: ['name', 'tags'],
        properties: {
          name: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
        },
      },
      Draft: {
        type: 'object',
        required: ['id', 'items', 'pair', 'optionalItems'],
        properties: {
          id: { type: 'string', readOnly: true },
          items: {
            type: 'array',
            items: { $ref: '#/components/schemas/Item' },
          },
          pair: {
            type: 'array',
            prefixItems: [{ type: 'string' }, { type: 'number' }],
            items: false,
          },
          optionalItems: { type: ['array', 'null'], items: { type: 'string' } },
          details: {
            anyOf: [
              {
                type: 'object',
                required: ['note'],
                properties: { note: { type: 'string' } },
              },
              { type: 'null' },
            ],
          },
          dictionary: {
            type: 'object',
            additionalProperties: { type: 'number' },
          },
          labels: {
            type: 'object',
            propertyNames: { enum: ['primary', 'secondary'] },
            additionalProperties: { type: 'string' },
          },
          parent: { $ref: '#/components/schemas/Draft' },
        },
      },
    },
  },
};

const immutableConsumer = (preserve: boolean, checkReadonly = true) => `
import { saveDraft, saveItems } from './client';
const draft = {
  ${preserve ? "id: 'id'," : ''}
  items: [{ name: 'one', tags: ['a', 'b'] }],
  pair: ['x', 1],
  optionalItems: ['optional'],
} as const;
const items = [{ name: 'one', tags: ['a'] }] as const;
void saveDraft(draft);
void saveItems(items);
type Body = Parameters<typeof saveDraft>[0];
declare const body: Body;
${
  checkReadonly
    ? `// @ts-expect-error Generated array types must not expose mutable methods.
body.items.push({ name: 'two', tags: [] });`
    : ''
}
// @ts-expect-error Nested array element types must remain checked.
void saveItems([{ name: 'one', tags: [1] }]);
${
  preserve
    ? `// @ts-expect-error Preserve mode still requires the readOnly id.
void saveDraft({ items: [], pair: ['x', 1], optionalItems: null });`
    : `// @ts-expect-error Strip mode omits the response-only id.
void body.id;`
}
`;

const mutableConsumer = (preserve = false) => `
import { saveDraft, saveItems } from './client';
const draft = {
  ${preserve ? "id: 'id'," : ''}
  items: [{ name: 'one', tags: ['a'] }],
  pair: ['x', 1] as [string, number],
  optionalItems: null,
};
void saveDraft(draft);
void saveItems(draft.items);
`;

const editDraftDetails = (readonly: boolean) => `
declare const draftDetails: NonNullable<Parameters<typeof saveDraft>[0]['details']>;
${readonly ? '// @ts-expect-error The generated anyOf object alias is readonly.' : ''}
draftDetails.note = 'other';
`;

function roundTripModel(
  name: string,
  schemas: OpenApiSchemasObject,
): OpenApiDocument {
  const content = {
    'application/json': { schema: { $ref: `#/components/schemas/${name}` } },
  };
  return {
    openapi: '3.1.0',
    info: { title: 'Readonly models', version: '1' },
    components: { schemas },
    paths: {
      '/model': {
        post: {
          operationId: 'saveModel',
          requestBody: { required: true, content },
          responses: { 200: { description: 'Saved', content } },
        },
      },
    },
  };
}

describe('readonly schema types in generated clients', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(
      path.resolve(
        import.meta.dirname,
        '../../../tests/.orval-readonly-arrays-',
      ),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(workspace, { recursive: true, force: true });
  });

  async function generate(
    override: NonNullable<OutputOptions['override']> = {},
    input = spec,
    schemas?: OutputOptions['schemas'],
  ) {
    const options = await normalizeOptions(
      {
        input: { target: input },
        output: {
          target: './client.ts',
          ...(schemas && { schemas }),
          client: 'fetch',
          headers: true,
          override: { header: false, ...override },
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    return readFile(path.join(workspace, 'client.ts'), 'utf8');
  }

  async function diagnostics(consumer: string) {
    return typeCheck(
      { 'consumer.ts': consumer },
      {
        cwd: workspace,
        compilerOptions: {
          strict: true,
          exactOptionalPropertyTypes: true,
          noUncheckedIndexedAccess: true,
          skipLibCheck: true,
          types: [],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          target: 'ES2022',
        },
      },
    );
  }

  it.each([true, false])(
    'preserves structured const types with useReadonlyArrays=%s',
    async (useReadonlyArrays) => {
      await generate(
        { useReadonly: true, useReadonlyArrays },
        roundTripModel('Message', {
          Message: {
            type: 'object',
            required: ['colors', 'metadata'],
            properties: {
              root: { $ref: '#/components/schemas/RootLiteral' },
              pair: { $ref: '#/components/schemas/Pair' },
              items: {
                type: 'array',
                items: { type: 'object', const: { label: 'only' } },
              },
              defaults: { $ref: '#/components/schemas/Defaults' },
              colors: { type: 'array', const: ['red', 'blue'] },
              metadata: {
                type: 'object',
                const: { 'display-name': 'fixed', nested: [{ code: 'a' }] },
              },
            },
          },
          RootLiteral: { type: 'object', const: { labels: ['fixed'] } },
          Pair: { type: 'array', const: ['left', 'right'] },
          Defaults: {
            type: 'object',
            required: ['values'],
            properties: { values: { type: 'array', const: ['first'] } },
          },
        }),
      );
      expect(
        await diagnostics(`
import { saveModel, type Message, type RootLiteral, type Defaults } from './client';
declare const message: Message;
declare const root: RootLiteral, defaults: Defaults;
const fixed: 'fixed' = root.labels[0];
const first: 'first' = defaults.values[0];
${useReadonlyArrays ? '// @ts-expect-error Root literal tuples are readonly.' : ''}
root.labels.pop();
${useReadonlyArrays ? '// @ts-expect-error Literal tuples on all-const models are readonly.' : ''}
defaults.values.pop();
const red: 'red' = message.colors[0];
const right: 'right' = message.pair![1];
const label: 'only' = message.items![0]!.label;
// @ts-expect-error Object literals used as array items remain readonly.
message.items![0]!.label = 'only';
${useReadonlyArrays ? '// @ts-expect-error A standalone array const is a readonly tuple.' : ''}
message.pair!.pop();
const code: 'a' = message.metadata.nested[0].code;
void saveModel({ colors: ['red', 'blue']${useReadonlyArrays ? ' as const' : ''}, metadata: message.metadata });
${useReadonlyArrays ? '// @ts-expect-error The literal tuple is readonly.' : ''}
message.colors.pop();
${useReadonlyArrays ? '// @ts-expect-error The nested literal tuple is readonly.' : ''}
message.metadata.nested.pop();
// @ts-expect-error The quoted literal property is readonly even with mutable tuples.
message.metadata['display-name'] = 'fixed';
// @ts-expect-error Object properties inside a literal tuple are readonly.
message.metadata.nested[0].code = 'a';
`),
      ).toEqual([]);
    },
  );

  it.each([
    { useReadonly: false, useNullForOptional: false },
    { useReadonly: true, useNullForOptional: false },
    { useReadonly: true, useNullForOptional: true },
  ])(
    'keeps optional constant properties optional (readonly=$useReadonly, nullable=$useNullForOptional)',
    async ({ useReadonly, useNullForOptional }) => {
      await generate(
        { useReadonly, useNullForOptional },
        roundTripModel('Settings', {
          Settings: {
            type: 'object',
            properties: { mode: { type: 'string', const: 'fixed' } },
          },
          Job: {
            type: 'object',
            required: ['kind'],
            properties: {
              kind: { type: 'string', const: 'job' },
              priority: { type: 'number', const: 1 },
              labels: { type: 'array', const: ['fixed'] },
            },
          },
        }),
      );
      const { SettingsValue, JobValue } = (await import(
        /* @vite-ignore */ path.join(workspace, 'client.ts')
      )) as { SettingsValue: unknown; JobValue: unknown };
      expect(SettingsValue).toEqual({ mode: 'fixed' });
      expect(JobValue).toEqual({ kind: 'job', priority: 1, labels: ['fixed'] });
      expect(
        await diagnostics(`
import { saveModel, JobValue, type Job } from './client';
void saveModel({});
void saveModel({ mode: 'fixed' });
// @ts-expect-error The supplied mode must match the literal.
void saveModel({ mode: 'other' });
${useNullForOptional ? '' : '// @ts-expect-error Null was not enabled for optional properties.'}
void saveModel({ mode: null });
const fromValue: Job = JobValue;
const job: Job = { kind: 'job' };
const tuple: readonly ['fixed'] = ['fixed'];
const withLabels: Job = { kind: 'job', labels: tuple };
// @ts-expect-error The required kind cannot be omitted.
const missingKind: Job = { priority: 1 };
// @ts-expect-error Optional nullability does not apply to a required constant.
const nullKind: Job = { kind: null };
async function read() {
  const { data } = await saveModel({ mode: 'fixed' });
  // @ts-expect-error The response mode may be omitted.
  const mode: 'fixed' = data.mode;
  // @ts-expect-error Constant models preserve the initializer's readonly modifier.
  data.mode = 'fixed';
}
`),
      ).toEqual([]);
    },
  );

  it.each(['inline', 'shared'] as const)(
    'supports a component named Readonly with the %s Fetch runtime',
    async (runtimeImplementationStyle) => {
      await generate(
        {
          useReadonly: true,
          fetch: { runtimeImplementationStyle, serializeResponseHeaders: true },
        },
        roundTripModel('Readonly', {
          Readonly: {
            type: 'object',
            required: ['labels'],
            properties: {
              labels: {
                type: 'object',
                propertyNames: { enum: ['primary', 'other'] },
                additionalProperties: { type: 'string' },
              },
            },
          },
        }),
      );
      expect(
        await diagnostics(`
import { saveModel, type Readonly } from './client';
declare const model: Readonly;
async function read() {
  const result = await saveModel(model);
  const label: string | undefined = result.data.labels.primary;
  // @ts-expect-error The dictionary's named entries are readonly.
  result.data.labels.primary = label ?? '';
  // @ts-expect-error Response fields stay readonly.
  result.data = model;
  const header: string | undefined = result.headers['x-test'];
  // @ts-expect-error Serialized headers are readonly.
  result.headers['x-test'] = header ?? '';
}
`),
      ).toEqual([]);
    },
  );

  it.each([true, false])(
    'keeps unevaluated properties in Fetch requests with useReadonly=%s',
    async (useReadonly) => {
      const dictionary = {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', readOnly: true } },
        unevaluatedProperties: { type: 'string' },
      } satisfies OpenApiSchemaObject;
      const category = {
        type: 'object',
        required: ['category'],
        properties: { category: { type: 'string' } },
      } satisfies OpenApiSchemaObject;
      await generate(
        { useReadonly },
        roundTripModel('Model', {
          Model: {
            type: 'object',
            required: ['direct', 'intersection', 'union', 'closed'],
            properties: {
              direct: dictionary,
              intersection: { allOf: [dictionary, category] },
              union: {
                ...dictionary,
                oneOf: [
                  category,
                  {
                    type: 'object',
                    required: ['kind'],
                    properties: { kind: { type: 'string' } },
                  },
                ],
              },
              closed: { ...dictionary, additionalProperties: false },
            },
          },
        }),
      );
      expect(
        await diagnostics(`
import { saveModel } from './client';
type Body = Parameters<typeof saveModel>[0];
const model: Body = {
  direct: { label: 'value' },
  intersection: { category: 'value', label: 'value' },
  union: { category: 'value', label: 'value' },
  closed: {},
};
void saveModel(model);
${useReadonly ? '// @ts-expect-error The generated map index signature is readonly.' : ''}
model.direct.label = 'other';
${
  useReadonly
    ? `// @ts-expect-error The direct map's values are strings.
const invalidDirect: Body['direct'] = { label: 123 };
// @ts-expect-error An allOf member can still constrain map values.
const invalidIntersection: Body['intersection'] = { category: 'value', label: 123 };
// @ts-expect-error The union parent's map still constrains each branch.
const invalidUnion: Body['union'] = { category: 'value', label: 123 };
// @ts-expect-error Explicit additionalProperties: false takes precedence.
const invalidClosed: Body['closed'] = { label: 'value' };`
    : ''
}
async function read() {
  const { data } = await saveModel(model);
  const id: string = data.direct.id;
}
`),
      ).toEqual([]);
    },
  );

  it.each([true, false])(
    'keeps server-assigned discriminator tags out of requests when declared on parent=%s',
    async (declaredOnParent) => {
      const kind = { type: 'string', readOnly: true } as const;
      const variantKind = declaredOnParent
        ? ({ type: 'string' } as const)
        : kind;
      const input = roundTripModel('Pet', {
        Pet: {
          ...(declaredOnParent && {
            type: 'object',
            required: ['kind'],
            properties: { kind },
          }),
          oneOf: [
            { $ref: '#/components/schemas/Cat' },
            { $ref: '#/components/schemas/Dog' },
          ],
          discriminator: {
            propertyName: 'kind',
            mapping: {
              cat: '#/components/schemas/Cat',
              dog: '#/components/schemas/Dog',
            },
          },
        },
        Cat: {
          type: 'object',
          required: ['kind', 'day'],
          properties: {
            kind: variantKind,
            day: { type: 'string', format: 'date' },
          },
        },
        Dog: {
          type: 'object',
          required: ['kind', 'birthday'],
          properties: {
            kind: variantKind,
            birthday: { type: 'string', format: 'date' },
          },
        },
      });
      await generate(
        { useReadonly: true, useDates: true, useDatesTransform: true },
        input,
      );
      expect(
        await diagnostics(`
import { saveModel } from './client';
void saveModel({ day: new Date() });
void saveModel({ birthday: new Date() });
// @ts-expect-error Clients cannot supply the server-assigned tag.
void saveModel({ kind: 'cat', day: new Date() });
async function read() {
  const { data } = await saveModel({ day: new Date() });
  const day: Date = data.kind === 'cat' ? data.day : data.birthday;
}
`),
      ).toEqual([]);
      const { saveModel } = (await import(
        /* @vite-ignore */ path.join(workspace, 'client.ts')
      )) as {
        saveModel: (body: {
          day: Date;
        }) => Promise<{ data: { kind: string; day: Date } }>;
      };
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(Response.json({ kind: 'cat', day: '2026-04-03' }));
      vi.stubGlobal('fetch', fetch);
      const result = await saveModel({ day: new Date('2026-04-03T12:00:00Z') });
      expect(fetch.mock.calls[0]?.[1]?.body).toBe('{"day":"2026-04-03"}');
      expect(result.data).toEqual({ kind: 'cat', day: new Date('2026-04-03') });
    },
  );

  it.each([false, true])(
    'reuses native enums in projected requests with separate models=%s',
    async (separateModels) => {
      const mode = { type: 'string' as const, enum: ['fast', 'slow'] };
      const input = roundTripModel('Job', {
        Job: {
          type: 'object',
          required: ['id', 'mode', 'backupMode', 'settings', 'levels'],
          properties: {
            id: { type: 'string', readOnly: true },
            mode,
            backupMode: mode,
            settings: {
              type: 'object',
              required: ['strategy'],
              properties: {
                strategy: { type: 'string', enum: ['one', 'two'] },
              },
            },
            levels: {
              type: 'array',
              items: { type: 'string', enum: ['high', 'low'] },
            },
          },
        },
      });
      await generate(
        { useReadonly: true, enumGenerationType: 'enum' },
        input,
        separateModels ? './models' : undefined,
      );
      expect(
        await diagnostics(`
import { saveModel } from './client';
import { JobMode, type Job } from '${separateModels ? './models' : './client'}';
declare const job: Job;
const body = { mode: JobMode.fast, backupMode: job.backupMode, settings: job.settings, levels: job.levels };
void saveModel(body);
// @ts-expect-error The request still excludes the server-assigned id.
void saveModel({ ...body, id: 'server' });
async function read() {
  const { data } = await saveModel(body);
  const mode: JobMode = data.mode;
}
`),
      ).toEqual([]);
    },
  );

  it.each([true, false])(
    'serializes a mixed tagged union when the date-only branch is tagged=%s',
    async (dateOnlyIsTagged) => {
      const input = roundTripModel('Event', {
        Event: {
          oneOf: [
            { $ref: '#/components/schemas/Automatic' },
            { $ref: '#/components/schemas/Manual' },
          ],
          discriminator: {
            propertyName: 'kind',
            mapping: {
              automatic: '#/components/schemas/Automatic',
              manual: '#/components/schemas/Manual',
            },
          },
        },
        Automatic: {
          type: 'object',
          required: ['kind', 'value'],
          properties: {
            kind: { type: 'string', readOnly: true },
            value: {
              type: 'string',
              format: dateOnlyIsTagged ? 'date-time' : 'date',
            },
          },
        },
        Manual: {
          type: 'object',
          required: ['kind', 'value'],
          properties: {
            kind: { type: 'string' },
            value: {
              type: 'string',
              format: dateOnlyIsTagged ? 'date' : 'date-time',
            },
          },
        },
      });
      await generate(
        { useReadonly: true, useDates: true, useDatesTransform: true },
        input,
      );
      expect(
        await diagnostics(`
import { saveModel } from './client';
void saveModel({ value: new Date() });
void saveModel({ kind: 'manual', value: new Date() });
// @ts-expect-error The server assigns the automatic branch's tag.
void saveModel({ kind: 'automatic', value: new Date() });
`),
      ).toEqual([]);
      const { saveModel } = (await import(
        /* @vite-ignore */ path.join(workspace, 'client.ts')
      )) as {
        saveModel: (body: { kind?: 'manual'; value: Date }) => Promise<unknown>;
      };
      const day = '2026-04-03';
      const timestamp = day + 'T12:00:00.000Z';
      const responseBody = {
        kind: 'automatic',
        value: dateOnlyIsTagged ? timestamp : day,
      };
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockImplementation(() => Promise.resolve(Response.json(responseBody)));
      vi.stubGlobal('fetch', fetch);
      const value = new Date(timestamp);
      await saveModel({ kind: 'manual', value });
      await saveModel({ value });
      expect(fetch.mock.calls.map(([, init]) => init?.body)).toEqual([
        JSON.stringify({
          kind: 'manual',
          value: dateOnlyIsTagged ? day : timestamp,
        }),
        JSON.stringify({ value: dateOnlyIsTagged ? timestamp : day }),
      ]);
    },
  );

  it('regenerates the same target when toggling readonly and restores the default output', async () => {
    const override = { preserveReadonlyRequestBodies: 'preserve' } as const;
    const baseline = await generate(override);
    expect(await diagnostics(mutableConsumer(true))).toEqual([]);
    const mutableDetails =
      immutableConsumer(true, false) + editDraftDetails(false);
    const readonlyDetails = immutableConsumer(true) + editDraftDetails(true);
    const errors = await diagnostics(mutableDetails);
    expect(errors).toHaveLength(2);
    expect(errors.every((error) => error.includes('readonly'))).toBe(true);
    expect(await generate({ ...override, useReadonlyArrays: false })).toBe(
      baseline,
    );
    const readonly = await generate({ ...override, useReadonly: true });
    expect(readonly).not.toBe(baseline);
    expect(await diagnostics(readonlyDetails)).toEqual([]);
    expect(await generate({ ...override, useReadonly: false })).toBe(baseline);
    expect(await diagnostics(mutableDetails)).toEqual(errors);
    expect(await generate({ ...override, useReadonly: true })).toBe(readonly);
  });

  it.each(['strip', 'preserve'] as const)(
    'accepts immutable arrays and tuples with request readOnly mode %s',
    async (mode) => {
      await generate({
        useReadonlyArrays: true,
        preserveReadonlyRequestBodies: mode,
      });
      expect(await diagnostics(immutableConsumer(mode === 'preserve'))).toEqual(
        [],
      );
      expect(await diagnostics(mutableConsumer(mode === 'preserve'))).toEqual(
        [],
      );
    },
  );

  it.each(['strip', 'preserve'] as const)(
    'makes the named request body and recursive response schema readonly in %s mode',
    async (mode) => {
      await generate({
        useReadonly: true,
        preserveReadonlyRequestBodies: mode,
      });
      expect(
        await diagnostics(`
import { type Item, saveNamedDraft } from './client';
${immutableConsumer(mode === 'preserve')}
declare const item: Item;
declare const details: NonNullable<Body['details']>;
declare const dictionary: NonNullable<Body['dictionary']>;
declare const labels: NonNullable<Body['labels']>;
declare const parent: NonNullable<Parameters<typeof saveNamedDraft>[0]['parent']>;
void saveNamedDraft(draft);
void saveDraft({ ...draft, parent: draft });
// @ts-expect-error Named model properties are readonly.
item.name = 'other';
// @ts-expect-error The request retains readonly properties in both modes.
body.optionalItems = null;
// @ts-expect-error Nested object properties are readonly.
details.note = 'other';
// @ts-expect-error Tuple elements are readonly.
body.pair[0] = 'other';
// @ts-expect-error The string index signature is readonly.
dictionary.other = 1;
const primary: string | undefined = labels.primary;
// @ts-expect-error Narrowed dictionary keys are readonly.
labels.primary = 'other';
// @ts-expect-error Narrowed dictionaries reject keys outside propertyNames.
void labels.other;
// @ts-expect-error Nested request references retain readonly properties.
parent.items = [];
${
  mode === 'preserve'
    ? 'const parentId: string = parent.id;\nvoid parentId;'
    : '// @ts-expect-error The nested request reference also omits the response-only id.\nvoid parent.id;'
}
async function checkResponse() {
  const result = await saveDraft(draft);
  if (result.status === 200) {
    const id: string = result.data.id;
    const parentId: string | undefined = result.data.parent?.id;
    // @ts-expect-error Ordinary response properties are readonly too.
    result.data.items = [];
    return [id, parentId];
  }
}
void primary;
void checkResponse;
`),
      ).toEqual([]);
      expect(await diagnostics(mutableConsumer(mode === 'preserve'))).toEqual(
        [],
      );
    },
  );

  it('makes named path, query and header parameters readonly', async () => {
    await generate(
      { useReadonly: true, useNamedParameters: true },
      {
        openapi: '3.1.0',
        info: { title: 'Parameters', version: '1' },
        paths: {
          '/items/{id}': {
            get: {
              operationId: 'findItem',
              parameters: [
                {
                  name: 'id',
                  in: 'path',
                  required: true,
                  schema: { type: 'string' },
                },
                { name: 'tag', in: 'query', schema: { type: 'string' } },
                { name: 'x-trace', in: 'header', schema: { type: 'string' } },
              ],
              responses: { 204: { description: 'Success' } },
            },
          },
        },
      },
    );
    expect(
      await diagnostics(`
import type { FindItemPathParameters, FindItemParams, FindItemHeaders } from './client';
declare const path: FindItemPathParameters, query: FindItemParams, headers: FindItemHeaders;
const values = [path.id, query.tag, headers['x-trace']];
// @ts-expect-error Path parameters are readonly.
path.id = 'other';
// @ts-expect-error Query parameters are readonly.
query.tag = 'other';
// @ts-expect-error Header parameters are readonly.
headers['x-trace'] = 'other';
`),
    ).toEqual([]);
  });

  it('keeps array and tuple contents mutable with an explicit array override', async () => {
    await generate({ useReadonly: true, useReadonlyArrays: false });
    expect(
      await diagnostics(`
import { saveDraft, saveItems } from './client';
declare const body: Parameters<typeof saveDraft>[0];
declare const items: Parameters<typeof saveItems>[0];
body.items.push({ name: 'one', tags: [] });
body.items[0]?.tags.push('a');
body.pair[0] = 'other';
items.pop();
// @ts-expect-error The containing property is still readonly.
body.items = [];
const first = body.items[0];
if (first) {
  // @ts-expect-error The array element's properties are still readonly.
  first.name = 'other';
}
`),
    ).toEqual([]);
  });

  it('transforms dates in readonly root and nested response arrays', async () => {
    const dateSpec: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Date arrays', version: '1' },
      paths: Object.fromEntries(
        Object.entries({
          rootDates: {
            type: 'array',
            items: { type: 'string', format: 'date-time' },
          },
          nestedDates: {
            type: 'object',
            required: ['dates'],
            properties: {
              dates: {
                type: 'array',
                items: { type: 'string', format: 'date-time' },
              },
            },
          },
        } satisfies Record<string, OpenApiSchemaObject>).map(
          ([operationId, schema]) => [
            `/${operationId}`,
            {
              get: {
                operationId,
                responses: {
                  200: {
                    description: 'Success',
                    content: { 'application/json': { schema } },
                  },
                },
              },
            },
          ],
        ),
      ),
    };
    await generate(
      { useReadonlyArrays: true, useDatesTransform: true },
      dateSpec,
    );
    expect(
      await diagnostics(`
import { rootDates, nestedDates } from './client';
async function read() {
  const root = await rootDates();
  const nested = await nestedDates();
  const dates: readonly Date[] = root.data;
  const inner: readonly Date[] = nested.data.dates;
  return [dates, inner];
}
void read;
`),
    ).toEqual([]);
    const client = (await import(
      /* @vite-ignore */ path.join(workspace, 'client.ts')
    )) as {
      rootDates: () => Promise<{ data: Date[] }>;
      nestedDates: () => Promise<{ data: { dates: Date[] } }>;
    };
    const value = '2026-01-01T00:00:00.000Z';
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify([value]), {
            headers: { 'content-type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ dates: [value] }), {
            headers: { 'content-type': 'application/json' },
          }),
        ),
    );
    expect((await client.rootDates()).data[0]).toEqual(new Date(value));
    expect((await client.nestedDates()).data.dates[0]).toEqual(new Date(value));
  });

  it('encodes and decodes date-only fields under quoted readonly properties', async () => {
    const schema = { $ref: '#/components/schemas/Schedule' };
    const day = { type: 'string', format: 'date' } as const;
    const dateSpec: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Date-only fields', version: '1' },
      paths: {
        '/schedule': {
          post: {
            operationId: 'saveSchedule',
            requestBody: {
              required: true,
              content: { 'application/json': { schema } },
            },
            responses: {
              200: {
                description: 'Saved',
                content: { 'application/json': { schema } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Schedule: {
            type: 'object',
            required: ['travel-details'],
            properties: {
              'travel-details': {
                type: ['object', 'null'],
                required: ['time-slots'],
                properties: {
                  'time-slots': {
                    type: 'object',
                    required: ['start-day', 'days', 'byName'],
                    properties: {
                      'start-day': day,
                      days: { type: 'array', items: day },
                      byName: { type: 'object', additionalProperties: day },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    await generate({ useReadonly: true, useDatesTransform: true }, dateSpec);
    expect(
      await diagnostics(`
import { saveSchedule } from './client';
const today = new Date();
const schedule = {
  'travel-details': {
    'time-slots': { 'start-day': today, days: [today], byName: { arrival: today } },
  },
} as const;
async function save() {
  const result = await saveSchedule(schedule);
  const slots = result.data['travel-details']?.['time-slots'];
  if (slots) {
    const arrival: Date | undefined = slots.byName.arrival;
    // @ts-expect-error The decoded map keeps its readonly index signature.
    slots.byName.arrival = new Date();
    return arrival;
  }
}
void save;
`),
    ).toEqual([]);

    const client = (await import(
      /* @vite-ignore */ path.join(workspace, 'client.ts')
    )) as {
      saveSchedule: (body: unknown) => Promise<{ data: unknown }>;
    };
    function scheduleWith<T>(day: T) {
      return Object.freeze({
        'travel-details': Object.freeze({
          'time-slots': Object.freeze({
            'start-day': day,
            days: Object.freeze([day]),
            byName: Object.freeze({ arrival: day }),
          }),
        }),
      });
    }
    const wireBody = scheduleWith('2026-03-05');
    const empty = { 'travel-details': null };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(wireBody))
      .mockResolvedValueOnce(Response.json(empty));
    vi.stubGlobal('fetch', fetch);
    const arrival = new Date('2026-03-05T21:37:00.000Z');
    expect((await client.saveSchedule(scheduleWith(arrival))).data).toEqual(
      scheduleWith(new Date('2026-03-05T00:00:00.000Z')),
    );
    expect((await client.saveSchedule(empty)).data).toEqual(empty);
    expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(wireBody));
    expect(fetch.mock.calls[1]?.[1]?.body).toBe(JSON.stringify(empty));
    expect(arrival.toISOString()).toBe('2026-03-05T21:37:00.000Z');
  });

  it.each([true, false])(
    'types constant date arrays and preserves the wire export with useReadonlyArrays=%s',
    async (useReadonlyArrays) => {
      const date = '2026-01-01';
      const dates = {
        type: 'array',
        items: { $ref: '#/components/schemas/Day' },
        const: [date],
      } as const;
      const dateSpec: OpenApiDocument = {
        openapi: '3.1.0',
        info: { title: 'Constant date arrays', version: '1' },
        paths: {
          '/dates': {
            get: {
              operationId: 'getDates',
              responses: {
                200: {
                  description: 'Dates',
                  content: { 'application/json': { schema: dates } },
                },
              },
            },
          },
          '/schedule': {
            get: {
              operationId: 'getSchedule',
              responses: {
                200: {
                  description: 'Schedule',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Schedule' },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            Day: { type: 'string', format: 'date' },
            Schedule: {
              type: 'object',
              required: ['dates', 'labels'],
              properties: {
                dates,
                labels: {
                  type: 'array',
                  items: { type: 'string' },
                  const: ['holiday'],
                },
              },
            },
          },
        },
      };
      await generate(
        { useReadonly: true, useReadonlyArrays, useDatesTransform: true },
        dateSpec,
      );
      const readonly = useReadonlyArrays ? 'readonly ' : '';
      expect(
        await diagnostics(`
import { getDates, getSchedule, ScheduleValue } from './client';
const wireDates: ${readonly}['${date}'] = ScheduleValue.dates;
async function read() {
  const { data: dates } = await getDates();
  const { data: schedule } = await getSchedule();
  const rootDate: Date | undefined = dates[0];
  const propertyDate: Date | undefined = schedule.dates[0];
  const labels: ${readonly}['holiday'] = schedule.labels;
  ${useReadonlyArrays ? '// @ts-expect-error Readonly arrays must not expose mutable methods.' : ''}
  dates.push(new Date());
  return [rootDate, propertyDate, labels, wireDates];
}
void read;
`),
      ).toEqual([]);

      const client = (await import(
        /* @vite-ignore */ path.join(workspace, 'client.ts')
      )) as {
        getDates: () => Promise<{ data: readonly Date[] }>;
        getSchedule: () => Promise<{
          data: { dates: readonly Date[]; labels: readonly ['holiday'] };
        }>;
        ScheduleValue: {
          dates: readonly string[];
          labels: readonly ['holiday'];
        };
      };
      const wireSchedule = { dates: [date], labels: ['holiday'] };
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(Response.json([date]))
          .mockResolvedValueOnce(Response.json(wireSchedule)),
      );
      expect(client.ScheduleValue).toEqual(wireSchedule);
      expect((await client.getDates()).data).toEqual([new Date(date)]);
      expect((await client.getSchedule()).data).toEqual({
        dates: [new Date(date)],
        labels: ['holiday'],
      });
    },
  );

  it('round-trips constant arrays of date dictionaries described by unevaluatedProperties', async () => {
    const date = '2026-01-01';
    const entries = {
      type: 'array',
      items: {
        type: 'object',
        unevaluatedProperties: { type: 'string', format: 'date' },
      },
      const: [{ arrival: date }],
    } as const;
    const input = roundTripModel('Calendar', {
      Calendar: {
        type: 'object',
        required: ['entries', 'labels'],
        properties: {
          entries,
          labels: {
            ...entries,
            items: {
              ...entries.items,
              additionalProperties: { type: 'string' },
            },
          },
        },
      },
    });
    await generate({ useReadonly: true, useDatesTransform: true }, input);
    expect(
      await diagnostics(`
import { saveModel } from './client';
async function save() {
  const { data } = await saveModel({
    entries: [{ arrival: new Date() }],
    labels: [{ arrival: '${date}' }],
  });
  const day: Date | undefined = data.entries[0]?.arrival;
  const label: '${date}' = data.labels[0].arrival;
  return [day, label];
}
void save;
`),
    ).toEqual([]);

    const client = (await import(
      /* @vite-ignore */ path.join(workspace, 'client.ts')
    )) as { saveModel: (body: unknown) => Promise<{ data: unknown }> };
    const labels = [{ arrival: date }];
    const wire = { entries: [{ arrival: date }], labels };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(wire));
    vi.stubGlobal('fetch', fetch);
    expect(
      (
        await client.saveModel({
          entries: [{ arrival: new Date(`${date}T12:00:00Z`) }],
          labels,
        })
      ).data,
    ).toEqual({
      entries: [{ arrival: new Date(date) }],
      labels,
    });
    expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(wire));
  });

  it('serializes deeply frozen request data without mutating it', async () => {
    await generate({ useReadonlyArrays: true });
    const client = (await import(
      /* @vite-ignore */ path.join(workspace, 'client.ts')
    )) as {
      saveDraft: (body: unknown) => Promise<unknown>;
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const draft = Object.freeze({
      items: Object.freeze([
        Object.freeze({ name: 'one', tags: Object.freeze(['a', 'b']) }),
      ]),
      pair: Object.freeze(['x', 1]),
      optionalItems: Object.freeze(['optional']),
    });
    const before = JSON.stringify(draft);
    await client.saveDraft(draft);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[1]?.body).toBe(before);
    expect(JSON.stringify(draft)).toBe(before);
  });
});
