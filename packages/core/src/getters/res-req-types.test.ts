import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec, type TestOverride } from '../test-utils';
import { toScript, typeCheck } from '../test-utils/typescript';
import type {
  OpenApiMediaTypeObject,
  ContextSpec,
  GetterResponse,
  OpenApiReferenceObject,
  OpenApiRequestBodyObject,
  OpenApiResponseObject,
  OpenApiResponsesObject,
  OpenApiSchemaObject,
} from '../types';
import { isString } from '../utils';
import { isBinaryContentType } from '../utils/content-type';
import {
  collectPropertiesThroughAllOf,
  collectRequiredThroughAllOf,
  getDefaultContentType,
  getResReqTypes,
  getSuccessResponseType,
  isEffectivelyObjectSchema,
} from './res-req-types';
import { getResponse } from './response';

// Simulates an OpenAPI schema with a readOnly property
const schemaWithReadOnly: OpenApiSchemaObject = {
  type: 'object',
  properties: {
    id: { type: 'integer', readOnly: true },
    file: { type: 'string', contentMediaType: 'application/octet-stream' },
    kind: { type: 'string', enum: ['LOGO', 'CONTENT'] },
  },
  required: ['file'],
};

const context = createTestContextSpec({
  target: 'spec',
  override: {
    formData: { arrayHandling: 'serialize', disabled: false },
    enumGenerationType: 'const',
    components: {
      schemas: { suffix: '', itemSuffix: 'Item' },
      responses: { suffix: '' },
      parameters: { suffix: '' },
      requestBodies: { suffix: 'RequestBody' },
    },
  },
  spec: {
    components: { schemas: {} },
  },
});

const extendContext = ({
  spec,
  override,
}: {
  spec?: Partial<ContextSpec['spec']>;
  override?: TestOverride;
} = {}): ContextSpec =>
  createTestContextSpec({
    target: 'spec',
    spec,
    override: {
      formData: { arrayHandling: 'serialize', disabled: false },
      enumGenerationType: 'const',
      components: {
        schemas: { suffix: '', itemSuffix: 'Item' },
        responses: { suffix: '' },
        parameters: { suffix: '' },
        requestBodies: { suffix: 'RequestBody' },
      },
      ...override,
    },
  });

describe('getResReqTypes (formData, readOnly property)', () => {
  it('should not include readOnly properties in the generated formData', () => {
    const reqBody: [string, OpenApiRequestBodyObject][] = [
      [
        'requestBody',
        {
          content: {
            'multipart/form-data': {
              schema: schemaWithReadOnly,
            },
          },
          required: true,
        },
      ],
    ];
    const types = getResReqTypes(reqBody, 'UploadBody', context);
    // Get the generated code for formData
    expect(types[0]).toBeDefined();
    const formData = types[0].formData;
    if (!formData || !isString(formData)) {
      throw new Error('Expected formData to be a defined string');
    }
    const formDataCode = formData;
    // Verify that the readOnly property "id" is NOT present in the generated code
    expect(formDataCode).not.toContain('id');
    // Verify that the non-readOnly fields are present
    expect(formDataCode).toContain('file');
    expect(formDataCode).toContain('kind');
  });
});

describe('isBinaryContentType', () => {
  it('should return true for binary content types', () => {
    expect(isBinaryContentType('application/octet-stream')).toBe(true);
    expect(isBinaryContentType('application/pdf')).toBe(true);
    expect(isBinaryContentType('application/zip')).toBe(true);
    expect(isBinaryContentType('image/png')).toBe(true);
    expect(isBinaryContentType('image/jpeg')).toBe(true);
    expect(isBinaryContentType('audio/mp3')).toBe(true);
    expect(isBinaryContentType('video/mp4')).toBe(true);
  });

  it('should return false for non-binary content types', () => {
    expect(isBinaryContentType('application/json')).toBe(false);
    expect(isBinaryContentType('text/plain')).toBe(false);
    expect(isBinaryContentType('text/html')).toBe(false);
    expect(isBinaryContentType('application/vnd.api+json')).toBe(false);
    expect(isBinaryContentType('application/xml')).toBe(false);
    expect(isBinaryContentType('*/*')).toBe(false);
  });

  it('should strip MIME type parameters before checking', () => {
    expect(isBinaryContentType('application/json; charset=utf-8')).toBe(false);
  });
});

describe('getSuccessResponseType', () => {
  const responseWith = (...contentTypes: string[]) =>
    ({
      isBlob: false,
      types: {
        success: contentTypes.map((contentType) => ({ contentType })),
        errors: [],
      },
    }) as unknown as GetterResponse;

  // Clients that read this switch to `responseType: 'text'` when no JSON is
  // found. Media type names are case-insensitive (RFC 9110 §8.3.1), so an
  // uppercase JSON media type must keep the JSON default (#4365).
  it.each(['application/json', 'application/JSON', 'application/VND.API+JSON'])(
    'keeps the JSON default when "%s" sits next to text/plain',
    (jsonContentType) => {
      expect(
        getSuccessResponseType(responseWith(jsonContentType, 'text/plain')),
      ).toBeUndefined();
    },
  );

  it('requests text when no success response is JSON', () => {
    expect(getSuccessResponseType(responseWith('text/plain'))).toBe('text');
  });

  it.each(['TEXT/PLAIN', 'APPLICATION/XML'])(
    'requests text for "%s"',
    (contentType) => {
      expect(getSuccessResponseType(responseWith(contentType))).toBe('text');
    },
  );

  // A parameter does not make a text body JSON.
  it.each([
    ['alone', {}],
    ['next to a 204', { '204': { description: 'empty' } }],
  ])('requests text for text/plain; profile=json %s', (_, empty) => {
    const response = getResponse({
      responses: {
        '200': {
          description: 'ok',
          content: {
            'text/plain; profile=json': { schema: { type: 'string' } },
          },
        },
        ...empty,
      },
      operationName: 'readX',
      context,
    });

    expect(getSuccessResponseType(response)).toBe('text');
  });

  // The first media type of a `$ref` response decides how to read the body.
  it.each(['text/plain', 'text/plain; profile=json'])(
    'requests text for a $ref response with %s before JSON',
    (textType) => {
      const schema = { type: 'string' } as const;
      const response = getResponse({
        responses: { '200': { $ref: '#/components/responses/Name' } },
        operationName: 'readX',
        context: extendContext({
          spec: {
            components: {
              responses: {
                Name: {
                  description: 'ok',
                  content: {
                    [textType]: { schema },
                    'application/json': { schema },
                  },
                },
              },
            },
          },
        }),
      });

      expect(getSuccessResponseType(response)).toBe('text');
    },
  );

  // NDJSON listed after text does not make the response JSON.
  it.each<[string, OpenApiMediaTypeObject]>([
    ['with', { schema: { type: 'string' } }],
    ['without', {}],
  ])(
    'requests text for a $ref response with text before NDJSON %s a schema',
    (_, ndjson) => {
      const response = getResponse({
        responses: { '200': { $ref: '#/components/responses/Name' } },
        operationName: 'readX',
        context: extendContext({
          spec: {
            components: {
              responses: {
                Name: {
                  description: 'ok',
                  content: {
                    'text/plain': { schema: { type: 'string' } },
                    'application/x-ndjson': ndjson,
                  },
                },
              },
            },
          },
        }),
      });

      expect(getSuccessResponseType(response)).toBe('text');
    },
  );

  describe('next to a response without content (#4974)', () => {
    const responseOf = (responses: OpenApiResponsesObject) =>
      getResponse({ responses, operationName: 'readX', context });
    const text = (schema: OpenApiSchemaObject) => ({
      description: 'ok',
      content: { 'text/plain': { schema } },
    });
    const empty = { description: 'empty' };

    it.each(['201', '204'])('requests text for a string and a %s', (status) => {
      expect(
        getSuccessResponseType(
          responseOf({ '200': text({ type: 'string' }), [status]: empty }),
        ),
      ).toBe('text');
    });

    // JSON parsing turns the text `42` into the declared number.
    it('keeps the JSON default for text that is not a string', () => {
      expect(
        getSuccessResponseType(
          responseOf({ '200': text({ type: 'integer' }), '204': empty }),
        ),
      ).toBeUndefined();
    });

    it('keeps the JSON default when a JSON response is declared', () => {
      expect(
        getSuccessResponseType(
          responseOf({
            '200': {
              description: 'ok',
              content: {
                'text/plain': { schema: { type: 'string' } },
                'application/json': { schema: { type: 'string' } },
              },
            },
            '204': empty,
          }),
        ),
      ).toBeUndefined();
    });

    // `isTextContentType` accepts `text/json` too.
    it('keeps the JSON default for text/json', () => {
      expect(
        getSuccessResponseType(
          responseOf({
            '200': {
              description: 'ok',
              content: { 'text/json': { schema: { type: 'string' } } },
            },
            '204': empty,
          }),
        ),
      ).toBeUndefined();
    });

    // A media type without a schema gets no type of its own.
    it('keeps the JSON default when a JSON response has no schema', () => {
      const jsonWithoutSchema = {
        description: 'ok',
        content: { 'application/json': {} },
      };

      expect(
        getSuccessResponseType(
          responseOf({
            '200': {
              description: 'ok',
              content: {
                ...text({ type: 'string' }).content,
                ...jsonWithoutSchema.content,
              },
            },
            '204': empty,
          }),
        ),
      ).toBeUndefined();
      expect(
        getSuccessResponseType(
          responseOf({
            '200': text({ type: 'string' }),
            '201': jsonWithoutSchema,
            '204': empty,
          }),
        ),
      ).toBeUndefined();
    });

    it.each<[string, OpenApiSchemaObject, 'text' | undefined]>([
      ['a string', { type: 'string' }, 'text'],
      ['a string with properties', { type: 'string', properties: {} }, 'text'],
      ['an object', { properties: { a: { type: 'string' } } }, undefined],
      ['an enum', { type: 'string', enum: ['a', 'b'] }, undefined],
      ['an integer', { type: 'integer' }, undefined],
    ])('reads text whose named schema is %s', (_, Name, expected) => {
      const response = getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: {
              'text/plain': { schema: { $ref: '#/components/schemas/Name' } },
            },
          },
          '204': empty,
        },
        operationName: 'readX',
        context: extendContext({ spec: { components: { schemas: { Name } } } }),
      });

      expect(response.definition.success).toBe('Name | void');
      expect(getSuccessResponseType(response)).toBe(expected);
    });

    it('keeps the JSON default for a JSON body whose format maps to void', () => {
      const response = getResponse({
        responses: {
          '200': text({ type: 'string' }),
          '201': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'string', format: 'nothing' },
              },
            },
          },
        },
        operationName: 'readX',
        context: extendContext({
          override: { formatType: { nothing: { type: 'void' } } },
        }),
      });

      expect(response.definition.success).toBe('string | void');
      expect(getSuccessResponseType(response)).toBeUndefined();
    });
  });
});

describe('getDefaultContentType', () => {
  // The result becomes the default of the generated `Accept` union, so it has
  // to keep the declared spelling while matching JSON case-insensitively.
  it.each([
    [['text/plain', 'application/JSON'], 'application/JSON'],
    [['text/plain', 'application/VND.API+JSON'], 'application/VND.API+JSON'],
    [['text/plain', 'application/json'], 'application/json'],
  ])('picks the JSON media type from %j', (contentTypes, expected) => {
    expect(getDefaultContentType(contentTypes)).toBe(expected);
  });
});

describe('getResReqTypes (content type handling)', () => {
  describe('content type precedence (type generation)', () => {
    it('known binary content type overrides schema to Blob', () => {
      const binaryReq: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/octet-stream': { schema: { type: 'string' } },
            },
            required: true,
          },
        ],
      ];
      expect(getResReqTypes(binaryReq, 'Body', context)[0].value).toBe('Blob');

      const binaryRes: [string, OpenApiResponseObject][] = [
        [
          '200',
          {
            description: 'OK',
            content: {
              'application/octet-stream': { schema: { type: 'string' } },
            },
          },
        ],
      ];
      expect(getResReqTypes(binaryRes, 'Response', context)[0].value).toBe(
        'Blob',
      );
    });

    it('types a boolean true schema as unknown', () => {
      const responses: [string, OpenApiResponseObject][] = [
        [
          '200',
          {
            description: 'anything',
            content: { 'application/json': { schema: true } },
          },
        ],
      ];
      expect(getResReqTypes(responses, 'Response', context)[0].value).toBe(
        'unknown',
      );
    });

    it('types a boolean false schema as never', () => {
      const responses: [string, OpenApiResponseObject][] = [
        [
          '200',
          {
            description: 'nothing',
            content: { 'application/json': { schema: false } },
          },
        ],
      ];
      expect(getResReqTypes(responses, 'Response', context)[0].value).toBe(
        'never',
      );
    });

    it('non-binary content type uses schema type', () => {
      const jsonReq: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/json': {
                schema: { type: 'string', contentMediaType: 'image/png' },
              },
            },
            required: true,
          },
        ],
      ];
      expect(getResReqTypes(jsonReq, 'Body', context)[0].value).toBe('string');

      const jsonRes: [string, OpenApiResponseObject][] = [
        [
          '200',
          {
            description: 'OK',
            content: {
              'application/json': {
                schema: { type: 'string', contentMediaType: 'image/png' },
              },
            },
          },
        ],
      ];
      expect(getResReqTypes(jsonRes, 'Response', context)[0].value).toBe(
        'string',
      );
    });

    it('wildcard */* content type uses schema type', () => {
      const reqWithCmt: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              '*/*': {
                schema: { type: 'string' },
              },
            },
            required: true,
          },
        ],
      ];
      expect(getResReqTypes(reqWithCmt, 'Body', context)[0].value).toBe(
        'string',
      );

      // Response
      const resWithCmt: [string, OpenApiResponseObject][] = [
        [
          '200',
          {
            description: 'OK',
            content: {
              '*/*': {
                schema: { type: 'string' },
              },
            },
          },
        ],
      ];
      expect(getResReqTypes(resWithCmt, 'Response', context)[0].value).toBe(
        'string',
      );
    });

    it('wildcard */* with object schema uses schema type', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              UserProfile: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  email: { type: 'string' },
                },
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              '*/*': {
                schema: { $ref: '#/components/schemas/UserProfile' },
              },
            },
            required: true,
          },
        ],
      ];
      expect(getResReqTypes(reqBody, 'Body', ctx)[0].value).toBe('UserProfile');

      const responses: [string, OpenApiResponseObject][] = [
        [
          '200',
          {
            description: 'OK',
            content: {
              '*/*': {
                schema: { $ref: '#/components/schemas/UserProfile' },
              },
            },
          },
        ],
      ];
      expect(getResReqTypes(responses, 'GetUserProfile', ctx)[0].value).toBe(
        'UserProfile',
      );
    });
  });

  describe('FormData generation (comprehensive)', () => {
    // Context with $ref schemas
    const ctxWithSchemas = extendContext({
      spec: {
        components: {
          schemas: {
            FileUpload: {
              type: 'object',
              properties: {
                file: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
              },
            },
          },
        },
      },
    });

    // Comprehensive schema covering: encoding, contentMediaType, octet-stream,
    // base64, object fields, wildcard, arrays, nested properties, $ref
    const reqBody: [string, OpenApiRequestBodyObject][] = [
      [
        'requestBody',
        {
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: {
                  // encoding.contentType → Blob (binary)
                  encBinary: { type: 'string' },
                  // encoding.contentType → Blob | string (text)
                  encText: { type: 'string' },
                  // contentMediaType → Blob (binary)
                  cmtBinary: { type: 'string', contentMediaType: 'image/png' },
                  // contentMediaType → Blob | string (text)
                  cmtText: {
                    type: 'string',
                    contentMediaType: 'application/xml',
                  },
                  // encoding overrides contentMediaType: image/png → text/csv
                  encOverride: {
                    type: 'string',
                    contentMediaType: 'image/png',
                  },
                  // contentMediaType: application/octet-stream (the upgraded
                  // `format: binary`) → Blob
                  formatBinary: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                  // contentEncoding means base64 string, not file
                  base64Field: {
                    type: 'string',
                    contentMediaType: 'image/png',
                    contentEncoding: 'base64',
                  },
                  // Object field with nested contentMediaType (should be ignored - JSON).
                  // Its `application/json` encoding sends it as a JSON Blob (#4560).
                  metadata: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      // Nested contentMediaType should NOT make this Blob
                      thumbnailData: {
                        type: 'string',
                        contentMediaType: 'image/png',
                      },
                    },
                  },
                  // wildcard → Blob | string (text file, not binary)
                  wildcardFile: { type: 'string', contentMediaType: '*/*' },
                  // Array of files → Blob[]
                  photos: {
                    type: 'array',
                    items: {
                      type: 'string',
                      contentMediaType: 'application/octet-stream',
                    },
                  },
                },
                required: [
                  'encBinary',
                  'encText',
                  'cmtBinary',
                  'cmtText',
                  'encOverride',
                  'formatBinary',
                  'base64Field',
                  'metadata',
                  'wildcardFile',
                  'photos',
                ],
              },
              encoding: {
                encBinary: { contentType: 'image/png' },
                encText: { contentType: 'text/plain' },
                encOverride: { contentType: 'text/csv' },
                metadata: { contentType: 'application/json' },
              },
            },
          },
          required: true,
        },
      ],
    ];

    it('generates correct types for all content type combinations', () => {
      const result = getResReqTypes(reqBody, 'Body', context)[0];

      expect(result.value).toBe('BodyRequestBody');

      const bodySchema = result.schemas.find(
        (s) => s.name === 'BodyRequestBody',
      );
      expect(bodySchema).toBeDefined();
      expect(bodySchema?.model).toContain('export type BodyRequestBody = {');

      // Binary files → Blob | File (filename preserved in multipart, #3662)
      expect(bodySchema?.model).toContain('encBinary: Blob | File;');
      expect(bodySchema?.model).toContain('cmtBinary: Blob | File;');
      expect(bodySchema?.model).toContain('formatBinary: Blob | File;');
      expect(bodySchema?.model).toContain(
        'wildcardFile: Blob | File | string;',
      );

      // Text files → Blob | File | string
      expect(bodySchema?.model).toContain('encText: Blob | File | string;');
      expect(bodySchema?.model).toContain('cmtText: Blob | File | string;');
      expect(bodySchema?.model).toContain('encOverride: Blob | File | string;'); // encoding precedence

      // base64 encoded → string (not file)
      expect(bodySchema?.model).toContain('base64Field: string;');

      // Object field → named type
      expect(bodySchema?.model).toContain('metadata: BodyRequestBodyMetadata;');

      // Array of files → (Blob | File)[]
      expect(bodySchema?.model).toContain('photos: (Blob | File)[];');

      // Nested contentMediaType should be ignored (JSON serialization)
      const metadataSchema = result.schemas.find(
        (s) => s.name === 'BodyRequestBodyMetadata',
      );
      expect(metadataSchema?.model).toContain('thumbnailData?: string;');
      expect(metadataSchema?.model).not.toContain('Blob');
    });

    it('generates correct FormData append code', () => {
      const result = getResReqTypes(reqBody, 'Body', context)[0];

      expect(result.formData).toBe(`const formData = new FormData();
formData.append(\`encBinary\`, bodyRequestBody.encBinary);
formData.append(\`encText\`, bodyRequestBody.encText instanceof Blob ? bodyRequestBody.encText : new Blob([bodyRequestBody.encText], { type: 'text/plain' }));
formData.append(\`cmtBinary\`, bodyRequestBody.cmtBinary);
formData.append(\`cmtText\`, bodyRequestBody.cmtText instanceof Blob ? bodyRequestBody.cmtText : new Blob([bodyRequestBody.cmtText], { type: 'application/xml' }));
formData.append(\`encOverride\`, bodyRequestBody.encOverride instanceof Blob ? bodyRequestBody.encOverride : new Blob([bodyRequestBody.encOverride], { type: 'text/csv' }));
formData.append(\`formatBinary\`, bodyRequestBody.formatBinary);
formData.append(\`base64Field\`, bodyRequestBody.base64Field);
formData.append(\`metadata\`, new Blob([JSON.stringify(bodyRequestBody.metadata)], { type: 'application/json' }));
formData.append(\`wildcardFile\`, bodyRequestBody.wildcardFile instanceof Blob ? bodyRequestBody.wildcardFile : new Blob([bodyRequestBody.wildcardFile], { type: '*/*' }));
bodyRequestBody.photos.forEach(value => formData.append(\`photos\`, value));
`);
    });

    it('$ref schema uses schema name for formData variable', () => {
      const refReqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: { $ref: '#/components/schemas/FileUpload' },
              },
            },
          },
        ],
      ];

      const result = getResReqTypes(refReqBody, 'Upload', ctxWithSchemas)[0];

      // Schema name 'FileUpload' → param 'fileUpload' (not 'uploadRequestBody')
      expect(result.formData).toContain('fileUpload.file');
    });
  });

  // application/x-www-form-urlencoded is a text-only serialization built with
  // URLSearchParams, whose append() only accepts strings. Binary fields must
  // therefore be typed and appended as strings, not Blob (#1624).
  describe('form media types declared with uppercase letters (#4369)', () => {
    const formBody = (
      contentType: string,
    ): [string, OpenApiRequestBodyObject][] => [
      [
        'requestBody',
        {
          content: {
            [contentType]: {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
          required: true,
        },
      ],
    ];

    it('builds a FormData body for Multipart/Form-Data', () => {
      const result = getResReqTypes(
        formBody('Multipart/Form-Data'),
        'Upload',
        context,
      )[0];

      expect(result.formData).toContain('const formData = new FormData();');
    });

    it('builds a URLSearchParams body for Application/X-WWW-Form-Urlencoded', () => {
      const result = getResReqTypes(
        formBody('Application/X-WWW-Form-Urlencoded'),
        'Upload',
        context,
      )[0];

      expect(result.formUrlEncoded).toContain(
        'const formUrlEncoded = new URLSearchParams();',
      );
    });
  });

  describe('x-www-form-urlencoded with binary fields (#1624)', () => {
    const urlEncodedReqBody: [string, OpenApiRequestBodyObject][] = [
      [
        'requestBody',
        {
          content: {
            'application/x-www-form-urlencoded': {
              schema: {
                type: 'object',
                properties: {
                  // application/octet-stream → would be Blob under multipart
                  content_file: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                  // contentMediaType text file → Blob | string under multipart
                  content_xml: {
                    type: 'string',
                    contentMediaType: 'application/xml',
                  },
                  content_string: { type: 'string' },
                  // enum unions must survive the url-encoded handling
                  kind: { type: 'string', enum: ['LOGO', 'CONTENT'] },
                },
              },
            },
          },
          required: true,
        },
      ],
    ];

    it('types binary and file url-encoded fields as string, not Blob', () => {
      const result = getResReqTypes(urlEncodedReqBody, 'Asset', context)[0];

      const bodySchema = result.schemas.find(
        (s) => s.name === 'AssetRequestBody',
      );
      expect(bodySchema).toBeDefined();
      expect(bodySchema?.model).toContain('content_file?: string;');
      expect(bodySchema?.model).toContain('content_xml?: string;');
      expect(bodySchema?.model).not.toContain('Blob');
    });

    it('preserves enum unions on url-encoded string fields', () => {
      const result = getResReqTypes(urlEncodedReqBody, 'Asset', context)[0];

      // url-encoded handling must not flatten enums down to `string`: the enum
      // is still extracted to its own type with the literal union intact.
      const bodySchema = result.schemas.find(
        (s) => s.name === 'AssetRequestBody',
      );
      expect(bodySchema?.model).toContain('kind?: AssetRequestBodyKind;');
      expect(bodySchema?.model).not.toContain('kind?: string;');

      const kindSchema = result.schemas.find(
        (s) => s.name === 'AssetRequestBodyKind',
      );
      expect(kindSchema?.model).toContain("'LOGO'");
      expect(kindSchema?.model).toContain("'CONTENT'");
    });

    it('appends binary and file url-encoded fields directly as strings', () => {
      const result = getResReqTypes(urlEncodedReqBody, 'Asset', context)[0];

      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`content_file`, assetRequestBody.content_file)',
      );
      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`content_xml`, assetRequestBody.content_xml)',
      );
      expect(result.formUrlEncoded).not.toContain('Blob');
    });

    it('generates forEach for nullable array property (type: ["array","null"] — post-3.1 upgrade)', () => {
      // After @scalar/openapi-upgrader converts a 3.0 spec, nullable arrays
      // become `type: ["array", "null"]`. The type check must handle arrays.
      const reqBodyNullableArray: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  type: 'object',
                  required: ['petId'],
                  properties: {
                    petId: { type: 'string' },
                    tags: {
                      type: ['array', 'null'],
                      items: {
                        type: 'object',
                        required: ['tagId', 'label'],
                        properties: {
                          tagId: { type: 'string' },
                          label: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(
        reqBodyNullableArray,
        'UpdatePet',
        context,
      )[0];

      const formUrlEncoded = result.formUrlEncoded;
      if (!formUrlEncoded || !isString(formUrlEncoded)) {
        throw new Error('Expected formUrlEncoded to be a defined string');
      }

      // Must generate a forEach loop, not a bare append of the whole array
      expect(formUrlEncoded).toContain('forEach');
      expect(formUrlEncoded).not.toMatch(
        /append\(`tags`,\s*updatePetRequestBody\.tags\)/,
      );
    });

    it('uses a string-only runtime loop for oneOf/anyOf url-encoded bodies', () => {
      const oneOfReqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      properties: {
                        content_file: {
                          type: 'string',
                          contentMediaType: 'application/octet-stream',
                        },
                      },
                    },
                    {
                      type: 'object',
                      properties: { other: { type: 'string' } },
                    },
                  ],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(oneOfReqBody, 'Asset', context)[0];

      // URLSearchParams holds strings only — no File/Blob/Buffer branches
      expect(result.formUrlEncoded).toContain('formUrlEncoded.append(key,');
      expect(result.formUrlEncoded).not.toContain('Blob');
      expect(result.formUrlEncoded).not.toContain('Buffer');
      expect(result.formUrlEncoded).not.toContain('instanceof File');
    });

    it('guards binary fields from a referenced schema so Blob values compile (#4989)', () => {
      const refContext = extendContext({
        spec: {
          ...context.spec,
          components: {
            schemas: {
              Photo: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  file: { type: 'string', format: 'binary' },
                  raw: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                  nullableFile: {
                    anyOf: [
                      { type: 'string', format: 'binary' },
                      { type: 'null' },
                    ],
                  },
                  files: {
                    type: 'array',
                    items: { type: 'string', format: 'binary' },
                  },
                },
              },
            },
          },
        },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: { $ref: '#/components/schemas/Photo' },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'UploadPhoto', refContext)[0];

      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`title`, photo.title);',
      );
      expect(result.formUrlEncoded).toContain(
        "if (typeof photo.file === 'string') {\n formUrlEncoded.append(`file`, photo.file);\n }",
      );
      expect(result.formUrlEncoded).toContain(
        "if (typeof photo.raw === 'string') {\n formUrlEncoded.append(`raw`, photo.raw);\n }",
      );
      expect(result.formUrlEncoded).toContain(
        "if(photo.nullableFile !== undefined && photo.nullableFile !== null) {\n if (typeof photo.nullableFile === 'string') {\n formUrlEncoded.append(`nullableFile`, photo.nullableFile);\n }\n }",
      );
      expect(result.formUrlEncoded).toContain(
        "photo.files.forEach(value => { if (typeof value === 'string') { formUrlEncoded.append(`files`, value); } });",
      );
      expect(result.formUrlEncoded).not.toContain('Blob');
      expect(result.formUrlEncoded).not.toContain('String(');
    });

    it('guards binary fields inherited via allOf $ref in url-encoded bodies (#4989)', () => {
      const refContext = extendContext({
        spec: {
          ...context.spec,
          components: {
            schemas: {
              BinaryPart: {
                type: 'object',
                properties: {
                  file: { type: 'string', format: 'binary' },
                },
              },
            },
          },
        },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/BinaryPart' },
                    {
                      type: 'object',
                      properties: { title: { type: 'string' } },
                    },
                  ],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'UploadPhoto', refContext)[0];

      expect(result.formUrlEncoded).toContain(
        "if (typeof uploadPhotoRequestBody.file === 'string') {\n formUrlEncoded.append(`file`, uploadPhotoRequestBody.file);\n }",
      );
      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`title`, uploadPhotoRequestBody.title);',
      );
    });

    it('preserves formatType.binary encoder on nullable binary fields in referenced schemas (#4989)', () => {
      const refContext = extendContext({
        override: {
          formatType: {
            binary: {
              type: 'Uint8Array',
              encode: 'encodeBinary',
            },
          },
        },
        spec: {
          ...context.spec,
          components: {
            schemas: {
              Photo: {
                type: 'object',
                properties: {
                  file: {
                    anyOf: [
                      { type: 'string', format: 'binary' },
                      { type: 'null' },
                    ],
                  },
                },
              },
            },
          },
        },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: { $ref: '#/components/schemas/Photo' },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'UploadPhoto', refContext)[0];

      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`file`, encodeBinary(photo.file));',
      );
      expect(result.formUrlEncoded).not.toContain(
        "typeof photo.file === 'string'",
      );
    });

    it('guards binary array items when an inline url-encoded body refs an array schema (#4989)', () => {
      const refContext = extendContext({
        spec: {
          ...context.spec,
          components: {
            schemas: {
              Files: {
                type: 'array',
                items: { type: 'string', format: 'binary' },
              },
            },
          },
        },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  type: 'object',
                  properties: {
                    files: { $ref: '#/components/schemas/Files' },
                  },
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'UploadFiles', refContext)[0];

      expect(result.formUrlEncoded).toContain(
        "uploadFilesRequestBody.files.forEach(value => { if (typeof value === 'string') { formUrlEncoded.append(`files`, value); } });",
      );
    });

    it('preserves formatType encoder on direct binary and text-encoded url-encoded fields (#4989)', () => {
      const directBinaryCtx = extendContext({
        override: {
          formatType: {
            binary: {
              type: 'Uint8Array',
              encode: 'encodeBinary',
            },
            'date-time': {
              type: 'string',
              encode: 'toIso',
            },
          },
        },
        spec: {
          ...context.spec,
          components: {
            schemas: {
              Photo: {
                type: 'object',
                properties: {
                  file: { type: 'string', format: 'binary' },
                  when: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: { $ref: '#/components/schemas/Photo' },
                encoding: {
                  when: { contentType: 'text/plain' },
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'UploadPhoto', directBinaryCtx)[0];

      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`file`, encodeBinary(photo.file));',
      );
      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`when`, toIso(photo.when));',
      );
      expect(result.formUrlEncoded).not.toContain('new Blob(');
      expect(result.formUrlEncoded).not.toContain(
        "typeof photo.file === 'string'",
      );
    });

    it('guards mixed binary unions and allOf binary refs in referenced schemas (#4989)', () => {
      const unionCtx = extendContext({
        spec: {
          ...context.spec,
          components: {
            schemas: {
              Binary: { type: 'string', format: 'binary' },
              Photo: {
                type: 'object',
                properties: {
                  mixed: {
                    anyOf: [
                      { type: 'string', format: 'binary' },
                      { type: 'string' },
                    ],
                  },
                  allOfFile: {
                    allOf: [{ $ref: '#/components/schemas/Binary' }],
                  },
                  arrayItemsAllOf: {
                    type: 'array',
                    items: {
                      allOf: [{ $ref: '#/components/schemas/Binary' }],
                    },
                  },
                },
              },
            },
          },
        },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: { $ref: '#/components/schemas/Photo' },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'UploadPhoto', unionCtx)[0];

      expect(result.formUrlEncoded).toContain(
        "if (typeof photo.mixed === 'string') {\n formUrlEncoded.append(`mixed`, photo.mixed);\n }",
      );
      expect(result.formUrlEncoded).toContain(
        "if (typeof photo.allOfFile === 'string') {\n formUrlEncoded.append(`allOfFile`, photo.allOfFile);\n }",
      );
      expect(result.formUrlEncoded).toContain(
        "photo.arrayItemsAllOf.forEach(value => { if (typeof value === 'string') { formUrlEncoded.append(`arrayItemsAllOf`, value); } });",
      );
    });
  });

  describe('date fields with useDates', () => {
    const useDatesContext = extendContext({ override: { useDates: true } });
    const since = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));

    const requestBody = (
      schema: OpenApiSchemaObject,
      contentType = 'multipart/form-data',
      encoding?: Record<string, { style: 'deepObject' }>,
    ): [string, OpenApiRequestBodyObject][] => [
      [
        'requestBody',
        {
          content: {
            [contentType]: { schema, ...(encoding ? { encoding } : {}) },
          },
          required: true,
        },
      ],
    ];

    /** Runs the generated form code on `body` and returns the appended entries. */
    const formEntries = (code: string | undefined, body: unknown) => {
      const source = code ?? '';
      const bodyName = /\b(\w+RequestBody)\b/.exec(source)?.[1] ?? 'body';
      const variable = source.includes('new URLSearchParams')
        ? 'formUrlEncoded'
        : 'formData';
      const outputText = toScript(
        `(${bodyName}) => {\n${source}\nreturn ${variable};\n}`,
      );
      // Share the host `Date` so `instanceof Date` holds inside the sandbox.
      const build = runInNewContext(outputText, {
        FormData,
        URLSearchParams,
        Blob,
        File,
        Buffer,
        Date,
      }) as (value: unknown) => FormData | URLSearchParams;
      return [...build(body).entries()].map(([key, value]) => [
        key,
        typeof value === 'string' ? value : value.name,
      ]);
    };

    const eventSchema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startsAt'],
      properties: {
        startsAt: { type: 'string', format: 'date-time' },
        day: { type: 'string', format: 'date' },
        endsAt: { type: ['string', 'null'], format: 'date-time' },
        history: {
          type: 'array',
          items: { type: 'string', format: 'date-time' },
        },
      },
    };
    const event = {
      startsAt: since,
      day: since,
      endsAt: null,
      history: [since],
    };
    const eventEntries = [
      ['startsAt', '2026-01-02T03:04:05.000Z'],
      ['day', '2026-01-02'],
      ['history', '2026-01-02T03:04:05.000Z'],
    ];

    it.each([
      {
        type: ['string', 'null'],
        format: 'date',
        enum: ['2026-01-01', null],
      },
      {
        anyOf: [
          { type: 'string', format: 'date', enum: ['2026-01-01'] },
          { type: 'null' },
        ],
      },
    ] as OpenApiSchemaObject[])(
      'skips the null items of a date enum array: %j',
      (items) => {
        const days: OpenApiSchemaObject = { type: 'array', items };
        const values = ['2026-01-01', null];

        const [field] = getResReqTypes(
          requestBody({ type: 'object', properties: { days } }),
          'Event',
          useDatesContext,
        );
        expect(formEntries(field.formData, { days: values })).toEqual([
          ['days', '2026-01-01'],
        ]);

        const [root] = getResReqTypes(
          requestBody(days),
          'Event',
          useDatesContext,
        );
        expect(formEntries(root.formData, values)).toEqual([
          ['data', '2026-01-01'],
        ]);
      },
    );

    it.each(['multipart/form-data', 'application/x-www-form-urlencoded'])(
      'serializes date enums without a type in %s',
      (contentType) => {
        const [result] = getResReqTypes(
          requestBody(
            {
              type: 'object',
              required: ['day', 'mixed'],
              properties: {
                day: { format: 'date', enum: ['2026-01-01', null] },
                mixed: { format: 'date', enum: ['2026-01-01', 1] },
              },
            },
            contentType,
          ),
          'Event',
          useDatesContext,
        );
        const code = result.formData ?? result.formUrlEncoded;

        expect(code).toContain('append(`mixed`, $toFormValue(');
        expect(formEntries(code, { day: null, mixed: 1 })).toEqual([
          ['mixed', '1'],
        ]);
        expect(
          formEntries(code, { day: '2026-01-01', mixed: '2026-01-01' }),
        ).toEqual([
          ['day', '2026-01-01'],
          ['mixed', '2026-01-01'],
        ]);
      },
    );

    const nullableDay = {
      type: ['string', 'null'],
      format: 'date',
      enum: ['2026-01-01', null],
    };
    it.each(
      [
        { allOf: [nullableDay] },
        { allOf: [nullableDay, { minLength: 1 }] },
        { anyOf: [{ allOf: [nullableDay] }, { type: 'string' }] },
      ].flatMap((day) =>
        ['multipart/form-data', 'application/x-www-form-urlencoded'].map(
          (contentType) => [day as OpenApiSchemaObject, contentType] as const,
        ),
      ),
    )('skips the null of a composed date enum %j in %s', (day, contentType) => {
      const [result] = getResReqTypes(
        requestBody(
          {
            type: 'object',
            required: ['day', 'days'],
            properties: { day, days: { type: 'array', items: day } },
          },
          contentType,
        ),
        'Event',
        useDatesContext,
      );

      expect(
        formEntries(result.formData ?? result.formUrlEncoded, {
          day: null,
          days: [null, '2026-01-01'],
        }),
      ).toEqual([['days', '2026-01-01']]);
    });

    it.each(['multipart/form-data', 'application/x-www-form-urlencoded'])(
      'skips a null date enum body in %s',
      (contentType) => {
        const [result] = getResReqTypes(
          requestBody(
            {
              type: ['string', 'null'],
              format: 'date',
              enum: ['2026-01-01', null],
            },
            contentType,
          ),
          'Event',
          useDatesContext,
        );
        const code = result.formData ?? result.formUrlEncoded;

        expect(formEntries(code, null)).toEqual([]);
        expect(formEntries(code, '2026-01-01')).toEqual([
          ['data', '2026-01-01'],
        ]);
      },
    );

    it('serializes Date values as ISO strings in multipart bodies', () => {
      const [result] = getResReqTypes(
        requestBody(eventSchema),
        'Event',
        useDatesContext,
      );

      expect(formEntries(result.formData, event)).toEqual(eventEntries);
    });

    it('serializes Date values as ISO strings in url-encoded bodies', () => {
      const [result] = getResReqTypes(
        requestBody(eventSchema, 'application/x-www-form-urlencoded'),
        'Event',
        useDatesContext,
      );

      expect(formEntries(result.formUrlEncoded, event)).toEqual(eventEntries);
    });

    it('leaves the output unchanged without useDates', () => {
      const [result] = getResReqTypes(
        requestBody(eventSchema),
        'Event',
        context,
      );

      expect(result.formData).toContain(
        'formData.append(`startsAt`, eventRequestBody.startsAt)',
      );
      expect(result.formData).not.toContain('$toFormValue');
    });

    it('does not declare the helper when no value needs it', () => {
      const [result] = getResReqTypes(
        requestBody({
          type: 'object',
          properties: { name: { type: 'string' } },
        }),
        'Event',
        useDatesContext,
      );

      expect(result.formData).not.toContain('$toFormValue');
    });

    it('stringifies the other types of a multi-type date field', () => {
      const [result] = getResReqTypes(
        requestBody({
          type: 'object',
          required: ['when'],
          properties: {
            when: { type: ['string', 'number'], format: 'date-time' },
          },
        }),
        'Event',
        useDatesContext,
      );

      expect(formEntries(result.formData, { when: since })).toEqual([
        ['when', '2026-01-02T03:04:05.000Z'],
      ]);
      expect(formEntries(result.formData, { when: 5 })).toEqual([
        ['when', '5'],
      ]);
    });

    it('serializes a date | integer anyOf property, keeping its nested key', () => {
      const [result] = getResReqTypes(
        requestBody({
          type: 'object',
          required: ['meta'],
          properties: {
            meta: {
              type: 'object',
              required: ['when'],
              properties: {
                when: {
                  anyOf: [
                    { type: 'string', format: 'date-time' },
                    { type: 'integer' },
                  ],
                },
              },
            },
          },
        }),
        'Event',
        extendContext({
          override: {
            useDates: true,
            formData: { arrayHandling: 'explode', disabled: false },
          },
        }),
      );

      expect(formEntries(result.formData, { meta: { when: since } })).toEqual([
        ['meta.when', '2026-01-02T03:04:05.000Z'],
      ]);
      expect(formEntries(result.formData, { meta: { when: 7 } })).toEqual([
        ['meta.when', '7'],
      ]);
    });

    it('serializes allOf-wrapped date refs per their format', () => {
      const [result] = getResReqTypes(
        requestBody({
          type: 'object',
          required: ['at', 'on'],
          properties: {
            at: {
              allOf: [{ $ref: '#/components/schemas/Timestamp' }],
              description: 'When',
            },
            on: { allOf: [{ $ref: '#/components/schemas/Day' }] },
          },
        }),
        'Event',
        extendContext({
          override: { useDates: true },
          spec: {
            components: {
              schemas: {
                Timestamp: { type: 'string', format: 'date-time' },
                Day: { type: 'string', format: 'date' },
              },
            },
          },
        }),
      );

      expect(formEntries(result.formData, { at: since, on: since })).toEqual([
        ['at', '2026-01-02T03:04:05.000Z'],
        ['on', '2026-01-02'],
      ]);
    });

    it('skips null array items, including a $ref null branch', () => {
      const [result] = getResReqTypes(
        requestBody({
          type: 'object',
          required: ['history', 'mixed'],
          properties: {
            history: {
              type: 'array',
              items: {
                anyOf: [
                  { $ref: '#/components/schemas/Timestamp' },
                  { $ref: '#/components/schemas/Nothing' },
                ],
              },
            },
            mixed: {
              type: 'array',
              items: {
                type: ['string', 'number', 'null'],
                format: 'date-time',
              },
            },
          },
        }),
        'Event',
        extendContext({
          override: { useDates: true },
          spec: {
            components: {
              schemas: {
                Timestamp: { type: 'string', format: 'date-time' },
                Nothing: { type: 'null' },
              },
            },
          },
        }),
      );

      expect(
        formEntries(result.formData, {
          history: [since, null],
          mixed: [null, 3, since],
        }),
      ).toEqual([
        ['history', '2026-01-02T03:04:05.000Z'],
        ['mixed', '3'],
        ['mixed', '2026-01-02T03:04:05.000Z'],
      ]);
    });

    it('serializes Date properties of a deepObject field per their format', () => {
      const [result] = getResReqTypes(
        requestBody(
          {
            type: 'object',
            required: ['range'],
            properties: {
              range: {
                type: 'object',
                properties: {
                  since: { type: 'string', format: 'date-time' },
                  day: { type: 'string', format: 'date' },
                  limit: { type: 'integer' },
                },
              },
            },
          },
          'application/x-www-form-urlencoded',
          { range: { style: 'deepObject' } },
        ),
        'Event',
        useDatesContext,
      );

      expect(
        formEntries(result.formUrlEncoded, {
          range: { since, day: since, limit: 2 },
        }),
      ).toEqual([
        ['range[since]', '2026-01-02T03:04:05.000Z'],
        ['range[day]', '2026-01-02'],
        ['range[limit]', '2'],
      ]);
    });

    it('serializes Date fields of a root oneOf body without JSON quotes', () => {
      const [result] = getResReqTypes(
        requestBody({
          oneOf: [
            {
              type: 'object',
              properties: { at: { type: 'string', format: 'date-time' } },
            },
            {
              type: 'object',
              properties: { on: { type: 'string', format: 'date' } },
            },
          ],
        }),
        'Event',
        useDatesContext,
      );

      expect(formEntries(result.formData, { at: since })).toEqual([
        ['at', '2026-01-02T03:04:05.000Z'],
      ]);
      expect(formEntries(result.formData, { on: since })).toEqual([
        ['on', '2026-01-02'],
      ]);
    });

    it('finds the date format through any depth of composition, and stops on a cycle', () => {
      let deepDate: OpenApiSchemaObject = { type: 'string', format: 'date' };
      for (let wrappers = 0; wrappers < 6; wrappers++) {
        deepDate = { allOf: [deepDate] };
      }
      const [result] = getResReqTypes(
        requestBody({
          type: 'object',
          required: ['deepDate', 'loop'],
          properties: {
            deepDate,
            loop: { $ref: '#/components/schemas/Loop' },
          },
        }),
        'Event',
        extendContext({
          override: { useDates: true },
          spec: {
            components: {
              schemas: {
                Loop: {
                  type: 'string',
                  anyOf: [{ $ref: '#/components/schemas/Loop' }],
                },
              },
            },
          },
        }),
      );

      expect(
        formEntries(result.formData, { deepDate: since, loop: 'x' }),
      ).toEqual([
        ['deepDate', '2026-01-02'],
        ['loop', 'x'],
      ]);
    });

    it('sends an invalid Date as a string instead of throwing', () => {
      const [result] = getResReqTypes(
        requestBody(eventSchema),
        'Event',
        useDatesContext,
      );

      expect(
        formEntries(result.formData, { startsAt: new Date('not a date') }),
      ).toEqual([['startsAt', 'Invalid Date']]);
    });
  });

  describe('useNullForOptional', () => {
    const nullForOptionalContext = extendContext({
      override: { useNullForOptional: true },
    });
    const licenseSchema: OpenApiSchemaObject = {
      type: 'object',
      required: ['number'],
      properties: {
        number: { type: 'string' },
        licenseState: { type: 'string' },
        count: { type: 'integer' },
      },
    };
    const requestBody = (
      contentType: string,
    ): [string, OpenApiRequestBodyObject][] => [
      [
        'requestBody',
        {
          content: { [contentType]: { schema: licenseSchema } },
          required: true,
        },
      ],
    ];

    it('guards optional fields against null in url-encoded bodies', () => {
      const [result] = getResReqTypes(
        requestBody('application/x-www-form-urlencoded'),
        'License',
        nullForOptionalContext,
      );

      expect(result.formUrlEncoded).toContain(
        'formUrlEncoded.append(`number`, licenseRequestBody.number);',
      );
      expect(result.formUrlEncoded).toContain(
        'if(licenseRequestBody.licenseState !== undefined && licenseRequestBody.licenseState !== null) {',
      );
      expect(result.formUrlEncoded).toContain(
        'if(licenseRequestBody.count !== undefined && licenseRequestBody.count !== null) {',
      );
    });

    it('guards optional fields against null in multipart bodies', () => {
      const [result] = getResReqTypes(
        requestBody('multipart/form-data'),
        'License',
        nullForOptionalContext,
      );

      expect(result.formData).toContain(
        'formData.append(`number`, licenseRequestBody.number);',
      );
      expect(result.formData).toContain(
        'if(licenseRequestBody.licenseState !== undefined && licenseRequestBody.licenseState !== null) {',
      );
      expect(result.formData).toContain(
        'if(licenseRequestBody.count !== undefined && licenseRequestBody.count !== null) {',
      );
    });

    it('keeps the undefined-only guard without useNullForOptional', () => {
      const [result] = getResReqTypes(
        requestBody('multipart/form-data'),
        'License',
        context,
      );

      expect(result.formData).toContain(
        'if(licenseRequestBody.count !== undefined) {',
      );
      expect(result.formData).not.toContain('!== null');
    });
  });

  describe('FormData with schema composition (oneOf/anyOf/allOf)', () => {
    // Covers: anyOf at root, nested oneOf, allOf with $ref (#2873)
    it('anyOf at root with scalar, array, oneOf, and allOf branches', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              ClientUpdateDto: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                },
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  anyOf: [
                    {
                      type: 'object',
                      properties: {
                        // Scalar file field
                        avatar: {
                          type: 'string',
                          contentMediaType: 'image/png',
                        },
                        // Field that can be single file or array (nested oneOf)
                        fileOrFiles: {
                          oneOf: [
                            { type: 'string', contentMediaType: 'image/png' },
                            {
                              type: 'array',
                              items: {
                                type: 'string',
                                contentMediaType: 'image/png',
                              },
                            },
                          ],
                        },
                        // Array of oneOf files
                        mixedFiles: {
                          type: 'array',
                          items: {
                            oneOf: [
                              { type: 'string', contentMediaType: 'image/png' },
                              {
                                type: 'string',
                                contentMediaType: 'application/pdf',
                              },
                            ],
                          },
                        },
                      },
                    },
                    {
                      type: 'object',
                      properties: {
                        // Array of files
                        documents: {
                          type: 'array',
                          items: {
                            type: 'string',
                            contentMediaType: 'application/pdf',
                          },
                        },
                      },
                    },
                    // allOf with $ref (#2873)
                    {
                      allOf: [
                        { $ref: '#/components/schemas/ClientUpdateDto' },
                        {
                          type: 'object',
                          properties: {
                            logo: {
                              type: 'string',
                              contentMediaType: 'application/octet-stream',
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
      const schema = result.schemas.find((s) => s.name === 'UploadRequestBody');

      // Result references the schema type
      expect(result.value).toBe('UploadRequestBody');

      // File fields → Blob | File (filename preserved in multipart, #3662)
      expect(schema?.model).toContain('avatar?: Blob | File');
      expect(schema?.model).toContain(
        'fileOrFiles?: Blob | File | (Blob | File)[]',
      );
      expect(schema?.model).toContain('mixedFiles?: (Blob | File)[]'); // array of oneOf
      expect(schema?.model).toContain('documents?: (Blob | File)[]');
      expect(schema?.model).toContain('logo?: Blob | File'); // allOf branch (#2873)

      // allOf with $ref: intersection type (not union)
      expect(schema?.model).toContain('ClientUpdateDto & ({');
    });

    // Regression tests for #3242: multipart/form-data with oneOf/anyOf
    // at the root of a request body (common with @nestjs/swagger or
    // zod-to-openapi for versioned request schemas).
    it('oneOf with a single $ref: FormData variable derives from the DTO name', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              ClientUpdateDto: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  logo: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                },
                required: ['name', 'logo'],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  oneOf: [{ $ref: '#/components/schemas/ClientUpdateDto' }],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // Without the fix, effectivePropName fell back to the controller-derived
      // name and the generated code referenced a variable that was never
      // declared (e.g. uploadRequestBody).
      expect(formData).toContain('clientUpdateDto');
      expect(formData).not.toContain('uploadRequestBody');
    });

    it('oneOf with 2 $refs: FormData uses a runtime Object.entries loop', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              UploadDtoV1: {
                type: 'object',
                properties: {
                  file: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                  metadata: { type: 'string' },
                },
                required: ['file'],
              },
              UploadDtoV2: {
                type: 'object',
                properties: {
                  file: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                  metadata: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                  },
                },
                required: ['file'],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  oneOf: [
                    { $ref: '#/components/schemas/UploadDtoV1' },
                    { $ref: '#/components/schemas/UploadDtoV2' },
                  ],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // Shared fields used to be appended once per variant because TypeScript
      // casts are erased at runtime. The runtime loop appends each key once.
      expect(formData).toContain('Object.entries(');
      expect(formData).not.toMatch(/as UploadDtoV[12]/);
      // Guard against a future refactor reintroducing the per-variant
      // appends keyed off the shared field.
      expect(formData).not.toContain('uploadDtoV1.file');
      expect(formData).not.toContain('uploadDtoV2.file');

      // Variant types are still imported so they remain referenceable.
      const importNames = result.imports.map((i) => i.name);
      expect(importNames).toContain('UploadDtoV1');
      expect(importNames).toContain('UploadDtoV2');
    });

    it('allOf with sibling properties appends each field once (#5020)', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              Base: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  allOf: [{ $ref: '#/components/schemas/Base' }],
                  properties: { photo: { type: 'string' } },
                },
              },
            },
          },
        ],
      ];

      const formData = getResReqTypes(reqBody, 'Upload', ctx)[0].formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      expect(formData.match(/formData\.append\(`name`/g)).toHaveLength(1);
      expect(formData.match(/formData\.append\(`photo`/g)).toHaveLength(1);
    });

    it('allOf inline members share the camelCase collision scope of own properties (#5020)', () => {
      const ctx = extendContext({
        override: { namingConvention: { properties: 'camelCase' } },
      });
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  allOf: [
                    {
                      type: 'object',
                      properties: { first_name: { type: 'string' } },
                    },
                  ],
                  properties: { 'first-name': { type: 'string' } },
                },
              },
            },
          },
        ],
      ];

      const formData = getResReqTypes(reqBody, 'Upload', ctx)[0].formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      expect(formData).toContain(
        'formData.append(`first_name`, uploadRequestBody.first_name)',
      );
      expect(formData).toContain(
        "formData.append(`first-name`, uploadRequestBody['first-name'])",
      );
    });

    it('allOf: FormData still emits per-field appends (no regression)', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              BaseDto: {
                type: 'object',
                properties: { name: { type: 'string' } },
                required: ['name'],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/BaseDto' },
                    {
                      type: 'object',
                      properties: {
                        logo: {
                          type: 'string',
                          contentMediaType: 'application/octet-stream',
                        },
                      },
                      required: ['logo'],
                    },
                  ],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      expect(formData).not.toContain('Object.entries(');
      expect(formData).toContain(
        'formData.append(`name`, uploadRequestBody.name)',
      );
      expect(formData).toContain(
        'formData.append(`logo`, uploadRequestBody.logo)',
      );
    });

    it('nested allOf property ($ref -> allOf -> $ref -> allOf, no explicit type: object): still JSON.stringifies the field', () => {
      // Reproduces a real-world case: a multipart field ("a") whose
      // schema is a $ref to a wrapper that itself is only `allOf: [$ref]`
      // one level deeper than the already-covered "allOf: FormData still
      // emits per-field appends" case above.
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              C: {
                type: 'object',
                properties: { title: { type: 'string' } },
                required: ['title'],
              },
              // No explicit `type: object` here
              B: {
                allOf: [{ $ref: '#/components/schemas/C' }],
              },
              // Same: no explicit `type: object`, just wraps B.
              A: {
                allOf: [{ $ref: '#/components/schemas/B' }],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    a: { $ref: '#/components/schemas/A' },
                  },
                  required: ['a'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'CreateA', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      expect(formData).toContain(
        'formData.append(`a`, JSON.stringify(createARequestBody.a))',
      );
      expect(formData).not.toContain(
        'formData.append(`a`, createARequestBody.a);',
      );
    });

    it('nested allOf property ($ref -> allOf -> $ref -> allOf string): doesnt JSON.stringifies the field', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              C: { type: 'string' },
              // No explicit `type: object` here
              B: {
                allOf: [{ $ref: '#/components/schemas/C' }],
              },
              // Same: no explicit `type: object`, just wraps B.
              A: {
                allOf: [{ $ref: '#/components/schemas/B' }],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    a: { $ref: '#/components/schemas/A' },
                  },
                  required: ['a'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'CreateA', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      expect(formData).toContain('formData.append(`a`, createARequestBody.a);');
      expect(formData).not.toContain('JSON.stringify(createARequestBody.a)');
    });

    it('array property whose items are a pure allOf wrapper (no explicit type: object): JSON.stringifies each item', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              Tag: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              // No explicit `type: object`, only an allOf wrapper.
              TagRef: {
                allOf: [{ $ref: '#/components/schemas/Tag' }],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    tags: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/TagRef' },
                    },
                  },
                  required: ['tags'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'CreateTags', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      expect(formData).toContain(
        'createTagsRequestBody.tags.forEach(value => formData.append(`tags`, JSON.stringify(value)));',
      );
    });

    it('array property whose items are a pure allOf wrapper, EXPLODE arrayHandling: appends the nested item properties', () => {
      const ctx = extendContext({
        override: { formData: { arrayHandling: 'explode', disabled: false } },
        spec: {
          components: {
            schemas: {
              Tag: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              TagRef: {
                allOf: [{ $ref: '#/components/schemas/Tag' }],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    tags: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/TagRef' },
                    },
                  },
                  required: ['tags'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'CreateTags', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      expect(formData).toContain('formData.append(`tags[${index}].name`');
      expect(formData).not.toContain(
        'formData.append(`tags[${index}]`, value)',
      );
    });

    describe('array items that are not plain explodable objects', () => {
      const getTagsFormData = (
        arrayHandling: 'serialize' | 'explode',
        items: OpenApiSchemaObject | OpenApiReferenceObject,
        schemas: Record<string, OpenApiSchemaObject> = {},
      ) => {
        const ctx = extendContext({
          override: {
            formData: { arrayHandling, disabled: false },
          },
          spec: { components: { schemas } },
        });

        const reqBody: [string, OpenApiRequestBodyObject][] = [
          [
            'requestBody',
            {
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    properties: { tags: { type: 'array', items } },
                    required: ['tags'],
                  },
                },
              },
              required: true,
            },
          ],
        ];

        const formData = getResReqTypes(reqBody, 'CreateTags', ctx)[0].formData;
        if (!formData || !isString(formData)) {
          throw new Error('Expected formData to be a defined string');
        }
        return formData;
      };

      it('items that are an allOf wrapper around an array: JSON.stringifies each item', () => {
        const formData = getTagsFormData(
          'serialize',
          { $ref: '#/components/schemas/ListRef' },
          {
            List: { type: 'array', items: { type: 'string' } },
            ListRef: { allOf: [{ $ref: '#/components/schemas/List' }] },
          },
        );

        expect(formData).toContain(
          'createTagsRequestBody.tags.forEach(value => formData.append(`tags`, JSON.stringify(value)));',
        );
      });

      it('EXPLODE on a recursive allOf-wrapped model: stops at the cycle and stringifies the nested items', () => {
        const formData = getTagsFormData(
          'explode',
          { $ref: '#/components/schemas/TagRef' },
          {
            Tag: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                children: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/TagRef' },
                },
              },
            },
            TagRef: { allOf: [{ $ref: '#/components/schemas/Tag' }] },
          },
        );

        expect(formData).toContain('formData.append(`tags[${index}].name`');
        expect(formData).toContain(
          'formData.append(`tags[${index}].children[${index1}]`, JSON.stringify(value))',
        );
      });

      it('EXPLODE on a recursive object property: stops at the cycle and stringifies it', () => {
        const formData = getTagsFormData(
          'explode',
          { $ref: '#/components/schemas/Tag' },
          {
            Tag: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                parent: { $ref: '#/components/schemas/Tag' },
              },
            },
          },
        );

        expect(formData).toContain(
          'formData.append(`tags[${index}].parent`, JSON.stringify(value.parent))',
        );
      });

      it('EXPLODE on items without explodable properties: stringifies each item instead of emitting an empty loop', () => {
        for (const items of [
          { additionalProperties: { type: 'string' } },
          { allOf: [{ type: 'object' }] },
          { type: 'array', items: { type: 'string' } },
        ] satisfies OpenApiSchemaObject[]) {
          expect(getTagsFormData('explode', items)).toContain(
            'createTagsRequestBody.tags.forEach((value, index) => formData.append(`tags[${index}]`, JSON.stringify(value)));',
          );
        }
      });

      it('EXPLODE on nullable object items: skips null items before reading their properties', () => {
        const formData = getTagsFormData('explode', {
          type: ['object', 'null'],
          properties: { name: { type: 'string' } },
        } satisfies OpenApiSchemaObject);

        expect(formData).toContain(
          'if (value !== null && value !== undefined) {',
        );
      });
    });

    describe('nullable anyOf/oneOf wrapper properties', () => {
      // An OAS 3.0 `nullable: true` next to a `$ref` or `allOf` reaches the
      // generators as `anyOf: [{ $ref }, { type: 'null' }]` after the upgrade.
      const schemas: Record<string, OpenApiSchemaObject> = {
        Meta: { type: 'object', properties: { name: { type: 'string' } } },
        Ids: { type: 'array', items: { type: 'integer' } },
        Label: { type: 'string' },
      };

      const getFormData = (
        meta: OpenApiSchemaObject,
        {
          arrayHandling = 'serialize',
          contentType = 'multipart/form-data',
        }: {
          arrayHandling?: 'serialize' | 'explode';
          contentType?: string;
        } = {},
      ) => {
        const ctx = extendContext({
          override: { formData: { arrayHandling, disabled: false } },
          spec: { components: { schemas } },
        });

        const reqBody: [string, OpenApiRequestBodyObject][] = [
          [
            'requestBody',
            {
              content: {
                [contentType]: {
                  schema: { type: 'object', properties: { meta } },
                },
              },
              required: true,
            },
          ],
        ];

        const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
        const formData = result.formData || result.formUrlEncoded;
        if (!formData || !isString(formData)) {
          throw new Error('Expected formData to be a defined string');
        }
        return formData;
      };

      const nullableMeta: OpenApiSchemaObject = {
        anyOf: [{ $ref: '#/components/schemas/Meta' }, { type: 'null' }],
      };

      it('JSON.stringifies a nullable object $ref behind the null guard', () => {
        expect(getFormData(nullableMeta)).toContain(
          'if(uploadRequestBody.meta !== undefined && uploadRequestBody.meta !== null) {\n formData.append(`meta`, JSON.stringify(uploadRequestBody.meta));',
        );
        expect(
          getFormData({
            oneOf: [{ $ref: '#/components/schemas/Meta' }, { type: 'null' }],
          }),
        ).toContain(
          'formData.append(`meta`, JSON.stringify(uploadRequestBody.meta));',
        );
      });

      it('JSON.stringifies a single-branch oneOf object $ref', () => {
        expect(
          getFormData({ oneOf: [{ $ref: '#/components/schemas/Meta' }] }),
        ).toContain(
          'formData.append(`meta`, JSON.stringify(uploadRequestBody.meta));',
        );
      });

      it('JSON.stringifies a nullable object $ref in url-encoded bodies', () => {
        expect(
          getFormData(nullableMeta, {
            contentType: 'application/x-www-form-urlencoded',
          }),
        ).toContain(
          'formUrlEncoded.append(`meta`, JSON.stringify(uploadRequestBody.meta));',
        );
      });

      it('EXPLODE: appends the properties of a nullable object $ref', () => {
        expect(
          getFormData(nullableMeta, { arrayHandling: 'explode' }),
        ).toContain(
          'formData.append(`meta.name`, uploadRequestBody.meta.name);',
        );
      });

      it('iterates a nullable array $ref', () => {
        expect(
          getFormData({
            anyOf: [{ $ref: '#/components/schemas/Ids' }, { type: 'null' }],
          }),
        ).toContain(
          'uploadRequestBody.meta.forEach(value => formData.append(`meta`, value.toString()));',
        );
      });

      it('keeps appending a nullable scalar $ref as is', () => {
        const formData = getFormData({
          anyOf: [{ $ref: '#/components/schemas/Label' }, { type: 'null' }],
        });

        expect(formData).toContain(
          'formData.append(`meta`, uploadRequestBody.meta);',
        );
        expect(formData).not.toContain('JSON.stringify');
      });

      it('does not pick a branch when more than one is not null', () => {
        expect(
          getFormData({
            anyOf: [
              { $ref: '#/components/schemas/Meta' },
              { $ref: '#/components/schemas/Label' },
              { type: 'null' },
            ],
          }),
        ).toContain(
          "typeof uploadRequestBody.meta === 'object' ? JSON.stringify(uploadRequestBody.meta)",
        );
      });

      it('keeps the shape of a schema that only adds constraints through oneOf', () => {
        expect(
          getFormData({
            properties: { name: { type: 'string' } },
            oneOf: [{ required: ['name'] }],
          }),
        ).toContain(
          'formData.append(`meta`, JSON.stringify(uploadRequestBody.meta));',
        );
        expect(
          getFormData({
            type: 'array',
            items: { type: 'string' },
            oneOf: [{ minItems: 1 }],
          }),
        ).toContain(
          'uploadRequestBody.meta.forEach(value => formData.append(`meta`, value));',
        );
      });

      it('JSON.stringifies nullable object $ref array items', () => {
        expect(getFormData({ type: 'array', items: nullableMeta })).toContain(
          'uploadRequestBody.meta.forEach(value => formData.append(`meta`, JSON.stringify(value)));',
        );
      });

      it('EXPLODE: skips null array items before reading their properties', () => {
        const formData = getFormData(
          { type: 'array', items: nullableMeta },
          { arrayHandling: 'explode' },
        );

        expect(formData).toContain(
          'if (value !== null && value !== undefined) {',
        );
        expect(formData).toContain(
          'formData.append(`meta[${index}].name`, value.name);',
        );
      });

      it('JSON.stringifies nullable object $ref items of an array body', () => {
        const ctx = extendContext({ spec: { components: { schemas } } });
        const reqBody: [string, OpenApiRequestBodyObject][] = [
          [
            'requestBody',
            {
              content: {
                'multipart/form-data': {
                  schema: { type: 'array', items: nullableMeta },
                },
              },
              required: true,
            },
          ],
        ];

        expect(getResReqTypes(reqBody, 'Upload', ctx)[0].formData).toContain(
          "uploadRequestBody.forEach(value => formData.append('data', JSON.stringify(value)))",
        );
      });
    });

    it('allOf wrapping a non-object schema: must not JSON.stringify a scalar value', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              StringLeaf: { type: 'string' },
              // No explicit `type: string` here — purely a composition
              // wrapper around a scalar, same shape as the object wrapper
              // case above, but resolving to a non-object.
              WrappedString: {
                allOf: [{ $ref: '#/components/schemas/StringLeaf' }],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    note: { $ref: '#/components/schemas/WrappedString' },
                  },
                  required: ['note'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'CreateNote', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // The resolved schema is a string, so the raw value must be appended
      // as-is — never JSON.stringify'd, which would wire up `"foo"`
      // (quoted) instead of `foo`.
      expect(formData).toContain(
        'formData.append(`note`, createNoteRequestBody.note);',
      );
      expect(formData).not.toContain(
        'JSON.stringify(createNoteRequestBody.note)',
      );
    });

    it('allOf-wrapped object with EXPLODE arrayHandling: nested properties behind allOf must still be appended', () => {
      // Review note: "For an object wrapper with EXPLODE, recursion reads
      // only direct properties. The wrapper has none, so no multipart
      // field is appended." Even once object-detection correctly resolves
      // through allOf, the EXPLODE recursion branch
      // (resolveSchemaPropertiesToFormData -> getSchemaProperties(schema))
      // must also traverse into the allOf branches to find the actual
      // properties — a wrapper schema that is *only* `allOf: [$ref]` has
      // no properties of its own, so naively recursing on it directly
      // silently drops the whole field instead of emitting its nested keys.
      const ctx = extendContext({
        override: { formData: { arrayHandling: 'explode', disabled: false } },
        spec: {
          components: {
            schemas: {
              Leaf: {
                type: 'object',
                properties: { x: { type: 'string' } },
                required: ['x'],
              },
              // No own `properties` or `type: object` — the only way to
              // reach `x` is by resolving through `allOf`.
              WrapperNoOwnProps: {
                allOf: [{ $ref: '#/components/schemas/Leaf' }],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    payload: {
                      $ref: '#/components/schemas/WrapperNoOwnProps',
                    },
                  },
                  required: ['payload'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'CreatePayload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // `x` is required on `Leaf`, and that required-ness must survive
      // being merged through the allOf wrapper too — otherwise it's
      // wrongly emitted behind an `if (... !== undefined)` guard.
      expect(formData).toContain(
        'formData.append(`payload.x`, createPayloadRequestBody.payload.x);',
      );
      expect(formData).not.toContain('!== undefined');
    });

    it('allOf-wrapped object with EXPLODE arrayHandling: properties across a multi-level allOf chain must all be appended', () => {
      // Mirrors the real fixture that surfaced this exact bug in
      // production (AllOfPet -> Pet -> NestedPet -> DoublyNestedPet,
      // tests/specifications/all-of.yaml): a chain of THREE pure allOf
      // wrapper hops, each contributing its own properties (some via
      // their own allOf member, some directly), plus a mix of required
      // and optional fields at different levels. The single-hop EXPLODE
      // test above doesn't exercise recursion depth or required-merging
      // together; this one does, for the arrayHandling mode most likely
      // to expose a shallow (non-recursive) properties/required read.
      const ctx = extendContext({
        override: { formData: { arrayHandling: 'explode', disabled: false } },
        spec: {
          components: {
            schemas: {
              DoublyNestedLeaf: {
                type: 'object',
                properties: { doubleNest: { type: 'number' } },
              },
              // Level 2: own `nest` (optional) + allOf-inherited `doubleNest`.
              NestedWrapper: {
                allOf: [
                  { $ref: '#/components/schemas/DoublyNestedLeaf' },
                  { type: 'object', properties: { nest: { type: 'number' } } },
                ],
              },
              // Level 1: own `id`/`name` (required) + everything inherited
              // from NestedWrapper (nest, doubleNest).
              MidWrapper: {
                allOf: [
                  { $ref: '#/components/schemas/NestedWrapper' },
                  {
                    type: 'object',
                    required: ['id', 'name'],
                    properties: {
                      id: { type: 'integer' },
                      name: { type: 'string' },
                    },
                  },
                ],
              },
              PetDetailLeaf: {
                type: 'object',
                required: ['tag'],
                properties: { tag: { type: 'string' } },
              },
              // Root: pure allOf wrapper, no own properties at all —
              // everything comes from two further levels of composition.
              AllOfPayload: {
                allOf: [
                  { $ref: '#/components/schemas/MidWrapper' },
                  { $ref: '#/components/schemas/PetDetailLeaf' },
                ],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  properties: {
                    payload: { $ref: '#/components/schemas/AllOfPayload' },
                  },
                  required: ['payload'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'CreatePayload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // Optional, two allOf-hops deep: guarded.
      expect(formData).toContain(
        'if(createPayloadRequestBody.payload.doubleNest !== undefined) {',
      );
      expect(formData).toContain(
        'formData.append(`payload.doubleNest`, createPayloadRequestBody.payload.doubleNest.toString())',
      );
      // Optional, one allOf-hop deep: guarded.
      expect(formData).toContain(
        'if(createPayloadRequestBody.payload.nest !== undefined) {',
      );
      expect(formData).toContain(
        'formData.append(`payload.nest`, createPayloadRequestBody.payload.nest.toString())',
      );
      // Required, one allOf-hop deep: unguarded.
      expect(formData).toContain(
        'formData.append(`payload.id`, createPayloadRequestBody.payload.id.toString())',
      );
      expect(formData).toContain(
        'formData.append(`payload.name`, createPayloadRequestBody.payload.name);',
      );
      // Required, sibling allOf branch at the root: unguarded.
      expect(formData).toContain(
        'formData.append(`payload.tag`, createPayloadRequestBody.payload.tag);',
      );
    });

    it('oneOf alongside direct properties: loop skips direct keys to avoid duplicate appends', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              VariantA: {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['a'] },
                  extraA: { type: 'string' },
                },
                required: ['kind'],
              },
              VariantB: {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['b'] },
                  extraB: { type: 'string' },
                },
                required: ['kind'],
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  oneOf: [
                    { $ref: '#/components/schemas/VariantA' },
                    { $ref: '#/components/schemas/VariantB' },
                  ],
                  properties: {
                    name: { type: 'string' },
                    owner: { type: 'string' },
                  },
                  required: ['name'],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // The Object.entries loop skips keys that the direct-properties branch
      // already appends (`name`, `owner`), so those fields are not appended
      // twice at runtime.
      expect(formData).toContain('Object.entries(');
      expect(formData).toContain('["name", "owner"].includes(key)');
      const nameAppendCount = (
        formData.match(/formData\.append\(`name`/g) ?? []
      ).length;
      const ownerAppendCount = (
        formData.match(/formData\.append\(`owner`/g) ?? []
      ).length;
      expect(nameAppendCount).toBe(1);
      expect(ownerAppendCount).toBe(1);
    });

    it('oneOf with an optional body: FormData guards against undefined', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              OptionalBodyDto: {
                type: 'object',
                properties: {
                  file: {
                    type: 'string',
                    contentMediaType: 'application/octet-stream',
                  },
                },
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  oneOf: [{ $ref: '#/components/schemas/OptionalBodyDto' }],
                },
              },
            },
            required: false,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // The runtime loop must defend against an undefined body so callers can
      // safely pass nothing when the body is optional.
      expect(formData).toMatch(/Object\.entries\([^)]*\?\?\s*\{\}\)/);
    });

    it('oneOf with an array of binary files: FormData appends Blob items directly', () => {
      const ctx = extendContext({
        spec: {
          components: {
            schemas: {
              MultiUploadV1: {
                type: 'object',
                properties: {
                  files: {
                    type: 'array',
                    items: {
                      type: 'string',
                      contentMediaType: 'application/octet-stream',
                    },
                  },
                },
              },
              MultiUploadV2: {
                type: 'object',
                properties: {
                  files: {
                    type: 'array',
                    items: {
                      type: 'string',
                      contentMediaType: 'application/octet-stream',
                    },
                  },
                  tag: { type: 'string' },
                },
              },
            },
          },
        },
      });

      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              'multipart/form-data': {
                schema: {
                  oneOf: [
                    { $ref: '#/components/schemas/MultiUploadV1' },
                    { $ref: '#/components/schemas/MultiUploadV2' },
                  ],
                },
              },
            },
            required: true,
          },
        ],
      ];

      const result = getResReqTypes(reqBody, 'Upload', ctx)[0];
      const formData = result.formData;
      if (!formData || !isString(formData)) {
        throw new Error('Expected formData to be a defined string');
      }

      // Array elements that are files must be appended directly. Without the
      // per-element Blob/File/Buffer check, each binary item would have been
      // serialized to "{}" via JSON.stringify.
      expect(formData).toContain('value.forEach');
      expect(formData).toContain('v instanceof Blob');
    });
  });
});

describe('getResReqTypes ($ref response without content)', () => {
  it('should not crash when a $ref response has no content property', () => {
    const ctxWithResponses = extendContext({
      spec: {
        components: {
          schemas: {},
          responses: {
            OK: {
              description: 'OK',
            },
          },
        },
      },
    });

    const responses: [
      string,
      OpenApiReferenceObject | OpenApiResponseObject,
    ][] = [['200', { $ref: '#/components/responses/OK' }]];

    const result = getResReqTypes(responses, 'Response', ctxWithResponses);

    expect(result).toHaveLength(1);
    expect(result[0].value).toBe('Ok');
    expect(result[0].isRef).toBe(true);
    expect(result[0].originalSchema).toBeUndefined();
  });
});

describe('getResReqTypes ($ref request body required default)', () => {
  const noteSchema = {
    type: 'object' as const,
    properties: {
      note: { type: 'string' as const },
    },
    required: ['note'],
  };

  const ctx = extendContext({
    spec: {
      components: {
        requestBodies: {
          UploadBody: {
            content: {
              'multipart/form-data': { schema: noteSchema },
            },
          },
          RequiredUploadBody: {
            content: {
              'multipart/form-data': { schema: noteSchema },
            },
            required: true,
          },
          UrlEncodedBody: {
            content: {
              'application/x-www-form-urlencoded': { schema: noteSchema },
            },
          },
        },
      },
    },
  });

  it('treats a $ref multipart body as optional when required is omitted', () => {
    const reqBody: [string, OpenApiReferenceObject][] = [
      ['requestBody', { $ref: '#/components/requestBodies/UploadBody' }],
    ];

    const formData = getResReqTypes(reqBody, 'Upload', ctx)[0]?.formData;

    expect(formData).toEqual(expect.stringMatching(/\?\.note/));
  });

  it('keeps a $ref multipart body required when required is true', () => {
    const reqBody: [string, OpenApiReferenceObject][] = [
      [
        'requestBody',
        { $ref: '#/components/requestBodies/RequiredUploadBody' },
      ],
    ];

    const formData = getResReqTypes(reqBody, 'Upload', ctx)[0]?.formData;

    expect(formData).toEqual(expect.stringContaining('.note'));
    expect(formData).not.toEqual(expect.stringMatching(/\?\.note/));
  });

  it('treats a $ref url-encoded body as optional when required is omitted', () => {
    const reqBody: [string, OpenApiReferenceObject][] = [
      ['requestBody', { $ref: '#/components/requestBodies/UrlEncodedBody' }],
    ];

    const formUrlEncoded = getResReqTypes(reqBody, 'Upload', ctx)[0]
      ?.formUrlEncoded;

    expect(formUrlEncoded).toEqual(expect.stringMatching(/\?\.note/));
  });
});

describe('getResReqTypes (form-data part content type escaping)', () => {
  it('escapes single quotes in an encoding content type', () => {
    const reqBody: [string, OpenApiRequestBodyObject][] = [
      [
        'requestBody',
        {
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: {
                  note: { type: 'string' },
                },
                required: ['note'],
              },
              encoding: {
                note: { contentType: "text/plain', evil: 'injected" },
              },
            },
          },
          required: true,
        },
      ],
    ];

    const result = getResReqTypes(reqBody, 'Body', context)[0];

    expect(result.formData).toContain(
      String.raw`new Blob([bodyRequestBody.note], { type: 'text/plain\', evil: \'injected' })`,
    );
    expect(result.formData).not.toContain("evil: 'injected'");
  });
});

describe('getResReqTypes (JSON form-data parts, issue #4560)', () => {
  const ctxWithDevice = extendContext({
    spec: {
      components: {
        schemas: {
          DeviceCreateRequest: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        },
      },
    },
  });

  const formDataFor = (
    properties: Record<string, OpenApiSchemaObject | OpenApiReferenceObject>,
    encoding: Record<string, { contentType?: string; style?: 'deepObject' }>,
    {
      mediaType = 'multipart/form-data',
      required = Object.keys(properties),
      ctx = ctxWithDevice,
    }: {
      mediaType?: string;
      required?: string[];
      ctx?: ContextSpec;
    } = {},
  ) => {
    const reqBody: [string, OpenApiRequestBodyObject][] = [
      [
        'requestBody',
        {
          content: {
            [mediaType]: {
              schema: { type: 'object', properties, required },
              encoding,
            },
          },
          required: true,
        },
      ],
    ];
    const result = getResReqTypes(reqBody, 'Body', ctx)[0];
    return mediaType === 'multipart/form-data'
      ? result.formData
      : result.formUrlEncoded;
  };

  const dto = { $ref: '#/components/schemas/DeviceCreateRequest' };

  it('sends an object part with a JSON encoding as a Blob of that type', () => {
    const formData = formDataFor(
      { dto, file: { type: 'string', format: 'binary' } },
      { dto: { contentType: 'application/json' } },
    );

    expect(formData).toContain(
      "formData.append(`dto`, new Blob([JSON.stringify(bodyRequestBody.dto)], { type: 'application/json' }));",
    );
    expect(formData).toContain(
      'formData.append(`file`, bodyRequestBody.file);',
    );
  });

  it('sends an array part with a JSON encoding as one Blob', () => {
    const formData = formDataFor(
      { dtos: { type: 'array', items: dto } },
      { dtos: { contentType: 'application/json' } },
    );

    expect(formData).toContain(
      "formData.append(`dtos`, new Blob([JSON.stringify(bodyRequestBody.dtos)], { type: 'application/json' }));",
    );
    expect(formData).not.toContain('forEach');
  });

  it('keeps a +json type and its parameters on the part', () => {
    const formData = formDataFor(
      { dto },
      { dto: { contentType: 'application/vnd.device+json; charset=utf-8' } },
    );

    expect(formData).toContain(
      "{ type: 'application/vnd.device+json; charset=utf-8' }",
    );
  });

  it('keeps the guard of an optional JSON part', () => {
    const formData = formDataFor(
      { dto },
      { dto: { contentType: 'application/json' } },
      { required: [] },
    );

    expect(formData).toContain('if(bodyRequestBody.dto !== undefined) {');
    expect(formData).toContain(
      'new Blob([JSON.stringify(bodyRequestBody.dto)]',
    );
  });

  it('sends a JSON part as one Blob under exploded array handling', () => {
    const formData = formDataFor(
      { dto },
      { dto: { contentType: 'application/json' } },
      {
        ctx: extendContext({
          spec: ctxWithDevice.spec,
          override: {
            formData: { arrayHandling: 'explode', disabled: false },
          },
        }),
      },
    );

    expect(formData).toContain(
      "formData.append(`dto`, new Blob([JSON.stringify(bodyRequestBody.dto)], { type: 'application/json' }));",
    );
    expect(formData).not.toContain('`dto.name`');
  });

  it.each([
    ['no encoding', {}],
    ['a non-JSON encoding', { dto: { contentType: 'text/plain' } }],
    [
      'a list of types',
      { dto: { contentType: 'application/json, application/xml' } },
    ],
  ])('stringifies an object part as before with %s', (_, encoding) => {
    const formData = formDataFor({ dto }, encoding);

    expect(formData).toContain(
      'formData.append(`dto`, JSON.stringify(bodyRequestBody.dto));',
    );
    expect(formData).not.toContain('new Blob');
  });

  it('leaves url-encoded bodies alone', () => {
    const formUrlEncoded = formDataFor(
      { dto },
      { dto: { contentType: 'application/json' } },
      { mediaType: 'application/x-www-form-urlencoded' },
    );

    expect(formUrlEncoded).not.toContain('new Blob');
    expect(formUrlEncoded).toContain('JSON.stringify(bodyRequestBody.dto)');
  });

  it.each([
    ['a +json type of another top-level type', 'model/gltf+json'],
    [
      'a quoted parameter holding a comma',
      'application/json; profile="urn:example:a,b"',
    ],
  ])('sends a JSON Blob for %s', (_, contentType) => {
    const formData = formDataFor({ dto }, { dto: { contentType } });

    expect(formData).toContain(
      `formData.append(\`dto\`, new Blob([JSON.stringify(bodyRequestBody.dto)]`,
    );
  });

  it.each(['text/json', 'application/jsonp', 'application/json-seq'])(
    'does not read %s as JSON',
    (contentType) => {
      expect(formDataFor({ dto }, { dto: { contentType } })).not.toContain(
        'new Blob',
      );
    },
  );

  it('sends a nullable array part with a JSON encoding as one Blob', () => {
    const formData = formDataFor(
      { tags: { type: ['array', 'null'], items: { type: 'string' } } },
      { tags: { contentType: 'application/json' } },
    );

    expect(formData).toContain('if(bodyRequestBody.tags !== null) {');
    expect(formData).toContain(
      "formData.append(`tags`, new Blob([JSON.stringify(bodyRequestBody.tags)], { type: 'application/json' }));",
    );
    expect(formData).not.toContain('forEach');
  });

  it.each<[string, OpenApiSchemaObject]>([
    [
      'oneOf arrays',
      {
        oneOf: [
          { type: 'array', items: { type: 'string' } },
          { type: 'array', items: { type: 'integer' } },
        ],
      },
    ],
    [
      'anyOf objects',
      {
        anyOf: [
          { $ref: '#/components/schemas/DeviceCreateRequest' },
          { type: 'object', properties: { id: { type: 'integer' } } },
        ],
      },
    ],
    [
      'a nullable oneOf',
      {
        oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }],
      },
    ],
  ])('sends a part composed of %s as one JSON Blob', (_, tags) => {
    const formData = formDataFor(
      { tags },
      { tags: { contentType: 'application/json' } },
    );

    expect(formData).toContain(
      "formData.append(`tags`, new Blob([JSON.stringify(bodyRequestBody.tags)], { type: 'application/json' }));",
    );
    expect(formData).not.toContain('forEach');
  });

  describe('shared and recursive branches', () => {
    const ctxWithTags = extendContext({
      spec: {
        components: {
          schemas: {
            Tags: { type: 'array', items: { type: 'string' } },
            // Refers only to itself, so it never reaches an object or array.
            Loop: { oneOf: [{ $ref: '#/components/schemas/Loop' }] },
          },
        },
      },
    });
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

    it('checks a schema that sibling branches share in each branch', () => {
      const formData = formDataFor(
        { tags: { anyOf: [ref('Tags'), ref('Tags')] } },
        { tags: { contentType: 'application/json' } },
        { ctx: ctxWithTags },
      );

      expect(formData).toContain(
        "formData.append(`tags`, new Blob([JSON.stringify(bodyRequestBody.tags)], { type: 'application/json' }));",
      );
    });

    it('stops on a schema that contains itself', () => {
      const formData = formDataFor(
        { loop: ref('Loop') },
        { loop: { contentType: 'application/json' } },
        { ctx: ctxWithTags },
      );

      expect(formData).not.toContain('new Blob');
    });
  });

  it('leaves a part mixing an object with a primitive as before', () => {
    const formData = formDataFor(
      { tags: { oneOf: [dto, { type: 'string' }] } },
      { tags: { contentType: 'application/json' } },
    );

    expect(formData).not.toContain('new Blob');
  });

  describe('oneOf variant keys', () => {
    const formDataForVariants = (mediaType = 'multipart/form-data') => {
      const reqBody: [string, OpenApiRequestBodyObject][] = [
        [
          'requestBody',
          {
            content: {
              [mediaType]: {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      properties: {
                        dto,
                        file: { type: 'string', format: 'binary' },
                      },
                    },
                    {
                      type: 'object',
                      properties: { note: { type: 'string' } },
                    },
                  ],
                },
                encoding: {
                  dto: { contentType: 'application/json' },
                  file: { contentType: 'application/json' },
                },
              },
            },
            required: true,
          },
        ],
      ];
      const result = getResReqTypes(reqBody, 'Body', ctxWithDevice)[0];
      return mediaType === 'multipart/form-data'
        ? result.formData
        : result.formUrlEncoded;
    };

    it('sends a JSON-encoded variant key as one Blob at runtime', async () => {
      const formData = formDataForVariants() ?? '';
      // The loop is plain JavaScript, so it can run as it is.
      const build = runInNewContext(
        `(bodyRequestBody) => {\n${formData}\nreturn formData;\n}`,
        { FormData, Blob, File, Buffer },
      ) as (body: unknown) => FormData;
      const file = new Blob(['bytes'], { type: 'image/png' });

      const result = build({ dto: { name: 'probe' }, file, note: 'n' });

      const dtoPart = result.get('dto');
      expect(dtoPart).toBeInstanceOf(Blob);
      expect((dtoPart as Blob).type).toBe('application/json');
      expect(await (dtoPart as Blob).text()).toBe('{"name":"probe"}');
      // A file value keeps its own type, whatever its encoding says.
      expect((result.get('file') as Blob).type).toBe('image/png');
      expect(result.get('note')).toBe('n');
    });

    it('leaves url-encoded variant keys alone', () => {
      expect(
        formDataForVariants('application/x-www-form-urlencoded'),
      ).not.toContain('new Blob');
    });
  });
});

describe('allOf resolution helpers (isEffectivelyObjectSchema / collectPropertiesThroughAllOf / collectRequiredThroughAllOf)', () => {
  const StringLeaf: OpenApiSchemaObject = { type: 'string' };
  const ObjectLeaf: OpenApiSchemaObject = {
    type: 'object',
    properties: { x: { type: 'string' } },
    required: ['x'],
  };
  const NoOwnType: OpenApiSchemaObject = {
    properties: { y: { type: 'number' } },
  };

  const ctxWith = (schemas: Record<string, OpenApiSchemaObject>): ContextSpec =>
    extendContext({ spec: { components: { schemas } } });

  describe('isEffectivelyObjectSchema', () => {
    it('true for an explicit type: object', () => {
      expect(isEffectivelyObjectSchema({ type: 'object' }, context)).toBe(true);
    });

    it('true for a type array that includes object', () => {
      expect(
        isEffectivelyObjectSchema({ type: ['object', 'null'] }, context),
      ).toBe(true);
    });

    it('true when properties are present without an explicit type', () => {
      expect(isEffectivelyObjectSchema(NoOwnType, context)).toBe(true);
    });

    it('true when only additionalProperties is present', () => {
      expect(
        isEffectivelyObjectSchema(
          { additionalProperties: { type: 'string' } },
          context,
        ),
      ).toBe(true);
    });

    it('false for a plain scalar schema', () => {
      expect(isEffectivelyObjectSchema(StringLeaf, context)).toBe(false);
    });

    it('false for an empty/unknown schema (never defaults to true)', () => {
      expect(isEffectivelyObjectSchema({}, context)).toBe(false);
    });

    it('true for a single-level allOf wrapping an object $ref', () => {
      const ctx = ctxWith({ ObjectLeaf });
      expect(
        isEffectivelyObjectSchema(
          { allOf: [{ $ref: '#/components/schemas/ObjectLeaf' }] },
          ctx,
        ),
      ).toBe(true);
    });

    it('false for a single-level allOf wrapping a scalar $ref', () => {
      const ctx = ctxWith({ StringLeaf });
      expect(
        isEffectivelyObjectSchema(
          { allOf: [{ $ref: '#/components/schemas/StringLeaf' }] },
          ctx,
        ),
      ).toBe(false);
    });

    it('true through a two-level allOf -> $ref -> allOf -> $ref chain', () => {
      const ctx = ctxWith({
        ObjectLeaf,
        Core: { allOf: [{ $ref: '#/components/schemas/ObjectLeaf' }] },
      });
      expect(
        isEffectivelyObjectSchema(
          { allOf: [{ $ref: '#/components/schemas/Core' }] },
          ctx,
        ),
      ).toBe(true);
    });

    it('false through a two-level allOf -> $ref -> allOf -> $ref chain wrapping a scalar', () => {
      const ctx = ctxWith({
        StringLeaf,
        Core: { allOf: [{ $ref: '#/components/schemas/StringLeaf' }] },
      });
      expect(
        isEffectivelyObjectSchema(
          { allOf: [{ $ref: '#/components/schemas/Core' }] },
          ctx,
        ),
      ).toBe(false);
    });

    it('does not stack-overflow or infinite-loop on a self-referential allOf chain', () => {
      const ctx = ctxWith({
        SelfRef: { allOf: [{ $ref: '#/components/schemas/SelfRef' }] },
      });
      expect(() =>
        // oxlint-disable-next-line typescript/no-non-null-assertion
        isEffectivelyObjectSchema(ctx.spec.components!.schemas!.SelfRef, ctx),
      ).not.toThrow();
      expect(
        // oxlint-disable-next-line typescript/no-non-null-assertion
        isEffectivelyObjectSchema(ctx.spec.components!.schemas!.SelfRef, ctx),
      ).toBe(false);
    });
  });

  describe('collectPropertiesThroughAllOf', () => {
    it('returns own properties unchanged when there is no allOf', () => {
      expect(collectPropertiesThroughAllOf(ObjectLeaf, context)).toEqual({
        x: { type: 'string' },
      });
    });

    it('returns {} for a schema with neither properties nor allOf', () => {
      expect(
        collectPropertiesThroughAllOf({ type: 'object' }, context),
      ).toEqual({});
    });

    it('pulls in properties through a single allOf -> $ref hop', () => {
      const ctx = ctxWith({ ObjectLeaf });
      const wrapper: OpenApiSchemaObject = {
        allOf: [{ $ref: '#/components/schemas/ObjectLeaf' }],
      };
      expect(collectPropertiesThroughAllOf(wrapper, ctx)).toEqual({
        x: { type: 'string' },
      });
    });

    it('pulls in properties through a two-level allOf -> $ref -> allOf -> $ref chain', () => {
      const ctx = ctxWith({
        ObjectLeaf,
        Core: { allOf: [{ $ref: '#/components/schemas/ObjectLeaf' }] },
      });
      const wrapper: OpenApiSchemaObject = {
        allOf: [{ $ref: '#/components/schemas/Core' }],
      };
      expect(collectPropertiesThroughAllOf(wrapper, ctx)).toEqual({
        x: { type: 'string' },
      });
    });

    it('merges properties contributed by multiple allOf members', () => {
      const A: OpenApiSchemaObject = { properties: { a: { type: 'string' } } };
      const B: OpenApiSchemaObject = { properties: { b: { type: 'number' } } };
      const ctx = ctxWith({ A, B });
      const wrapper: OpenApiSchemaObject = {
        allOf: [
          { $ref: '#/components/schemas/A' },
          { $ref: '#/components/schemas/B' },
        ],
      };
      expect(collectPropertiesThroughAllOf(wrapper, ctx)).toEqual({
        a: { type: 'string' },
        b: { type: 'number' },
      });
    });

    it('own properties take precedence over allOf-inherited ones on key conflicts', () => {
      const Base: OpenApiSchemaObject = {
        properties: { a: { type: 'string', description: 'base' } },
      };
      const ctx = ctxWith({ Base });
      const wrapper: OpenApiSchemaObject = {
        allOf: [{ $ref: '#/components/schemas/Base' }],
        properties: { a: { type: 'string', description: 'override' } },
      };
      const property = collectPropertiesThroughAllOf(wrapper, ctx).a;
      expect(
        typeof property === 'object' ? property.description : undefined,
      ).toBe('override');
    });

    it('does not stack-overflow or infinite-loop on a self-referential allOf chain', () => {
      const ctx = ctxWith({
        SelfRef: { allOf: [{ $ref: '#/components/schemas/SelfRef' }] },
      });
      expect(() =>
        collectPropertiesThroughAllOf(
          // oxlint-disable-next-line typescript/no-non-null-assertion
          ctx.spec.components!.schemas!.SelfRef,
          ctx,
        ),
      ).not.toThrow();
    });
  });

  describe('collectRequiredThroughAllOf', () => {
    it('returns own required array unchanged when there is no allOf', () => {
      expect(collectRequiredThroughAllOf(ObjectLeaf, context)).toEqual(['x']);
    });

    it('returns [] for a schema with neither required nor allOf', () => {
      expect(collectRequiredThroughAllOf({ type: 'object' }, context)).toEqual(
        [],
      );
    });

    it('pulls in required through a single allOf -> $ref hop', () => {
      const ctx = ctxWith({ ObjectLeaf });
      const wrapper: OpenApiSchemaObject = {
        allOf: [{ $ref: '#/components/schemas/ObjectLeaf' }],
      };
      expect(collectRequiredThroughAllOf(wrapper, ctx)).toEqual(['x']);
    });

    it('merges required contributed by multiple allOf members plus its own', () => {
      const A: OpenApiSchemaObject = {
        properties: { a: { type: 'string' } },
        required: ['a'],
      };
      const B: OpenApiSchemaObject = {
        properties: { b: { type: 'number' } },
        required: ['b'],
      };
      const ctx = ctxWith({ A, B });
      const wrapper: OpenApiSchemaObject = {
        allOf: [
          { $ref: '#/components/schemas/A' },
          { $ref: '#/components/schemas/B' },
        ],
        required: ['c'],
        properties: { c: { type: 'boolean' } },
      };
      const required = collectRequiredThroughAllOf(wrapper, ctx);
      expect(required).toContain('a');
      expect(required).toContain('b');
      expect(required).toContain('c');
    });

    it('does not stack-overflow or infinite-loop on a self-referential allOf chain', () => {
      const ctx = ctxWith({
        SelfRef: { allOf: [{ $ref: '#/components/schemas/SelfRef' }] },
      });
      expect(() =>
        // oxlint-disable-next-line typescript/no-non-null-assertion
        collectRequiredThroughAllOf(ctx.spec.components!.schemas!.SelfRef, ctx),
      ).not.toThrow();
    });
  });
});

describe('getResReqTypes (formatType form values)', () => {
  const formatTypeContext = (encode?: string) =>
    extendContext({
      override: {
        useDates: true,
        formatType: {
          'date-time': { type: 'Dayjs', ...(encode ? { encode } : {}) },
        },
      },
    });
  const requestBody = (
    schema: OpenApiSchemaObject,
    contentType = 'multipart/form-data',
    encoding?: Record<string, { style: 'deepObject' }>,
  ): [string, OpenApiRequestBodyObject][] => [
    [
      'requestBody',
      {
        content: {
          [contentType]: { schema, ...(encoding ? { encoding } : {}) },
        },
        required: true,
      },
    ],
  ];
  const event: OpenApiSchemaObject = {
    type: 'object',
    required: ['startsAt'],
    properties: {
      startsAt: { type: 'string', format: 'date-time' },
      reminders: {
        type: 'array',
        items: { type: 'string', format: 'date-time' },
      },
    },
  };

  it('encodes fields and array items with encode', () => {
    const [result] = getResReqTypes(
      requestBody(event),
      'Event',
      formatTypeContext('toIso'),
    );
    expect(result.formData).toContain(
      'formData.append(`startsAt`, toIso(eventRequestBody.startsAt));',
    );
    expect(result.formData).toContain(
      'eventRequestBody.reminders.forEach(value => formData.append(`reminders`, toIso(value)))',
    );
    expect(result.formData).not.toContain('$toFormValue');
    expect(result.formatTypeError).toBeUndefined();
  });

  it('skips a nullable root value', () => {
    const formData = (type: 'string' | ['string', 'null']) =>
      getResReqTypes(
        requestBody({ type, format: 'date-time' }),
        'Event',
        formatTypeContext('toIso'),
      )[0].formData;

    expect(formData(['string', 'null'])).toContain(
      "if(eventRequestBody !== undefined && eventRequestBody !== null) {\n formData.append('data', toIso(eventRequestBody))",
    );
    expect(formData('string')).toContain(
      "\nformData.append('data', toIso(eventRequestBody))",
    );
  });

  it('preserves the root null guard for a plain string formatType without encode', () => {
    const plainDateCtx = extendContext({
      override: {
        useDates: true,
        formatType: { date: { type: 'string' } },
      },
    });
    const [nullableResult] = getResReqTypes(
      requestBody({ type: ['string', 'null'], format: 'date' }),
      'Event',
      plainDateCtx,
    );
    expect(nullableResult.formData).toContain(
      "if(eventRequestBody !== undefined && eventRequestBody !== null) {\n formData.append('data', eventRequestBody)\n }",
    );
    expect(nullableResult.formData).not.toContain('$toFormValue');
    expect(nullableResult.formatTypeWarnings).toEqual([]);

    const [requiredResult] = getResReqTypes(
      requestBody({ type: 'string', format: 'date' }),
      'Event',
      plainDateCtx,
    );
    expect(requiredResult.formData).toContain(
      "\nformData.append('data', eventRequestBody)\n",
    );
    expect(requiredResult.formData).not.toContain('$toFormValue');
  });

  it('sends a field without encode through String(), with a warning', () => {
    const [result] = getResReqTypes(
      requestBody(event),
      'Event',
      formatTypeContext(),
    );
    expect(result.formData).toContain(
      'formData.append(`startsAt`, String(eventRequestBody.startsAt));',
    );
    expect(result.formatTypeError).toBeUndefined();
    expect(result.formatTypeWarnings).toEqual([
      'override.formatType.date-time (Dayjs): operation `Event`, form field `startsAt` has no `encode` and is sent through `String()`',
      'override.formatType.date-time (Dayjs): operation `Event`, form field `reminders` has no `encode` and is sent through `String()`',
    ]);
  });

  it('records the error for a deepObject field it cannot reach', () => {
    const [result] = getResReqTypes(
      requestBody(
        {
          type: 'object',
          properties: {
            range: {
              type: 'object',
              properties: { from: { type: 'string', format: 'date-time' } },
            },
          },
        },
        'application/x-www-form-urlencoded',
        { range: { style: 'deepObject' } },
      ),
      'Event',
      formatTypeContext('toIso'),
    );
    expect(result.formatTypeError).toBe(
      "override.formatType.date-time (Dayjs): operation `Event`, the deepObject form field `range` can't encode it",
    );
  });

  it('records the error for a union field it cannot reach', () => {
    const [result] = getResReqTypes(
      requestBody(
        {
          type: 'object',
          properties: {
            range: {
              anyOf: [
                { type: 'string' },
                {
                  type: 'array',
                  items: { type: 'string', format: 'date-time' },
                },
              ],
            },
          },
        },
        'application/x-www-form-urlencoded',
      ),
      'Event',
      formatTypeContext('toIso'),
    );
    expect(result.formatTypeError).toBe(
      "override.formatType.date-time (Dayjs): operation `Event`, the oneOf/anyOf form field `range` can't encode it",
    );
  });

  it("encodes only an operation's unnamed values with Zod schemas", () => {
    const context = extendContext({
      spec: {
        components: {
          schemas: { At: { type: 'string', format: 'date-time' } },
        },
      },
      override: {
        formatType: { 'date-time': { type: 'Dayjs', encode: 'toIso' } },
      },
    });
    context.output.schemas = {
      path: './model',
      type: 'zod',
      splitByTags: false,
    };
    const formData = (schema: OpenApiSchemaObject) =>
      getResReqTypes(requestBody(schema), 'Event', context)[0].formData;

    expect(
      formData({
        type: 'array',
        items: { type: 'string', format: 'date-time' },
      }),
    ).toContain("formData.append('data', toIso(value))");
    expect(formData({ type: 'string', format: 'date-time' })).toContain(
      "formData.append('data', toIso(eventRequestBody))",
    );
    // An object level and a `$ref` have named types, holding the strings.
    expect(formData(event)).not.toContain('toIso');
    expect(
      formData({ type: 'array', items: { $ref: '#/components/schemas/At' } }),
    ).not.toContain('toIso');
  });
});

describe('getResReqTypes ($ref outside components, #4556)', () => {
  const articleSchema: OpenApiSchemaObject = {
    type: 'object',
    properties: { title: { type: 'string' } },
  };
  const ctx = extendContext({
    spec: {
      components: {
        schemas: {},
        responses: {
          Article: {
            description: 'OK',
            content: { 'application/json': { schema: articleSchema } },
          },
        },
      },
      paths: {
        '/articles': {
          post: {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: articleSchema } },
            },
            responses: {},
          },
        },
        '/articles/{id}': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: articleSchema } },
              },
            },
          },
        },
      },
    },
  });

  it('inlines a response that refs another operation instead of importing an undeclared type', () => {
    const responses: [string, OpenApiReferenceObject][] = [
      ['200', { $ref: '#/paths/~1articles~1%7Bid%7D/get/responses/200' }],
    ];
    const [type] = getResReqTypes(responses, 'GetArticleBySlug', ctx);

    expect(type.value).toBe('GetArticleBySlug200');
    expect(type.isRef).toBe(false);
    expect(type.schemas.map(({ name }) => name)).toEqual([
      'GetArticleBySlug200',
    ]);
  });

  it('inlines a request body that refs another operation', () => {
    const requestBodies: [string, OpenApiReferenceObject][] = [
      ['requestBody', { $ref: '#/paths/~1articles/post/requestBody' }],
    ];
    const [type] = getResReqTypes(requestBodies, 'UpdateArticleBody', ctx);

    expect(type.isRef).toBe(false);
    expect(type.schemas.map(({ name }) => name)).toEqual([type.value]);
  });

  it('keeps importing a component response by name', () => {
    const responses: [string, OpenApiReferenceObject][] = [
      ['200', { $ref: '#/components/responses/Article' }],
    ];
    const [type] = getResReqTypes(responses, 'GetArticle', ctx);

    expect(type.value).toBe('Article');
    expect(type.isRef).toBe(true);
    expect(type.schemas).toEqual([]);
  });
});

describe('getResReqTypes (url-encoded fields of a runtime type, #4999)', () => {
  const stringOr = (schema: OpenApiSchemaObject): OpenApiSchemaObject => ({
    anyOf: [schema, { type: 'string', enum: [''] }],
  });
  const map: OpenApiSchemaObject = {
    type: 'object',
    additionalProperties: { type: 'string' },
  };
  const list: OpenApiSchemaObject = { type: 'array', items: map };

  const entries = (
    properties: Record<string, OpenApiSchemaObject>,
    value: unknown,
    override: ContextSpec['output']['override'] | object = {},
    encoding?: Record<string, { style: 'deepObject' }>,
  ) => {
    const [result] = getResReqTypes(
      [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: { type: 'object', properties },
                encoding,
              },
            },
            required: true,
          },
        ],
      ],
      'Body',
      extendContext({ override }),
    );
    const build = runInNewContext(
      toScript(
        `(bodyRequestBody) => {\n${result.formUrlEncoded}\nreturn formUrlEncoded;\n}`,
      ),
      { URLSearchParams, Date },
    ) as (body: unknown) => URLSearchParams;
    return [...build(value)];
  };

  it.each<[string, OpenApiSchemaObject]>([
    ['a union with an object', stringOr(map)],
    ['a union with an array', stringOr(list)],
    [
      'a union with a nullable array',
      { anyOf: [{ type: ['array', 'null'], items: map }, { type: 'string' }] },
    ],
    ['a nested union', { oneOf: [stringOr(list), { type: 'integer' }] }],
    ['an untyped value', {}],
    ['a value of the schema true', true],
    ['an allOf of a union', { allOf: [stringOr(map), { description: 'd' }] }],
  ])('sends the values of %s by their runtime type', (_, schema) => {
    const send = (value: unknown) =>
      entries({ field: schema }, { field: value });

    expect(send('a')).toEqual([['field', 'a']]);
    expect(send(1)).toEqual([['field', '1']]);
    expect(send({ a: 'b' })).toEqual([['field', '{"a":"b"}']]);
    expect(send(['a', { b: 'c' }])).toEqual([
      ['field', 'a'],
      ['field', '{"b":"c"}'],
    ]);
    expect(send(null)).toEqual([]);
    expect(send(undefined)).toEqual([]);
  });

  it('brackets the object keys of a deepObject field', () => {
    const properties = { metadata: stringOr(map) };
    const encoding = { metadata: { style: 'deepObject' } } as const;
    const send = (metadata: unknown, override = {}) =>
      entries(properties, { metadata }, override, encoding);

    expect(send({ a: 'b', c: null })).toEqual([['metadata[a]', 'b']]);
    expect(send('')).toEqual([['metadata', '']]);
    expect(send({ a: 'b' }, { useDates: true })).toEqual([
      ['metadata[a]', 'b'],
    ]);
  });

  it.each([
    ['serialize-with-brackets', ['field[]', 'field[]']],
    ['explode', ['field[0]', 'field[1]']],
  ])('names array items by arrayHandling %s', (arrayHandling, keys) => {
    expect(
      entries(
        { field: stringOr(list) },
        { field: ['a', 'b'] },
        { formData: { arrayHandling, disabled: false } },
      ),
    ).toEqual([
      [keys[0], 'a'],
      [keys[1], 'b'],
    ]);
  });

  it('sends `format: date` values without the time under useDates', () => {
    const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
    const since = new Date(Date.UTC(2026, 0, 2));
    expect(
      entries(
        {
          range: stringOr({ type: 'object', properties: { from: day } }),
          field: stringOr({
            type: 'array',
            items: { type: 'object', properties: { day } },
          }),
        },
        { range: { from: since }, field: [{ day: 'x' }, null] },
        { useDates: true },
        { range: { style: 'deepObject' } },
      ),
    ).toEqual([
      ['range[from]', '2026-01-02'],
      ['field', '{"day":"x"}'],
    ]);
  });

  it('sends a date next to an array or object by its runtime type', () => {
    const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
    const days: OpenApiSchemaObject = {
      allOf: [
        { type: 'array', items: day },
        { type: 'array', maxItems: 2 },
      ],
    };
    const since = new Date(Date.UTC(2026, 0, 2));
    const send = (field: unknown) =>
      entries(
        { field: { anyOf: [day, days, map] } },
        { field },
        { useDates: true },
        { field: { style: 'deepObject' } },
      );

    expect(send(since)).toEqual([['field', '2026-01-02']]);
    expect(send([since, null])).toEqual([['field', '2026-01-02']]);
    expect(send({ a: 'b' })).toEqual([['field[a]', 'b']]);
  });

  it('keeps a union of strings and numbers as it was', () => {
    const [result] = getResReqTypes(
      [
        [
          'requestBody',
          {
            content: {
              'application/x-www-form-urlencoded': {
                schema: {
                  type: 'object',
                  properties: {
                    field: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
                  },
                },
              },
            },
            required: true,
          },
        ],
      ],
      'Body',
      extendContext({}),
    );
    expect(result.formUrlEncoded).toContain(
      'formUrlEncoded.append(`field`, bodyRequestBody.field.toString())',
    );
  });
});

describe('getResReqTypes (multipart values that may be an object, #5157)', () => {
  const object: OpenApiSchemaObject = {
    type: 'object',
    properties: { a: { type: 'string' } },
  };
  const text: OpenApiSchemaObject = { type: 'string' };
  const binary: OpenApiSchemaObject = { type: 'string', format: 'binary' };
  const union: OpenApiSchemaObject = { oneOf: [object, text, binary] };
  const mapped: OpenApiSchemaObject = {
    oneOf: [object, { type: 'string', format: 'token' }],
  };

  const getFormData = (
    schema: OpenApiSchemaObject,
    override: TestOverride = {},
    encoding?: OpenApiMediaTypeObject['encoding'],
  ) =>
    getResReqTypes(
      [
        [
          'requestBody',
          {
            content: { 'multipart/form-data': { schema, encoding } },
            required: true,
          },
        ],
      ],
      'Body',
      extendContext({ override }),
    )[0].formData ?? '';

  const send = (
    schema: OpenApiSchemaObject,
    body: unknown,
    override?: TestOverride,
  ) => {
    const build = runInNewContext(
      toScript(
        `(bodyRequestBody) => {\n${getFormData(schema, override)}\nreturn formData;\n}`,
      ),
      { FormData, Blob, Date },
    ) as (body: unknown) => FormData;
    return [...build(body)];
  };
  const field = (schema: OpenApiSchemaObject): OpenApiSchemaObject => ({
    type: 'object',
    properties: { field: schema },
  });
  const file = new File(['x'], 'x.txt');

  it.each<
    [string, OpenApiSchemaObject, string, (values: unknown[]) => unknown[]]
  >([
    [
      'an array property',
      field({ type: 'array', items: union }),
      'field',
      (values) => [{ field: values }],
    ],
    ['a root array', { type: 'array', items: union }, 'data', (v) => [v]],
    [
      'a property',
      field(union),
      'field',
      (values) => values.map((value) => ({ field: value })),
    ],
  ])(
    'sends an object as JSON, a string and a file unchanged in %s',
    (_, schema, key, toBodies) => {
      const parts = toBodies([{ a: 'b' }, 'c', file]).flatMap((body) =>
        send(schema, body),
      );

      expect(parts).toEqual([
        [key, '{"a":"b"}'],
        [key, 'c'],
        [key, file],
      ]);
      expect(parts[2][1]).toBe(file);
    },
  );

  it('sends the other members of the union by their runtime type', () => {
    const schema = field({
      oneOf: [
        object,
        { type: 'integer' },
        { type: 'array', items: binary },
        { type: 'null' },
      ],
    });

    expect(send(schema, { field: 1 })).toEqual([['field', '1']]);
    expect(send(schema, { field: [file, file] })).toEqual([
      ['field', file],
      ['field', file],
    ]);
    expect(send(schema, { field: null })).toEqual([]);
    expect(send(schema, {})).toEqual([]);
  });

  it('keeps a file next to a date under useDates', () => {
    const items: OpenApiSchemaObject = {
      oneOf: [object, { type: 'string', format: 'date' }, binary],
    };
    const values = [new Date(Date.UTC(2026, 0, 2)), file, { a: 'b' }];
    const sent = ['2026-01-02', file, '{"a":"b"}'];
    const useDates = { useDates: true };

    expect(
      values.flatMap((value) => send(field(items), { field: value }, useDates)),
    ).toEqual(sent.map((value) => ['field', value]));
    expect(
      send(field({ type: 'array', items }), { field: values }, useDates),
    ).toEqual(sent.map((value) => ['field', value]));
    expect(send({ type: 'array', items }, values, useDates)).toEqual(
      sent.map((value) => ['data', value]),
    );
  });

  it.each<[string, OpenApiSchemaObject]>([
    ['a property', field(mapped)],
    ['an array property', field({ type: 'array', items: mapped })],
    ['a root array', { type: 'array', items: mapped }],
  ])(
    'records the error for a formatType value it cannot encode in %s',
    (_, schema) => {
      const [result] = getResReqTypes(
        [
          [
            'requestBody',
            { content: { 'multipart/form-data': { schema } }, required: true },
          ],
        ],
        'Body',
        extendContext({
          override: {
            formatType: { token: { type: 'Token', encode: 'encodeToken' } },
          },
        }),
      );
      expect(result.formatTypeError).toContain("can't encode it");
    },
  );

  it.each<[string, OpenApiSchemaObject]>([
    ['Union', union],
    ['Union[]', { type: 'array', items: union }],
    [
      '{ a?: string } | number[]',
      { oneOf: [object, { type: 'array', items: { type: 'integer' } }] },
    ],
  ])('compiles for a field of the type %s', (type, schema) => {
    const source = `type Union = { a?: string } | string | Blob;
export const build = (bodyRequestBody: { field?: ${type} }) => {
${getFormData(field(schema))}
return formData;
};`;

    expect(
      typeCheck(
        { 'form.ts': source },
        {
          compilerOptions: { strict: true, lib: ['es2022', 'dom'], types: [] },
        },
      ),
    ).toEqual([]);
  });

  it('keeps the output of other unions', () => {
    expect(getFormData(field({ oneOf: [text, binary] }))).toContain(
      'formData.append(`field`, bodyRequestBody.field);',
    );
    expect(
      getFormData(
        field({ oneOf: [object, { type: 'object' }] }),
        {},
        { field: { contentType: 'application/json' } },
      ),
    ).toContain(
      "formData.append(`field`, new Blob([JSON.stringify(bodyRequestBody.field)], { type: 'application/json' }));",
    );
  });
});

describe('getResReqTypes (url-encoded mixed binary union guards, issue #4989)', () => {
  const buildRefBody = (
    properties: Record<string, OpenApiSchemaObject | OpenApiReferenceObject>,
    { useDates = false }: { useDates?: boolean } = {},
  ) => {
    const context = extendContext({
      override: { useDates },
      spec: {
        components: {
          schemas: {
            SharedForm: {
              type: 'object',
              properties,
            },
          },
        },
      },
    });
    const reqBody: [string, OpenApiRequestBodyObject][] = [
      [
        'requestBody',
        {
          content: {
            'application/x-www-form-urlencoded': {
              schema: { $ref: '#/components/schemas/SharedForm' },
            },
          },
          required: true,
        },
      ],
    ];
    return getResReqTypes(reqBody, 'Body', context)[0].formUrlEncoded ?? '';
  };

  it('preserves Date serialization in a referenced binary | date-time union under useDates', () => {
    const code = buildRefBody(
      {
        payload: {
          anyOf: [
            { type: 'string', format: 'binary' },
            { type: 'string', format: 'date-time' },
          ],
        },
      },
      { useDates: true },
    );

    expect(code).toContain(
      "typeof sharedForm.payload === 'object' && (sharedForm.payload as unknown) instanceof Blob",
    );
    expect(code).toContain('toISOString()');
    expect(code).not.toContain("typeof sharedForm.payload === 'string'");
    const run = runInNewContext(
      toScript(
        `((sharedForm) => {\n${code}\nreturn [...formUrlEncoded.entries()]; })`,
      ),
      { URLSearchParams, Blob, Date },
    ) as (body: { payload: unknown }) => [string, string][];
    expect(run({ payload: new Blob(['x']) })).toEqual([]);
    expect(run({ payload: null })).toEqual([]);
    expect(run({ payload: new Date('2026-01-02T00:00:00.000Z') })).toEqual([
      ['payload', '2026-01-02T00:00:00.000Z'],
    ]);
  });

  it('omits Blob and serializes number in a referenced binary | number union without combine override', () => {
    const code = buildRefBody({
      value: {
        anyOf: [{ type: 'string', format: 'binary' }, { type: 'number' }],
      },
    });

    expect(code).toContain(
      "typeof sharedForm.value === 'string' || typeof sharedForm.value === 'number' || typeof sharedForm.value === 'boolean'",
    );
    expect(code).not.toContain('instanceof Blob');
    expect(code).toContain(
      "typeof sharedForm.value === 'string' ? sharedForm.value : sharedForm.value.toString()",
    );
    const run = runInNewContext(
      toScript(
        `((sharedForm) => {\n${code}\nreturn [...formUrlEncoded.entries()]; })`,
      ),
      { URLSearchParams, Blob },
    ) as (body: { value: unknown }) => [string, string][];
    expect(run({ value: new Blob(['x']) })).toEqual([]);
    expect(run({ value: 42 })).toEqual([['value', '42']]);
  });

  it('omits Blob, null, and preserves number/boolean items in binary union arrays', () => {
    const code = buildRefBody({
      items: {
        type: 'array',
        items: {
          anyOf: [
            { type: 'string', format: 'binary' },
            { type: 'number' },
            { type: 'boolean' },
            { type: 'null' },
          ],
        },
      },
    });

    expect(code).toContain(
      "typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'",
    );
    expect(code).not.toContain('instanceof Blob');
    expect(code).toContain(
      "typeof value === 'string' ? value : value.toString()",
    );
    const run = runInNewContext(
      toScript(
        `((sharedForm) => {\n${code}\nreturn [...formUrlEncoded.entries()]; })`,
      ),
      { URLSearchParams, Blob },
    ) as (body: { items: unknown[] }) => [string, string][];
    expect(run({ items: [new Blob(['x']), null, 7, true] })).toEqual([
      ['items', '7'],
      ['items', 'true'],
    ]);
  });

  it('omits Blob and serializes Date items in referenced binary | date-time arrays under useDates', () => {
    const code = buildRefBody(
      {
        items: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string', format: 'binary' },
              { type: 'string', format: 'date-time' },
            ],
          },
        },
      },
      { useDates: true },
    );

    expect(code).toContain("typeof value === 'object'");
    expect(code).toContain('instanceof Blob');
    const run = runInNewContext(
      toScript(
        `((sharedForm) => {\n${code}\nreturn [...formUrlEncoded.entries()]; })`,
      ),
      { URLSearchParams, Blob, Date },
    ) as (body: { items: unknown[] }) => [string, string][];
    expect(
      run({ items: [new Blob(['x']), new Date('2026-01-02T00:00:00.000Z')] }),
    ).toEqual([['items', '2026-01-02T00:00:00.000Z']]);
  });

  it('handles composed binary items in top-level referenced url-encoded arrays', () => {
    const context = extendContext({
      spec: {
        components: {
          schemas: {
            MixedArray: {
              type: 'array',
              items: {
                anyOf: [
                  { type: 'string', format: 'binary' },
                  { type: 'number' },
                  { type: 'null' },
                ],
              },
            },
          },
        },
      },
    });
    const reqBody: [string, OpenApiRequestBodyObject][] = [
      [
        'requestBody',
        {
          content: {
            'application/x-www-form-urlencoded': {
              schema: { $ref: '#/components/schemas/MixedArray' },
            },
          },
          required: true,
        },
      ],
    ];
    const code =
      getResReqTypes(reqBody, 'Body', context)[0].formUrlEncoded ?? '';
    expect(code).toContain(
      "typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'",
    );
    expect(code).not.toContain('instanceof Blob');
    const run = runInNewContext(
      toScript(
        `((mixedArray) => {\n${code}\nreturn [...formUrlEncoded.entries()]; })`,
      ),
      { URLSearchParams, Blob },
    ) as (body: unknown[]) => [string, string][];
    expect(run([new Blob(['x']), null, 7])).toEqual([['data', '7']]);
  });
});

describe.each([
  ['application/x-www-form-urlencoded', 'formUrlEncoded'],
  ['multipart/form-data', 'formData'],
] as const)(
  'getResReqTypes (form body schema without a type in %s, issue #5102)',
  (contentType, form) => {
    const getFields = (schema: OpenApiSchemaObject, body: unknown) => {
      const [result] = getResReqTypes(
        [
          [
            'requestBody',
            { content: { [contentType]: { schema } }, required: true },
          ],
        ],
        'Body',
        extendContext(),
      );
      const build = runInNewContext(
        toScript(`(bodyRequestBody) => {\n${result[form]}\nreturn ${form};\n}`),
        { FormData, URLSearchParams },
      ) as (body: unknown) => FormData | URLSearchParams;
      return [...build(body)];
    };

    it('sends each property as its own field', () => {
      const schema: OpenApiSchemaObject = {
        properties: {
          topic: { type: 'string' },
          private: { type: 'boolean' },
        },
        required: ['topic'],
      };

      expect(getFields(schema, { topic: 'news', private: true })).toEqual([
        ['topic', 'news'],
        ['private', 'true'],
      ]);
    });

    it('sends the value of an enum, which decides the type of the body', () => {
      const schema: OpenApiSchemaObject = {
        properties: { topic: { type: 'string' } },
        enum: ['news'],
      };

      expect(getFields(schema, 'news')).toEqual([['data', 'news']]);
    });
  },
);

describe('getResReqTypes ($ref request body with readOnly properties)', () => {
  const plain: OpenApiSchemaObject = {
    type: 'object',
    properties: { name: { type: 'string' } },
  };

  const getFlag = (content: Record<string, OpenApiSchemaObject>) => {
    const context = extendContext({
      spec: {
        components: {
          requestBodies: {
            PetBody: {
              content: Object.fromEntries(
                Object.entries(content).map(([contentType, schema]) => [
                  contentType,
                  { schema },
                ]),
              ),
            },
          },
        },
      },
    });

    const [result] = getResReqTypes(
      [['requestBody', { $ref: '#/components/requestBodies/PetBody' }]],
      'CreatePet',
      context,
    );

    return result.hasReadonlyProps;
  };

  it.each([
    'application/json',
    'multipart/form-data',
    'application/x-www-form-urlencoded',
  ])('flags a %s body', (contentType) => {
    expect(getFlag({ [contentType]: schemaWithReadOnly })).toBe(true);
  });

  it('flags a readOnly property of a later media type', () => {
    expect(
      getFlag({
        'application/json': plain,
        'application/xml': schemaWithReadOnly,
      }),
    ).toBe(true);
  });

  it('does not flag a body without readOnly properties', () => {
    expect(getFlag({ 'application/json': plain })).toBe(false);
  });
});

describe.each([
  ['application/x-www-form-urlencoded', 'formUrlEncoded'],
  ['multipart/form-data', 'formData'],
] as const)(
  'getResReqTypes (deduplicating form fields across allOf and own properties in %s, issue #5116)',
  (contentType, form) => {
    const generate = (
      schema: OpenApiSchemaObject,
      schemas: Record<string, OpenApiSchemaObject>,
      override?: Partial<ContextSpec['output']['override']>,
    ) => {
      const [result] = getResReqTypes(
        [
          [
            'requestBody',
            { content: { [contentType]: { schema } }, required: true },
          ],
        ],
        'Body',
        extendContext({
          spec: { components: { schemas } },
          override,
        }),
      );
      const code = result[form];
      if (!code || !isString(code)) {
        throw new Error(`Expected ${form} to be a defined string`);
      }
      return code;
    };

    const getFields = (code: string, body: unknown) => {
      const build = runInNewContext(
        toScript(`(bodyRequestBody) => {\n${code}\nreturn ${form};\n}`),
        { FormData, URLSearchParams, encodeURIComponent },
      ) as (body: unknown) => FormData | URLSearchParams;
      return [...build(body)];
    };

    it('sends a field declared in an allOf $ref and in own properties once', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            name: { type: 'string' },
            photo: { type: 'string' },
          },
        },
        {
          Base: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        },
      );

      expect(getFields(code, { name: 'alice', photo: 'pic' })).toEqual([
        ['name', 'alice'],
        ['photo', 'pic'],
      ]);
    });

    it('keeps the typed allOf member property when the own property has no type', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            count: { description: 'must be positive' },
          },
        },
        {
          Base: {
            type: 'object',
            properties: { count: { type: 'integer' } },
          },
        },
      );

      expect(code).toContain('bodyRequestBody.count.toString()');
      expect(getFields(code, { count: 3 })).toEqual([['count', '3']]);
    });

    it('sends the allOf member copy when the own property is readOnly', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            name: { type: 'string', readOnly: true },
            photo: { type: 'string' },
          },
        },
        {
          Base: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        },
      );

      expect(getFields(code, { name: 'alice', photo: 'pic' })).toEqual([
        ['name', 'alice'],
        ['photo', 'pic'],
      ]);
    });

    it('sends the own copy when the allOf member property is readOnly', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            name: { type: 'string' },
          },
        },
        {
          Base: {
            type: 'object',
            properties: { name: { type: 'string', readOnly: true } },
          },
        },
      );

      expect(getFields(code, { name: 'alice' })).toEqual([['name', 'alice']]);
    });

    it('sends a field declared in multiple allOf members once', () => {
      const code = generate(
        {
          allOf: [
            { $ref: '#/components/schemas/First' },
            { $ref: '#/components/schemas/Second' },
          ],
        },
        {
          First: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
          Second: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              age: { type: 'integer' },
            },
          },
        },
      );

      expect(getFields(code, { name: 'alice', age: 30 })).toEqual([
        ['name', 'alice'],
        ['age', '30'],
      ]);
    });

    it('preserves distinct exploded child fields across allOf and own properties', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            metadata: {
              type: 'object',
              properties: {
                a: { type: 'string' },
                b: { type: 'string' },
              },
            },
          },
        },
        {
          Base: {
            type: 'object',
            properties: {
              metadata: {
                type: 'object',
                properties: { a: { type: 'string' } },
              },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(getFields(code, { metadata: { a: 'A', b: 'B' } })).toEqual([
        ['metadata.a', 'A'],
        ['metadata.b', 'B'],
      ]);
    });

    it('preserves exploded child fields when the earlier object declaration has no children', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            metadata: {
              type: 'object',
              properties: { b: { type: 'string' } },
            },
          },
        },
        {
          Base: {
            type: 'object',
            properties: {
              metadata: { type: 'object' },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(getFields(code, { metadata: { b: 'B' } })).toEqual([
        ['metadata.b', 'B'],
      ]);
    });

    it('preserves collision-aware accessor when a duplicate collides under camelCase naming', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            first_name: { type: 'string' },
            firstName: { type: 'string' },
          },
        },
        {
          Base: {
            type: 'object',
            properties: { first_name: { type: 'string' } },
          },
        },
        { namingConvention: { properties: 'camelCase' } },
      );

      expect(
        getFields(code, { first_name: 'snake', firstName: 'camel' }),
      ).toEqual([
        ['first_name', 'snake'],
        ['firstName', 'camel'],
      ]);
    });

    it('keeps typed object serialization when an earlier allOf declaration is untyped', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            metadata: {
              type: 'object',
              properties: { b: { type: 'string' } },
            },
          },
        },
        {
          Base: {
            type: 'object',
            properties: { metadata: {} },
          },
        },
      );

      expect(getFields(code, { metadata: { b: 'B' } })).toEqual([
        ['metadata', '{"b":"B"}'],
      ]);
    });

    it('keeps typed object array items serialization when an earlier allOf declaration has untyped items', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            rows: {
              type: 'array',
              items: {
                type: 'object',
                properties: { b: { type: 'string' } },
              },
            },
          },
        },
        {
          Base: {
            type: 'object',
            properties: {
              rows: { type: 'array', items: {} },
            },
          },
        },
      );

      expect(getFields(code, { rows: [{ b: 'B' }] })).toEqual([
        ['rows', '{"b":"B"}'],
      ]);
    });

    it('merges distinct object array item fields and deduplicates overlaps in explode mode', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            rows: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  a: { type: 'string' },
                  b: { type: 'string' },
                },
              },
            },
          },
        },
        {
          Base: {
            type: 'object',
            properties: {
              rows: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { a: { type: 'string' } },
                },
              },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(getFields(code, { rows: [{ a: 'A', b: 'B' }] })).toEqual([
        ['rows[0].a', 'A'],
        ['rows[0].b', 'B'],
      ]);
    });

    it('expands a sibling allOf member referenced from a property instead of treating it as recursive', () => {
      const code = generate(
        {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            { $ref: '#/components/schemas/Extra' },
          ],
        },
        {
          Base: {
            type: 'object',
            properties: {
              child: { $ref: '#/components/schemas/Extra' },
            },
          },
          Extra: {
            type: 'object',
            properties: {
              name: { type: 'string' },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(
        getFields(code, { child: { name: 'nested' }, name: 'root' }),
      ).toEqual([
        ['child.name', 'nested'],
        ['name', 'root'],
      ]);
    });

    it('expands array items referencing a sibling allOf member instead of treating them as recursive', () => {
      const code = generate(
        {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            { $ref: '#/components/schemas/Extra' },
          ],
        },
        {
          Base: {
            type: 'object',
            properties: {
              children: {
                type: 'array',
                items: { $ref: '#/components/schemas/Extra' },
              },
            },
          },
          Extra: {
            type: 'object',
            properties: {
              name: { type: 'string' },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(
        getFields(code, { children: [{ name: 'nested' }], name: 'root' }),
      ).toEqual([
        ['children[0].name', 'nested'],
        ['name', 'root'],
      ]);
    });

    it('preserves a recursive source via JSON fallback when another source can still expand', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            metadata: {
              type: 'object',
              properties: {
                next: {
                  type: 'object',
                  properties: { tag: { type: 'string' } },
                },
              },
            },
          },
        },
        {
          Node: {
            type: 'object',
            properties: {
              value: { type: 'string' },
              next: { $ref: '#/components/schemas/Node' },
            },
          },
          Base: {
            type: 'object',
            properties: {
              metadata: { $ref: '#/components/schemas/Node' },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(
        getFields(code, {
          metadata: { value: 'root', next: { value: 'child', tag: 'T' } },
        }),
      ).toEqual([
        ['metadata.value', 'root'],
        ['metadata.next', '{"value":"child","tag":"T"}'],
        ['metadata.next.tag', 'T'],
      ]);
    });

    it('keeps inherited allOf fields when a nested object inherits an object ancestor', () => {
      const code = generate(
        { allOf: [{ $ref: '#/components/schemas/Node' }] },
        {
          Node: {
            type: 'object',
            properties: {
              value: { type: 'string' },
              child: { $ref: '#/components/schemas/Extended' },
            },
          },
          Extended: {
            allOf: [
              { $ref: '#/components/schemas/Node' },
              {
                type: 'object',
                properties: {
                  tag: { type: 'string' },
                },
              },
            ],
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(
        getFields(code, {
          value: 'root',
          child: { value: 'child', tag: 'T' },
        }),
      ).toEqual([
        ['value', 'root'],
        ['child.value', 'child'],
        ['child.tag', 'T'],
      ]);
    });

    it('keeps inherited allOf fields when an array item inherits an object ancestor', () => {
      const code = generate(
        { allOf: [{ $ref: '#/components/schemas/Node' }] },
        {
          Node: {
            type: 'object',
            properties: {
              value: { type: 'string' },
              children: {
                type: 'array',
                items: { $ref: '#/components/schemas/Extended' },
              },
            },
          },
          Extended: {
            allOf: [
              { $ref: '#/components/schemas/Node' },
              {
                type: 'object',
                properties: {
                  tag: { type: 'string' },
                },
              },
            ],
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(
        getFields(code, {
          value: 'root',
          children: [{ value: 'child', tag: 'T' }],
        }),
      ).toEqual([
        ['value', 'root'],
        ['children[0].value', 'child'],
        ['children[0].tag', 'T'],
      ]);
    });

    it('merges distinct exploded object fields across an inline allOf member and own properties', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [
            {
              type: 'object',
              properties: {
                metadata: {
                  type: 'object',
                  properties: { a: { type: 'string' } },
                },
              },
            },
          ],
          properties: {
            metadata: {
              type: 'object',
              properties: { b: { type: 'string' } },
            },
          },
        },
        {},
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(getFields(code, { metadata: { a: 'A', b: 'B' } })).toEqual([
        ['metadata.a', 'A'],
        ['metadata.b', 'B'],
      ]);
    });

    it('keeps typed object serialization when an inline allOf member is followed by an untyped own property', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [
            {
              type: 'object',
              properties: {
                metadata: {
                  type: 'object',
                  properties: { a: { type: 'string' } },
                },
              },
            },
          ],
          properties: {
            metadata: { description: 'free-form metadata' },
          },
        },
        {},
      );

      expect(getFields(code, { metadata: { a: 'A' } })).toEqual([
        ['metadata', '{"a":"A"}'],
      ]);
    });

    it('merges distinct exploded object array item fields across an inline allOf member and own properties', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [
            {
              type: 'object',
              properties: {
                rows: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                  },
                },
              },
            },
          ],
          properties: {
            rows: {
              type: 'array',
              items: {
                type: 'object',
                properties: { b: { type: 'string' } },
              },
            },
          },
        },
        {},
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(getFields(code, { rows: [{ a: 'A', b: 'B' }] })).toEqual([
        ['rows[0].a', 'A'],
        ['rows[0].b', 'B'],
      ]);
    });

    it('preserves the JSON fallback for map-shaped array items merged with declared fields in explode mode', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            rows: {
              type: 'array',
              items: {
                type: 'object',
                properties: { b: { type: 'string' } },
              },
            },
          },
        },
        {
          Base: {
            type: 'object',
            properties: {
              rows: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                },
              },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(getFields(code, { rows: [{ a: 'A', b: 'B' }] })).toEqual([
        ['rows[0]', '{"a":"A","b":"B"}'],
        ['rows[0].b', 'B'],
      ]);
    });

    it('preserves numeric conversion when an enum without type is followed by type integer', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [
            {
              type: 'object',
              properties: {
                status: { enum: [1, 2] },
              },
            },
          ],
          properties: {
            status: { type: 'integer' },
          },
        },
        {},
      );

      expect(code).toContain('bodyRequestBody.status.toString()');
      expect(getFields(code, { status: 2 })).toEqual([['status', '2']]);
    });

    it('preserves formatType.encode when a plain string is followed by an encoded string', () => {
      const code = generate(
        {
          type: 'object',
          allOf: [
            {
              type: 'object',
              properties: {
                tag: { type: 'string' },
              },
            },
          ],
          properties: {
            tag: { type: 'string', format: 'encoded-tag' },
          },
        },
        {},
        {
          formatType: {
            'encoded-tag': { type: 'string', encode: 'encodeURIComponent' },
          },
        },
      );

      expect(code).toContain('encodeURIComponent(bodyRequestBody.tag)');
      expect(getFields(code, { tag: 'a b' })).toEqual([['tag', 'a%20b']]);
    });

    it('preserves recursive fallback metadata across shared diamond allOf paths', () => {
      const code = generate(
        {
          allOf: [
            { $ref: '#/components/schemas/Left' },
            { $ref: '#/components/schemas/Right' },
          ],
        },
        {
          Left: {
            allOf: [{ $ref: '#/components/schemas/Leaf' }],
          },
          Right: {
            allOf: [{ $ref: '#/components/schemas/Leaf' }],
          },
          Leaf: {
            type: 'object',
            properties: {
              value: { type: 'string' },
              self: { $ref: '#/components/schemas/Left' },
            },
          },
        },
        { formData: { arrayHandling: 'explode', disabled: false } },
      );

      expect(
        getFields(code, { value: 'root', self: { value: 'nested' } }),
      ).toEqual([
        ['value', 'root'],
        ['self', '{"value":"nested"}'],
        ['self.value', 'nested'],
      ]);
    });

    it('deduplicates shared diamond allOf composition without exponential blowup', () => {
      const levels = 24; // 1 Leaf + 24 * 2 = 49 components (exponential 2^24 would hang)
      const schemas: Record<string, OpenApiSchemaObject> = {
        Leaf: {
          type: 'object',
          properties: {
            name: { type: 'string' },
          },
        },
      };
      let prev = [{ $ref: '#/components/schemas/Leaf' }];
      for (let i = 0; i < levels; i++) {
        schemas[`L${i}A`] = { allOf: prev };
        schemas[`L${i}B`] = { allOf: prev };
        prev = [
          { $ref: `#/components/schemas/L${i}A` },
          { $ref: `#/components/schemas/L${i}B` },
        ];
      }

      const start = performance.now();
      const code = generate({ allOf: prev }, schemas);
      const elapsedMs = performance.now() - start;

      expect(getFields(code, { name: 'alice' })).toEqual([['name', 'alice']]);
      expect(elapsedMs).toBeLessThan(2000);
    });
  },
);
