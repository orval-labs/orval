import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import type {
  ContextSpec,
  OpenApiRequestBodyObject,
  OpenApiSchemaObject,
  ReadonlyRequestBodiesMode,
} from '../types';
import { getBodiesByContentType, getBody } from './body';

const schemaWithReadOnly: OpenApiSchemaObject = {
  type: 'object',
  properties: {
    id: { type: 'integer', readOnly: true },
    name: { type: 'string' },
  },
  required: ['name'],
};

const createContext = (
  preserveReadonlyRequestBodies: ReadonlyRequestBodiesMode = 'strip',
): ContextSpec =>
  createTestContextSpec({
    target: 'spec',
    spec: {
      components: { schemas: {} },
    },
    override: {
      formData: { arrayHandling: 'serialize', disabled: true },
      formUrlEncoded: true,
      enumGenerationType: 'const',
      preserveReadonlyRequestBodies,
      components: {
        schemas: { suffix: '', itemSuffix: 'Item' },
        responses: { suffix: '' },
        parameters: { suffix: '' },
        requestBodies: { suffix: 'Body' },
      },
    },
  });

describe('getBody', () => {
  const requestBody: OpenApiRequestBodyObject = {
    content: {
      'application/json': {
        schema: schemaWithReadOnly,
      },
    },
    required: true,
  };

  it('flags a body whose keys namingConvention.properties renames', () => {
    const renamedBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { pet_name: {} } },
        },
      },
    };
    const context = createContext();
    context.output.override.namingConvention = { properties: 'camelCase' };

    expect(
      getBody({ requestBody: renamedBody, operationName: 'createPet', context })
        .renamesKeys,
    ).toBe(true);
    expect(
      getBody({ requestBody, operationName: 'createPet', context }).renamesKeys,
    ).toBeUndefined();
  });

  it('follows a components/requestBodies ref to the schema it renames', () => {
    // A ref that does not resolve also counts as renaming, so only the
    // camelCase `Owner` body shows that the refs resolve.
    const context = createContext();
    context.spec.components = {
      requestBodies: {
        NewPet: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/NewPet' },
            },
          },
        },
        Owner: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Owner' },
            },
          },
        },
      },
      schemas: {
        NewPet: { type: 'object', properties: { pet_name: {} } },
        Owner: { type: 'object', properties: { ownerName: {} } },
      },
    };
    context.output.override.namingConvention = { properties: 'camelCase' };
    const renamesKeys = (name: string) =>
      getBody({
        requestBody: { $ref: `#/components/requestBodies/${name}` },
        operationName: 'createPet',
        context,
      }).renamesKeys;

    expect(renamesKeys('NewPet')).toBe(true);
    expect(renamesKeys('Owner')).toBeUndefined();
  });

  it('flags a body whose formatType values all have a zod codec', () => {
    const context = createContext();
    context.output.override.formatType = {
      date: { type: 'Temporal.PlainDate', decode: 'Temporal.PlainDate.from' },
      'date-time': { type: 'Dayjs', zod: { codec: 'isoDatetimeCodec' } },
    };
    const formatTypeCodecs = (
      properties: Record<string, OpenApiSchemaObject>,
    ) =>
      getBody({
        requestBody: {
          content: {
            'application/json': { schema: { type: 'object', properties } },
          },
        },
        operationName: 'createEvent',
        context,
      }).formatTypeCodecs;

    expect(
      formatTypeCodecs({ startsAt: { type: 'string', format: 'date-time' } }),
    ).toBe(true);
    expect(
      formatTypeCodecs({
        startsAt: { type: 'string', format: 'date-time' },
        day: { type: 'string', format: 'date' },
      }),
    ).toBeUndefined();
    expect(formatTypeCodecs({ name: { type: 'string' } })).toBeUndefined();
  });

  it('removes readonly request-body modifiers by default', () => {
    const result = getBody({
      requestBody,
      operationName: 'createPet',
      context: createContext(),
    });

    expect(result.definition).toContain('NonReadonly<');
  });

  it('preserves readonly request-body modifiers when configured', () => {
    const result = getBody({
      requestBody,
      operationName: 'createPet',
      context: createContext('preserve'),
    });

    expect(result.definition).not.toContain('NonReadonly<');
    expect(result.definition).toBe('CreatePetBody');
  });

  it('treats request bodies without an explicit required flag as optional', () => {
    const result = getBody({
      requestBody: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                query: { type: 'string' },
              },
            },
          },
        },
      },
      operationName: 'searchPets',
      context: createContext(),
    });

    expect(result.isOptional).toBe(true);
  });

  it('treats referenced request bodies without an explicit required flag as optional', () => {
    const context = createContext();
    context.spec.components = {
      ...context.spec.components,
      requestBodies: {
        SearchPetsBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  query: { type: 'string' },
                },
              },
            },
          },
        },
      },
    };

    const result = getBody({
      requestBody: { $ref: '#/components/requestBodies/SearchPetsBody' },
      operationName: 'searchPets',
      context,
    });

    expect(result.isOptional).toBe(true);
  });

  it('treats referenced request bodies marked required as non-optional', () => {
    const context = createContext();
    context.spec.components = {
      ...context.spec.components,
      requestBodies: {
        CreatePetsBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                },
              },
            },
          },
        },
      },
    };

    const result = getBody({
      requestBody: { $ref: '#/components/requestBodies/CreatePetsBody' },
      operationName: 'createPets',
      context,
    });

    expect(result.isOptional).toBe(false);
  });

  // Regression: #2028 — when an OpenAPI 3.0 spec leaves `required` off the
  // requestBody, orval used to emit a required body parameter. The fix in
  // PR #3263 treats `required !== true` as optional. This test pins the
  // exact shape from #2028: an inline requestBody whose content schema is a
  // `$ref` to components/schemas (not a $ref on the requestBody itself).
  it('treats inline request bodies with a $ref schema and no required flag as optional (#2028)', () => {
    const context = createContext();
    context.spec.components = {
      ...context.spec.components,
      schemas: {
        ...context.spec.components?.schemas,
        BodyDto: {
          type: 'object',
          properties: {
            x: { type: 'string' },
          },
        },
      },
    };

    const result = getBody({
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/BodyDto' },
          },
        },
      },
      operationName: 'createThing',
      context,
    });

    expect(result.isOptional).toBe(true);
  });

  it('treats referenced request bodies marked required: false as optional', () => {
    const context = createContext();
    context.spec.components = {
      ...context.spec.components,
      requestBodies: {
        SearchPetsBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  query: { type: 'string' },
                },
              },
            },
          },
        },
      },
    };

    const result = getBody({
      requestBody: { $ref: '#/components/requestBodies/SearchPetsBody' },
      operationName: 'searchPets',
      context,
    });

    expect(result.isOptional).toBe(true);
  });

  describe('isBlob detection', () => {
    it.each([
      ['application/octet-stream'],
      ['application/pdf'],
      ['application/zip'],
    ])('sets isBlob to true for %s request body', (binaryApplicationType) => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          [binaryApplicationType]: {
            schema: {
              type: 'string',
              contentMediaType: 'application/octet-stream',
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadFile',
        context: createContext(),
      });

      expect(result.isBlob).toBe(true);
    });

    it('sets isBlob to false for application/json request body', () => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { name: { type: 'string' } },
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'createPet',
        context: createContext(),
      });

      expect(result.isBlob).toBe(false);
    });

    it('sets isBlob to true for text/csv with an octet-stream schema', () => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          'text/csv': {
            schema: {
              type: 'string',
              contentMediaType: 'application/octet-stream',
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadCsv',
        context: createContext(),
      });

      expect(result.isBlob).toBe(true);
    });

    // `contentMediaType` is a media type too, so it matches in any case (#4369).
    it('sets isBlob to true for an octet-stream schema declared in mixed case', () => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          'text/csv': {
            schema: {
              type: 'string',
              contentMediaType: 'Application/Octet-Stream',
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadCsv',
        context: createContext(),
      });

      expect(result.isBlob).toBe(true);
    });

    it('sets isBlob to true for image content type', () => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          'image/png': {
            schema: {
              type: 'string',
              contentMediaType: 'application/octet-stream',
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadImage',
        context: createContext(),
      });

      expect(result.isBlob).toBe(true);
    });

    it('sets isBlob to true for */* with an inline octet-stream schema', () => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          '*/*': {
            schema: {
              type: 'string',
              contentMediaType: 'application/octet-stream',
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadFile',
        context: createContext(),
      });

      expect(result.isBlob).toBe(true);
    });

    it('sets isBlob to true for $ref to an octet-stream schema', () => {
      const context = createContext();
      context.spec.components = {
        ...context.spec.components,
        schemas: {
          ...context.spec.components?.schemas,
          TestPdfFile: {
            type: 'string',
            contentMediaType: 'application/octet-stream',
          },
        },
      };

      const requestBody: OpenApiRequestBodyObject = {
        content: {
          '*/*': {
            schema: { $ref: '#/components/schemas/TestPdfFile' },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadFile',
        context,
      });

      expect(result.isBlob).toBe(true);
    });

    it('sets isBlob to true for schema with contentMediaType: application/octet-stream', () => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          'application/json': {
            schema: {
              type: 'string',
              contentMediaType: 'application/octet-stream',
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadFile',
        context: createContext(),
      });

      expect(result.isBlob).toBe(true);
    });

    it('sets isBlob to false when contentMediaType has contentEncoding (base64-encoded string)', () => {
      const requestBody: OpenApiRequestBodyObject = {
        content: {
          'application/json': {
            schema: {
              type: 'string',
              contentMediaType: 'application/octet-stream',
              contentEncoding: 'base64',
            },
          },
        },
        required: true,
      };

      const result = getBody({
        requestBody,
        operationName: 'uploadFile',
        context: createContext(),
      });

      expect(result.isBlob).toBe(false);
    });
  });

  describe('nonBlobBody', () => {
    const binary = { schema: { type: 'string', format: 'binary' } } as const;
    const object = {
      schema: { type: 'object', properties: { a: { type: 'string' } } },
    } as const;
    const text = { schema: { type: 'string' } } as const;
    const getUploadBody = (content: OpenApiRequestBodyObject['content']) =>
      getBody({
        requestBody: { content, required: true },
        operationName: 'upload',
        context: createContext(),
      });

    it.each<[string, OpenApiRequestBodyObject['content'], object]>([
      [
        'JSON',
        { 'application/json': object, 'image/png': binary },
        { contentType: 'application/json', definition: 'UploadBodyOne' },
      ],
      [
        'text',
        { 'text/plain': text, 'application/octet-stream': binary },
        { contentType: 'text/plain', definition: 'string' },
      ],
      [
        'several media types',
        {
          'application/json': object,
          'text/plain': text,
          'image/png': binary,
        },
        {
          contentType: '',
          definition: 'UploadBodyOne | string',
          rawString: true,
        },
      ],
      [
        'several JSON media types',
        {
          'application/json': text,
          'application/hal+json': object,
          'image/png': binary,
        },
        { contentType: '', definition: 'string | UploadBodyTwo' },
      ],
      [
        'a form',
        { 'multipart/form-data': object, 'image/png': binary },
        { contentType: '', definition: 'UploadBodyOne' },
      ],
    ])(
      'describes %s beside a binary media type',
      (_name, content, expected) => {
        const result = getUploadBody(content);

        expect(result.isBlob).toBe(true);
        expect(result.nonBlobBody).toEqual(expected);
      },
    );

    it.each<[string, OpenApiRequestBodyObject['content']]>([
      ['only binary', { 'image/png': binary, 'image/jpeg': binary }],
      ['never binary', { 'application/json': object, 'text/plain': text }],
    ])('is not set for a body that is %s', (_name, content) => {
      expect(getUploadBody(content).nonBlobBody).toBeUndefined();
    });
  });

  describe('content type filter on media types sharing a schema', () => {
    const createPetContext = () => {
      const context = createContext();
      context.spec.components = {
        ...context.spec.components,
        schemas: {
          ...context.spec.components?.schemas,
          Pet: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        },
      };
      return context;
    };

    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/Pet' },
        },
        'application/vnd.vendor.v1+json': {
          schema: { $ref: '#/components/schemas/Pet' },
        },
      },
      required: true,
    };

    it('keeps the body for an included media type that is not listed first (#1717)', () => {
      const result = getBody({
        requestBody,
        operationName: 'createPet',
        context: createPetContext(),
        contentType: { include: ['application/vnd.vendor.v1+json'] },
      });

      expect(result.definition).toBe('Pet');
      expect(result.implementation).toBe('pet');
      expect(result.contentType).toBe('application/vnd.vendor.v1+json');
    });

    it('keeps the body when the first media type is excluded', () => {
      const result = getBody({
        requestBody,
        operationName: 'createPet',
        context: createPetContext(),
        contentType: { exclude: ['application/json'] },
      });

      expect(result.definition).toBe('Pet');
      expect(result.contentType).toBe('application/vnd.vendor.v1+json');
    });

    it('still emits the shared schema once when no filter is set', () => {
      const result = getBody({
        requestBody,
        operationName: 'createPet',
        context: createPetContext(),
      });

      expect(result.definition).toBe('Pet');
      expect(result.implementation).toBe('pet');
      expect(result.contentType).toBe('application/json');
    });

    describe('when the body is a $ref to components/requestBodies', () => {
      const createPetBodyContext = () => {
        const context = createPetContext();
        context.spec.components = {
          ...context.spec.components,
          requestBodies: { PetBody: requestBody },
        };
        return context;
      };

      const refRequestBody = { $ref: '#/components/requestBodies/PetBody' };

      it('keeps the body for an included media type that is not listed first', () => {
        const result = getBody({
          requestBody: refRequestBody,
          operationName: 'createPet',
          context: createPetBodyContext(),
          contentType: { include: ['application/vnd.vendor.v1+json'] },
        });

        expect(result.definition).toBe('PetBodyBody');
        expect(result.implementation).toBe('petBodyBody');
        expect(result.contentType).toBe('application/vnd.vendor.v1+json');
      });

      it('falls back to the next media type when the first is excluded', () => {
        const result = getBody({
          requestBody: refRequestBody,
          operationName: 'createPet',
          context: createPetBodyContext(),
          contentType: { exclude: ['application/json'] },
        });

        expect(result.definition).toBe('PetBodyBody');
        expect(result.contentType).toBe('application/vnd.vendor.v1+json');
      });

      it('drops the body when no media type passes the filter', () => {
        const result = getBody({
          requestBody: refRequestBody,
          operationName: 'createPet',
          context: createPetBodyContext(),
          contentType: {
            exclude: ['application/json', 'application/vnd.vendor.v1+json'],
          },
        });

        expect(result.definition).toBe('');
        expect(result.contentType).toBe('');
      });

      it('uses the first media type when no filter is set', () => {
        const result = getBody({
          requestBody: refRequestBody,
          operationName: 'createPet',
          context: createPetBodyContext(),
        });

        expect(result.definition).toBe('PetBodyBody');
        expect(result.contentType).toBe('application/json');
      });
    });
  });

  describe('x-codegen-request-body-name', () => {
    it('uses custom name from inline request body extension', () => {
      const result = getBody({
        requestBody: {
          'x-codegen-request-body-name': 'petData',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
          required: true,
        },
        operationName: 'createPet',
        context: createContext(),
      });

      expect(result.implementation).toBe('petData');
    });

    it('uses custom name from referenced request body extension', () => {
      const context = createContext();
      context.spec.components = {
        ...context.spec.components,
        requestBodies: {
          CreatePetBody: {
            'x-codegen-request-body-name': 'resource',
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
              },
            },
          },
        },
      };

      const result = getBody({
        requestBody: { $ref: '#/components/requestBodies/CreatePetBody' },
        operationName: 'createPet',
        context,
      });

      expect(result.implementation).toBe('resource');
    });

    it('falls back to default naming when extension is absent', () => {
      const result = getBody({
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
          required: true,
        },
        operationName: 'createPet',
        context: createContext(),
      });

      expect(result.implementation).toBe('createPetBody');
    });

    it('sanitizes the extension value through standard naming pipeline', () => {
      const result = getBody({
        requestBody: {
          'x-codegen-request-body-name': 'my-body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
          required: true,
        },
        operationName: 'createPet',
        context: createContext(),
      });

      expect(result.implementation).toBe('myBody');
    });

    it('falls back to default naming when extension is non-string', () => {
      const result = getBody({
        requestBody: {
          'x-codegen-request-body-name': 123,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
          required: true,
        },
        operationName: 'createPet',
        context: createContext(),
      });

      expect(result.implementation).toBe('createPetBody');
    });
  });
});

describe('getBodiesByContentType', () => {
  const multiContentTypeRequestBody: OpenApiRequestBodyObject = {
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: { name: { type: 'string' } },
        },
      },
      'multipart/form-data': {
        schema: {
          type: 'object',
          properties: { name: { type: 'string' } },
        },
      },
    },
    required: true,
  };

  const singleContentTypeRequestBody: OpenApiRequestBodyObject = {
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: { name: { type: 'string' } },
        },
      },
    },
    required: true,
  };

  it('returns a single entry with empty suffix when only one content type', () => {
    const result = getBodiesByContentType({
      requestBody: singleContentTypeRequestBody,
      operationName: 'updateProfile',
      context: createContext(),
    });

    expect(result).toHaveLength(1);
    expect(result[0].contentTypeSuffix).toBe('');
  });

  it('returns separate entries per content type when multiple content types', () => {
    const result = getBodiesByContentType({
      requestBody: multiContentTypeRequestBody,
      operationName: 'updateProfile',
      context: createContext(),
    });

    expect(result).toHaveLength(2);
    expect(result[0].contentTypeSuffix).toBe('Json');
    expect(result[1].contentTypeSuffix).toBe('FormData');
  });

  it('applies the content type filter before splitting', () => {
    const result = getBodiesByContentType({
      requestBody: multiContentTypeRequestBody,
      operationName: 'updateProfile',
      context: createContext(),
      contentType: { exclude: ['application/json'] },
    });

    expect(result).toHaveLength(1);
    expect(result[0].contentTypeSuffix).toBe('');
    expect(result[0].contentType).toBe('multipart/form-data');
  });

  it('maps known content types to correct suffixes', () => {
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/xml': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/octet-stream': {
          schema: {
            type: 'string',
            contentMediaType: 'application/octet-stream',
          },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result).toHaveLength(3);
    expect(result[0].contentTypeSuffix).toBe('Json');
    expect(result[1].contentTypeSuffix).toBe('Xml');
    expect(result[2].contentTypeSuffix).toBe('Blob');
  });

  it('derives PascalCase suffix for unknown content types', () => {
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/vnd.api+json': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result).toHaveLength(2);
    expect(result[0].contentTypeSuffix).toBe('Json');
    expect(result[1].contentTypeSuffix).toBe('VndApiJson');
  });

  it('strips non-identifier characters from the derived suffix', () => {
    // The suffix is concatenated into generated identifiers, so a media type
    // carrying statement-breaking punctuation must not survive into one.
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        "application/x-evil; q=1) { globalThis['pwned'] = 'yes'; } function unused(":
          {
            schema: { type: 'object', properties: { b: { type: 'string' } } },
          },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result).toHaveLength(2);
    expect(result[1].contentTypeSuffix).toMatch(/^[A-Za-z0-9_]+$/);
    expect(result[1].contentTypeSuffix).not.toContain('(');
    expect(result[1].contentTypeSuffix).not.toContain(')');
    expect(result[1].contentTypeSuffix).not.toContain(';');
    expect(result[1].contentTypeSuffix).not.toContain(' ');
  });

  it('falls back to a usable suffix when nothing identifier-safe remains', () => {
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        "application/'''": {
          schema: { type: 'object', properties: { b: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result).toHaveLength(2);
    expect(result[1].contentTypeSuffix).toBe('Content');
  });

  it('keeps `$`, which is legal in both a subtype and an identifier', () => {
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/a$b': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/ab': {
          schema: { type: 'object', properties: { b: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result[0].contentTypeSuffix).toBe('A$b');
    expect(result[1].contentTypeSuffix).toBe('Ab');
  });

  it('numbers suffixes that two different media types reduce to', () => {
    // `-` and `+` are both split points, so these would otherwise both be `AB`
    // and emit two declarations with the same name.
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/a-b': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/a+b': {
          schema: { type: 'object', properties: { b: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result).toHaveLength(2);
    expect(result[0].contentTypeSuffix).toBe('AB');
    expect(result[1].contentTypeSuffix).toBe('AB2');
  });

  it('does not hand out a number that another media type already reduces to', () => {
    // `application/a-b2` reduces to `AB2` on its own, which is also what the
    // second `AB` variant gets numbered to.
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/a-b': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/a+b': {
          schema: { type: 'object', properties: { b: { type: 'string' } } },
        },
        'application/a-b2': {
          schema: { type: 'object', properties: { c: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    const suffixes = result.map((r) => r.contentTypeSuffix);

    expect(suffixes).toHaveLength(3);
    expect(new Set(suffixes).size).toBe(3);
    expect(suffixes[0]).toBe('AB');
    expect(suffixes[1]).toBe('AB2');
  });

  it('numbers the fallback suffix for two punctuation-only media types', () => {
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        "application/'''": {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/!!!': {
          schema: { type: 'object', properties: { b: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result).toHaveLength(2);
    expect(result[0].contentTypeSuffix).toBe('Content');
    expect(result[1].contentTypeSuffix).toBe('Content2');
  });

  it('does not hand out a fallback number that a real media type reduces to', () => {
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        "application/'''": {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        'application/!!!': {
          schema: { type: 'object', properties: { b: { type: 'string' } } },
        },
        'application/content2': {
          schema: { type: 'object', properties: { c: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    const suffixes = result.map((r) => r.contentTypeSuffix);

    expect(suffixes).toHaveLength(3);
    expect(new Set(suffixes).size).toBe(3);
    expect(suffixes[0]).toBe('Content');
    expect(suffixes[1]).toBe('Content2');
  });

  it('does not resolve inherited members of the content type map', () => {
    // A plain index lookup would return `Object.prototype.toString` here and
    // splice the function source into the generated identifier.
    // An object literal can declare that key, but TypeScript then checks the
    // value against `Object.prototype.toString` and drops contextual typing,
    // so the nested schema's `type` is a widened `string`.
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
        toString: {
          // @ts-expect-error — toString is checked against Object.prototype.toString
          schema: { type: 'object', properties: { b: { type: 'string' } } },
        },
      },
      required: true,
    };

    const result = getBodiesByContentType({
      requestBody,
      operationName: 'testOp',
      context: createContext(),
    });

    expect(result).toHaveLength(2);
    expect(result[1].contentTypeSuffix).toBe('ToString');
    expect(result[1].contentTypeSuffix).toMatch(/^[A-Za-z0-9_$]+$/);
  });

  it('keeps the toFormValue body name when emitting the form value helper (#4999)', () => {
    const body = getBody({
      requestBody: {
        required: true,
        content: {
          'application/x-www-form-urlencoded': {
            schema: { $ref: '#/components/schemas/ToFormValue' },
          },
        },
      },
      operationName: 'send',
      context: createTestContextSpec({
        spec: {
          components: {
            schemas: {
              ToFormValue: {
                type: 'object',
                properties: {
                  field: {
                    oneOf: [
                      { type: 'string' },
                      { type: 'array', items: { type: 'string' } },
                    ],
                  },
                },
              },
            },
          },
        },
        override: { useDates: true },
      }),
    });

    expect(body.implementation).toBe('toFormValue');
    expect(body.formUrlEncoded).toContain('const $toFormValue =');
    expect(body.formUrlEncoded).toContain('$toFormValue(toFormValue.field)');
  });
});

describe('jsonScalar', () => {
  const pet: OpenApiSchemaObject = { type: 'object', properties: {} };
  const getJsonScalar = (
    schema: OpenApiSchemaObject,
    contentType = 'application/json',
  ) => {
    const context = createContext();
    context.spec.components = {
      schemas: { Pet: pet, Name: { type: 'string' } },
    };
    return getBody({
      requestBody: { content: { [contentType]: { schema } } },
      operationName: 'createPet',
      context,
    }).jsonScalar;
  };

  it.each<[string, OpenApiSchemaObject]>([
    ['a string', { type: 'string' }],
    ['a nullable number', { type: ['number', 'null'] }],
    ['a $ref to a string', { $ref: '#/components/schemas/Name' }],
    ['an untyped enum', { enum: ['a', 1, null] }],
    ['an untyped const', { const: true }],
    ['a file const', { type: 'string', format: 'binary', const: 'Rex' }],
    [
      'a nullable file const',
      { type: ['string', 'null'], format: 'binary', const: 'Rex' },
    ],
    ['a described string', { allOf: [{ type: 'string' }, { minLength: 1 }] }],
    ['a union of scalars', { anyOf: [{ type: 'string' }, { type: 'null' }] }],
  ])('is always for %s', (_name, schema) => {
    expect(getJsonScalar(schema)).toBe('always');
  });

  it.each<[string, OpenApiSchemaObject]>([
    ['an untyped schema', {}],
    ['untyped prefixItems', { prefixItems: [{ type: 'string' }] }],
    ['a nullable object', { type: ['object', 'null'] }],
    [
      'an object or a string',
      { oneOf: [{ $ref: '#/components/schemas/Pet' }, { type: 'string' }] },
    ],
    [
      'a composition next to type null',
      { type: 'null', allOf: [{ $ref: '#/components/schemas/Pet' }] },
    ],
    // An inline member of a composition is a `Blob`, any other a string.
    ['a file enum', { type: 'string', format: 'binary', enum: ['Rex'] }],
    [
      'a nullable file enum',
      { type: ['string', 'null'], format: 'binary', enum: ['Rex', null] },
    ],
    ['a nullable file', { type: ['string', 'null'], format: 'binary' }],
    [
      'a nullable object const',
      { type: ['object', 'null'], const: { name: 'Rex' } },
    ],
  ])('is sometimes for %s', (_name, schema) => {
    expect(getJsonScalar(schema)).toBe('sometimes');
  });

  it.each<[string, OpenApiSchemaObject]>([
    ['an object', pet],
    ['an array', { type: 'array', items: { type: 'string' } }],
    ['untyped properties', { properties: { name: { type: 'string' } } }],
    ['a file', { type: 'string', format: 'binary' }],
    [
      'an allOf with an untyped member',
      { allOf: [{ $ref: '#/components/schemas/Pet' }, { description: 'New' }] },
    ],
  ])('is not set for %s', (_name, schema) => {
    expect(getJsonScalar(schema)).toBeUndefined();
  });

  it('is set for JSON media types only', () => {
    expect(getJsonScalar({ type: 'string' }, 'application/a+json')).toBe(
      'always',
    );
    expect(getJsonScalar({ type: 'string' }, 'text/plain')).toBeUndefined();
  });

  it('visits a schema once however many paths lead to it', () => {
    const context = createContext();
    const ref = (index: number) => ({
      $ref: `#/components/schemas/Node${index}`,
    });
    const depth = 25;
    let reads = 0;
    const schemas: Record<string, OpenApiSchemaObject> = {
      [`Node${depth}`]: { type: 'string' },
      [`Node${depth + 1}`]: { type: 'string' },
    };
    for (let index = 0; index < depth; index++) {
      schemas[`Node${index}`] = {
        get anyOf() {
          reads++;
          return [ref(index + 1), ref(index + 2)];
        },
      };
    }
    context.spec.components = { schemas };

    const body = getBody({
      requestBody: { content: { 'application/json': { schema: ref(0) } } },
      operationName: 'createPet',
      context,
    });
    expect(body.jsonScalar).toBe('always');
    // One path at a time reads it more than 100,000 times.
    expect(reads).toBeLessThan(depth * 20);
  });

  it('follows a composition that refers back to itself', () => {
    const context = createContext();
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    context.spec.components = {
      schemas: {
        Base: { oneOf: [ref('Child'), { type: 'string' }] },
        Child: { anyOf: [ref('Base'), { type: 'object' }] },
        // `resolveRef` copies the target of a `$ref` with a `type` list.
        Copied: {
          anyOf: [
            { ...ref('Copied'), type: ['object', 'null'] },
            { type: 'object' },
          ],
        },
      },
    };
    for (const name of ['Base', 'Child', 'Copied']) {
      expect(
        getBody({
          requestBody: {
            content: { 'application/json': { schema: ref(name) } },
          },
          operationName: 'createPet',
          context,
        }).jsonScalar,
      ).toBe('sometimes');
    }
  });
});
