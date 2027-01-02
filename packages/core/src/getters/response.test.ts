import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import type {
  ContextSpec,
  OpenApiResponseObject,
  OpenApiResponsesObject,
  OpenApiSchemaObject,
  OverrideOutputContentType,
} from '../types';
import { getResponse } from './response';

const context: ContextSpec = createTestContextSpec({
  target: 'spec',
  spec: {
    components: {
      schemas: {
        CreateSubscriptionResponseDto: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
        },
        BaseError: {
          type: 'object',
          properties: {
            message: { type: 'string' },
          },
        },
        Pet: {
          type: 'object',
          properties: {
            name: { type: 'string' },
          },
        },
        Error: {
          type: 'object',
          properties: {
            message: { type: 'string' },
          },
        },
      },
    },
  },
  override: {
    formData: { arrayHandling: 'serialize', disabled: false },
    enumGenerationType: 'const',
  },
});

describe('getResponse', () => {
  describe('no-content response schemas', () => {
    it.each<[OverrideOutputContentType, boolean]>([
      [{ include: ['TEXT/PLAIN'] }, true],
      [{ include: ['application/json'] }, false],
      [{ exclude: ['text/plain'] }, false],
      [{ exclude: ['application/json'] }, true],
    ])(
      'filters a bodyless response by its declared media type (%j)',
      (filter, retained) => {
        const result = getResponse({
          responses: {
            200: {
              description: 'JSON payload',
              content: { 'application/json': { schema: { type: 'string' } } },
            },
            204: {
              description: 'No payload',
              content: { 'text/plain': { schema: { not: {} } } },
            },
          },
          operationName: 'updateItem',
          context,
          contentType: filter,
        });

        expect(
          result.types.success.find(({ key }) => key === '204')?.value,
        ).toBe(retained ? 'void' : undefined);
        expect(result.types.success.some(({ key }) => key === '200')).toBe(
          !retained,
        );
      },
    );

    it.each<OpenApiSchemaObject>([{ not: {} }, false])(
      'treats %j as an absent payload only for bodyless status codes',
      (schema) => {
        const response = {
          description: 'No payload',
          content: { 'application/json': { schema } },
        };
        const result = getResponse({
          responses: {
            200: response,
            204: response,
            205: response,
            304: response,
          },
          operationName: 'updateItem',
          context,
        });

        expect(result.types.success).toMatchObject([
          { key: '200', value: 'never', contentType: 'application/json' },
          { key: '204', value: 'void' },
          { key: '205', value: 'void' },
        ]);
        expect(result.types.errors).toMatchObject([
          { key: '304', value: 'void' },
        ]);
      },
    );

    it('resolves a no-content response referencing an impossible schema', () => {
      const result = getResponse({
        responses: { 204: { $ref: '#/components/responses/NoContent' } },
        operationName: 'updateItem',
        context: createTestContextSpec({
          target: 'spec',
          spec: {
            components: {
              schemas: { NoPayload: { not: {} } },
              responses: {
                NoContent: {
                  description: 'No content',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/NoPayload' },
                    },
                  },
                },
              },
            },
          },
        }),
      });

      expect(result.definition.success).toBe('void');
      expect(result.imports).toEqual([]);
    });
  });

  describe('primitive response schemas', () => {
    const jsonResponse = (schema: OpenApiSchemaObject) => ({
      description: 'Scalar response',
      content: { 'application/json': { schema } },
    });

    it.each<OpenApiSchemaObject>([
      { type: 'string', minLength: 2 },
      { type: 'integer', format: 'int64', minimum: 1 },
      { type: ['number', 'null'] },
      { type: 'boolean', enum: [true] },
      { type: ['string', 'null'], enum: ['ready', 'done', null] },
    ])(
      'retains the original schema in a named success response: %j',
      (schema) => {
        const result = getResponse({
          responses: { 200: jsonResponse(schema), 400: jsonResponse(schema) },
          operationName: 'readValue',
          context,
          generatePrimitiveSchemas: true,
        });

        expect(result.definition.success).toBe('ReadValue200');
        expect(result.imports).toContainEqual({ name: 'ReadValue200' });
        expect(
          result.schemas.find(({ name }) => name === 'ReadValue200')?.schema,
        ).toEqual(schema);
        expect(
          result.schemas.find(({ name }) => name === 'ReadValue400')?.schema,
        ).toBeUndefined();
      },
    );

    it('treats an uppercase JSON media type as JSON', () => {
      const result = getResponse({
        responses: {
          200: {
            description: 'Scalar response',
            content: { 'application/JSON': { schema: { type: 'integer' } } },
          },
        },
        operationName: 'readValue',
        context,
        generatePrimitiveSchemas: true,
      });

      expect(result.definition.success).toBe('ReadValue200');
    });

    it('leaves primitive definitions unchanged when not requested', () => {
      const result = getResponse({
        responses: { 200: jsonResponse({ type: 'integer' }) },
        operationName: 'readValue',
        context,
      });
      expect(result.definition.success).toBe('number');
      expect(result.schemas).toEqual([]);
    });

    it.each<OpenApiResponseObject>([
      { description: 'No content' },
      jsonResponse({}),
      jsonResponse({ type: 'array', items: { type: 'string' } }),
      {
        description: 'Plain text',
        content: { 'text/plain': { schema: { type: 'string' as const } } },
      },
      {
        description: 'NDJSON stream',
        content: {
          'application/nd-json': { schema: { type: 'string' as const } },
        },
      },
      {
        description: 'NDJSON stream',
        content: {
          'application/x-ndjson': { schema: { type: 'string' as const } },
        },
      },
      {
        description: 'NDJSON stream',
        content: {
          'application/X-NDJSON': { schema: { type: 'string' as const } },
        },
      },
    ])(
      'does not synthesize schemas for empty, unknown, array, text or streaming responses',
      (response) => {
        const result = getResponse({
          responses: { 200: response },
          operationName: 'readValue',
          context,
          generatePrimitiveSchemas: true,
        });
        expect(result.schemas).toEqual([]);
      },
    );
  });

  describe('multiple status codes with same schema', () => {
    it('should generate separate types for each status code when using custom uniqueKey function', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Existing subscription',
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/CreateSubscriptionResponseDto',
              },
            },
          },
        },
        '201': {
          description: 'New subscription created',
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/CreateSubscriptionResponseDto',
              },
            },
          },
        },
        '403': {
          description: 'Forbidden',
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/BaseError',
              },
            },
          },
        },
        '404': {
          description: 'Not found',
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/BaseError',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'configurationControllerCreateSubscription',
        context,
      });

      expect(result.types.success).toHaveLength(2);
      expect(result.types.errors).toHaveLength(2);

      const successKeys = result.types.success.map((type) => type.key);
      const errorKeys = result.types.errors.map((type) => type.key);

      expect(successKeys).toContain('200');
      expect(successKeys).toContain('201');
      expect(errorKeys).toContain('403');
      expect(errorKeys).toContain('404');

      expect(result.definition.success).toContain(
        'CreateSubscriptionResponseDto',
      );

      expect(result.definition.errors).toContain('BaseError');
    });

    it('should handle empty responses object', () => {
      const result = getResponse({
        responses: {},
        operationName: 'testOperation',
        context,
      });

      expect(result.definition.success).toBe('unknown');
      expect(result.definition.errors).toBe('unknown');
      expect(result.types.success).toHaveLength(0);
      expect(result.types.errors).toHaveLength(0);
    });

    // Removed: test for undefined responses was testing invalid usage
    // (responses parameter is typed as non-optional OpenApiResponsesObject)
  });

  describe('isBlob detection', () => {
    it.each([
      ['application/octet-stream'],
      ['application/pdf'],
      ['application/zip'],
    ])('should set isBlob to true for %s response', (binaryApplicationType) => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Binary file',
          content: {
            [binaryApplicationType]: {
              schema: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadFile',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    // `contentMediaType` is a media type too, so it matches in any case (#4369).
    it('should set isBlob to true for an octet-stream schema declared in mixed case', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'CSV file',
          content: {
            'text/csv': {
              schema: {
                type: 'string',
                contentMediaType: 'Application/Octet-Stream',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadFile',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    it('should set isBlob to true when success has both json and octet-stream responses', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Binary file',
          content: {
            'application/octet-stream': {
              schema: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
              },
            },
          },
        },
        '400': {
          description: 'Error',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Error' },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadFileWithError',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    it('should set isBlob to false for application/json response', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'JSON response',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'getPet',
        context,
      });

      expect(result.isBlob).toBe(false);
    });

    it('should set isBlob to true for text/csv with an octet-stream schema', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'CSV binary file',
          content: {
            'text/csv': {
              schema: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadCsv',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    it('should set isBlob to true for image content type', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Image file',
          content: {
            'image/png': {
              schema: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'getImage',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    it('should set isBlob to true for */* with an inline octet-stream schema', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Binary file',
          content: {
            '*/*': {
              schema: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadFile',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    it('should set isBlob to true for $ref to an octet-stream schema', () => {
      const refContext: ContextSpec = createTestContextSpec({
        target: 'spec',
        spec: {
          components: {
            schemas: {
              TestPdfFile: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
              },
            },
          },
        },
        override: {
          formData: { arrayHandling: 'serialize', disabled: false },
          enumGenerationType: 'const',
        },
      });
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Binary file',
          content: {
            '*/*': {
              schema: { $ref: '#/components/schemas/TestPdfFile' },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadFile',
        context: refContext,
      });

      expect(result.isBlob).toBe(true);
    });

    it('should set isBlob to true for schema with contentMediaType: application/octet-stream', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'OK',
          content: {
            'application/json': {
              schema: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadFile',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    it('should set isBlob to false when contentMediaType has contentEncoding (base64-encoded string)', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'OK',
          content: {
            'application/json': {
              schema: {
                type: 'string',
                contentMediaType: 'application/octet-stream',
                contentEncoding: 'base64',
              },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'downloadFile',
        context,
      });

      expect(result.isBlob).toBe(false);
    });
  });

  describe('duplicate union types', () => {
    it('should dedupe success types when multiple status codes reference the same schema', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Updated resource',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
        '201': {
          description: 'Created resource',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'createPets',
        context,
      });

      expect(result.definition.success).toBe('Pet');
    });

    it('should dedupe error types when multiple error codes reference the same schema', () => {
      const responses: OpenApiResponsesObject = {
        '200': {
          description: 'Success',
          content: {
            'application/json': { schema: { type: 'string' } },
          },
        },
        '400': {
          description: 'Bad request',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Error' },
            },
          },
        },
        '401': {
          description: 'Unauthorized',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Error' },
            },
          },
        },
        '404': {
          description: 'Not found',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Error' },
            },
          },
        },
      };

      const result = getResponse({
        responses,
        operationName: 'listPets',
        context,
      });

      expect(result.definition.errors).toBe('Error');
    });
  });

  describe('hasUntypedJson', () => {
    const read = (content: NonNullable<OpenApiResponseObject['content']>) =>
      getResponse({
        responses: { '200': { description: 'ok', content } },
        operationName: 'readX',
        context,
      });

    it('is set for JSON without a schema', () => {
      expect(read({ 'application/json': {} }).hasUntypedJson).toBe(true);
    });

    it.each(['application/x-ndjson', 'text/plain; profile=json'])(
      'is not set for %s without a schema',
      (contentType) => {
        const response = read({
          [contentType]: {},
          'text/plain': { schema: { type: 'string' } },
        });

        expect(response.hasUntypedJson).toBeUndefined();
      },
    );

    // A media-specific caller scopes the flag to its own branch (#5053).
    it('records which JSON media types have no schema', () => {
      const response = getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': { schema: { type: 'string' } },
            },
          },
          '201': {
            description: 'created',
            content: { 'application/problem+json': {} },
          },
        },
        operationName: 'readX',
        context,
      });

      expect(response.declaredSuccess?.mediaTypes).toEqual([
        { status: '200', contentType: 'application/json', hasSchema: true },
        {
          status: '201',
          contentType: 'application/problem+json',
          hasSchema: false,
        },
      ]);
      expect(response.untypedJsonMediaTypes).toEqual([
        'application/problem+json',
      ]);
    });
  });

  describe('top-level null admission', () => {
    const nullableRef = {
      anyOf: [{ $ref: '#/components/schemas/Pet' }, { type: 'null' }],
    } as const;
    const isNullable = (schema: OpenApiSchemaObject) =>
      getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: { 'application/json': { schema } },
          },
        },
        operationName: 'readX',
        context,
      }).types.success[0]?.isNullable;

    // A sibling `type` still rejects `null`, whatever a variant admits.
    it('does not admit null beside a sibling object type', () => {
      expect(
        isNullable({ type: 'object', anyOf: [nullableRef] } as never),
      ).toBeUndefined();
    });

    // An unconstrained `allOf` member admits `null` like any other value.
    it.each<OpenApiSchemaObject>([{}, { title: 'anything' }])(
      'admits null beside an unconstrained allOf member %j',
      (member) => {
        expect(isNullable({ allOf: [nullableRef, member] } as never)).toBe(
          true,
        );
      },
    );

    // Composition keywords combine by AND; `oneOf` needs exactly one
    // branch to admit `null`.
    it.each<OpenApiSchemaObject>([
      { oneOf: [{ type: 'null' }, { type: 'null' }] },
      { anyOf: [{ type: 'null' }], allOf: [{ type: 'object' }] },
    ])('does not admit null for %j', (schema) => {
      expect(isNullable(schema)).toBeUndefined();
    });

    // A self-referencing `oneOf` has no exact fixpoint; it must still
    // terminate.
    it('terminates on a self-referencing oneOf', () => {
      const cyclic = createTestContextSpec({
        target: 'spec',
        spec: {
          components: {
            schemas: {
              Node: {
                oneOf: [
                  { $ref: '#/components/schemas/Node' },
                  { type: 'null' },
                ],
              },
            },
          },
        },
      });
      const result = getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Node' },
              },
            },
          },
        },
        operationName: 'readX',
        context: cyclic,
      });

      expect(result.types.success[0]?.isNullable).toBe(true);
    });

    // A recursive oneOf/allOf pair can alternate between passes; the
    // traversal must stop and keep the answer the old helper gave (#5053).
    it('terminates when nullability results alternate', () => {
      const cyclic = createTestContextSpec({
        target: 'spec',
        spec: {
          components: {
            schemas: {
              A: {
                oneOf: [{ type: 'null' }, { $ref: '#/components/schemas/B' }],
                allOf: [
                  {
                    oneOf: [
                      { type: 'null' },
                      { $ref: '#/components/schemas/B' },
                    ],
                  },
                ],
              },
              B: { allOf: [{ $ref: '#/components/schemas/A' }] },
            },
          },
        },
      });
      const result = getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/A' },
              },
            },
          },
        },
        operationName: 'readX',
        context: cyclic,
      });

      expect(result.types.success[0]?.isNullable).toBe(true);

      // A sibling rejecting `null` in every pass still wins.
      const constrained = getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/A' },
                    { type: 'string' },
                  ],
                },
              },
            },
          },
        },
        operationName: 'readX',
        context: cyclic,
      });

      expect(constrained.types.success[0]?.isNullable).toBeUndefined();
    });

    it('does not admit null beside an allOf member excluding it', () => {
      expect(
        isNullable({
          allOf: [nullableRef, { type: 'object' }],
        } as never),
      ).toBeUndefined();
    });
  });

  describe('declaredSuccess', () => {
    const declaredContext = createTestContextSpec({
      spec: {
        components: {
          schemas: { Nothing: { not: {} } },
          responses: {
            Report: {
              description: 'A report',
              content: {
                'text/plain': { schema: { type: 'string' } },
                'text/html': {},
              },
            },
            NoContent: { description: 'No content' },
            Impossible: {
              description: 'No content',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Nothing' },
                },
              },
            },
          },
        },
      },
    });
    const declare = (
      responses: OpenApiResponsesObject,
      contentType?: OverrideOutputContentType,
    ) =>
      getResponse({
        responses,
        operationName: 'readX',
        context: declaredContext,
        contentType,
      }).declaredSuccess;

    it('lists every media type of each 2xx status, with or without a schema', () => {
      expect(
        declare({
          '200': {
            description: 'ok',
            content: {
              'application/vnd.x+json': { schema: { type: 'object' } },
              'text/html; charset=utf-8': {},
            },
          },
          '2XX': { description: 'ok', content: { 'application/json': {} } },
          '400': { description: 'bad', content: { 'text/plain': {} } },
          default: { description: 'bad' },
        }),
      ).toEqual({
        mediaTypes: [
          {
            status: '200',
            contentType: 'application/vnd.x+json',
            hasSchema: true,
          },
          {
            status: '200',
            contentType: 'text/html; charset=utf-8',
            hasSchema: false,
          },
          { status: '2XX', contentType: 'application/json', hasSchema: false },
        ],
        bodylessStatuses: [],
      });
    });

    it('is empty without a 2xx response', () => {
      expect(
        declare({
          default: { description: 'ok', content: { 'text/plain': {} } },
        }),
      ).toEqual({ mediaTypes: [], bodylessStatuses: [] });
    });

    it('lists the statuses without content, also behind a $ref', () => {
      expect(
        declare({
          '201': { description: 'created', content: {} },
          '202': { description: 'accepted' },
          '204': { $ref: '#/components/responses/NoContent' },
          '304': { description: 'not modified' },
        }),
      ).toEqual({ mediaTypes: [], bodylessStatuses: ['201', '202', '204'] });
    });

    it('reads the media types of a $ref response', () => {
      expect(
        declare({ '200': { $ref: '#/components/responses/Report' } }),
      ).toEqual({
        mediaTypes: [
          { status: '200', contentType: 'text/plain', hasSchema: true },
          { status: '200', contentType: 'text/html', hasSchema: false },
        ],
        bodylessStatuses: [],
      });
    });

    it('counts a 204 or 205 with only impossible schemas as bodyless', () => {
      const impossible = {
        description: 'empty',
        content: {
          'application/json': { schema: false },
          'text/plain': { schema: { not: {} } },
        },
      } as OpenApiResponseObject;

      expect(
        declare({
          '200': impossible,
          '204': { $ref: '#/components/responses/Impossible' },
          '205': impossible,
        }),
      ).toEqual({
        mediaTypes: [
          { status: '200', contentType: 'application/json', hasSchema: true },
          { status: '200', contentType: 'text/plain', hasSchema: true },
        ],
        bodylessStatuses: ['204', '205'],
      });
    });

    it('applies the media type filter to what the spec declares', () => {
      expect(
        declare(
          {
            '200': {
              description: 'ok',
              content: {
                'application/json': { schema: { type: 'object' } },
                'text/plain': { schema: { type: 'string' } },
              },
            },
            // Every media type is filtered out, so it is in neither list.
            '201': { description: 'ok', content: { 'application/json': {} } },
            '204': { $ref: '#/components/responses/Impossible' },
            '205': {
              description: 'empty',
              content: {
                'application/json': { schema: { not: {} } },
                'text/plain': { schema: { not: {} } },
              },
            },
          },
          { include: ['text/plain'] },
        ),
      ).toEqual({
        mediaTypes: [
          { status: '200', contentType: 'text/plain', hasSchema: true },
        ],
        bodylessStatuses: ['205'],
      });
    });

    it.each<OverrideOutputContentType>([
      { include: ['text/plain'] },
      { exclude: ['application/json'] },
    ])('keeps a response without content under the filter %j', (filter) => {
      expect(
        declare(
          {
            '202': { $ref: '#/components/responses/NoContent' },
            '204': { description: 'empty' },
            '205': { description: 'empty', content: {} },
          },
          filter,
        ),
      ).toEqual({ mediaTypes: [], bodylessStatuses: ['202', '204', '205'] });
    });

    it('reads a Swagger 2.0 schema as application/json', () => {
      const responses = {
        '200': { description: 'ok', schema: { type: 'string' } },
      } as unknown as OpenApiResponsesObject;

      expect(declare(responses)).toEqual({
        mediaTypes: [
          { status: '200', contentType: 'application/json', hasSchema: true },
        ],
        bodylessStatuses: [],
      });
      expect(declare(responses, { include: ['text/plain'] })).toEqual({
        mediaTypes: [],
        bodylessStatuses: [],
      });
    });

    // Zod model output gives a binary media type a schema of its own.
    it('records no schema for a binary media type that declares none', () => {
      const content = {
        'image/png': {},
        'application/octet-stream': { schema: null },
        'application/pdf': { schema: { type: 'string' } },
      } as unknown as NonNullable<OpenApiResponseObject['content']>;
      const { declaredSuccess } = getResponse({
        responses: { '200': { description: 'ok', content } },
        operationName: 'readX',
        context: createTestContextSpec({
          output: {
            schemas: { path: './model', type: 'zod', splitByTags: false },
          },
        }),
      });

      expect(declaredSuccess?.mediaTypes).toEqual([
        { status: '200', contentType: 'image/png', hasSchema: false },
        {
          status: '200',
          contentType: 'application/octet-stream',
          hasSchema: false,
        },
        { status: '200', contentType: 'application/pdf', hasSchema: true },
      ]);
    });

    it('takes an itemSchema as a schema, but not null', () => {
      const content = {
        'text/event-stream': { itemSchema: { type: 'object' } },
        'application/json': { schema: null },
      } as unknown as NonNullable<OpenApiResponseObject['content']>;

      expect(declare({ '200': { description: 'ok', content } })).toEqual({
        mediaTypes: [
          { status: '200', contentType: 'text/event-stream', hasSchema: true },
          { status: '200', contentType: 'application/json', hasSchema: false },
        ],
        bodylessStatuses: [],
      });
    });
  });

  // Some generators write it for a response without a schema.
  it.each([
    ['204', 'application/json'],
    ['204', 'text/plain'],
    ['200', 'text/plain'],
  ])(
    'reads a %s with `schema: null` as %s without a schema',
    (status, type) => {
      const response = getResponse({
        responses: {
          [status]: {
            description: 'ok',
            content: { [type]: { schema: null } },
          },
        } as unknown as OpenApiResponsesObject,
        operationName: 'readX',
        context,
      });

      expect(response.declaredSuccess).toEqual({
        mediaTypes: [{ status, contentType: type, hasSchema: false }],
        bodylessStatuses: [],
      });
      expect(response.hasUntypedJson).toBeUndefined();
      expect(response.hasOnlyRawText).toBeUndefined();
    },
  );

  describe('content type filter on a $ref to components/responses', () => {
    const refContext: ContextSpec = {
      ...context,
      spec: {
        ...context.spec,
        components: {
          ...context.spec.components,
          responses: {
            PetResponse: {
              description: 'A pet',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Pet' },
                },
                'application/xml': {
                  schema: { $ref: '#/components/schemas/Pet' },
                },
              },
            },
          },
        },
      },
    };

    const responses: OpenApiResponsesObject = {
      '200': { $ref: '#/components/responses/PetResponse' },
    };

    it('falls back to the next media type when the first is excluded', () => {
      const result = getResponse({
        responses,
        operationName: 'getPet',
        context: refContext,
        contentType: { exclude: ['application/json'] },
      });

      expect(result.definition.success).toBe('PetResponse');
      expect(result.contentTypes).toEqual(['application/xml']);
    });

    it('uses the first media type when no filter is set', () => {
      const result = getResponse({
        responses,
        operationName: 'getPet',
        context: refContext,
      });

      expect(result.definition.success).toBe('PetResponse');
      expect(result.contentTypes).toEqual(['application/json']);
    });

    it('resolves the types that the alias joins only when asked', () => {
      const options = {
        responses,
        operationName: 'getPet',
        context: refContext,
        contentType: { exclude: ['application/xml'] },
      };
      const plain = getResponse(options);
      expect(plain.types.success[0].representations).toBeUndefined();
      expect(plain.imports).toHaveLength(1);

      // The alias still joins a media type that the filter leaves out.
      const resolved = getResponse({
        ...options,
        resolveRepresentations: true,
      });
      expect(resolved.types.success[0].representations).toMatchObject([
        { contentType: 'application/json', value: 'Pet' },
      ]);
      expect(resolved.imports.map(({ name }) => name)).toEqual([
        'PetResponse',
        'Pet',
      ]);
    });

    // A `default`-only response is read as the success one, so its date
    // deserializer needs the same representations (#5053).
    it('resolves the representations of a default response', () => {
      const resolved = getResponse({
        responses: {
          default: { $ref: '#/components/responses/PetResponse' },
        },
        operationName: 'getPet',
        context: refContext,
        resolveRepresentations: true,
      });

      expect(resolved.types.errors[0].representations).toMatchObject([
        { contentType: 'application/json', value: 'Pet' },
        { contentType: 'application/xml', value: 'Pet' },
      ]);
    });
  });

  it('stops on allOf cycles through a bound generic alias for text responses', () => {
    const cycleContext: ContextSpec = {
      ...context,
      spec: {
        ...context.spec,
        components: {
          ...context.spec.components,
          schemas: {
            ...context.spec.components?.schemas,
            Template: {
              $defs: { item: { $dynamicAnchor: 'item', not: {} } },
              allOf: [{ $ref: '#/components/schemas/Alias' }],
            },
            Alias: {
              $ref: '#/components/schemas/Template',
              $defs: {
                item: {
                  $dynamicAnchor: 'item',
                  $ref: '#/components/schemas/Pet',
                },
              },
            },
          },
        },
      },
    };

    const result = getResponse({
      responses: {
        '200': {
          description: 'Text',
          content: {
            'text/plain': {
              schema: { $ref: '#/components/schemas/Template' },
            },
          },
        },
      },
      operationName: 'getCycleText',
      context: cycleContext,
    });

    expect(result.isBlob).toBe(false);
  });
});
