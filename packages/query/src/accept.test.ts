import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type {
  GeneratorMutator,
  GeneratorVerbOptions,
  OpenApiReferenceObject,
  OpenApiResponseObject,
  OpenApiResponsesObject,
  OpenApiSchemaObject,
  OverrideOutputContentType,
  ResReqTypesValue,
} from '@orval/core';
import {
  generateVerbsOptions,
  GetterPropType,
  getResponse,
  OutputClient,
  OutputHttpClient,
} from '@orval/core';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  getAcceptResponseType,
  getAcceptTypeDefinition,
  getOnlyAccept,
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
        originalSchema: { type: 'string' },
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
    [
      'JSON and a text type with an object schema',
      makeVerbOptions({
        response: success('application/json', {
          contentType: 'application/xml',
          originalSchema: { type: 'object' },
        }),
      }),
    ],
  ])('leaves out an operation with %s', (_name, verbOptions) => {
    expect(getResponseAccept(verbOptions, angularContext)).toBeUndefined();
  });

  // Core records a response without `content` as `application/json`.
  describe('next to a response without a body (#4974)', () => {
    const empty = {
      key: '204',
      value: 'void',
      contentType: 'application/json',
      originalSchema: undefined,
    };
    const text = { value: 'string', contentType: 'text/plain' };
    const image = { value: 'Blob', contentType: 'image/png' };

    it.each([
      ['text', success(text, empty)],
      ['text on a 201', success({ ...text, key: '201' }, empty)],
      [
        'a named string',
        success({ ...text, value: 'Name', isStringAlias: true }, empty),
      ],
      ['an image', { ...success(image, empty), isBlob: true }],
    ])('leaves out %s', (_name, response) => {
      const verbOptions = makeVerbOptions({ response });

      expect(getResponseAccept(verbOptions, angularContext)).toBeUndefined();
      expect(getOnlyAccept(verbOptions, angularContext)).toBeUndefined();
    });

    // The import would be unused, which `noUnusedLocals` reports.
    it.each([
      ['with a branded type', { useBrandedTypes: true }, false, [], []],
      ['for a binary body', {}, true, [], []],
      ['that the type names', {}, false, [], ['Name']],
      [
        'that an error uses',
        { useBrandedTypes: true },
        false,
        ['Name'],
        ['Name'],
      ],
    ])(
      'imports a named string %s only when the file uses it',
      async (_name, override, isBlob, errors, expected) => {
        const nameImport = { name: 'Name' };
        const response = success(
          {
            ...text,
            value: 'Name',
            isStringAlias: true,
            imports: [nameImport],
          },
          empty,
        );
        const { imports } = await generateQuery(
          makeVerbOptions({
            response: {
              ...response,
              isBlob,
              imports: [nameImport],
              definition: { success: 'Name | void', errors: 'unknown' },
              types: {
                ...response.types,
                errors: errors.map(() => ({
                  ...response.types.success[0],
                  key: '400',
                })),
              },
            },
          }),
          createTestGeneratorOptions({
            route: '/report',
            pathRoute: '/report',
            context: {
              output: {
                client: OutputClient.ANGULAR_QUERY,
                httpClient: OutputHttpClient.ANGULAR,
                override,
              },
            },
          }),
          OutputClient.ANGULAR_QUERY,
        );

        expect(
          imports.flatMap(({ name }) => (name === 'Name' ? [name] : [])),
        ).toEqual(expected);
      },
    );

    it.each<[string, OpenApiResponseObject['content']]>([
      ['text', { 'text/plain': { schema: { type: 'string' } } }],
      ['an image', { 'image/png': {} }],
    ])('offers %s and JSON without a schema', (_name, content) => {
      const response = getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: { ...content, 'application/json': {} },
          },
          '204': { description: 'empty' },
        },
        operationName: 'report',
        context: angularContext,
      });
      const accept = getResponseAccept(
        makeVerbOptions({ response }),
        angularContext,
      );

      expect(accept?.responseTypes.size).toBe(2);
      expect(accept?.defaultContentType).toBe('application/json');
    });

    const csv = { value: 'string', contentType: 'text/csv' };

    it.each([
      ['text', success(text, empty), ['text/plain', 'application/json']],
      [
        'several text types',
        success(text, csv, empty),
        ['text/plain', 'text/csv', 'application/json'],
      ],
      [
        'an image',
        { ...success(image, empty), isBlob: true },
        ['image/png', 'application/json'],
      ],
    ])(
      'offers %s and untyped JSON for a response without declaredSuccess',
      (_name, response, contentTypes) => {
        const accept = getResponseAccept(
          makeVerbOptions({ response: { ...response, hasUntypedJson: true } }),
          angularContext,
        );

        expect([...(accept?.responseTypes.keys() ?? [])]).toEqual(contentTypes);
        expect(accept?.defaultContentType).toBe('application/json');
      },
    );

    it('reads text with a JSON parameter as text', () => {
      const profiled = {
        value: 'string',
        contentType: 'text/plain; profile=json',
      };
      const accept = getResponseAccept(
        makeVerbOptions({ response: success(profiled, csv, empty) }),
        angularContext,
      );

      expect(accept?.responseTypes.get(profiled.contentType)).toBe('text');
    });

    const pdf = { value: 'Blob', contentType: 'application/pdf' };
    const several: [
      name: string,
      types: Partial<ResReqTypesValue>[],
      responseTypes: Record<string, string>,
      returnType: string,
    ][] = [
      [
        'text',
        [text, csv],
        { 'text/plain': 'text', 'text/csv': 'text' },
        'string | void',
      ],
      [
        'a named string and text',
        [{ ...csv, value: 'Name' }, text],
        { 'text/csv': 'text', 'text/plain': 'text' },
        'string | void',
      ],
      [
        'text and an image',
        [text, image],
        { 'text/plain': 'text', 'image/png': 'blob' },
        'string | Blob | void',
      ],
      [
        'binary',
        [image, pdf],
        { 'image/png': 'blob', 'application/pdf': 'blob' },
        'Blob | void',
      ],
      [
        'the media types of a $ref response',
        [{ ...image, additionalRepresentations: [text] }],
        { 'image/png': 'blob', 'text/plain': 'text' },
        'Blob | string | void',
      ],
      ...['json', 'ndjson'].map((profile): (typeof several)[number] => [
        `text with the profile ${profile}`,
        [{ ...text, contentType: `text/plain; profile=${profile}` }, csv],
        { [`text/plain; profile=${profile}`]: 'text', 'text/csv': 'text' },
        'string | void',
      ]),
      [
        'ndjson with a parameter that mentions JSON',
        [{ ...text, contentType: 'application/x-ndjson; profile=json' }, text],
        { 'application/x-ndjson; profile=json': 'text', 'text/plain': 'text' },
        'string | void',
      ],
    ];

    describe.each(several)('with %s', (_name, types, responseTypes, type) => {
      it.each(['201', '204', '205', '2XX'])(
        'offers only the declared media types next to a %s',
        (key) => {
          const accept = getResponseAccept(
            makeVerbOptions({
              response: success(...types, { ...empty, key }),
            }),
            angularContext,
          );

          expect(Object.fromEntries(accept?.responseTypes ?? [])).toEqual(
            responseTypes,
          );
          expect(accept?.defaultContentType).toBe(types[0].contentType);
        },
      );

      it('returns what HttpClient returns, or void', async () => {
        const nameImport = { name: 'Name' };
        const response = success(
          ...types.map((item) => ({ ...item, imports: [nameImport] })),
          empty,
        );
        const { implementation, imports } = await generateQuery(
          makeVerbOptions({
            response: {
              ...response,
              imports: [nameImport],
              definition: { success: 'Name | void', errors: 'unknown' },
            },
          }),
          createTestGeneratorOptions({
            route: '/report',
            pathRoute: '/report',
            context: {
              output: {
                client: OutputClient.ANGULAR_QUERY,
                httpClient: OutputHttpClient.ANGULAR,
              },
            },
          }),
          OutputClient.ANGULAR_QUERY,
        );

        expect(implementation).toContain(`): Promise<${type}> =>`);
        expect(implementation).not.toContain('application/json');
        expect(imports).not.toContainEqual(expect.objectContaining(nameImport));
      });
    });

    it.each([
      [
        'of a vendor type',
        success(
          text,
          csv,
          { value: 'Item', contentType: 'application/vnd.item+json' },
          empty,
        ),
      ],
      ...[
        'application/json; profile=ndjson',
        'application/vnd.ndjson-service+json',
      ].map((contentType): [string, typeof jsonOrText] => [
        `as ${contentType}`,
        success(text, { value: 'Item', contentType }, empty),
      ]),
    ])('still defaults to JSON %s next to text', (_name, response) => {
      const accept = getResponseAccept(
        makeVerbOptions({ response }),
        angularContext,
      );

      expect(accept?.responseTypes.get(accept.defaultContentType)).toBe('json');
    });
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
    [['text/plain', 'application/nd-json'], 'text/plain'],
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
    [{ contentType: 'application/x-ndjson; profile=json' }, 'text'],
    [{ contentType: 'Application/ND-JSON ; charset=utf-8' }, 'text'],
    [{ contentType: 'application/vnd.item+ndjson' }, 'text'],
    [{ contentType: 'application/vnd.acme_ndjson' }, 'text'],
    [{ contentType: 'application/vnd.acme_nd-json' }, 'text'],
    [{ contentType: 'application/vnd.acmendjson' }, 'text'],
    [{ contentType: 'application/vnd.acme.ndjson.v1' }, 'text'],
    [{ contentType: 'application/ndjson-seq' }, 'text'],
    [{ contentType: 'application/x-ndjson+gzip' }, 'text'],
    [{ contentType: 'text/plain; profile=ndjson' }, 'text'],
    [{ contentType: 'text/plain; profile=json' }, 'text'],
    // JSON whose name or parameter only mentions ndjson.
    [{ contentType: 'application/json; profile=ndjson' }, 'json'],
    [{ contentType: 'application/vnd.ndjson-service+json' }, 'json'],
    [{ contentType: 'application/vnd.command-json' }, 'json'],
    [
      { contentType: 'application/yaml', originalSchema: { type: 'string' } },
      'text',
    ],
    [
      {
        contentType: 'text/plain',
        originalSchema: { enum: ['up', 'down'], type: 'string' },
      },
      'text',
    ],
    [
      {
        contentType: 'text/plain',
        originalSchema: { $ref: '#/components/schemas/Note' },
      },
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
    [
      {
        contentType: 'text/csv',
        originalSchema: { $ref: '#/components/schemas/File' },
      },
      'blob',
    ],
    // The value that `HttpClient` returns for these contradicts the type.
    [
      { contentType: 'application/xml', originalSchema: { type: 'object' } },
      undefined,
    ],
    [{ contentType: 'text/plain', originalSchema: undefined }, undefined],
    [
      {
        contentType: 'text/plain',
        originalSchema: { $ref: '#/components/schemas/Item' },
      },
      undefined,
    ],
    [
      {
        contentType: 'text/plain',
        originalSchema: { type: 'string', format: 'date' },
      },
      undefined,
    ],
    [
      {
        contentType: 'application/vnd.unknown',
        originalSchema: { type: 'object' },
      },
      undefined,
    ],
  ] as const)('reads %j as %s', (type, responseType) => {
    expect(
      getResponseAccept(
        makeVerbOptions({
          response: success(
            'application/json',
            'application/pdf',
            type as Partial<ResReqTypesValue>,
          ),
        }),
        createTestContextSpec({
          output: {
            httpClient: OutputHttpClient.ANGULAR,
            override: { useDates: true },
          },
          spec: {
            components: {
              schemas: {
                Note: { type: 'string' },
                File: { type: 'string', format: 'binary' },
                Item: { type: 'object' },
              },
            },
          },
        }),
      )?.responseTypes.get(type.contentType),
    ).toBe(responseType);
  });

  it('leaves out a media type that one of the statuses types as an object', () => {
    const accept = getResponseAccept(
      makeVerbOptions({
        response: success('application/json', 'text/csv', 'text/plain', {
          key: '201',
          contentType: 'text/plain',
          originalSchema: { type: 'object' },
        }),
      }),
      angularContext,
    );

    expect([...(accept?.responseTypes.keys() ?? [])]).toEqual([
      'application/json',
      'text/csv',
    ]);
  });

  it.each([
    [{ allOf: [{ type: 'string' }, { maxLength: 10 }] }, 'text'],
    [{ $ref: '#/components/schemas/Short' }, 'text'],
    [{ anyOf: [{ type: 'string' }, { type: 'null' }] }, 'text'],
    [{ oneOf: [{ const: 'up' }, { enum: ['down', null] }] }, 'text'],
    [{ allOf: [{ $ref: '#/components/schemas/File' }] }, 'blob'],
    [{ allOf: [{ $ref: '#/components/schemas/Loop' }] }, 'text'],
    [
      {
        allOf: [
          { type: 'string' },
          { anyOf: [{ minLength: 1 }, { pattern: '^$' }] },
        ],
      },
      'text',
    ],
    [{ maxLength: 10 }, undefined],
    [{ allOf: [{ maxLength: 10 }] }, undefined],
    [{ oneOf: [{ type: 'string' }, { type: 'number' }] }, undefined],
    [{ oneOf: [{ type: 'string' }, {}] }, undefined],
    [{ anyOf: [{ type: 'string' }, { type: 'object' }] }, undefined],
    [{ allOf: [{ type: 'string', format: 'date' }] }, undefined],
    [{ enum: ['up', 1] }, undefined],
    [{ const: 1 }, undefined],
    [{ allOf: [{ type: 'string' }, { properties: {} }] }, undefined],
  ])('reads text/plain with the schema %j as %s', (schema, responseType) => {
    expect(
      getResponseAccept(
        makeVerbOptions({
          response: success('application/json', 'application/pdf', {
            contentType: 'text/plain',
            originalSchema: schema as ResReqTypesValue['originalSchema'],
          }),
        }),
        createTestContextSpec({
          output: {
            httpClient: OutputHttpClient.ANGULAR,
            override: { useDates: true },
          },
          spec: {
            components: {
              schemas: {
                Short: { allOf: [{ type: 'string' }, { maxLength: 10 }] },
                File: { type: 'string', format: 'binary' },
                Loop: {
                  allOf: [
                    { type: 'string' },
                    { $ref: '#/components/schemas/Loop' },
                  ],
                },
              },
            },
          },
        }),
      )?.responseTypes.get('text/plain'),
    ).toBe(responseType);
  });

  describe('with schemas that share their parts', () => {
    // `S0` is a string, and every next schema refers to the previous one twice.
    const shareParts = (depth: number, first: object = {}) => {
      let reads = 0;
      const schemas: Record<string, OpenApiSchemaObject> = {
        S0: {
          ...first,
          get type() {
            if (++reads > 1000) throw new Error('S0 is read too often');
            return Object.hasOwn(first, 'allOf') ? undefined : 'string';
          },
        },
      };
      for (let index = 1; index <= depth; index++) {
        const $ref = `#/components/schemas/S${index - 1}`;
        schemas[`S${index}`] = { allOf: [{ $ref }, { $ref }] };
      }
      const context = createTestContextSpec({
        output: { httpClient: OutputHttpClient.ANGULAR },
      });
      context.spec = { ...context.spec, components: { schemas } };
      return {
        context,
        originalSchema: {
          $ref: `#/components/schemas/S${depth}`,
        } as ResReqTypesValue['originalSchema'],
        getReads: () => reads,
      };
    };

    it.each([
      ['a string', {}],
      [
        'a string that contains the whole',
        { allOf: [{ type: 'string' }, { $ref: '#/components/schemas/S40' }] },
      ],
    ])(
      'does not read a shared schema again when they start with %s',
      (_name, first) => {
        const { context, originalSchema } = shareParts(40, first);

        expect(
          getResponseAccept(
            makeVerbOptions({
              response: success('application/json', 'application/pdf', {
                contentType: 'text/plain',
                originalSchema,
              }),
            }),
            context,
          )?.responseTypes.get('text/plain'),
        ).toBe('text');
      },
    );

    it('reads a schema again that it first met inside a cycle', () => {
      const whole = { $ref: '#/components/schemas/Whole' };
      const part = { $ref: '#/components/schemas/Part' };

      expect(
        getResponseAccept(
          makeVerbOptions({
            response: success(
              { contentType: 'application/json', originalSchema: whole },
              { contentType: 'text/plain', originalSchema: part },
            ),
          }),
          createTestContextSpec({
            output: { httpClient: OutputHttpClient.ANGULAR },
            spec: {
              components: {
                schemas: {
                  Whole: { allOf: [part, { type: 'string' }] },
                  Part: { allOf: [whole] },
                },
              },
            },
          }),
        )?.responseTypes.get('text/plain'),
      ).toBe('text');
    });

    it.each([
      ['after', ['application/json', 'text/plain']],
      ['before', ['text/plain', 'application/json']],
    ] as const)(
      'offers a text type in a cycle when it comes %s the JSON type',
      (_name, order) => {
        const whole = { $ref: '#/components/schemas/Whole' };
        const part = { $ref: '#/components/schemas/Part' };
        const schemas = { 'application/json': whole, 'text/plain': part };

        expect(
          getResponseAccept(
            makeVerbOptions({
              response: success(
                ...order.map((contentType) => ({
                  contentType,
                  originalSchema: schemas[contentType],
                })),
              ),
            }),
            createTestContextSpec({
              output: { httpClient: OutputHttpClient.ANGULAR },
              spec: {
                components: {
                  schemas: {
                    Whole: { allOf: [{ type: 'string' }, part] },
                    Part: { anyOf: [{ type: 'string' }, whole] },
                  },
                },
              },
            }),
          )?.responseTypes.get('text/plain'),
        ).toBe('text');
      },
    );

    it('does not read the schemas of an operation with one media type', () => {
      const { context, originalSchema, getReads } = shareParts(1);
      const type = { contentType: 'application/json', originalSchema };

      expect(
        getResponseAccept(
          makeVerbOptions({ response: success(type, { ...type, key: '201' }) }),
          context,
        ),
      ).toBeUndefined();
      expect(getReads()).toBe(0);
    });
  });

  describe('with a JSON media type that one status declares as binary', () => {
    const ambiguous = {
      key: '201',
      contentType: 'application/json',
      originalSchema: { type: 'string', format: 'binary' },
    } as const;

    it('takes the default from the offered media types', () => {
      const accept = getResponseAccept(
        makeVerbOptions({
          response: success(
            'application/json',
            'text/plain',
            'application/vnd.item+json',
            ambiguous,
          ),
        }),
        angularContext,
      );

      expect([...(accept?.responseTypes.keys() ?? [])]).toEqual([
        'text/plain',
        'application/vnd.item+json',
      ]);
      expect(accept?.defaultContentType).toBe('application/vnd.item+json');
    });

    it('leaves the type out when the binary status comes first', () => {
      expect(
        getOnlyAccept(
          makeVerbOptions({
            response: success(
              { ...ambiguous, key: '200' },
              { key: '201', contentType: 'application/json' },
              { key: '201', contentType: 'text/plain' },
            ),
          }),
          angularContext,
        ),
      ).toEqual({ value: "'text/plain'", responseType: 'text' });
    });

    it('reads the body as the only offered media type', () => {
      expect(
        getOnlyAccept(
          makeVerbOptions({
            response: success('application/json', 'text/plain', ambiguous),
          }),
          angularContext,
        ),
      ).toEqual({ value: "'text/plain'", responseType: 'text' });
    });
  });

  it('keeps every media type without JSON, whose types HttpClient decides', () => {
    const accept = getResponseAccept(
      makeVerbOptions({
        response: success('text/plain', {
          contentType: 'application/xml',
          originalSchema: { type: 'object' },
        }),
      }),
      angularContext,
    );

    expect([...(accept?.responseTypes.keys() ?? [])]).toEqual([
      'text/plain',
      'application/xml',
    ]);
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

describe('angular-query output for what the spec declares (#5069)', () => {
  const item = { schema: { $ref: '#/components/schemas/Item' } };
  const text = { schema: { type: 'string' as const } };
  const ok = (content: NonNullable<OpenApiResponseObject['content']>) => ({
    description: 'ok',
    content,
  });
  const zod = { path: './model', type: 'zod' as const, splitByTags: false };

  const generateReport = async (
    responses: OpenApiResponsesObject,
    {
      contentType,
      schemas,
      useDatesTransform = false,
      withMutator = false,
      transform = (response) => response,
      components,
    }: {
      contentType?: OverrideOutputContentType;
      schemas?: typeof zod;
      useDatesTransform?: boolean;
      withMutator?: boolean;
      /** What `override.transformer` makes of the response. */
      transform?: (
        response: GeneratorVerbOptions['response'],
      ) => GeneratorVerbOptions['response'];
      components?: Record<string, OpenApiResponseObject>;
    } = {},
  ) => {
    const options = createTestGeneratorOptions({
      route: '/report',
      pathRoute: '/report',
      context: {
        output: {
          client: OutputClient.ANGULAR_QUERY,
          httpClient: OutputHttpClient.ANGULAR,
          ...(schemas && { schemas }),
          override: {
            contentType,
            useDates: useDatesTransform,
            useDatesTransform,
            query: {
              runtimeValidation: { enabled: !!schemas, strategy: 'throw' },
            },
            transformer: (verbOptions) => ({
              ...verbOptions,
              ...(withMutator && { mutator }),
              response: transform(verbOptions.response),
            }),
          },
        },
        spec: {
          components: {
            schemas: {
              Item: {
                type: 'object',
                properties: { at: { type: 'string', format: 'date-time' } },
              },
              Other: { type: 'object' },
            },
            responses: {
              Empty: { description: 'empty', content: {} },
              NoContent: { description: 'empty' },
              ...components,
            },
          },
        },
      },
    });
    const [verbOptions] = await generateVerbsOptions({
      verbs: { get: { operationId: 'report', responses } },
      input: { target: '', override: {}, unsafeDisableValidation: false },
      output: options.context.output,
      route: '/report',
      pathRoute: '/report',
      context: options.context,
    });
    const { implementation, imports } = await generateQuery(
      verbOptions,
      options,
      OutputClient.ANGULAR_QUERY,
    );
    return { implementation, imports: imports.map(({ name }) => name) };
  };

  it('imports a type that only the date conversion names', async () => {
    const { implementation, imports } = await generateReport(
      {
        '200': ok({
          'application/json': {},
          'application/vnd.x+json': item,
          'text/plain': text,
        }),
      },
      { useDatesTransform: true },
    );

    expect(implementation).toContain('): Promise<unknown> =>');
    expect(implementation).toContain('data as Item');
    expect(imports).toContain('Item');
  });

  it.each<[string, OverrideOutputContentType | undefined]>([
    ['that the filter drops', { include: ['application/vnd.x+json'] }],
    ['without a filter', undefined],
  ])('validates a body next to a 204 %s', async (_name, contentType) => {
    const { implementation, imports } = await generateReport(
      {
        '200': ok({ 'application/vnd.x+json': item }),
        '204': { description: 'empty' },
      },
      { contentType, schemas: zod },
    );

    expect(implementation).toContain('): Promise<ItemOutput | void> =>');
    expect(implementation).toContain("observe: 'response'");
    expect(implementation).toContain(
      '.pipe(map(({ status, body: data }) => status !== 204 ? Item.parse(data) : data as ItemOutput | void))',
    );
    expect(imports).toEqual(expect.arrayContaining(['Item', 'ItemOutput']));
  });

  it('validates by the status under a 2XX range', async () => {
    const empty = { description: 'empty' };
    const responses: OpenApiResponsesObject[] = [
      { '2XX': ok({ 'application/json': item }), '204': empty },
      { '200': ok({ 'application/json': item }), '2XX': empty },
      {
        '200': ok({ 'application/json': item }),
        '201': ok({ 'application/json': item }),
        '2XX': empty,
      },
    ];
    const conditions = await Promise.all(
      responses.map(
        async (it) =>
          /data }\) => (.*?) \? Item\.parse/.exec(
            (await generateReport(it, { schemas: zod })).implementation,
          )?.[1],
      ),
    );

    expect(conditions).toEqual([
      'status !== 204',
      'status === 200',
      '(status === 200 || status === 201)',
    ]);
  });

  it('converts the dates of a body before it validates it', async () => {
    const { implementation } = await generateReport(
      {
        '200': ok({ 'application/json': item }),
        '204': { description: 'empty' },
      },
      { schemas: zod, useDatesTransform: true },
    );

    expect(implementation).toContain(
      'status !== 204 ? Item.parse(deserializeReportResponse(data as unknown as Item | void)) : data as ItemOutput | void',
    );
  });

  it.each<[string, OpenApiResponsesObject, string]>([
    ['JSON', { '201': ok({ 'application/json': {} }) }, 'status !== 201'],
    [
      'another JSON media type',
      { '201': ok({ 'application/vnd.y+json': {} }) },
      'status !== 201',
    ],
    [
      'JSON, and a 204',
      {
        '201': ok({ 'application/json': {} }),
        '204': { description: 'empty' },
      },
      'status !== 201 && status !== 204',
    ],
  ])(
    'does not validate a status that has no schema for %s',
    async (_name, responses, condition) => {
      const { implementation } = await generateReport(
        {
          '200': ok({ 'application/json': item, 'application/vnd.x+json': {} }),
          ...responses,
        },
        { schemas: zod },
      );

      expect(implementation).toContain('): Promise<unknown> =>');
      expect(implementation).toContain(
        `=> $accept === 'application/json' && ${condition} ? Item.parse(data) : data))`,
      );
    },
  );

  it('validates several JSON media types next to a 204', async () => {
    const { implementation } = await generateReport(
      {
        '200': ok({
          'application/json': item,
          'application/vnd.x+json': item,
          'application/vnd.y+json': {},
        }),
        '204': { description: 'empty' },
      },
      { schemas: zod },
    );

    expect(implementation).toContain(
      "=> ($accept === 'application/json' || $accept === 'application/vnd.x+json') && status !== 204 ? Item.parse(data) : data))",
    );
  });

  // A server can ignore `Accept`.
  it.each([
    ['validates', false, 'data'],
    [
      'converts and validates',
      true,
      'deserializeReportResponse(data as unknown as Item)',
    ],
  ])(
    '%s a status whose JSON all has a schema for any media type',
    async (_name, useDatesTransform, body) => {
      const { implementation } = await generateReport(
        {
          '200': ok({ 'application/json': item }),
          '201': ok({ 'application/vnd.y+json': {} }),
        },
        { schemas: zod, useDatesTransform },
      );

      expect(implementation).toContain(
        `=> status !== 201 ? Item.parse(${body}) : data))`,
      );
    },
  );

  it('converts dates only for the status with a schema', async () => {
    const { implementation } = await generateReport(
      {
        '200': ok({ 'application/json': item }),
        '201': ok({ 'application/json': {} }),
        '204': { description: 'empty' },
      },
      { schemas: zod, useDatesTransform: true },
    );

    expect(implementation).toContain(
      'Item.parse(deserializeReportResponse(data as unknown as Item | void)) : data as ItemOutput | void',
    );
  });

  it('keeps the request of an operation that does not need the status', async () => {
    const itemResponse = { '200': ok({ 'application/json': item }) };
    for (const responses of [
      itemResponse,
      { ...itemResponse, '201': ok({ 'application/json': {} }) },
    ] as OpenApiResponsesObject[]) {
      const { implementation } = await generateReport(responses, {
        schemas: zod,
      });

      expect(implementation).toContain(
        'http.get<ItemOutput>(url).pipe(map(data => Item.parse(data)))',
      );
    }
  });

  describe('validates a $ref response with the schema of the media type', () => {
    const report = { '200': { $ref: '#/components/responses/Report' } };
    const other = { schema: { $ref: '#/components/schemas/Other' } };

    it.each<[string, NonNullable<OpenApiResponseObject['content']>, string]>([
      [
        'next to text and JSON without a schema',
        {
          'text/plain': text,
          'application/json': item,
          'application/vnd.x+json': {},
        },
        "$accept === 'application/json' ? $response.pipe(map(data => Item.parse(data))) : $response",
      ],
      [
        'next to text',
        { 'application/json': item, 'text/plain': text },
        "$responseType === 'json' ? $response.pipe(map(data => Item.parse(data))) : $response",
      ],
      [
        'for each JSON media type',
        { 'application/json': item, 'application/vnd.x+json': other },
        ".pipe(map((data) => $accept === 'application/json' ? Item.parse(data) : Other.parse(data)))",
      ],
      [
        'of an array',
        {
          'application/json': { schema: { type: 'array', items: item.schema } },
          'text/plain': text,
        },
        'zod.array(Item).parse(data)',
      ],
      [
        'unless that schema has no name',
        {
          'application/json': { schema: { type: 'object' } },
          'text/plain': text,
        },
        'Report.parse(data)',
      ],
    ])('%s', async (_name, content, expected) => {
      const { implementation, imports } = await generateReport(report, {
        schemas: zod,
        components: { Report: ok(content) },
      });

      expect(implementation).toContain(expected);
      for (const name of ['Item', 'Other', 'Report']) {
        expect(imports.includes(name)).toBe(
          new RegExp(String.raw`\b${name}\b`).test(implementation),
        );
      }
    });
  });

  it('validates a filtered $ref response with the schema of every media type', async () => {
    const { implementation } = await generateReport(
      { '200': { $ref: '#/components/responses/Report' } },
      {
        schemas: zod,
        contentType: { include: ['application/json'] },
        components: {
          Report: ok({ 'application/json': item, 'text/plain': text }),
        },
      },
    );

    expect(implementation).toContain('map(data => Report.parse(data))');
  });

  it('converts the dates of the JSON body that a caller asks for', async () => {
    const { implementation } = await generateReport(
      {
        '200': { $ref: '#/components/responses/Report' },
        '204': { description: 'empty' },
      },
      {
        schemas: zod,
        useDatesTransform: true,
        components: {
          Report: ok({
            'text/plain': text,
            'application/json': item,
            'application/vnd.x+json': {
              schema: { $ref: '#/components/schemas/Other' },
            },
          }),
        },
      },
    );

    expect(implementation).toContain(
      "$accept === 'application/json' && status !== 204 ? Item.parse(deserializeReportResponse(data as unknown as Report | void, $accept))",
    );
    expect(implementation).toContain('Other.parse(deserializeReportResponse(');
  });

  it('uses the received media type for dates without validation', async () => {
    const { implementation } = await generateReport(
      { '200': { $ref: '#/components/responses/Report' } },
      {
        useDatesTransform: true,
        components: {
          Report: ok({
            'text/plain': text,
            'application/json': item,
            'application/vnd.x+json': {
              schema: { $ref: '#/components/schemas/Other' },
            },
          }),
        },
      },
    );

    expect(implementation).toContain(
      'deserializeReportResponse(data as Report, $contentType)',
    );
  });

  it('uses a positive status guard when a default response is present', async () => {
    const { implementation } = await generateReport(
      {
        '200': ok({ 'application/json': item }),
        '204': { description: 'empty' },
        default: { description: 'fallback' },
      },
      { schemas: zod },
    );

    expect(implementation).toContain('status === 200 ? Item.parse(data)');
    expect(implementation).not.toContain('status !== 204');
  });

  it('omits an unused $ref 204 import even when the operation doc mentions its name', async () => {
    const response = getResponse({
      responses: {
        '200': ok({ 'application/json': item }),
        '204': { $ref: '#/components/responses/Empty' },
      },
      operationName: 'report',
      context: createTestContextSpec({
        spec: {
          components: {
            schemas: {
              Item: {
                type: 'object',
                properties: { id: { type: 'string' } },
              },
            },
            responses: { Empty: { description: 'empty' } },
          },
        },
      }),
    });
    const name = response.types.success.find(({ key }) => key === '204')?.value;
    expect(name).toBeTruthy();
    expect(response.imports.map((entry) => entry.name)).toContain(name);
    const { implementation, imports } = await generateQuery(
      makeVerbOptions({
        doc: `/** Returns ${name} on 204 */\n`,
        response,
        override: { query: { useQuery: true, signal: true } },
      }),
      createTestGeneratorOptions({
        route: `/${name}`,
        pathRoute: `/${name}`,
        output: '/workspace/endpoints.ts',
        context: {
          output: {
            client: OutputClient.ANGULAR_QUERY,
            httpClient: OutputHttpClient.ANGULAR,
          },
        },
      }),
      OutputClient.ANGULAR_QUERY,
    );

    expect(implementation).toContain('Promise<Item | void>');
    expect(imports.map(({ name }) => name)).not.toContain(name);
  });

  it('returns unknown next to a 204 when the filter drops every body', async () => {
    const { implementation } = await generateReport(
      {
        '200': ok({ 'application/json': item }),
        '204': { description: 'empty' },
      },
      { contentType: { include: ['text/plain'] } },
    );

    expect(implementation).toContain('): Promise<unknown> =>');
  });

  // `HttpClient` can read these as JSON only when there is no choice.
  it.each(['*/*', 'application/x-ndjson'])(
    'keeps the type of %s next to a media type without a schema',
    async (contentType) => {
      for (const other of ['application/json', 'text/html']) {
        const { implementation } = await generateReport(
          { '200': ok({ [contentType]: item }), '201': ok({ [other]: {} }) },
          { schemas: zod },
        );

        expect(implementation).toContain(
          'http.get<ItemOutput>(url).pipe(map(data => Item.parse(data)))',
        );
      }
    },
  );

  it.each([
    ['validates', false, ''],
    [
      'converts and validates',
      true,
      '.pipe(map((data) => deserializeReportResponse(data as unknown as Item)))',
    ],
  ])(
    '%s only the JSON that has a schema',
    async (_name, useDatesTransform, conversion) => {
      const { implementation } = await generateReport(
        {
          '200': ok({ 'application/json': item, 'application/vnd.x+json': {} }),
        },
        { schemas: zod, useDatesTransform },
      );

      expect(implementation).toContain('): Promise<unknown> =>');
      expect(implementation).toContain(
        `$accept === 'application/json' ? $response${conversion}.pipe(map(data => Item.parse(data))) : $response`,
      );
    },
  );

  it.each<[string, OpenApiResponsesObject]>([
    [
      'another media type',
      {
        '200': ok({
          'application/json': item,
          'application/vnd.x+json': {},
          'text/plain': text,
        }),
      },
    ],
    [
      'the same media type on another status',
      {
        '200': ok({ 'application/json': {}, 'text/plain': text }),
        '201': ok({ 'application/json': item }),
      },
    ],
  ])(
    'returns unknown for JSON without a schema in %s',
    async (_name, responses) => {
      const { implementation } = await generateReport(responses);

      expect(implementation).toContain('): Promise<unknown> =>');
    },
  );

  it.each(['Empty', 'NoContent'])(
    'types a 204 that refers to %s as void',
    async (name) => {
      const responses = {
        '200': ok({ 'application/json': item }),
        '204': { $ref: `#/components/responses/${name}` },
      };

      for (const options of [{}, { schemas: zod }, { withMutator: true }]) {
        const { implementation, imports } = await generateReport(
          responses,
          options,
        );

        expect(implementation).toMatch(/<Item(Output)? \| void>/);
        expect(implementation).not.toContain(`${name}Response`);
        expect(imports).not.toContain(`${name}Response`);
      }
    },
  );

  describe('keeps the type that a transformer sets', () => {
    type Transform = NonNullable<
      NonNullable<Parameters<typeof generateReport>[1]>['transform']
    >;
    const toType =
      (type: string): Transform =>
      ({ definition, ...response }) => ({
        ...response,
        definition: { ...definition, success: type },
      });
    const dropNoContent: Transform = (response) => ({
      ...toType('Item')(response),
      types: {
        ...response.types,
        success: response.types.success.filter(({ key }) => key !== '204'),
      },
    });
    const itemResponse = { '200': ok({ 'application/json': item }) };
    const empty = { '204': { description: 'empty', content: {} } };
    const bare = { '204': { description: 'empty' } };

    it.each<[string, OpenApiResponsesObject, Transform, string]>([
      ['for only an empty content', empty, toType('string'), 'string'],
      [
        'next to an empty content',
        { ...itemResponse, ...empty },
        toType('Wrapped<Item>'),
        'Wrapped<Item>',
      ],
      ['without the 204', { ...itemResponse, ...bare }, dropNoContent, 'Item'],
      [
        'next to JSON without a schema',
        {
          '200': ok({ 'application/json': item, 'application/vnd.x+json': {} }),
        },
        toType('Wrapped<Item>'),
        'Wrapped<Item>',
      ],
    ])('%s', async (_name, responses, transform, type) => {
      for (const withMutator of [false, true]) {
        const { implementation } = await generateReport(responses, {
          transform,
          withMutator,
        });

        expect(implementation).toContain(
          withMutator ? `customClient<${type}>(` : `): Promise<${type}> =>`,
        );
      }
    });
  });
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
        output: '/workspace/endpoints.ts',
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

  describe('reads text next to a 204 as text (#5067)', () => {
    const next = (content: NonNullable<OpenApiResponseObject['content']>) =>
      generate({
        response: getResponse({
          responses: {
            '200': { description: 'ok', content },
            '204': { description: 'empty' },
          },
          operationName: 'report',
          context: angularContext,
        }),
      });

    it('with a JSON profile', async () => {
      const implementation = await next({
        'text/plain; profile=json': { schema: { type: 'string' } },
      });

      expect(implementation).toContain("responseType: 'text'");
      expect(implementation).not.toMatch(/accept|application\/json/i);
    });

    it('next to ndjson without a schema', async () => {
      const implementation = await next({
        'application/x-ndjson': {},
        'text/plain': { schema: { type: 'string' } },
      });

      expect(implementation).toContain(
        "export type ReportAccept = 'application/x-ndjson' | 'text/plain';",
      );
      expect(implementation).toContain(
        "const $accept = options?.accept ?? 'application/x-ndjson';",
      );
      expect(implementation).toContain(
        "http.get(url, { headers: { Accept: $accept }, responseType: 'text' })",
      );
      expect(implementation).toContain('): Promise<string | void> =>');
    });
  });

  describe('with the media types that the spec declares (#5069)', () => {
    type Content = NonNullable<OpenApiResponseObject['content']>;
    const text: Content = { 'text/plain': { schema: { type: 'string' } } };
    const vendor: Content = {
      'application/vnd.x+json': {
        schema: { $ref: '#/components/schemas/Item' },
      },
    };
    const item: Content = {
      'application/json': vendor['application/vnd.x+json'],
    };
    const bare: OpenApiResponseObject = { description: 'empty' };

    const respond = (
      content: Content,
      empty?: OpenApiResponseObject | OpenApiReferenceObject,
      { isRef = false, contentType }: RespondOptions = {},
    ) =>
      getResponse({
        responses: {
          '200': isRef
            ? { $ref: '#/components/responses/Report' }
            : { description: 'ok', content },
          ...(empty && { '204': empty }),
        },
        operationName: 'report',
        context: createTestContextSpec({
          output: { httpClient: OutputHttpClient.ANGULAR },
          spec: {
            components: {
              schemas: { Item: { type: 'object' }, Name: { type: 'string' } },
              responses: {
                Report: { description: 'ok', content },
                NoContent: { description: 'No content' },
              },
            },
          },
        }),
        contentType,
      });
    interface RespondOptions {
      isRef?: boolean;
      contentType?: OverrideOutputContentType;
    }

    it('offers no application/json next to vendor JSON, text and a 204', async () => {
      const implementation = await generate({
        response: respond({ ...vendor, ...text }, bare),
      });

      expect(implementation).toContain(
        "export type ReportAccept = 'application/vnd.x+json' | 'text/plain';",
      );
      expect(implementation).toContain(
        "const $accept = options?.accept ?? 'application/vnd.x+json';",
      );
      expect(implementation).not.toContain('application/json');
      expect(implementation).toContain('): Promise<Item | string | void> =>');
    });

    it('asks for vendor JSON next to a 204 without a choice', async () => {
      const implementation = await generate({
        response: respond(vendor, bare),
      });

      expect(implementation).toContain(
        "http.get<Item | void>(url, { headers: { Accept: 'application/vnd.x+json' } })",
      );
      expect(implementation).not.toMatch(/accept\?|application\/json/);
    });

    it.each([
      ['inline', false],
      ['behind a $ref', true],
    ])(
      'offers HTML without a schema next to text, %s',
      async (_name, isRef) => {
        const implementation = await generate({
          response: respond({ ...text, 'text/html': {} }, undefined, { isRef }),
        });

        expect(implementation).toContain(
          "export type ReportAccept = 'text/plain' | 'text/html';",
        );
        expect(implementation).toContain(
          "http.get(url, { headers: { Accept: $accept }, responseType: 'text' })",
        );
        expect(implementation).toContain('): Promise<string> =>');
      },
    );

    it.each([
      ['a $ref', { $ref: '#/components/responses/NoContent' }],
      ['an empty content', { description: 'empty', content: {} }],
    ])('adds void for a 204 with %s', async (_name, empty) => {
      const returnTypes = await Promise.all(
        [
          text,
          { ...text, 'text/csv': text['text/plain'] },
          { 'image/png': {} },
        ].map(
          async (content) =>
            /\): (Promise<.*?>) =>/.exec(
              await generate({ response: respond(content, empty) }),
            )?.[1],
        ),
      );

      expect(returnTypes).toEqual([
        'Promise<string | void>',
        'Promise<string | void>',
        'Promise<Blob | void>',
      ]);
    });

    it('adds void to a JSON type for a 204 with an empty content', async () => {
      const empty = { description: 'empty', content: {} };

      expect(await generate({ response: respond(item, empty) })).toContain(
        'http.get<Item | void>(url)',
      );
      expect(
        await generate({ response: respond(item, empty), mutator }),
      ).toContain('customClient<Item | void>(');
    });

    it('types a 204 with an empty content as void when nothing else is declared', async () => {
      const response = getResponse({
        responses: { '204': { description: 'empty', content: {} } },
        operationName: 'report',
        context: angularContext,
      });

      expect(await generate({ response })).toContain('http.get<void>(url)');
    });

    it('keeps the void of a 204 under a media type filter', async () => {
      const response = respond({ ...item, ...text }, bare, {
        contentType: { include: ['text/plain'] },
      });
      const implementation = await generate({ response });

      expect(implementation).toContain('): Promise<string | void> =>');
      expect(implementation).not.toMatch(/accept/i);
    });

    it('returns unknown when the default is JSON without a schema', async () => {
      const implementation = await generate({
        response: respond({ 'application/json': {}, ...text }),
      });

      expect(implementation).toContain(
        "const $accept = options?.accept ?? 'application/json';",
      );
      expect(implementation).toContain('): Promise<unknown> =>');
    });
  });

  it('passes the option to the request and to the query key', async () => {
    const implementation = await generate();

    expect(implementation).toContain(
      "const $accept = options?.accept ?? 'application/json';",
    );
    expect(implementation).toContain(
      "http.request('GET', url, { headers: { Accept: $accept }, responseType: $responseType })",
    );
    expect(implementation).toContain(
      'report(http, { signal, ...fetchOptions, accept: $accept })',
    );
    expect(implementation).toContain('const $accept = options?.accept;');
    expect(implementation).toContain('getReportQueryKey($accept)');
    expect(implementation).toContain(
      "...($accept && $accept !== 'application/json' ? [[{ $accept: $accept }]] : [])",
    );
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

  it('sends Accept next to the Content-Type of a useBigInt body', async () => {
    const jsonPost = {
      verb: 'post',
      body: {
        definition: 'Item',
        implementation: 'item',
        contentType: 'application/json',
        isOptional: false,
        imports: [],
        schemas: [],
        isBlob: false,
      },
      override: { useBigInt: true },
    } as unknown as Parameters<typeof makeVerbOptions>[0];
    const implementation = await generate(jsonPost);

    expect(implementation).toContain(
      "headers: new HttpHeaders({ 'Content-Type': 'application/json' }).set('Accept', $accept), responseType: $responseType, body: globalThis.JSON.stringify(item, ",
    );
    expect(implementation.match(/headers:/g)).toHaveLength(1);

    // A later entry of the same name wins, so a declared Content-Type stays.
    const withHeaders = await generate({
      ...jsonPost,
      headers: {
        schema: { name: 'ReportHeaders', model: '', imports: [] },
        deps: [],
        isOptional: true,
        paramNames: ['Content-Type'],
      },
    });
    expect(withHeaders.replaceAll(/\s+/g, ' ')).toMatch(
      /headers: new HttpHeaders\(\{ 'Content-Type': 'application\/json', \.\.\.Object\.fromEntries\(.*\) \}\)\.set\('Accept', \$accept\)/,
    );
  });

  it('takes only the media type when the query signal is off', async () => {
    const implementation = await generate({
      override: { query: { signal: false } },
    });

    expect(implementation).toContain('options?: { accept?: ReportAccept }\n');
    expect(implementation).toContain('report(http, { accept: $accept })');
    expect(implementation).toContain('return lastValueFrom(request$);');
    expect(implementation).not.toMatch(
      /AbortSignal|\.signal|\{ signal|fetchOptions/,
    );
  });

  it('passes no options when the query signal and the request options are off', async () => {
    const implementation = await generate({
      override: { requestOptions: false, query: { signal: false } },
    });

    expect(implementation).toContain('options?: { accept?: ReportAccept }\n');
    expect(implementation).toContain('=> report(http)');
    expect(implementation).not.toMatch(/AbortSignal|\.signal|\{ signal/);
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

  describe('with a declared Accept header parameter', () => {
    const headers = {
      schema: { name: 'ReportHeaders', model: '', imports: [] },
      deps: [],
      isOptional: true,
      paramNames: ['accept'],
    };
    const props = [
      {
        name: 'headers',
        definition: 'headers?: ReportHeaders',
        implementation: 'headers?: ReportHeaders',
        default: false,
        required: false,
        type: GetterPropType.HEADER,
      },
    ];
    const headerAccept =
      "(['application/json', 'text/plain'] as const).find((type) => type === headers?.accept?.toString())";

    it('uses one value for the request and the query key', async () => {
      const implementation = await generate({ headers, props });

      expect(implementation).toContain(
        `const $accept = options?.accept ?? ${headerAccept} ?? 'application/json';`,
      );
      expect(implementation).toContain(
        `const $accept = options?.accept ?? ${headerAccept} ?? 'application/json';\n\n  const queryKey`,
      );
      expect(implementation).toContain('getReportQueryKey($accept)');
      expect(implementation).toContain(
        '{ signal, ...fetchOptions, accept: $accept }',
      );
    });

    it('keys the hooks by the header without request options', async () => {
      const implementation = await generate({
        headers,
        props,
        override: { requestOptions: false },
      });

      expect(implementation).toContain(
        `const $accept = ${headerAccept} ?? 'application/json';`,
      );
      expect(implementation).toContain('getReportQueryKey($accept)');
      expect(implementation).toContain(
        'report(http, headers, { signal, accept: $accept })',
      );
    });

    it('keeps the only Accept there is, which decides how to read the body', async () => {
      const implementation = await generate({
        headers,
        props,
        response: success('application/json', {
          contentType: 'application/xml',
          originalSchema: { type: 'object' },
        }),
      });

      expect(implementation).toContain(".set('Accept', 'application/json')");
      expect(implementation).not.toContain('$accept');
    });
  });

  describe('with useDatesTransform', () => {
    const date = (name: string): Partial<ResReqTypesValue> => ({
      value: name,
      originalSchema: {
        type: 'object',
        properties: { [name]: { type: 'string', format: 'date-time' } },
      },
    });
    const generateWithDates = (
      types: Parameters<typeof success>,
      overrides: Parameters<typeof makeVerbOptions>[0] = {},
    ) =>
      generate({
        ...overrides,
        response: { ...success(...types), isBlob: true },
        override: { useDates: true, useDatesTransform: true },
      });

    it('converts the dates of JSON next to text and a binary type', async () => {
      const implementation = await generateWithDates([
        { ...date('created'), contentType: 'application/json' },
        'text/plain',
        'application/pdf',
      ]);

      expect(implementation).toContain(
        "$responseType === 'json' ? $response.pipe(map((data) => deserializeReportResponse(data as created))) : $response",
      );
      expect(implementation).toContain(
        'const deserializeReportResponse = (data: created): created =>',
      );
      expect(implementation).toContain('$dateAwareStructuralSharing');
    });

    it('converts each JSON schema and avoids the parameter names', async () => {
      const implementation = await generateWithDates(
        [
          { ...date('created'), contentType: 'application/json' },
          { ...date('updated'), contentType: 'application/vnd.b+json' },
        ],
        {
          props: [
            {
              name: 'deserializeReportResponse',
              definition: 'deserializeReportResponse: string',
              implementation: 'deserializeReportResponse: string',
              default: false,
              required: true,
              type: GetterPropType.PARAM,
            },
          ],
        },
      );

      expect(implementation).toContain(
        "return $contentType === 'application/json' ? deserializeReportResponse2(data as created) : deserializeReportResponse3(data as updated)",
      );
    });

    // Core takes the parameter for JSON, but the request reads the body as text.
    it('leaves out a deserializer when a $ref response has no JSON', async () => {
      const implementation = await generate({
        response: success({
          ...date('created'),
          contentType: 'text/plain; profile=json',
          additionalRepresentations: [{ contentType: 'text/csv' }],
        }),
        override: { useDates: true, useDatesTransform: true },
      });

      expect(implementation).toContain('Promise<string>');
      expect(implementation).not.toContain('deserialize');
    });

    // A schema-less JSON sibling in another media type must not suppress
    // the selected branch's deserializer (#5053).
    it('converts dates beside a schema-less problem+json sibling', async () => {
      const implementation = await generate({
        response: {
          ...success(
            { ...date('created'), contentType: 'application/json' },
            'text/plain',
          ),
          hasUntypedJson: true,
          untypedJsonMediaTypes: ['application/problem+json'],
        },
        override: { useDates: true, useDatesTransform: true },
      });

      expect(implementation).toContain(
        'const deserializeReportResponse = (data: created): created =>',
      );
    });

    // Media type names are case-insensitive, so a schema-less
    // `Application/JSON` sibling still suppresses conversion (#5053).
    it('leaves out a deserializer beside a schema-less Application/JSON sibling', async () => {
      const implementation = await generate({
        response: {
          ...success(
            { ...date('created'), contentType: 'application/json' },
            'text/plain',
          ),
          hasUntypedJson: true,
          untypedJsonMediaTypes: ['Application/JSON'],
        },
        override: { useDates: true, useDatesTransform: true },
      });

      expect(implementation).not.toContain('deserializeReportResponse');
    });

    it('leaves out a deserializer when JSON has no dates', async () => {
      expect(
        await generateWithDates(['application/json', 'application/pdf']),
      ).not.toContain('deserialize');
    });
  });

  it('reads the only media type left when it is not JSON', async () => {
    expect(
      await generate({
        response: success('application/json', 'text/plain', {
          key: '201',
          contentType: 'application/json',
          originalSchema: { type: 'string', format: 'binary' },
        }),
      }),
    ).toContain(
      "http.get(url, { headers: { Accept: 'text/plain' }, responseType: 'text' })",
    );
  });

  it('sends the default Accept when there is no choice', async () => {
    const implementation = await generate({
      response: success('application/json', {
        contentType: 'application/xml',
        originalSchema: { type: 'object' },
      }),
    });

    expect(implementation).toContain(
      "http.get<Item | string>(url, { headers: { Accept: 'application/json' } })",
    );
    expect(implementation).not.toMatch(/\$accept|ReportAccept|accept\?/);
  });

  describe('with a queryOptions mutator', () => {
    let workspace: string;
    beforeAll(async () => {
      workspace = await mkdtemp(path.join(tmpdir(), 'orval-accept-'));
    });
    afterAll(() => rm(workspace, { recursive: true }));

    const generateWithMutator = async (
      name: string,
      operationName = 'report',
      {
        parameters = 'options: { queryKey: unknown[] }',
        ...overrides
      }: Parameters<typeof makeVerbOptions>[0] & { parameters?: string } = {},
    ) => {
      const mutatorPath = path.join(workspace, `${name}.ts`);
      await writeFile(
        mutatorPath,
        `export const ${name} = (${parameters}) => options;`,
      );
      return generate({
        ...overrides,
        operationName,
        override: {
          query: {
            useInvalidate: true,
            useSetQueryData: true,
            useGetQueryData: true,
            queryOptions: { path: mutatorPath, name, default: false },
          },
        },
      });
    };

    it('invalidates the transformed key of every media type', async () => {
      const implementation = await generateWithMutator('appendTenant');

      expect(implementation).toContain(
        "const $queries = new Set((['application/json', 'text/plain'] as const).flatMap(($accept) =>",
      );
      expect(implementation).toContain(
        'findAll({ queryKey: appendTenant({ queryKey: getReportQueryKey($accept) }).queryKey })',
      );
      expect(implementation).toContain(
        'invalidateQueries({ predicate: (query) => $queries.has(query) }, options)',
      );
    });

    it('sets the data of every media type without an exact match', async () => {
      const implementation = await generateWithMutator('appendTenant');

      expect(implementation).toContain('if (!$exactMatch && !$accept) {');
      expect(implementation).toContain(
        '({ predicate: (query) => $queries.has(query) }, updater);\n    return;',
      );
      expect(implementation).toContain(
        '({ exact: $exactMatch, queryKey: appendTenant({ queryKey: getReportQueryKey($accept) }).queryKey }, updater);',
      );
    });

    it('reads the header in the helpers that take the headers', async () => {
      const withHeaders = {
        headers: {
          schema: { name: 'ReportHeaders', model: '', imports: [] },
          deps: [],
          isOptional: true,
          paramNames: ['Accept'],
        },
        props: [
          {
            name: 'headers',
            definition: 'headers?: ReportHeaders',
            implementation: 'headers?: ReportHeaders',
            default: false,
            required: false,
            type: GetterPropType.HEADER,
          },
        ],
      };
      // Without a match this is `undefined`, so a prefix match covers all types.
      const choice =
        "$accept: ReportAccept | undefined = (['application/json', 'text/plain'] as const).find((type) => type === headers?.Accept?.toString())) =>";

      const taking = await generateWithMutator('tenantByHeader', 'report', {
        ...withHeaders,
        parameters:
          'options: { queryKey: unknown[] }, properties: { headers?: object }',
      });
      expect(taking.split(choice)).toHaveLength(3);
      expect(taking).toContain('if (!$exactMatch && !$accept) {');

      const ignoring = await generateWithMutator(
        'tenantOnly',
        'report',
        withHeaders,
      );
      expect(ignoring).not.toContain(choice);
    });

    it('does not shadow an operation or a mutator', async () => {
      const operation = await generateWithMutator('appendTenant', '$accept');
      expect(operation).toContain('const $accept2 = options?.accept;');
      expect(operation).toContain('...fetchOptions, accept: $accept2 }');
      expect(operation).toContain('$accept2?: ReportAccept) => {');

      const mutator = await generateWithMutator('$queries');
      expect(mutator).toContain('const $queries2 = new Set(');
      expect(mutator).toContain('$queries2.has(query) }, options)');
      expect(mutator).toContain('$queries2.has(query) }, updater)');
    });
  });

  it('changes nothing for one media type', async () => {
    expect(
      await generate({ response: success('application/json') }),
    ).not.toMatch(/accept/i);
  });
});
