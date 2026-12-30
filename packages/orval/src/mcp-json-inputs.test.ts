import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  defineSchemaExtension,
  noopReporter,
  type OutputOptions,
  withReporter,
} from '@orval/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateContentMapperOutput } from './content-mapper/generate';
import { generate } from './generate';
import { normalizeOptions } from './utils/options';

const testsDirectory = path.resolve(import.meta.dirname, '../../../tests');
const HELLO = 'aGVsbG8='; // "hello"
const BYTES = 'AP+A'; // 0x00 0xff 0x80, which is not text

interface Schema {
  parse: (input: unknown) => Record<string, Record<string, unknown>>;
  safeParse: (input: unknown) => { success: boolean };
}
type Schemas = Record<string, Schema>;
type Client = Record<string, (body: unknown) => Promise<unknown>>;
interface JsonSchema {
  properties: Record<string, JsonSchema>;
  items: JsonSchema;
}
interface Reply {
  id?: number;
  result?: {
    tools?: { name: string; inputSchema: JsonSchema }[];
    isError?: boolean;
  };
}
interface Transport {
  onmessage?: (message: Reply) => void;
  start: () => Promise<void>;
  send: (message: object) => Promise<void>;
}

const load = (...file: string[]): Promise<unknown> =>
  import(/* @vite-ignore */ pathToFileURL(path.join(...file)).href);

const bytes = async (value: unknown) => {
  expect(value).toBeInstanceOf(Blob);
  return [...new Uint8Array(await (value as Blob).arrayBuffer())];
};
const text = (value: string) => [...new TextEncoder().encode(value)];

/** Calls an operation of the client and gives the form that it sends. */
const sendForm = async (operation: Client[string], body: unknown) => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
  await operation(body);
  vi.unstubAllGlobals();
  return fetchMock.mock.calls[0]?.[1]?.body as FormData;
};

const DAY = { type: 'string', format: 'date' };
const objectOf = (properties: object) => ({ type: 'object', properties });
/** A spec with one operation for each request body. */
const specOf = (
  bodies: Record<string, object>,
  schemas: Record<string, object> = {},
  contentType = 'application/json',
  encoding?: Record<string, { contentType: string }>,
) => ({
  openapi: '3.1.0',
  info: { title: 'Bodies', version: '1.0.0' },
  paths: Object.fromEntries(
    Object.entries(bodies).map(([operationId, schema]) => [
      `/${operationId}`,
      {
        post: {
          operationId,
          requestBody: {
            required: true,
            content: {
              [contentType]: { schema, ...(encoding && { encoding }) },
            },
          },
          responses: { 204: { description: 'ok' } },
        },
      },
    ]),
  ),
  components: { schemas },
});

const day = '2024-05-06';
const date = new Date(day);
const OBJECT = { type: 'object' };
const NODE = { $ref: '#/components/schemas/Node' };

interface Outcome {
  decodes: [input: object, output: object][];
  rejects?: object[];
}
/** Bodies with a date in an `allOf`, and what their schemas do with an input. */
const COMPOSITIONS: (Outcome & {
  id: string;
  schema: object;
  /** Set when strict mode, as without a date, does something else. */
  strict?: Outcome;
})[] = [
  {
    id: 'list',
    schema: {
      allOf: [objectOf({ days: { type: 'array', items: DAY } }), OBJECT],
    },
    decodes: [[{ days: [day] }, { days: [date] }]],
  },
  {
    id: 'tuple',
    schema: {
      allOf: [
        objectOf({
          pair: {
            type: 'array',
            prefixItems: [DAY, { type: 'string' }],
            minItems: 2,
          },
        }),
        OBJECT,
      ],
    },
    decodes: [[{ pair: [day, day] }, { pair: [date, day] }]],
  },
  {
    id: 'record',
    schema: { allOf: [{ ...OBJECT, additionalProperties: DAY }, OBJECT] },
    decodes: [[{ any: day }, { any: date }]],
  },
  {
    id: 'nested',
    schema: {
      allOf: [
        objectOf({ in: { allOf: [objectOf({ day: DAY }), OBJECT] } }),
        OBJECT,
      ],
    },
    decodes: [[{ in: { day } }, { in: { day: date } }]],
  },
  {
    id: 'nestedExtraKey',
    schema: { allOf: [objectOf({ in: objectOf({ day: DAY }) }), OBJECT] },
    // The open part keeps the key, which one merged object would drop.
    decodes: [[{ in: { day, id: 1 } }, { in: { day: date, id: 1 } }]],
  },
  {
    id: 'recursive',
    schema: { allOf: [NODE, OBJECT] },
    decodes: [
      [
        { day, next: { day, next: { day } } },
        { day: date, next: { day: date, next: { day: date } } },
      ],
    ],
  },
  {
    id: 'absent',
    schema: {
      allOf: [
        objectOf({
          none: { type: ['string', 'null'], format: 'date' },
          first: { ...DAY, default: day },
          missing: DAY,
        }),
        OBJECT,
      ],
    },
    decodes: [[{ none: null }, { none: null, first: date }]],
  },
  {
    id: 'bothParts',
    schema: {
      allOf: [
        objectOf({ when: DAY }),
        objectOf({ when: { anyOf: [objectOf({ day: DAY }), DAY] } }),
      ],
    },
    decodes: [[{ when: day }, { when: date }]],
  },
  {
    id: 'siblingUnion',
    schema: {
      ...objectOf({ day: DAY }),
      anyOf: [{ required: ['day'] }, { required: ['id'] }],
    },
    decodes: [[{ day }, { day: date }]],
  },
  {
    id: 'memberByLiteral',
    schema: {
      allOf: [
        {
          anyOf: [
            {
              ...objectOf({ kind: { const: 'a' }, at: DAY }),
              required: ['kind', 'at'],
            },
            {
              ...objectOf({
                kind: { const: 'b' },
                at: { type: 'string' },
                node: NODE,
              }),
              required: ['kind', 'at'],
            },
          ],
        },
        OBJECT,
      ],
    },
    decodes: [
      [
        { kind: 'a', at: day },
        { kind: 'a', at: date },
      ],
      [
        { kind: 'b', at: day, node: { next: { day } } },
        { kind: 'b', at: day, node: { next: { day: date } } },
      ],
    ],
  },
  {
    id: 'memberByMinItems',
    schema: {
      allOf: [
        {
          anyOf: [
            objectOf({ day: DAY, tags: { type: 'array', minItems: 2 } }),
            objectOf({ day: { type: 'string' }, tags: { type: 'array' } }),
          ],
        },
        OBJECT,
      ],
    },
    decodes: [
      [
        { day, tags: ['a', 'b'] },
        { day: date, tags: ['a', 'b'] },
      ],
      [
        { day, tags: ['a'] },
        { day, tags: ['a'] },
      ],
    ],
  },
  {
    id: 'memberByClosedKeys',
    schema: {
      allOf: [
        OBJECT,
        {
          oneOf: [
            {
              ...objectOf({ day: DAY }),
              required: ['day'],
              additionalProperties: false,
            },
            {
              ...objectOf({ day: { type: 'string' }, tag: { type: 'string' } }),
              required: ['day', 'tag'],
            },
          ],
        },
      ],
    },
    // Only strict mode rejects a key, so the first member matches here.
    decodes: [
      [
        { day, tag: 'a' },
        { day: date, tag: 'a' },
      ],
    ],
    strict: {
      decodes: [
        [{ day }, { day: date }],
        [
          { day, tag: 'a' },
          { day, tag: 'a' },
        ],
      ],
    },
  },
  {
    id: 'lengths',
    schema: {
      allOf: [
        {
          ...objectOf({ day: DAY, x: { type: 'string', minLength: 5 } }),
          required: ['day', 'x'],
        },
        objectOf({ x: { type: 'string', maxLength: 8 } }),
      ],
    },
    decodes: [
      [
        { day, x: 'abcde' },
        { day: date, x: 'abcde' },
      ],
    ],
    rejects: [
      { day, x: 'a' },
      { day, x: 'too long, this' },
    ],
    // It merges the parts and keeps the last declaration of a property.
    strict: {
      decodes: [
        [
          { day, x: 'a' },
          { day: date, x: 'a' },
        ],
      ],
      rejects: [{ day, x: 'too long, this' }],
    },
  },
  {
    id: 'laterString',
    schema: {
      allOf: [objectOf({ day: DAY }), objectOf({ day: { type: 'string' } })],
    },
    decodes: [[{ day }, { day: date }]],
    rejects: [{ day: 'tomorrow' }],
    strict: { decodes: [[{ day: 'tomorrow' }, { day: 'tomorrow' }]] },
  },
  {
    id: 'additionalProperties',
    schema: {
      allOf: [
        {
          ...objectOf({ day: DAY }),
          additionalProperties: { type: 'integer' },
        },
        OBJECT,
      ],
    },
    decodes: [
      [
        { day, other: 1 },
        { day: date, other: 1 },
      ],
    ],
    rejects: [{ day, other: 'oops' }],
  },
  {
    id: 'pattern',
    schema: objectOf({
      day: { allOf: [DAY, { type: 'string', pattern: '^2024' }] },
    }),
    decodes: [[{ day }, { day: date }]],
    rejects: [{ day: '2023-05-06' }, { day: '2024' }],
  },
];

describe('mcp inputs that JSON cannot hold (#5111)', () => {
  let root: string;

  beforeAll(async () => {
    // Under `tests/`, so the generated code resolves the MCP SDK and Zod.
    root = await mkdtemp(path.join(testsDirectory, '.orval-mcp-json-inputs-'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const generateServer = async (
    name: string,
    override: OutputOptions['override'],
    {
      headers = false,
      target = path.join(testsDirectory, 'specifications/mcp-json-inputs.yaml'),
      client = 'mcp',
    }: {
      headers?: boolean;
      target?: string | Record<string, unknown>;
      client?: 'mcp' | 'zod';
    } = {},
  ) => {
    await mkdir(path.join(root, name));
    await withReporter(noopReporter, () =>
      generate(
        {
          input: { target },
          output: {
            target: `./${name}/handlers.ts`,
            client,
            baseUrl: 'http://localhost',
            headers,
            override,
          },
        },
        root,
        { throwOnError: true },
      ),
    );
  };

  const check = (files: string[]) =>
    typeCheck(Object.fromEntries(files.map((file) => [file, undefined])), {
      cwd: root,
      compilerOptions: {
        strict: true,
        skipLibCheck: true,
        types: ['node'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
        lib: ['ES2022', 'DOM'],
        // The SDK nests its own Zod.
        paths: { zod: ['../node_modules/zod'] },
      },
    });

  it.each<[string, OutputOptions['override']]>([
    ['compiled', {}],
    ['compiled-dates', { useDates: true }],
    ['compiled-strict', { useDates: true, zod: { strict: { body: true } } }],
    ['compiled-explode', { formData: { arrayHandling: 'explode' } }],
  ])('compiles with %s', async (name, override) => {
    await generateServer(name, override);
    const files = await readdir(path.join(root, name));

    expect(check(files.map((file) => `${name}/${file}`))).toEqual([]);
  });

  const generateModule = async (file: string, target: string) => {
    const options = await normalizeOptions(
      {
        input: { target },
        output: {
          target: `./${file}`,
          client: 'mcp',
          contentMapper: { schemas: true, client: true },
          override: { useDates: true },
        },
      },
      root,
    );
    const source = await generateContentMapperOutput(root, options);
    await writeFile(path.join(root, file), source);

    expect(source).toContain('ecodeAllOf([');
    expect(check([file])).toEqual([]);
  };

  it('compiles as the module of a spec', async () => {
    await generateModule(
      'module.ts',
      path.join(testsDirectory, 'specifications/mcp-json-inputs.yaml'),
    );
  });

  it('keeps the helper of a module apart from its operations', async () => {
    const body = {
      allOf: [NODE, { anyOf: [objectOf({ id: DAY }), OBJECT] }],
    };
    const names = [
      'decodeAllOf',
      'mergeDecoded',
      'isPlainObject',
      '__orvalDecodeAllOf',
    ];
    const spec = specOf(Object.fromEntries(names.map((name) => [name, body])), {
      Node: objectOf({ day: DAY, next: NODE }),
      AllOfOutput: NODE,
    });
    const target = path.join(root, 'names.json');
    await writeFile(target, JSON.stringify(spec));
    await generateModule('names.ts', target);

    const module = (await load(root, 'names.ts')) as Schemas;
    expect(
      module.DecodeAllOfInput.parse({ bodyParams: { day } }).bodyParams,
    ).toEqual({ day: date });
  });

  // The types of the MCP SDK do not take the schemas of Zod Mini, so only their
  // own module compiles.
  it('compiles the schemas of Zod Mini', async () => {
    await generateServer('compiled-mini', {
      useDates: true,
      zod: { variant: 'mini' },
    });

    expect(check(['compiled-mini/tool-schemas.zod.ts'])).toEqual([]);
  });

  // The MCP SDK does not take the schemas of Zod 3.
  it('does not decode with Zod 3', async () => {
    await generateServer('zod-3', { useDates: true, zod: { version: 3 } });
    const file = path.join(root, 'zod-3/tool-schemas.zod.ts');
    const source = await readFile(file, 'utf8');

    expect(source).toContain('zod.instanceof(Blob)');
    expect(source).not.toMatch(/base64|\.transform\(/);
  });

  describe.each<[string, OutputOptions['override']]>([
    ['zod-4', { useDates: true }],
    ['zod-4-strict', { useDates: true, zod: { strict: { body: true } } }],
    ['zod-mini', { useDates: true, zod: { variant: 'mini' } }],
  ])('the schemas of %s', (name, override) => {
    const loadSchemas = async (
      directory: string,
      options: Parameters<typeof generateServer>[2],
    ) => {
      await generateServer(directory, override, options);
      return loadGenerated(directory);
    };
    const loadGenerated = async (directory: string) => {
      // The fetch client of the shared spec does not take a `Date` header.
      if (directory !== name) {
        expect(check([`${directory}/tool-schemas.zod.ts`])).toEqual([]);
      }
      return (await load(root, directory, 'tool-schemas.zod.ts')) as Schemas;
    };
    let schemas: Schemas;

    beforeAll(async () => {
      schemas = await loadSchemas(name, { headers: true });
    });

    it('convert to JSON Schema', async () => {
      const { toJSONSchema } = (await load(
        testsDirectory,
        'node_modules/zod/index.js',
      )) as {
        toJSONSchema: (schema: Schema, options: object) => JsonSchema;
      };
      const convert = (schema: string) =>
        toJSONSchema(schemas[schema], { io: 'input' }).properties;

      const base64 = { type: 'string', contentEncoding: 'base64' };
      const upload = convert('UploadInput').bodyParams.properties;
      expect(upload).toMatchObject({
        file: base64,
        optional: base64,
        nullable: { anyOf: [base64, { type: 'null' }] },
        files: { type: 'array', items: base64 },
        fileOrText: { anyOf: [base64, { type: 'string' }] },
        csv: { type: 'string' },
        day: { type: 'string', format: 'date' },
        details: { properties: { thumbnail: base64 } },
      });
      expect(upload.file).not.toHaveProperty('maxLength');
      expect(convert('CreateDocumentInput')).toMatchObject({
        bodyParams: { properties: { content: base64 } },
      });
      expect(convert('SaveEventInput')).toMatchObject({
        queryParams: {
          properties: { since: { type: 'string', format: 'date-time' } },
        },
        headerParams: {
          properties: { 'X-Seen-At': { type: 'string', format: 'date-time' } },
        },
        bodyParams: {
          properties: { reminder: { type: 'string', default: '2024-01-02' } },
        },
      });
    });

    it('decode base64 into a Blob', async () => {
      const { bodyParams } = schemas.UploadInput.parse({
        bodyParams: {
          file: BYTES,
          optional: '',
          nullable: null,
          // The `maxLength` of the items counts bytes, not base64 characters, so
          // the schema leaves it out: `HELLO` is 8 characters.
          files: [HELLO, BYTES],
          fileOrText: 'not base64!',
          csv: HELLO,
        },
      });

      expect(await bytes(bodyParams.file)).toEqual([0, 255, 128]);
      expect(await bytes(bodyParams.optional)).toEqual([]);
      expect(bodyParams.nullable).toBeNull();
      const [first, second] = bodyParams.files as unknown[];
      expect(await bytes(first)).toEqual(text('hello'));
      expect(await bytes(second)).toEqual([0, 255, 128]);
      expect(bodyParams.fileOrText).toBe('not base64!');
      expect(bodyParams.csv).toBe(HELLO);
      expect(bodyParams).not.toHaveProperty('withDefault');

      const isValid = (file: unknown) =>
        schemas.UploadInput.safeParse({ bodyParams: { file } }).success;
      expect(isValid('not base64!')).toBe(false);
      expect(isValid(undefined)).toBe(false);
    });

    it('decode ISO strings into a Date', () => {
      const at = '2024-05-06T07:08:09Z';
      const { queryParams, headerParams, bodyParams } =
        schemas.SaveEventInput.parse({
          pathParams: { id: 'a1' },
          queryParams: { since: at },
          headerParams: { 'X-Seen-At': at },
          bodyParams: {
            day: '2024-05-06',
            at,
            end: null,
            kind: '2024-01-05',
            next: { day: '2024-05-07', next: { day: '2024-05-08' } },
          },
        });

      expect(queryParams).toEqual({ since: new Date(at) });
      expect(headerParams).toEqual({ 'X-Seen-At': new Date(at) });
      const defaults = {
        reminder: new Date('2024-01-02'),
        range: { from: new Date('2024-01-03') },
        days: [new Date('2024-01-04')],
      };
      expect(bodyParams).toEqual({
        day: new Date('2024-05-06'),
        at: new Date(at),
        end: null,
        kind: '2024-01-05',
        ...defaults,
        next: {
          day: new Date('2024-05-07'),
          ...defaults,
          next: { day: new Date('2024-05-08'), ...defaults },
        },
      });

      expect(
        schemas.SaveEventInput.safeParse({
          pathParams: { id: 'a1' },
          queryParams: {},
          bodyParams: { day: 'tomorrow' },
        }).success,
      ).toBe(false);
    });

    it('decode a date in the path', async () => {
      const { GetDayInput } = await loadSchemas(`${name}-path`, {
        target: {
          openapi: '3.1.0',
          info: { title: 'Path', version: '1.0.0' },
          paths: {
            '/days/{day}': {
              get: {
                operationId: 'getDay',
                parameters: [
                  { name: 'day', in: 'path', required: true, schema: DAY },
                ],
                responses: { 204: { description: 'ok' } },
              },
            },
          },
        },
      });

      expect(
        GetDayInput.parse({ pathParams: { day: '2024-05-06' } }).pathParams,
      ).toEqual({ day: new Date('2024-05-06') });
      expect(
        GetDayInput.safeParse({ pathParams: { day: 'tomorrow' } }).success,
      ).toBe(false);
    });

    describe('decode a composition', () => {
      let composed: Schemas;

      beforeAll(async () => {
        composed = await loadSchemas(`${name}-composed`, {
          target: specOf(
            Object.fromEntries(
              COMPOSITIONS.map(({ id, schema }) => [id, schema]),
            ),
            { Node: objectOf({ day: DAY, next: NODE }) },
          ),
        });
      });

      it.each(COMPOSITIONS)('$id', ({ id, strict, ...rest }) => {
        const { decodes, rejects = [] } =
          name === 'zod-4-strict' && strict ? strict : rest;
        const schema = composed[`${id[0].toUpperCase()}${id.slice(1)}Input`];

        for (const [bodyParams, decoded] of decodes) {
          // Strict, so a missing key does not equal an undefined one.
          expect(schema.parse({ bodyParams }).bodyParams).toStrictEqual(
            decoded,
          );
        }
        for (const bodyParams of rejects) {
          expect(schema.safeParse({ bodyParams }).success).toBe(false);
        }
      });
    });

    it('render an `allOf` without a date or a file as the zod client does', async () => {
      const target = specOf({
        undated: {
          allOf: [
            objectOf({ x: { type: 'string', minLength: 5 } }),
            { type: 'object' },
          ],
        },
      });
      const bodyOf = async (client: 'mcp' | 'zod', file: string) => {
        const directory = `${name}-undated-${client}`;
        await generateServer(directory, override, { target, client });
        const source = await readFile(path.join(root, directory, file), 'utf8');
        return /export const UndatedBody = [^;]+?(?=;?\n\nexport)/.exec(
          source,
        )?.[0];
      };

      const body = await bodyOf('mcp', 'tool-schemas.zod.ts');
      expect(body).toBeDefined();
      expect(body).toBe(await bodyOf('zod', 'handlers.ts'));
    });

    it('decode a file that several `allOf` parts check', async () => {
      const file = { type: 'string', format: 'binary' };
      const composed = await loadSchemas(`${name}-files`, {
        target: specOf(
          {
            both: { allOf: [objectOf({ file }), { type: 'object' }] },
            lists: objectOf({
              files: {
                allOf: [
                  {
                    oneOf: [
                      { type: 'array', minItems: 2, items: { type: 'string' } },
                      { type: 'array', items: file },
                    ],
                  },
                  { type: 'array', items: {} },
                ],
              },
            }),
            either: {
              ...objectOf({ front: file, back: file }),
              oneOf: [{ required: ['front'] }, { required: ['back'] }],
            },
          },
          {},
          'multipart/form-data',
        ),
      });

      const both = composed.BothInput.parse({ bodyParams: { file: BYTES } });
      expect(await bytes(both.bodyParams.file)).toEqual([0, 255, 128]);
      const either = composed.EitherInput.parse({
        bodyParams: { back: HELLO },
      });
      expect(await bytes(either.bodyParams.back)).toEqual(text('hello'));
      // One file is too few for the first member.
      const lists = composed.ListsInput.parse({
        bodyParams: { files: [HELLO] },
      });
      const [listed] = lists.bodyParams.files as unknown[];
      expect(await bytes(listed)).toEqual(text('hello'));
      expect(
        composed.BothInput.safeParse({ bodyParams: { file: 'no base64!' } })
          .success,
      ).toBe(false);
    });

    it('reject a long string that is not base64', () => {
      const { success } = schemas.UploadInput.safeParse({
        bodyParams: { file: `${'A'.repeat(4_194_303)}!` },
      });
      expect(success).toBe(false);
      expect(
        schemas.UploadInput.safeParse({
          bodyParams: { file: 'A'.repeat(4_194_304) },
        }).success,
      ).toBe(true);
    });

    it('run the refinements of `schemaExtension` on the decoded value', async () => {
      const target = specOf({
        alone: objectOf({ day: DAY }),
        composed: {
          allOf: [objectOf({ day: DAY }), objectOf({ day: DAY })],
        },
      });
      await generateServer(
        `${name}-extension`,
        {
          ...override,
          zod: {
            ...override?.zod,
            schemaExtension: [
              defineSchemaExtension<'string', Date>({
                type: 'string',
                format: 'date',
                validatorsGenerator: () => ({
                  callable: (value) => value.getUTCFullYear() === 2024,
                  bindings: null,
                }),
              }),
            ],
          } as NonNullable<OutputOptions['override']>['zod'],
        },
        { target },
      );
      const extended = await loadGenerated(`${name}-extension`);

      for (const schema of ['AloneInput', 'ComposedInput']) {
        const parse = (day: string) =>
          extended[schema].safeParse({ bodyParams: { day } });
        expect(parse('2024-05-06')).toMatchObject({
          success: true,
          data: { bodyParams: { day: new Date('2024-05-06') } },
        });
        expect(parse('2023-05-06')).toMatchObject({ success: false });
      }
    });

    it('decode a renamed key that several `allOf` parts check', async () => {
      const target = specOf({
        renamed: {
          allOf: [
            { ...objectOf({ 'start-day': DAY }), required: ['start-day'] },
            { type: 'object' },
          ],
        },
      });
      await generateServer(
        `${name}-renamed`,
        { ...override, namingConvention: { properties: 'camelCase' } },
        { target },
      );
      const renamed = await loadGenerated(`${name}-renamed`);

      expect(
        renamed.RenamedInput.parse({
          bodyParams: { 'start-day': '2024-05-06' },
        }).bodyParams,
      ).toMatchObject({ startDay: new Date('2024-05-06') });
    });

    it('keep the decoded value of a renamed key or a default', async () => {
      const string = { type: 'string' };
      const file = { type: 'string', format: 'binary' };
      const both = (first: object, second: object) => ({
        allOf: [objectOf({ 'my-key': first }), objectOf({ 'my-key': second })],
      });
      const target = specOf(
        {
          fileLast: both(string, file),
          fileFirst: both(file, string),
          dayLast: both(string, DAY),
          dayFirst: both(DAY, string),
          defaultLast: both(
            { ...string, default: day },
            { ...DAY, default: day },
          ),
          defaultFirst: both(
            { ...DAY, default: day },
            { ...string, default: day },
          ),
        },
        {},
        'multipart/form-data',
      );
      const parse = async (properties?: 'camelCase') => {
        const directory = `${name}-decoded-${properties ?? 'same'}`;
        await generateServer(
          directory,
          { ...override, namingConvention: { properties } },
          { target },
        );
        const generated = await loadGenerated(directory);
        return (schema: string, value?: string) =>
          generated[`${schema}Input`].parse({
            bodyParams: value === undefined ? {} : { 'my-key': value },
          }).bodyParams[properties ? 'myKey' : 'my-key'];
      };
      // Strict mode keeps the last declaration of a property.
      const orders = name === 'zod-4-strict' ? ['Last'] : ['Last', 'First'];

      for (const parseKey of [await parse('camelCase'), await parse()]) {
        for (const order of orders) {
          expect(await bytes(parseKey(`File${order}`, HELLO))).toEqual(
            text('hello'),
          );
          expect(parseKey(`Day${order}`, day)).toEqual(date);
          expect(parseKey(`Default${order}`)).toEqual(date);
        }
      }
    });
  });

  // At runtime the MCP SDK takes the schemas of Zod 4 and Zod Mini.
  describe.each<[string, OutputOptions['override']]>([
    ['zod-4', {}],
    ['zod-mini', { zod: { variant: 'mini' } }],
  ])('a running %s server', (name, override) => {
    const fetchMock = vi.fn<typeof fetch>();
    let request: (method: string, params: object) => Promise<Reply>;

    beforeAll(async () => {
      const directory = `running-${name}`;
      await generateServer(directory, { useDates: true, ...override });
      const { createMcpServer } = (await load(
        root,
        directory,
        'mcp-server.ts',
      )) as {
        createMcpServer: () => {
          server: { connect: (transport: Transport) => Promise<void> };
        };
      };
      const { InMemoryTransport } = (await load(
        testsDirectory,
        'node_modules/@modelcontextprotocol/server/dist/index.mjs',
      )) as {
        InMemoryTransport: { createLinkedPair: () => [Transport, Transport] };
      };

      const [client, server] = InMemoryTransport.createLinkedPair();
      const pending = new Map<number, (reply: Reply) => void>();
      client.onmessage = (reply) => {
        if (reply.id !== undefined) pending.get(reply.id)?.(reply);
      };
      await createMcpServer().server.connect(server);
      await client.start();
      let id = 0;
      request = (method, params) =>
        new Promise((resolve, reject) => {
          pending.set(++id, resolve);
          client.send({ jsonrpc: '2.0', id, method, params }).catch(reject);
        });
      await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      });
      await client.send({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });

      fetchMock.mockImplementation(() =>
        Promise.resolve(new Response(null, { status: 204 })),
      );
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      fetchMock.mockClear();
    });

    afterAll(() => {
      vi.unstubAllGlobals();
    });

    const send = async (tool: string, bodyParams: object, rest = {}) => {
      const { result } = await request('tools/call', {
        name: tool,
        arguments: { bodyParams, ...rest },
      });
      expect(result).toBeDefined();
      expect(result?.isError).toBeUndefined();
      return fetchMock.mock.calls[0]?.[1]?.body;
    };

    it('lists every tool', async () => {
      const { result } = await request('tools/list', {});

      expect(result?.tools?.map((tool) => tool.name)).toEqual([
        'upload',
        'createDocument',
        'saveEvent',
        'savePlan',
        'getStatus',
      ]);
    });

    it('sends the decoded bytes of a multipart body', async () => {
      const form = (await send('upload', {
        file: BYTES,
        files: [HELLO],
        fileOrText: HELLO,
        csv: 'a,b',
        day: '2024-05-06',
        details: { thumbnail: HELLO },
      })) as FormData;

      expect(await bytes(form.get('file'))).toEqual([0, 255, 128]);
      expect(await bytes(form.get('files'))).toEqual(text('hello'));
      expect(await bytes(form.get('fileOrText'))).toEqual(text('hello'));
      expect(await bytes(form.get('csv'))).toEqual(text('a,b'));
      expect(form.get('day')).toBe('2024-05-06');
      expect(form.get('details')).toBe(JSON.stringify({ thumbnail: HELLO }));
    });

    it('sends the base64 string in a JSON body', async () => {
      expect(await send('createDocument', { content: HELLO })).toBe(
        JSON.stringify({ content: HELLO }),
      );
    });

    it('sends the dates of a request', async () => {
      const at = '2024-05-06T07:08:09.000Z';
      const body = await send(
        'saveEvent',
        { day: '2024-05-06', at, end: null },
        { pathParams: { id: 'a1' }, queryParams: { since: at } },
      );

      expect(JSON.parse(body as string)).toMatchObject({ at, end: null });
      const [url, init] = fetchMock.mock.calls[0];
      expect(init?.method).toBe('PUT');
      expect(new URL(url as string).searchParams.get('since')).toBe(at);
    });
  });

  // The client sends a component on its own parts until it repeats. From there
  // it writes JSON, in which a `Blob` would become `{}`.
  it('decodes the recursive parts that `explode` sends on their own', async () => {
    const file = { type: 'string', format: 'binary' };
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    await generateServer(
      'explode-recursive',
      { formData: { arrayHandling: 'explode' } },
      {
        target: specOf(
          { self: ref('Wrapper'), mutual: objectOf({ a: ref('A') }) },
          {
            Wrapper: objectOf({ node: ref('Tree') }),
            Tree: objectOf({ file, child: ref('Tree') }),
            A: objectOf({ file, b: ref('B') }),
            B: objectOf({ file, a: ref('A') }),
          },
          'multipart/form-data',
        ),
      },
    );
    const { SelfInput, MutualInput } = (await load(
      root,
      'explode-recursive/tool-schemas.zod.ts',
    )) as Schemas;
    const client = (await load(
      root,
      'explode-recursive/http-client.ts',
    )) as Client;

    const self = SelfInput.parse({
      bodyParams: { node: { file: BYTES, child: { file: HELLO } } },
    });
    const selfForm = await sendForm(client.self, self.bodyParams);
    expect(await bytes(selfForm.get('node.file'))).toEqual([0, 255, 128]);
    expect(selfForm.get('node.child')).toBe(JSON.stringify({ file: HELLO }));

    const mutual = MutualInput.parse({
      bodyParams: { a: { b: { file: BYTES, a: { file: HELLO } } } },
    });
    const mutualForm = await sendForm(client.mutual, mutual.bodyParams);
    expect(await bytes(mutualForm.get('a.b.file'))).toEqual([0, 255, 128]);
    expect(mutualForm.get('a.b.a')).toBe(JSON.stringify({ file: HELLO }));
  });

  it.each<[string, OutputOptions['override']]>([
    ['classic', { zod: { generateXor: true } }],
    ['mini', { zod: { generateXor: true, variant: 'mini' } }],
  ])(
    'accepts a string for `oneOf` with `generateXor` in %s',
    async (name, override) => {
      const text = { type: 'string' };
      const oneOf = (schema: object) => ({ oneOf: [schema, text] });
      const node = { $ref: '#/components/schemas/Node' };
      const target = (contentType: string) =>
        specOf(
          {
            choice: objectOf({
              file: oneOf({ type: 'string', format: 'binary' }),
              day: oneOf(DAY),
              composed: { allOf: [oneOf(DAY), text] },
              node: { oneOf: [node, objectOf({ day: text })] },
              // No member decodes, so this stays exclusive.
              exclusive: oneOf({ type: 'string', minLength: 3 }),
            }),
          },
          { Node: objectOf({ day: DAY, next: node }) },
          contentType,
        );
      const parse = async (contentType: string, input: object) => {
        const directory = `xor-${name}-${contentType.replace('/', '-')}`;
        await generateServer(
          directory,
          { useDates: true, ...override },
          { target: target(contentType) },
        );
        const { ChoiceInput } = (await load(
          root,
          directory,
          'tool-schemas.zod.ts',
        )) as Schemas;
        expect(
          ChoiceInput.safeParse({ bodyParams: { exclusive: 'text' } }).success,
        ).toBe(false);
        return ChoiceInput.parse({ bodyParams: input }).bodyParams;
      };

      const form = await parse('multipart/form-data', { file: BYTES, day });
      expect(await bytes(form.file)).toEqual([0, 255, 128]);
      expect(form.day).toEqual(date);

      const input = {
        file: HELLO,
        day,
        composed: day,
        node: { next: { day } },
      };
      expect(await parse('application/json', input)).toEqual({
        file: HELLO,
        day: date,
        composed: date,
        node: { next: { day: date } },
      });
    },
  );

  it.each<[string, OutputOptions['override']]>([
    ['classic', { zod: { generateXor: true } }],
    ['mini', { zod: { generateXor: true, variant: 'mini' } }],
    ['strict', { zod: { generateXor: true, strict: { body: true } } }],
  ])(
    'accepts several matches of a `oneOf` that decodes a string in %s',
    async (name, override) => {
      const text = { type: 'string' };
      const list = (items: object) => ({ type: 'array', items });
      const having = (properties: object) => ({
        ...objectOf(properties),
        required: ['x'],
      });
      const cases: [id: string, schema: object, input: unknown][] = [
        [
          'Formats',
          {
            oneOf: [
              DAY,
              { anyOf: [{ type: 'string', format: 'date-time' }, text] },
            ],
          },
          '2024-01-02',
        ],
        [
          'Numbers',
          { oneOf: [DAY, text, { type: 'integer' }, { type: 'number' }] },
          42,
        ],
        ['Lists', { oneOf: [list(DAY), list(text)] }, []],
        [
          'OtherProperty',
          { oneOf: [having({ x: text, day: DAY }), having({ x: text })] },
          { x: 'a' },
        ],
        ['Recursive', { oneOf: [NODE, objectOf({ x: text })] }, { day }],
        [
          'BesideText',
          {
            allOf: [
              objectOf({ day: text }),
              { oneOf: [having({ x: text, day: DAY }), having({ x: text })] },
            ],
          },
          { x: 'a', day },
        ],
      ];
      const directory = `exclusive-${name}`;
      await generateServer(
        directory,
        { useDates: true, ...override },
        {
          target: specOf(
            {
              ...Object.fromEntries(cases.map(([id, schema]) => [id, schema])),
              Undecoded: { oneOf: [objectOf({ x: text }), objectOf({})] },
            },
            { Node: objectOf({ day: DAY, next: NODE }) },
          ),
        },
      );
      const schemas = (await load(
        root,
        directory,
        'tool-schemas.zod.ts',
      )) as Schemas;
      const isValid = (id: string, bodyParams: unknown) =>
        schemas[`${id}Input`].safeParse({ bodyParams }).success;

      expect(cases.filter(([id, , input]) => !isValid(id, input))).toEqual([]);
      expect(isValid('Undecoded', {})).toBe(false);
    },
  );

  it.each([
    ['a date', DAY],
    ['a file', { type: 'string', format: 'binary' }],
  ])(
    'reports a `oneOf` with %s that `generateXor` cannot keep exclusive',
    async (name, schema) => {
      const generateChoice = (directory: string, alternative: object) =>
        generateServer(
          `unsupported-${name}-${directory}`,
          {
            useDates: true,
            zod: { generateXor: true, unsupported: 'error' },
          },
          {
            target: specOf({
              choice: objectOf({
                value: { oneOf: [alternative, { type: 'string' }] },
              }),
            }),
          },
        );

      await expect(generateChoice('decoded', schema)).rejects.toThrow(
        '`oneOf` with a decoded string alternative is validated like `anyOf`',
      );
      await generateChoice('undecoded', { type: 'string', minLength: 3 });
    },
  );

  describe.each<[string, OutputOptions['override']]>([
    ['classic', {}],
    ['mini', { zod: { variant: 'mini' } }],
  ])('the parts of an `allOf` in %s', (name, override) => {
    const text = { type: 'string' };
    const loadParts = async (
      directory: string,
      bodies: Record<string, object>,
      contentType?: string,
      {
        schemas = {},
        ...options
      }: OutputOptions['override'] & { schemas?: Record<string, object> } = {},
    ) => {
      await generateServer(
        `${directory}-${name}`,
        {
          useDates: true,
          ...options,
          zod: { ...override?.zod, ...options.zod } as NonNullable<
            OutputOptions['override']
          >['zod'],
        },
        { target: specOf(bodies, schemas, contentType) },
      );
      const file = `${directory}-${name}/tool-schemas.zod.ts`;
      expect(check([file])).toEqual([]);
      return (await load(root, file)) as Schemas;
    };

    it('reject defaults that conflict', async () => {
      const partsOf = (left: object, right: object) => [
        objectOf({ day: DAY, status: left }),
        objectOf({ day: text, status: right }),
      ];
      const texts = partsOf(
        { ...text, default: 'OK' },
        { type: ['string', 'null'], default: null },
      );
      const dates = partsOf(
        { ...DAY, default: '2024-03-04' },
        { ...text, default: '2024-09-09' },
      );
      const schemas = await loadParts('conflict', {
        texts: { allOf: texts },
        textsReversed: { allOf: texts.toReversed() },
        dates: { allOf: dates },
        datesReversed: { allOf: dates.toReversed() },
        sameDates: {
          allOf: partsOf(
            { ...DAY, default: day },
            { ...text, minLength: 1, default: day },
          ),
        },
      });

      for (const [name, status, output] of [
        ['Texts', 'ok', 'ok'],
        ['TextsReversed', 'ok', 'ok'],
        ['Dates', day, date],
        ['DatesReversed', day, date],
      ] as const) {
        const schema = schemas[`${name}Input`];
        expect(schema.safeParse({ bodyParams: { day } })).toMatchObject({
          success: false,
          error: {
            issues: [
              {
                message: 'Intersection results could not be merged',
                path: ['bodyParams', 'status'],
              },
            ],
          },
        });
        expect(
          schema.parse({ bodyParams: { day, status } }).bodyParams,
        ).toEqual({ day: date, status: output });
      }
      expect(
        schemas.SameDatesInput.parse({ bodyParams: { day } }).bodyParams,
      ).toEqual({ day: date, status: date });
    });

    it('merge a value that each of them decodes', async () => {
      const file = { type: 'string', format: 'binary' };
      // The bounds of `note` differ, so no single object replaces the parts.
      const twice = (properties: object) => ({
        allOf: [
          objectOf({ ...properties, note: { ...text, minLength: 1 } }),
          objectOf({ ...properties, note: { ...text, maxLength: 9 } }),
        ],
      });
      const { DaysInput } = await loadParts('twice-json', {
        days: twice({ day: DAY }),
      });
      const { FilesInput } = await loadParts(
        'twice-form',
        { files: twice({ file }) },
        'multipart/form-data',
      );

      expect(
        DaysInput.parse({ bodyParams: { day, note: 'a' } }).bodyParams,
      ).toEqual({ day: date, note: 'a' });
      const { bodyParams } = FilesInput.parse({
        bodyParams: { file: BYTES, note: 'a' },
      });
      expect(await bytes(bodyParams.file)).toEqual([0, 255, 128]);
    });

    it('reject different files for one renamed key', async () => {
      const file = { type: 'string', format: 'binary' };
      const allOf = (left: object, right: object) => ({
        allOf: [objectOf(left), objectOf(right)],
      });
      const schemas = await loadParts(
        'files',
        {
          files: allOf({ 'file-name': file }, { file_name: file }),
          textFirst: allOf({ 'file-name': text }, { file_name: file }),
          textLast: allOf({ 'file-name': file }, { file_name: text }),
          sameKey: allOf({ 'file-name': file }, { 'file-name': file }),
        },
        'multipart/form-data',
        { namingConvention: { properties: 'camelCase' } },
      );
      const parse = (schema: string, bodyParams: object) =>
        schemas[`${schema}Input`].safeParse({ bodyParams });

      for (const schema of ['Files', 'TextFirst', 'TextLast']) {
        for (const other of ['bbbb', 'aaaaaaaa']) {
          expect(
            parse(schema, { 'file-name': 'aaaa', file_name: other }),
          ).toMatchObject({
            success: false,
            error: {
              issues: [
                {
                  message: 'Intersection results could not be merged',
                  path: ['bodyParams', 'fileName'],
                },
              ],
            },
          });
        }
        const { bodyParams } = schemas[`${schema}Input`].parse({
          bodyParams: { 'file-name': BYTES, file_name: BYTES },
        });
        expect(await bytes(bodyParams.fileName)).toEqual([0, 255, 128]);
      }
      const { bodyParams } = schemas.SameKeyInput.parse({
        bodyParams: { 'file-name': BYTES },
      });
      expect(await bytes(bodyParams.fileName)).toEqual([0, 255, 128]);
    });

    it('reject a renamed key that differs from one with its new name', async () => {
      const file = { type: 'string', format: 'binary' };
      const parts = {
        file: [objectOf({ myFile: text }), objectOf({ 'my-file': file })],
        day: [objectOf({ myDay: text }), objectOf({ 'my-day': DAY })],
      };
      const schemas = await loadParts(
        'taken',
        {
          file: { allOf: parts.file },
          fileReversed: { allOf: parts.file.toReversed() },
          day: { allOf: parts.day },
          dayReversed: { allOf: parts.day.toReversed() },
        },
        'multipart/form-data',
        { namingConvention: { properties: 'camelCase' } },
      );
      const conflictAt = (key: string) => ({
        success: false,
        error: {
          issues: [
            {
              message: 'Intersection results could not be merged',
              path: ['bodyParams', key],
            },
          ],
        },
      });

      for (const schema of [schemas.FileInput, schemas.FileReversedInput]) {
        expect(
          schema.safeParse({
            bodyParams: { myFile: 'AAAA', 'my-file': BYTES },
          }),
        ).toMatchObject(conflictAt('myFile'));
        const { bodyParams } = schema.parse({
          bodyParams: { myFile: BYTES, 'my-file': BYTES },
        });
        expect(await bytes(bodyParams.myFile)).toEqual([0, 255, 128]);
      }
      for (const schema of [schemas.DayInput, schemas.DayReversedInput]) {
        expect(
          schema.safeParse({
            bodyParams: { myDay: '2024-01-01', 'my-day': '2024-09-09' },
          }),
        ).toMatchObject(conflictAt('myDay'));
        expect(
          schema.parse({ bodyParams: { myDay: day, 'my-day': day } })
            .bodyParams,
        ).toMatchObject({ myDay: date });
      }
    });

    it.each([false, true])(
      'merge the files of a union and a recursive schema, with strict %s',
      async (strict) => {
        const file = { type: 'string', format: 'binary' };
        const tree = { $ref: '#/components/schemas/Tree' };
        const properties = {
          choice: { anyOf: [file, { type: 'integer' }] },
          tree,
          treeOrText: { anyOf: [tree, { type: 'integer' }] },
        };
        const { SendInput } = await loadParts(
          `tree-${strict}`,
          {
            send: {
              allOf: [
                objectOf({ ...properties, note: { ...text, minLength: 1 } }),
                {
                  anyOf: [
                    objectOf({ ...properties, note: text }),
                    { type: 'string' },
                  ],
                },
              ],
            },
          },
          'multipart/form-data',
          {
            schemas: { Tree: objectOf({ file, child: tree }) },
            formData: { arrayHandling: 'explode' },
            zod: { strict: { body: strict } },
          },
        );

        const { bodyParams } = SendInput.parse({
          bodyParams: {
            choice: BYTES,
            tree: { file: BYTES, child: { file: HELLO } },
            treeOrText: { file: BYTES },
            note: 'a',
          },
        });
        const { choice, tree: decoded, treeOrText } = bodyParams;
        for (const value of [
          choice,
          (decoded as { file: unknown }).file,
          (treeOrText as { file: unknown }).file,
        ]) {
          expect(await bytes(value)).toEqual([0, 255, 128]);
        }
        expect(decoded).toMatchObject({ child: { file: HELLO } });
      },
    );
  });

  // The client writes these values with `JSON.stringify`, in which a `Blob`
  // would become `{}`.
  it.each<[string, OutputOptions['override'], string]>([
    ['default', {}, ''],
    ['explode', { formData: { arrayHandling: 'explode' } }, '[0]'],
  ])(
    'keeps the base64 of a file that multipart sends inside JSON with %s',
    async (name, override, index) => {
      const file = { type: 'string', format: 'binary' };
      const files = { type: 'array', items: file };
      const listOf = (items: object) => ({ type: 'array', items });
      const FILES = { $ref: '#/components/schemas/Files' };
      const encoded = objectOf({
        encodedFiles: files,
        details: { $ref: '#/components/schemas/Details' },
      });
      const directory = `inside-json-${name}`;
      await generateServer(directory, override, {
        target: specOf(
          {
            send: objectOf({
              files,
              nested: listOf(files),
              nullable: listOf({ anyOf: [FILES, { type: 'null' }] }),
              tuple: { type: 'array', prefixItems: [file], items: files },
              maps: listOf({ type: 'object', additionalProperties: file }),
              ...encoded.properties,
            }),
            sendAll: { allOf: [encoded, objectOf({ note: file })] },
            sendTree: {
              allOf: [
                { $ref: '#/components/schemas/Tree' },
                objectOf({ note: file }),
              ],
            },
          },
          {
            Files: files,
            Details: objectOf({ file }),
            Tree: objectOf({
              ...encoded.properties,
              child: { $ref: '#/components/schemas/Tree' },
            }),
          },
          'multipart/form-data',
          {
            encodedFiles: { contentType: 'application/json' },
            details: { contentType: 'application/vnd.api+json' },
          },
        ),
      });
      const schemas = (await load(
        root,
        directory,
        'tool-schemas.zod.ts',
      )) as Schemas;
      const client = (await load(root, directory, 'http-client.ts')) as Client;
      const send = async (operation: string, input: object) => {
        const schema = `${operation[0].toUpperCase()}${operation.slice(1)}Input`;
        const { bodyParams } = schemas[schema].parse({ bodyParams: input });
        const form = await sendForm(client[operation], bodyParams);
        return async (key: string) => {
          const part = form.get(key);
          return JSON.parse(
            part instanceof Blob ? await part.text() : String(part),
          ) as unknown;
        };
      };

      const input = {
        files: [BYTES],
        nested: [[BYTES, HELLO]],
        nullable: [[BYTES]],
        tuple: [HELLO, [BYTES]],
        maps: [{ any: BYTES }],
      };
      const encodedInput = { encodedFiles: [BYTES], details: { file: BYTES } };
      const part = await send('send', { ...input, ...encodedInput });
      const partOfAll = await send('sendAll', encodedInput);
      const partOfTree = await send('sendTree', encodedInput);
      expect({
        nested: await part(`nested${index}`),
        nullable: await part(`nullable${index}`),
        tuple: await part(`tuple${index}`),
        maps: await part(`maps${index}`),
        encodedFiles: await part('encodedFiles'),
        details: await part('details'),
        encodedFilesOfAll: await partOfAll('encodedFiles'),
        detailsOfAll: await partOfAll('details'),
        encodedFilesOfTree: await partOfTree('encodedFiles'),
        detailsOfTree: await partOfTree('details'),
      }).toEqual({
        nested: [BYTES, HELLO],
        nullable: [BYTES],
        tuple: HELLO,
        maps: { any: BYTES },
        encodedFiles: [BYTES],
        details: { file: BYTES },
        encodedFilesOfAll: [BYTES],
        detailsOfAll: { file: BYTES },
        encodedFilesOfTree: [BYTES],
        detailsOfTree: { file: BYTES },
      });

      // The client gives each file of a plain list its own part.
      const { bodyParams } = schemas.SendInput.parse({ bodyParams: input });
      expect(await bytes((bodyParams.files as unknown[])[0])).toEqual([
        0, 255, 128,
      ]);
    },
  );

  // The client gives each value of a body that is a list a part named `data`. It
  // writes an object or a list with `JSON.stringify`, also with `explode`.
  it.each<[string, OutputOptions['override']]>([
    ['classic', {}],
    ['mini', { zod: { variant: 'mini' } }],
    ['explode', { formData: { arrayHandling: 'explode' } }],
  ])(
    'decodes the files of a multipart body that is a list with %s',
    async (name, override) => {
      const file = { type: 'string', format: 'binary' };
      const listOf = (items: object) => ({ type: 'array', items });
      const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });
      const directory = `root-list-${name}`;
      await generateServer(directory, override, {
        target: specOf(
          {
            files: listOf(file),
            fileRefs: listOf(ref('File')),
            choices: listOf({ oneOf: [file, { type: 'integer' }] }),
            tuple: { type: 'array', prefixItems: [file], items: file },
            objects: listOf(objectOf({ file })),
            objectRefs: listOf(ref('Upload')),
            nullables: listOf({ anyOf: [ref('Upload'), { type: 'null' }] }),
            lists: listOf(listOf(file)),
            listTuple: {
              type: 'array',
              prefixItems: [listOf(file)],
              items: listOf(file),
            },
          },
          { File: file, Upload: objectOf({ file }) },
          'multipart/form-data',
        ),
      });
      const schemas = (await load(
        root,
        directory,
        'tool-schemas.zod.ts',
      )) as Schemas;
      const client = (await load(root, directory, 'http-client.ts')) as Client;
      const send = async (operation: string, input: unknown[]) => {
        const schema = `${operation[0].toUpperCase()}${operation.slice(1)}Input`;
        const { bodyParams } = schemas[schema].parse({ bodyParams: input });
        const form = await sendForm(client[operation], bodyParams);
        return form.getAll('data');
      };

      for (const operation of ['files', 'fileRefs', 'choices', 'tuple']) {
        const parts = await send(operation, [BYTES, HELLO]);
        expect(await Promise.all(parts.map((part) => bytes(part)))).toEqual([
          [0, 255, 128],
          text('hello'),
        ]);
      }
      for (const operation of ['objects', 'objectRefs', 'nullables']) {
        expect(await send(operation, [{ file: BYTES }])).toEqual([
          JSON.stringify({ file: BYTES }),
        ]);
      }
      for (const operation of ['lists', 'listTuple']) {
        expect(await send(operation, [[BYTES, HELLO]])).toEqual([
          JSON.stringify([BYTES, HELLO]),
        ]);
      }
    },
  );

  it.each<[string, OutputOptions['override']]>([
    ['classic', {}],
    ['mini', { zod: { variant: 'mini' } }],
    ['explode', { formData: { arrayHandling: 'explode' } }],
  ])(
    'keeps the base64 of a file in a recursive component sent as JSON with %s',
    async (name, override) => {
      const file = { type: 'string', format: 'binary' };
      const listOf = (items: object) => ({ type: 'array', items });
      const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });
      const node = ref('Node');
      const note = objectOf({ note: { type: 'string' } });
      const lists: Record<string, object> = {
        List: listOf(node),
        NullableList: listOf({ anyOf: [node, { type: 'null' }] }),
        ComposedList: listOf({ allOf: [node, note] }),
        DescribedList: listOf({ allOf: [node, { description: 'A node' }] }),
        NullableComposedList: listOf({
          anyOf: [{ allOf: [node, note] }, { type: 'null' }],
        }),
      };
      const encoded: Record<string, object> = {
        node,
        choice: { oneOf: [node, note] },
        composed: { allOf: [node, note] },
      };
      const directory = `recursive-json-${name}`;
      await generateServer(directory, override, {
        target: specOf(
          {
            ...Object.fromEntries(
              Object.keys(lists).map((id) => [`send${id}`, ref(id)]),
            ),
            sendTrees: ref('Trees'),
            sendEncoded: ref('Encoded'),
          },
          {
            ...lists,
            Node: objectOf({ file, child: node }),
            Trees: listOf(ref('Tree')),
            Tree: listOf({ anyOf: [file, ref('Tree')] }),
            Encoded: objectOf(encoded),
          },
          'multipart/form-data',
          Object.fromEntries(
            Object.keys(encoded).map((key) => [
              key,
              { contentType: 'application/json' },
            ]),
          ),
        ),
      });
      const schemas = (await load(
        root,
        directory,
        'tool-schemas.zod.ts',
      )) as Schemas;
      const client = (await load(root, directory, 'http-client.ts')) as Client;
      const send = async (id: string, input: unknown) => {
        const { bodyParams } = schemas[`Send${id}Input`].parse({
          bodyParams: input,
        });
        return sendForm(client[`send${id}`], bodyParams);
      };

      const value = { file: HELLO, child: { file: BYTES } };
      const sent: Record<string, unknown> = {};
      for (const id of Object.keys(lists)) {
        sent[id] = (await send(id, [value])).get('data');
      }
      expect(sent).toEqual(
        Object.fromEntries(
          Object.keys(lists).map((id) => [id, JSON.stringify(value)]),
        ),
      );

      const tree = [HELLO, [BYTES]];
      expect((await send('Trees', [tree])).get('data')).toBe(
        JSON.stringify(tree),
      );

      const form = await send(
        'Encoded',
        Object.fromEntries(Object.keys(encoded).map((key) => [key, value])),
      );
      const parts: Record<string, unknown> = {};
      for (const key of Object.keys(encoded)) {
        parts[key] = JSON.parse(await (form.get(key) as Blob).text());
      }
      expect(parts).toEqual(
        Object.fromEntries(Object.keys(encoded).map((key) => [key, value])),
      );
    },
  );

  it('decodes nested parts that `explode` sends on their own', async () => {
    await generateServer('explode', {
      formData: { arrayHandling: 'explode' },
    });
    const { UploadInput } = (await load(
      root,
      'explode/tool-schemas.zod.ts',
    )) as Schemas;

    const { bodyParams } = UploadInput.parse({
      bodyParams: { file: HELLO, details: { thumbnail: BYTES } },
    });
    const { thumbnail } = bodyParams.details as { thumbnail: unknown };
    expect(await bytes(thumbnail)).toEqual([0, 255, 128]);
  });
});
