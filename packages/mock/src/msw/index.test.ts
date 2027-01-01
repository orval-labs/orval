import type {
  GeneratorOptions,
  GeneratorVerbOptions,
  OpenApiSchemaObject,
  ResReqTypesValue,
} from '@orval/core';
import { OutputMockType, PropertySortOrder, Verbs } from '@orval/core';
import { http } from 'msw';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
  createTestResReqTypesValue,
} from '../../../core/src/test-utils';
import { generateFaker } from '../faker';
import { generateMSW, generateMSWImports } from './index';

describe('generateMSW', () => {
  const mockVerbOptions = createTestGeneratorVerbOptions({
    operationId: 'getUser',
    operationName: 'getUser',
    typeName: 'getUser',
    verb: 'get',
    tags: [],
    response: {
      imports: [],
      definition: { success: 'User' },
      types: { success: [{ key: '200', value: 'User' }] },
      contentTypes: ['application/json'],
    },
  });

  const baseOptions = createTestGeneratorOptions({
    route: '/users/{id}',
    pathRoute: '/users/{id}',
    output: 'test',
    context: { target: 'test' },
  });

  const generate = (overrides: Partial<GeneratorOptions> = {}) =>
    generateMSW(mockVerbOptions, { ...baseOptions, ...overrides });

  describe('delay functionality', () => {
    it('should not include delay call when no delay is provided', () => {
      const result = generate();
      expect(result.implementation.handler).not.toContain('await delay');
    });

    it('should include delay call when delay is a number', () => {
      const result = generate({
        mock: { type: OutputMockType.MSW, delay: 100 },
      });
      expect(result.implementation.handler).toContain('await delay(100);');
    });

    it('should not include delay call when delay is false', () => {
      const result = generate({
        mock: { type: OutputMockType.MSW, delay: false },
      });
      expect(result.implementation.handler).not.toContain('await delay');
    });

    it('should execute delay function immediately when delayFunctionLazyExecute is false', () => {
      const result = generate({
        mock: {
          type: OutputMockType.MSW,
          delay: () => 200,
          delayFunctionLazyExecute: false,
        },
      });
      expect(result.implementation.handler).toContain('await delay(200);');
    });

    it('should preserve delay function when delayFunctionLazyExecute is true', () => {
      const result = generate({
        mock: {
          type: OutputMockType.MSW,
          delay: () => 10,
          delayFunctionLazyExecute: true,
        },
      });
      expect(result.implementation.handler).toContain(
        'await delay((() => 10)());',
      );
    });

    it('should handle delay function in override.mock', () => {
      const result = generate({
        override: {
          ...baseOptions.override,
          mock: { delay: () => 300, delayFunctionLazyExecute: true },
        },
      });
      expect(result.implementation.handler).toContain(
        'await delay((() => 300)());',
      );
    });

    it('should prioritize override.mock.delay over options.mock.delay', () => {
      const result = generate({
        mock: { type: OutputMockType.MSW, delay: 100 },
        override: { ...baseOptions.override, mock: { delay: 500 } },
      });
      expect(result.implementation.handler).toContain('await delay(500);');
      expect(result.implementation.handler).not.toContain('await delay(100);');
    });

    it('should prioritize override.mock.delayFunctionLazyExecute', () => {
      const result = generate({
        mock: {
          type: OutputMockType.MSW,
          delay: () => 100,
          delayFunctionLazyExecute: false,
        },
        override: {
          ...baseOptions.override,
          mock: { delay: () => 200, delayFunctionLazyExecute: true },
        },
      });
      expect(result.implementation.handler).toContain(
        'await delay((() => 200)());',
      );
    });
  });

  describe('handler generation', () => {
    it('should generate a valid MSW handler', () => {
      const result = generate({
        mock: { type: OutputMockType.MSW, delay: 100 },
      });

      expect(result.implementation.handlerName).toBe('getGetUserMockHandler');
      expect(result.implementation.handler).toContain(
        'export const getGetUserMockHandler',
      );
      expect(result.implementation.handler).toContain('return http.get');
    });

    it('should not include JSON.stringify in handler (uses HttpResponse.json or null body)', () => {
      const result = generate();

      // When there is no mock data, handler returns HttpResponse with null body
      // When there IS mock data, handler should use HttpResponse.json (not JSON.stringify)
      expect(result.implementation.handler).not.toContain('JSON.stringify');
    });

    it('should handle binary/Blob response types without JSON.stringify', () => {
      const blobVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: {
            success: [{ key: '200', value: 'Blob' }],
          },
          contentTypes: ['application/octet-stream'],
        },
      });

      const result = generateMSW(blobVerbOptions, baseOptions);

      expect(result.implementation.handler).not.toContain('JSON.stringify');
      expect(result.implementation.handler).toContain(
        'application/octet-stream',
      );
      // The declared Blob type is kept end to end (#4062)
      expect(result.implementation.handler).toContain(
        'overrideResponse?: Blob',
      );
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
      // The mock function should return a Blob
      expect(result.implementation.function).toContain('new Blob([');
      expect(result.implementation.function).not.toContain('ArrayBuffer');
    });

    // Regression: issue #869 — a binary 200 next to a 204 No Content yields
    // `Blob | void`, which `new HttpResponse()` does not accept.
    it('should branch on undefined for binary responses unioned with void', () => {
      const blobVoidVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob | void' },
          types: {
            success: [
              { key: '200', value: 'Blob' },
              { key: '204', value: 'void' },
            ],
          },
          contentTypes: ['application/octet-stream'],
        },
      });

      const result = generateMSW(blobVoidVerbOptions, baseOptions);
      const handler = result.implementation.handler;

      expect(handler).toContain('const binaryBody =');
      expect(handler).toContain('binaryBody === undefined');
      expect(handler).toContain('new HttpResponse(null, { status: 204 })');
      expect(handler).toContain('new HttpResponse(binaryBody');
      expect(handler).toContain('application/octet-stream');
    });

    it.each([
      { bodyStatus: '200', emptyStatus: '205' },
      { bodyStatus: '201', emptyStatus: '200' },
    ])(
      'should return $emptyStatus for a referenced no-content response and $bodyStatus for JSON',
      ({ bodyStatus, emptyStatus }) => {
        const body = {
          key: bodyStatus,
          value: 'User',
          contentType: 'application/json',
          originalSchema: { type: 'object' as const },
        };
        const empty = {
          key: emptyStatus,
          value: 'ResetResponse',
          isRef: true,
          contentType: '',
        };
        const { implementation } = generateMSW(
          createTestGeneratorVerbOptions({
            ...mockVerbOptions,
            response: {
              ...mockVerbOptions.response,
              definition: { success: 'User | ResetResponse' },
              types: {
                success:
                  bodyStatus < emptyStatus ? [body, empty] : [empty, body],
              },
            },
          }),
          baseOptions,
        );

        expect(implementation.handler).toContain(
          'overrideResponse?: User | ResetResponse',
        );
        expect(implementation.handler).toContain('resolvedBody === undefined');
        expect(implementation.handler).toContain(
          `new HttpResponse(null, { status: ${emptyStatus} })`,
        );
        expect(implementation.handler).toContain(
          `HttpResponse.json(resolvedBody, { status: ${bodyStatus} })`,
        );
        expect(implementation.function).not.toContain('ResetResponse');
      },
    );

    it('should handle image content types as binary', () => {
      const imageVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: {
            success: [{ key: '200', value: 'Blob', contentType: 'image/png' }],
          },
          contentTypes: ['image/png'],
        },
      });

      const result = generateMSW(imageVerbOptions, baseOptions);

      expect(result.implementation.handler).not.toContain('JSON.stringify');
      expect(result.implementation.handler).toContain('image/png');
    });

    it('should handle font content types as binary', () => {
      const fontVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: {
            success: [{ key: '200', value: 'Blob', contentType: 'font/woff2' }],
          },
          contentTypes: ['font/woff2'],
        },
      });

      const result = generateMSW(fontVerbOptions, baseOptions);

      expect(result.implementation.handler).not.toContain('JSON.stringify');
      expect(result.implementation.handler).toContain('font/woff2');
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
    });

    // Regression: issue #3065
    // When the OpenAPI upgrader converts `format: binary` to
    // `contentMediaType: application/octet-stream` (OAS 3.0 → 3.1), the mock
    // generator must still emit a binary mock — not `faker.string.alpha(...)` —
    // even when the declared content type is JSON-like (e.g. application/json).
    it('should generate Blob mock for binary schema under JSON content types', () => {
      const binaryJsonVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Blob' },
          types: {
            success: [
              {
                key: '200',
                value: 'Blob',
                contentType: 'application/json',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
                imports: [],
                schemas: [],
                type: 'string',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
              },
              {
                key: '200',
                value: 'Blob',
                contentType: 'text/json',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
                imports: [],
                schemas: [],
                type: 'string',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/json', 'text/json'],
        },
      });

      const result = generateMSW(binaryJsonVerbOptions, baseOptions);

      expect(result.implementation.function).toContain('new Blob([');
      expect(result.implementation.function).not.toContain(
        'faker.string.alpha',
      );
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
    });

    // `contentMediaType` is a media type too, so the upgraded `format: binary`
    // is binary in any case (#4369).
    it('should generate Blob mock for a mixed-case octet-stream schema', () => {
      const binaryJsonVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Blob' },
          types: {
            success: [
              {
                key: '200',
                value: 'Blob',
                contentType: 'application/json',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'Application/Octet-Stream',
                },
                imports: [],
                schemas: [],
                type: 'string',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/json'],
        },
      });

      const result = generateMSW(binaryJsonVerbOptions, baseOptions);

      expect(result.implementation.function).toContain('new Blob([');
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
    });

    it('should handle application/pdf as binary', () => {
      const pdfVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: {
            success: [
              { key: '200', value: 'Blob', contentType: 'application/pdf' },
            ],
          },
          contentTypes: ['application/pdf'],
        },
      });

      const result = generateMSW(pdfVerbOptions, baseOptions);

      expect(result.implementation.handler).not.toContain('JSON.stringify');
      expect(result.implementation.handler).toContain('application/pdf');
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
    });

    it('should generate Blob mock for $ref to a binary schema', () => {
      const refBinaryVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'TestPdfFile' },
          types: {
            success: [
              {
                key: '200',
                value: 'TestPdfFile',
                contentType: '*/*',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
                imports: [{ name: 'TestPdfFile' }],
                schemas: [],
                type: 'string',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['*/*'],
        },
      });

      const result = generateMSW(refBinaryVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
      expect(result.implementation.handler).not.toContain('JSON.stringify');
      // The ref alias resolves to Blob, which is what the mock now returns, so
      // the declared return type is kept as-is (#4062).
      expect(result.implementation.function).toContain(': TestPdfFile');
      expect(result.implementation.function).toContain('new Blob([');
    });

    it('should keep aliased ref imports for $ref binary schemas', () => {
      const aliasedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: '__TestPdfFile' },
          types: {
            success: [
              {
                key: '200',
                value: '__TestPdfFile',
                contentType: '*/*',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
                imports: [{ name: 'TestPdfFile', alias: '__TestPdfFile' }],
                schemas: [],
                type: 'string',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['*/*'],
        },
      });

      const result = generateMSW(aliasedVerbOptions, baseOptions);

      expect(result.implementation.function).toContain(': __TestPdfFile');
      expect(result.implementation.function).toContain('new Blob([');
    });

    it('should not force binary path when preferredContentType narrows to a non-binary success variant', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Pet | Blob' },
          types: {
            success: [
              {
                key: '200',
                value: 'Pet',
                contentType: 'application/json',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
              {
                key: '200',
                value: 'Blob',
                contentType: 'application/octet-stream',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
                imports: [],
                schemas: [],
                type: 'string',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/json', 'application/octet-stream'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/json',
        },
      });

      expect(result.implementation.handler).not.toContain(
        'HttpResponse.arrayBuffer',
      );
      expect(result.implementation.handler).toContain('HttpResponse.json');
    });

    it('should not force binary path when preferredContentType is text/plain for object schema', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Pet' },
          types: {
            success: [
              {
                key: '200',
                value: 'Pet',
                contentType: 'application/json',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
              {
                key: '200',
                value: 'Pet',
                contentType: 'text/plain',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/json', 'text/plain'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'text/plain',
        },
      });

      // Should NOT use HttpResponse.arrayBuffer — the schema is an object, not binary
      expect(result.implementation.handler).not.toContain(
        'HttpResponse.arrayBuffer',
      );
      // Should use the text path with JSON.stringify for the object payload
      expect(result.implementation.handler).toContain('JSON.stringify');
      expect(result.implementation.handler).toContain('HttpResponse.text');
    });

    it('should not force binary path when preferredContentType is application/xml for object schema', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Pet' },
          types: {
            success: [
              {
                key: '200',
                value: 'Pet',
                contentType: 'application/json',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
              {
                key: '200',
                value: 'Pet',
                contentType: 'application/xml',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/json', 'application/xml'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/xml',
        },
      });

      // Should NOT use HttpResponse.arrayBuffer — the schema is an object, not binary
      expect(result.implementation.handler).not.toContain(
        'HttpResponse.arrayBuffer',
      );
      // Should use the xml helper with JSON.stringify
      expect(result.implementation.handler).toContain('HttpResponse.xml');
    });

    it('should not discard body when preferredContentType is application/octet-stream for object schema', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Pet' },
          types: {
            success: [
              {
                key: '200',
                value: 'Pet',
                contentType: 'application/json',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
              {
                key: '200',
                value: 'Pet',
                contentType: 'application/octet-stream',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/json', 'application/octet-stream'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/octet-stream',
        },
      });

      // Should NOT force binary path — the object schema is not binary (no
      // octet-stream contentMediaType)
      expect(result.implementation.handler).not.toContain(
        'new HttpResponse(binaryBody',
      );
      // Should use HttpResponse.json since no text-like content type is involved
      expect(result.implementation.handler).toContain('HttpResponse.json');
      // The selected media type should be preserved on the json fallback header
      expect(result.implementation.handler).toContain(
        "headers: { 'Content-Type': 'application/octet-stream' }",
      );
    });

    it('should keep binary response for schema-less application/octet-stream with preferredContentType (#5115)', () => {
      const verbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Blob' },
          types: {
            success: [
              {
                key: '200',
                value: 'Blob',
                contentType: 'application/octet-stream',
                originalSchema: undefined,
                imports: [],
                schemas: [],
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/octet-stream'],
        },
      });

      const result = generateMSW(verbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/octet-stream',
        },
      });

      expect(result.implementation.function).toContain('new Blob([');
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
      expect(result.implementation.handler).toContain(
        "headers: { 'Content-Type': 'application/octet-stream' }",
      );
      expect(result.implementation.handler).not.toContain('HttpResponse.json');
    });

    it.each(['application/zip', 'application/octet-stream; charset=binary'])(
      'should treat %s as binary using core isBinaryContentType (#5115)',
      (contentType) => {
        const verbOptions = createTestGeneratorVerbOptions({
          ...mockVerbOptions,
          response: {
            imports: [],
            definition: { success: 'Blob' },
            types: {
              success: [
                {
                  key: '200',
                  value: 'Blob',
                  contentType,
                  originalSchema: undefined,
                  imports: [],
                  schemas: [],
                  isEnum: false,
                  isRef: false,
                  hasReadonlyProps: false,
                },
              ],
            },
            contentTypes: [contentType],
          },
        });

        const result = generateMSW(verbOptions, baseOptions);

        expect(result.implementation.handler).toContain(
          'new HttpResponse(binaryBody',
        );
        expect(result.implementation.handler).toContain(
          `headers: { 'Content-Type': '${contentType}' }`,
        );
        expect(result.implementation.handler).not.toContain(
          'HttpResponse.json',
        );
      },
    );

    it('should mock application/octet-stream with string schema as Blob when preferredContentType matches (#5115)', () => {
      const verbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Blob' },
          types: {
            success: [
              {
                key: '200',
                value: 'Blob',
                contentType: 'application/octet-stream',
                originalSchema: { type: 'string' },
                imports: [],
                schemas: [],
                type: 'string',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/octet-stream'],
        },
      });

      const result = generateMSW(verbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/octet-stream',
        },
      });

      expect(result.implementation.function).toContain('new Blob([');
      expect(result.implementation.function).not.toContain(
        'faker.string.alpha',
      );
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
    });

    it('should keep an inline object under application/octet-stream as JSON when preferredContentType matches (#5115)', () => {
      const verbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Blob' },
          types: {
            success: [
              {
                key: '200',
                value: 'Blob',
                contentType: 'application/octet-stream',
                originalSchema: {
                  type: 'object',
                  required: ['name'],
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: false,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/octet-stream'],
        },
      });

      const result = generateMSW(verbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/octet-stream',
        },
      });

      expect(result.implementation.function).toContain('name: faker.string');
      expect(result.implementation.function).not.toContain('new Blob([');
      expect(result.implementation.handler).toContain('HttpResponse.json');
      expect(result.implementation.handler).not.toContain('binaryBody');
    });

    it('should not let an error-only binary media type make the success handler binary (#5115)', () => {
      const success = {
        key: '200',
        value: 'Pet',
        contentType: 'application/json',
        originalSchema: {
          type: 'object' as const,
          required: ['name'],
          properties: { name: { type: 'string' as const } },
        },
        imports: [],
        schemas: [],
        type: 'object' as const,
        isEnum: false,
        isRef: false,
        hasReadonlyProps: false,
      };
      const verbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Pet', errors: 'Blob' },
          types: {
            success: [success],
            errors: [
              {
                ...success,
                key: '400',
                value: 'Blob',
                contentType: 'application/zip',
                originalSchema: undefined,
              },
            ],
          },
          contentTypes: ['application/json', 'application/zip'],
        },
      });

      const result = generateMSW(verbOptions, {
        ...baseOptions,
        mock: { type: OutputMockType.MSW, generateEachHttpStatus: true },
      });
      const [successHandler, errorHandler] = [
        result.implementation.handler.split('MockHandler200')[0],
        result.implementation.handler.split('MockHandler400')[1],
      ];

      expect(successHandler).toContain('HttpResponse.json');
      expect(successHandler).not.toContain('application/zip');
      expect(errorHandler).toContain('new HttpResponse(binaryBody');
      expect(errorHandler).toContain(
        "headers: { 'Content-Type': 'application/zip' }",
      );
    });

    it('should take the binary header from the success response, not an earlier error media type (#5115)', () => {
      const success = {
        key: '200',
        value: 'Blob',
        contentType: 'application/pdf',
        originalSchema: undefined,
        imports: [],
        schemas: [],
        isEnum: false,
        isRef: false,
        hasReadonlyProps: false,
      };
      const verbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Blob', errors: 'Blob' },
          types: {
            success: [success],
            errors: [
              { ...success, key: '400', contentType: 'application/zip' },
            ],
          },
          contentTypes: ['application/zip', 'application/pdf'],
        },
      });

      const result = generateMSW(verbOptions, baseOptions);

      expect(result.implementation.handler).toContain(
        "headers: { 'Content-Type': 'application/pdf' }",
      );
    });

    describe('binary media types and schema structure (#5115)', () => {
      const pet = {
        type: 'object' as const,
        required: ['name'],
        properties: { name: { type: 'string' as const } },
      };
      const spec = {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
        components: { schemas: { Pet: pet, Raw: { type: 'string' as const } } },
      };
      const blobResponse = (
        contentType: string,
        originalSchema: ResReqTypesValue['originalSchema'],
        overrides: Partial<ResReqTypesValue> = {},
      ) => ({
        key: '200',
        value: 'Blob',
        contentType,
        originalSchema,
        imports: [],
        schemas: [],
        isEnum: false,
        isRef: false,
        hasReadonlyProps: false,
        ...overrides,
      });
      const generateFor = (
        success: ReturnType<typeof blobResponse>[],
        preferredContentType?: string,
        errorContentTypes: string[] = [],
      ) =>
        generateMSW(
          createTestGeneratorVerbOptions({
            ...mockVerbOptions,
            response: {
              imports: [],
              definition: {
                success: [...new Set(success.map(({ value }) => value))].join(
                  ' | ',
                ),
              },
              types: { success },
              contentTypes: [
                ...errorContentTypes,
                ...success.map(({ contentType }) => contentType),
              ],
            },
          }),
          {
            ...baseOptions,
            context: { ...baseOptions.context, spec },
            mock: { type: OutputMockType.MSW, preferredContentType },
          },
        ).implementation;

      it.each([
        ['an inline object', 'application/zip', pet, false],
        ['an inline object', 'application/octet-stream', pet, false],
        [
          'a $ref to an object',
          'application/pdf',
          { $ref: '#/components/schemas/Pet' },
          true,
        ],
        [
          'a composed object',
          'application/zip',
          { allOf: [{ $ref: '#/components/schemas/Pet' }] },
          false,
        ],
      ])(
        'serves %s under %s as JSON without a preference',
        (_, contentType, schema, isRef) => {
          const { handler } = generateFor([
            blobResponse(contentType, schema, { isRef }),
          ]);

          expect(handler).toContain('HttpResponse.json');
          expect(handler).not.toContain('binaryBody');
          expect(handler).toContain(
            `headers: { 'Content-Type': '${contentType}' }`,
          );
        },
      );

      it.each(['application/problem+json', 'text/plain'])(
        'does not serve a structured binary response as an error-only %s',
        (errorContentType) => {
          const { handler } = generateFor(
            [blobResponse('application/zip', pet)],
            undefined,
            [errorContentType],
          );

          expect(handler).toContain('HttpResponse.json');
          expect(handler).toContain(
            "headers: { 'Content-Type': 'application/zip' }",
          );
          expect(handler).not.toContain(errorContentType);
        },
      );

      it('keeps a nullable binary schema on the binary path', () => {
        const { handler, function: factory } = generateFor([
          blobResponse('image/png', {
            anyOf: [{ type: 'string', format: 'binary' }, { type: 'null' }],
          }),
        ]);

        expect(factory).toContain('new Blob([');
        expect(handler).toContain('new HttpResponse(binaryBody');
      });

      it.each([undefined, 'application/octet-stream'])(
        'mocks a $ref to a plain string as Blob with preference %s',
        (preferredContentType) => {
          const { handler, function: factory } = generateFor(
            [
              blobResponse(
                'application/octet-stream',
                { $ref: '#/components/schemas/Raw' },
                { isRef: true },
              ),
            ],
            preferredContentType,
          );

          expect(factory).toContain('new Blob([');
          expect(handler).toContain('new HttpResponse(binaryBody');
        },
      );

      it.each([
        ['application/json', ''],
        [
          'application/vnd.pet+json',
          ", headers: { 'Content-Type': 'application/vnd.pet+json' }",
        ],
      ])(
        'serves a %s candidate next to a binary one as JSON',
        (contentType, headers) => {
          const { handler } = generateFor([
            blobResponse(contentType, pet, { value: 'Pet' }),
            blobResponse('application/zip', undefined),
          ]);

          expect(handler).toContain(
            'binaryBody instanceof Blob\n      ? new HttpResponse(binaryBody',
          );
          expect(handler).toContain(
            "headers: { 'Content-Type': 'application/zip' }",
          );
          expect(handler).toContain(
            `: HttpResponse.json(binaryBody, { status: 200${headers} })`,
          );
        },
      );

      it('keeps the no-content branch when JSON and binary are mixed', () => {
        const { handler } = generateFor([
          blobResponse('application/json', pet, { value: 'Pet' }),
          blobResponse('application/zip', undefined),
          blobResponse('', undefined, { key: '204', value: 'void' }),
        ]);

        expect(handler).toContain('new HttpResponse(null, { status: 204 })');
        expect(handler).toContain('binaryBody instanceof Blob');
        expect(handler).toContain('HttpResponse.json(binaryBody');
      });

      it('sends text next to a binary response unencoded', () => {
        const { handler } = generateFor([
          blobResponse('text/plain', { type: 'string' }, { value: 'string' }),
          blobResponse('application/zip', undefined),
        ]);

        expect(handler).toMatch(
          /typeof binaryBody === 'string'\s+\? new HttpResponse\(binaryBody,[^?:]*status: 200,\s+headers: \{ 'Content-Type': 'text\/plain' \}\s+\}\)\s+: new HttpResponse\(binaryBody,[^?:]*status: 200,\s+headers: \{ 'Content-Type': 'application\/zip' \}/,
        );
        expect(handler).not.toContain('HttpResponse.json');
      });

      it('serves text, JSON and binary candidates with their own media type', () => {
        const { handler } = generateFor([
          blobResponse('text/plain', { type: 'string' }, { value: 'string' }),
          blobResponse('application/json', pet, { value: 'Pet' }),
          blobResponse('application/zip', undefined),
        ]);

        expect(handler).toMatch(
          /typeof binaryBody === 'string'[\s\S]*'text\/plain'[\s\S]*binaryBody instanceof Blob\s[\s\S]*'application\/zip'[\s\S]*HttpResponse\.json\(binaryBody/,
        );
      });

      it('does not take a bodyless response for JSON next to a binary one', () => {
        const { handler } = generateFor([
          blobResponse('application/zip', undefined),
          blobResponse('application/json', undefined, {
            key: '204',
            value: 'void',
          }),
        ]);

        expect(handler).toContain('new HttpResponse(null, { status: 204 })');
        expect(handler).toContain('new HttpResponse(binaryBody');
        expect(handler).not.toContain('HttpResponse.json');
      });

      it.each([
        ['a string schema', { type: 'string' as const }, undefined],
        ['a string schema', { type: 'string' as const }, 'application/zip'],
        ['no schema', undefined, undefined],
        ['no schema', undefined, 'application/zip'],
      ])(
        'mocks a referenced binary response with %s as Blob (%s, preference %s)',
        (_, schema, preferredContentType) => {
          const { handler, function: factory } = generateFor(
            [
              blobResponse('application/zip', schema, {
                value: 'FileResponse',
                isRef: true,
              }),
            ],
            preferredContentType,
          );

          expect(factory).toContain('(): FileResponse => (new Blob([');
          expect(handler).toContain('new HttpResponse(binaryBody');
        },
      );

      it('keeps a referenced structured binary response on the JSON path', () => {
        const { handler, function: factory } = generateFor([
          blobResponse('application/zip', pet, {
            value: 'FileResponse',
            isRef: true,
          }),
        ]);

        expect(factory).toContain('name: faker.string');
        expect(handler).toContain('HttpResponse.json');
        expect(handler).not.toContain('binaryBody');
      });

      it('mocks only the responses that match preferredContentType', () => {
        const success = [
          blobResponse(
            'application/json',
            { type: 'string' },
            { value: 'string' },
          ),
          blobResponse('application/octet-stream', { type: 'string' }),
        ];

        const json = generateFor(success, 'application/json');
        expect(json.function).not.toContain('new Blob([');
        expect(json.handler).toContain('HttpResponse.json');

        const binary = generateFor(success, 'application/octet-stream');
        expect(binary.function).not.toContain('faker.helpers.arrayElement');
        expect(binary.function).toContain('new Blob([');

        const unmatched = generateFor(success, 'text/csv');
        expect(unmatched.function).toContain('faker.helpers.arrayElement');
      });

      it('keeps the no-content response when filtering by preferredContentType', () => {
        const { handler, function: factory } = generateFor(
          [
            blobResponse(
              'application/json',
              { type: 'string' },
              { value: 'string' },
            ),
            blobResponse('application/octet-stream', { type: 'string' }),
            blobResponse('', undefined, { key: '204', value: 'void' }),
          ],
          'application/json',
        );

        expect(factory).toContain('(faker.word.sample())');
        expect(handler).toContain('new HttpResponse(null, { status: 204 })');
      });
    });

    it('should ignore unmatched preferredContentType and use spec-order content types', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [],
          definition: { success: 'Pet' },
          types: {
            success: [
              {
                key: '200',
                value: 'Pet',
                contentType: 'application/json',
                originalSchema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
                imports: [],
                schemas: [],
                type: 'object',
                isEnum: false,
                isRef: true,
                hasReadonlyProps: false,
              },
            ],
          },
          contentTypes: ['application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'text/csv',
        },
      });

      // Unmatched preference should be silently ignored — spec-order (application/json) wins
      expect(result.implementation.handler).toContain('HttpResponse.json');
      expect(result.implementation.handler).not.toContain(
        'HttpResponse.arrayBuffer',
      );
    });

    it('should type the info parameter in the handler callback', () => {
      const result = generate({
        mock: { type: OutputMockType.MSW, delay: 100 },
      });

      // The handler callback's info param is typed with the route's path params
      expect(result.implementation.handler).toContain(
        "http.get<{ id: string }>('*/users/:id', async (info: Parameters<HttpResponseResolver<{ id: string }>>[0])",
      );
      // ...and the overrideResponse callback receives the same type
      expect(result.implementation.handler).toContain(
        '((info: Parameters<HttpResponseResolver<{ id: string }>>[0]) => Promise<User> | User)',
      );
    });

    it('should type info with the request body and camelized path params', () => {
      const bodyImport = { name: 'CreatePetBody' };
      const postVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        operationId: 'createPet',
        operationName: 'createPet',
        verb: 'post',
        body: {
          definition: 'CreatePetBody',
          imports: [bodyImport],
        },
      });

      const result = generateMSW(postVerbOptions, {
        ...baseOptions,
        pathRoute: '/stores/{store_id}/pets/{pet-id}',
      });

      expect(result.implementation.handler).toContain(
        "http.post<{ storeId: string; petId: string }, CreatePetBody>('*/stores/:storeId/pets/:petId'",
      );
      expect(result.implementation.handler).toContain(
        'info: Parameters<HttpResponseResolver<{ storeId: string; petId: string }, CreatePetBody>>[0]',
      );
      expect(result.imports).toContain(bodyImport);
    });

    it('should import a request body named in another script', () => {
      const bodyImport = { name: 'ОновитиКнигуBody' };
      const putVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        verb: 'put',
        body: {
          definition: 'ОновитиКнигуBody',
          imports: [bodyImport, { name: 'КнигуBody' }],
        },
      });

      const result = generateMSW(putVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain('ОновитиКнигуBody');
      expect(result.imports).toEqual([bodyImport]);
    });

    it('should fall back to PathParams when there is a body but no path params', () => {
      const postVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        verb: 'post',
        body: { definition: 'CreatePetBody' },
      });

      const result = generateMSW(postVerbOptions, {
        ...baseOptions,
        pathRoute: '/pets',
      });

      expect(result.implementation.handler).toContain(
        "http.post<PathParams, CreatePetBody>('*/pets'",
      );
    });

    const jsonAndText = {
      'application/json': { schema: { $ref: '#/components/schemas/Value' } },
      'text/plain': { schema: { type: 'string' } },
    } as const;
    it.each([
      { schema: {}, zod: true, content: undefined, typed: false },
      { schema: true, zod: false, content: jsonAndText, typed: false },
      { schema: {}, zod: false, content: jsonAndText, typed: true },
      {
        schema: { description: 'Any JSON value' },
        zod: true,
        content: jsonAndText,
        typed: false,
      },
      {
        schema: { type: 'string' },
        zod: true,
        content: jsonAndText,
        typed: true,
      },
      {
        schema: {},
        zod: false,
        content: { 'application/octet-stream': {} },
        typed: true,
      },
      {
        schema: {},
        zod: false,
        content: { 'application/octet-stream': { schema: {} } },
        typed: true,
      },
    ] as const)(
      'types a referenced request body with %o',
      ({ schema, zod, content, typed }) => {
        const verb = createTestGeneratorVerbOptions({
          ...mockVerbOptions,
          verb: 'post',
          body: {
            definition: 'DataBody',
            originalSchema: { $ref: '#/components/requestBodies/Data' },
          },
        });
        const context = createTestContextSpec({
          output: {
            schemas: zod
              ? { type: 'zod', path: './model', splitByTags: false }
              : undefined,
          },
          spec: {
            components: {
              schemas: { Value: schema },
              // @ts-expect-error A body can omit content with input validation disabled.
              requestBodies: { Data: { content } },
            },
          },
        });
        const { implementation } = generateMSW(verb, {
          ...baseOptions,
          context,
        });
        const type = typed ? '{ id: string }, DataBody' : '{ id: string }';
        expect(implementation.handler).toContain(`http.post<${type}>`);
        expect(implementation.handler).toContain(
          `HttpResponseResolver<${type}>`,
        );
      },
    );

    it('should unwrap NonReadonly from the request body type', () => {
      const putVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        verb: 'put',
        body: { definition: 'NonReadonly<Pet>' },
      });

      const result = generateMSW(putVerbOptions, {
        ...baseOptions,
        pathRoute: '/pets',
      });

      expect(result.implementation.handler).toContain(
        "http.put<PathParams, Pet>('*/pets'",
      );
      expect(result.implementation.handler).not.toContain('NonReadonly');
    });

    it('should leave MSW defaults when there are no path params or body', () => {
      const result = generateMSW(mockVerbOptions, {
        ...baseOptions,
        pathRoute: '/users',
      });

      expect(result.implementation.handler).toContain(
        "http.get('*/users', async (info: Parameters<HttpResponseResolver>[0])",
      );
    });

    it('should use HttpResponse.text for text/plain responses', () => {
      const textVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['text/plain'],
        },
      });

      const result = generateMSW(textVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain('HttpResponse.text');
      expect(result.implementation.handler).toContain('textBody');
      expect(result.implementation.handler).toContain('JSON.stringify');
      expect(result.implementation.handler).not.toContain('HttpResponse.json');
    });

    // Media type names are case-insensitive (RFC 9110 §8.3.1), so the helper
    // follows the media type whatever its case, and the mock still answers
    // with the declared spelling (#4369).
    it.each([
      ['TEXT/PLAIN', 'HttpResponse.text('],
      ['TEXT/HTML', 'HttpResponse.html('],
      ['APPLICATION/XML', 'HttpResponse.xml('],
    ])('should pick the text helper for %s', (contentType, helper) => {
      const textVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: [contentType],
        },
      });

      const result = generateMSW(textVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain(helper);
      expect(result.implementation.handler).toContain(
        `'Content-Type': '${contentType}'`,
      );
      expect(result.implementation.handler).not.toContain('HttpResponse.json');
    });

    it('should handle an uppercase image content type as binary', () => {
      const imageVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: {
            success: [{ key: '200', value: 'Blob', contentType: 'IMAGE/PNG' }],
          },
          contentTypes: ['IMAGE/PNG'],
        },
      });

      const result = generateMSW(imageVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
      expect(result.implementation.handler).toContain(
        "'Content-Type': 'IMAGE/PNG'",
      );
    });

    it('should use HttpResponse.html for text/html responses', () => {
      const htmlVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['text/html'],
        },
      });

      const result = generateMSW(htmlVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain('HttpResponse.html');
      expect(result.implementation.handler).not.toContain('HttpResponse.json');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
    });

    it('should use HttpResponse.xml for application/xml responses', () => {
      const xmlVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['application/xml'],
        },
      });

      const result = generateMSW(xmlVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain('HttpResponse.xml');
      expect(result.implementation.handler).not.toContain('HttpResponse.json');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
    });

    // Regression test for https://github.com/orval-labs/orval/issues/3270.
    // When the response definition resolves to `unknown` (as with a 302
    // redirect returning text/html that is not treated as a success body),
    // no `*ResponseMock` helper is generated. The handler must not emit a
    // `resolvedBody`/`textBody` prelude that references the missing helper.
    it('should not reference a missing *ResponseMock for unknown text responses', () => {
      const unknownHtmlVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'unknown' },
          types: { success: [{ key: '302', value: 'unknown' }] },
          contentTypes: ['text/html'],
        },
      });

      const result = generateMSW(unknownHtmlVerbOptions, baseOptions);

      expect(result.implementation.function).toBe('');
      expect(result.implementation.handler).not.toContain('ResponseMock()');
      expect(result.implementation.handler).not.toContain('resolvedBody');
      expect(result.implementation.handler).not.toContain('textBody');
      expect(result.implementation.handler).toContain('new HttpResponse(null,');
    });

    it('should use HttpResponse.xml for vendor +xml responses', () => {
      const vendorXmlVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['application/vnd.api+xml'],
        },
      });

      const result = generateMSW(vendorXmlVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain('HttpResponse.xml');
      expect(result.implementation.handler).not.toContain('HttpResponse.json');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
    });

    it('should emit explicit Content-Type header for vendor +xml responses', () => {
      const vendorXmlVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['application/vnd.api+xml'],
        },
      });

      const result = generateMSW(vendorXmlVerbOptions, baseOptions);

      expect(result.implementation.handler).toContain(
        "'Content-Type': 'application/vnd.api+xml'",
      );
    });

    it('should escape single quotes in the response media type key', () => {
      const injectedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          contentTypes: ["application/problem+json', 'X-Evil': 'injected"],
        },
      });

      const result = generateMSW(injectedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain(
        String.raw`'Content-Type': 'application/problem+json\', \'X-Evil\': \'injected'`,
      );
      expect(result.implementation.handler).not.toContain(
        "'X-Evil': 'injected'",
      );
    });

    it('should emit explicit Content-Type header for problem+json responses', () => {
      const problemJsonVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          contentTypes: ['application/problem+json'],
        },
      });

      const result = generateMSW(problemJsonVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.json');
      expect(result.implementation.handler).toContain(
        "'Content-Type': 'application/problem+json'",
      );
    });

    it('should emit explicit Content-Type header for vendor +json responses', () => {
      const vendorJsonVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          contentTypes: ['application/vnd.api+json'],
        },
      });

      const result = generateMSW(vendorJsonVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.json');
      expect(result.implementation.handler).toContain(
        "'Content-Type': 'application/vnd.api+json'",
      );
    });

    it('should NOT emit Content-Type header for default application/json', () => {
      const result = generateMSW(mockVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.json');
      expect(result.implementation.handler).not.toContain('Content-Type');
    });

    it('should avoid undefined array min/max in general JS types', () => {
      const numberArrayVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'number[]' },
          types: { success: [{ key: '200', value: 'number[]' }] },
          contentTypes: ['application/json'],
        },
      });

      const result = generateMSW(numberArrayVerbOptions, baseOptions);

      expect(result.implementation.function).toContain(
        'Array.from({length: faker.number.int()}',
      );
      expect(result.implementation.function).not.toContain('undefined');
    });

    it('should emit [] for unknown[] across multiple content types (#4728)', () => {
      const unknownArrayResponse = createTestResReqTypesValue({
        key: '200',
        value: 'unknown[]',
        originalSchema: { type: 'array', items: {} },
      });
      const unknownArrayVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        operationId: 'getExportMulti',
        response: {
          imports: [],
          definition: { success: 'unknown[]' },
          types: {
            success: [
              { ...unknownArrayResponse, contentType: 'application/json' },
              { ...unknownArrayResponse, contentType: 'text/csv' },
            ],
          },
          contentTypes: ['application/json', 'text/csv'],
        },
      });

      const result = generateFaker(unknownArrayVerbOptions, baseOptions);

      expect(result.implementation.function).toContain(
        'faker.helpers.arrayElement([[], []])',
      );
      expect(result.implementation.function).not.toContain('undefined');
    });

    it('should include array min/max when provided for general JS types', () => {
      const numberArrayVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'number[]' },
          types: { success: [{ key: '200', value: 'number[]' }] },
          contentTypes: ['application/json'],
        },
      });

      const result = generateMSW(numberArrayVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          mock: { arrayMin: 1, arrayMax: 3 },
        },
      });

      expect(result.implementation.function).toContain(
        'faker.number.int({min: 1, max: 3})',
      );
    });

    it('should evaluate text response override expression once via temp variable', () => {
      const textVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['text/plain'],
        },
      });

      const result = generateMSW(textVerbOptions, baseOptions);

      // The handler should assign the resolved response to a temp var
      // and then use it, rather than inlining the await expression multiple times
      expect(result.implementation.handler).toContain('const resolvedBody =');
      expect(result.implementation.handler).toContain(
        "typeof resolvedBody === 'string'",
      );
    });

    it('should pass the binary response body straight to HttpResponse', () => {
      const blobVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: { success: [{ key: '200', value: 'Blob' }] },
          contentTypes: ['application/octet-stream'],
        },
      });

      const result = generateMSW(blobVerbOptions, baseOptions);

      // The Blob body is a valid BodyInit, so it needs no conversion
      expect(result.implementation.handler).toContain(
        'new HttpResponse(binaryBody',
      );
      // The binary handler should call the mock function as fallback
      expect(result.implementation.handler).toContain(
        'getGetUserResponseMock()',
      );
    });

    it('should honor preferredContentType for binary content headers', () => {
      const blobVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: {
            success: [
              {
                key: '200',
                value: 'Blob',
                contentType: 'application/octet-stream',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
                imports: [],
              },
              {
                key: '200',
                value: 'Blob',
                contentType: 'image/png',
                originalSchema: {
                  type: 'string',
                  contentMediaType: 'application/octet-stream',
                },
                imports: [],
              },
            ],
          },
          contentTypes: ['application/octet-stream', 'image/png'],
        },
      });

      const result = generateMSW(blobVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'image/png',
        },
      });

      expect(result.implementation.handler).toContain(
        "headers: { 'Content-Type': 'image/png' }",
      );
    });

    it('should use HttpResponse.text when text/plain comes before application/xml in mixed content types', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['text/plain', 'application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: {
              mock: {
                data: { id: 1, name: 'Milo' },
              },
            },
          },
        },
      });

      // text/plain is the first text-like content type, so HttpResponse.text should be used
      expect(result.implementation.handler).toContain('HttpResponse.text(');
      expect(result.implementation.handler).not.toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain('HttpResponse.json(');
    });

    it('should use HttpResponse.xml when application/xml comes first in mixed content types', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: {
              mock: {
                data: { id: 1, name: 'Milo' },
              },
            },
          },
        },
      });

      // application/xml is the first text-like content type
      expect(result.implementation.handler).toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
      expect(result.implementation.handler).not.toContain('HttpResponse.json(');
    });

    it('should keep text helper for exact string return types even when preferredContentType is application/json', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: {
            success: [
              { key: '200', value: 'string', contentType: 'application/xml' },
              { key: '200', value: 'string', contentType: 'application/json' },
            ],
          },
          contentTypes: ['application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/json',
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
    });

    it('should prefer HttpResponse.json for structured return types when json and xml are both available', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Pet' },
          types: { success: [{ key: '200', value: 'Pet' }] },
          contentTypes: ['application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: {
              mock: {
                data: { id: 1, name: 'Milo' },
              },
            },
          },
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain('JSON.stringify');
    });

    it('should honor preferredContentType for text helpers when multiple text types exist', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: {
            success: [
              { key: '200', value: 'string', contentType: 'text/plain' },
              { key: '200', value: 'string', contentType: 'text/html' },
            ],
          },
          contentTypes: ['text/plain', 'text/html'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'text/html',
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.html(');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
    });

    it('should use HttpResponse.json when application/json is the only content type (no text-like)', () => {
      const result = generate();

      // Default mockVerbOptions has application/json only
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
      expect(result.implementation.handler).not.toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain('HttpResponse.html(');
    });

    it('should use text prelude (resolvedBody → textBody) for xml and html responses', () => {
      const xmlVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['application/xml'],
        },
      });

      const result = generateMSW(xmlVerbOptions, baseOptions);

      // XML responses should still use the text prelude for string conversion
      expect(result.implementation.handler).toContain('const resolvedBody =');
      expect(result.implementation.handler).toContain('textBody');
      expect(result.implementation.handler).toContain(
        'HttpResponse.xml(textBody',
      );
    });

    it('should accept RequestHandlerOptions in all handler types', () => {
      // JSON handler
      const jsonResult = generate();
      expect(jsonResult.implementation.handler).toContain(
        'options?: RequestHandlerOptions',
      );
      expect(jsonResult.implementation.handler).toContain('}, options)');

      // Text handler
      const textVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['text/plain'],
        },
      });
      const textResult = generateMSW(textVerbOptions, baseOptions);
      expect(textResult.implementation.handler).toContain(
        'options?: RequestHandlerOptions',
      );
      expect(textResult.implementation.handler).toContain('}, options)');

      // Binary handler
      const blobVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Blob' },
          types: { success: [{ key: '200', value: 'Blob' }] },
          contentTypes: ['application/octet-stream'],
        },
      });
      const blobResult = generateMSW(blobVerbOptions, baseOptions);
      expect(blobResult.implementation.handler).toContain(
        'options?: RequestHandlerOptions',
      );
      expect(blobResult.implementation.handler).toContain('}, options)');
    });
  });

  describe('mixed content-type runtime branching (issue #2950)', () => {
    it('Test A: should generate runtime branching for text/plain + xml + json with union return type string | Pet', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: { success: [{ key: '200', value: 'string | Pet' }] },
          contentTypes: ['text/plain', 'application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      // Should generate runtime typeof check to branch on resolved value
      expect(result.implementation.handler).toContain(
        "typeof resolvedBody === 'string'",
      );
      // String values should use HttpResponse.text (first text-like content type)
      expect(result.implementation.handler).toContain('HttpResponse.text(');
      // Object values should use HttpResponse.json
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      // Should NOT use JSON.stringify — objects go to .json(), strings go to .text()
      expect(result.implementation.handler).not.toContain('JSON.stringify');
      // Should resolve the body once into a temp variable
      expect(result.implementation.handler).toContain('const resolvedBody =');
      // Should NOT have the textBody prelude (that's only for static text branch)
      expect(result.implementation.handler).not.toContain('const textBody =');
    });

    it('Test B: should generate runtime branching for xml + json with union return type string | Pet', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: { success: [{ key: '200', value: 'string | Pet' }] },
          contentTypes: ['application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      // Should generate runtime typeof check
      expect(result.implementation.handler).toContain(
        "typeof resolvedBody === 'string'",
      );
      // String values should use HttpResponse.xml (first text-like = application/xml)
      expect(result.implementation.handler).toContain('HttpResponse.xml(');
      // Object values should use HttpResponse.json
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      // Should NOT use JSON.stringify
      expect(result.implementation.handler).not.toContain('JSON.stringify');
    });

    it('Test C: should NOT use runtime branching for xml + json with non-union return type Pet', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'Pet' },
          types: { success: [{ key: '200', value: 'Pet' }] },
          contentTypes: ['application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      // shouldPreferJsonResponse is true (non-string return type + json available)
      // so it should use HttpResponse.json directly — no runtime branching needed
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
      expect(result.implementation.handler).not.toContain('JSON.stringify');
      // No runtime typeof check
      expect(result.implementation.handler).not.toContain(
        "typeof resolvedBody === 'string'",
      );
    });

    it('Test D: should NOT use runtime branching for text/plain only with return type string', () => {
      const textVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['text/plain'],
        },
      });

      const result = generateMSW(textVerbOptions, baseOptions);

      // Pure string return type with text/plain only → static text branch, no runtime branching
      expect(result.implementation.handler).toContain('HttpResponse.text(');
      expect(result.implementation.handler).toContain('textBody');
      expect(result.implementation.handler).not.toContain('HttpResponse.json(');
      // No runtime content-type switch branch is used; static text prelude computes textBody
      expect(result.implementation.handler).toContain('const resolvedBody =');
      expect(result.implementation.handler).toContain('const textBody =');
    });

    it('Test E: should NOT use runtime branching for text/plain + json with return type string (not union)', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: { success: [{ key: '200', value: 'string' }] },
          contentTypes: ['text/plain', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, baseOptions);

      // mockReturnType === 'string' → needsRuntimeContentTypeSwitch is false
      // hasStringReturnType is true, shouldPreferJsonResponse is false
      // Falls into static text branch
      expect(result.implementation.handler).toContain('HttpResponse.text(');
      expect(result.implementation.handler).toContain('textBody');
      expect(result.implementation.handler).not.toContain('HttpResponse.json(');
      // Uses static textBody prelude, not runtime branching
      expect(result.implementation.handler).toContain('const textBody =');
    });

    it('Test E2: should keep text/plain helper when preferredContentType is json and return type is string', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string' },
          types: {
            success: [
              { key: '200', value: 'string', contentType: 'text/plain' },
              { key: '200', value: 'string', contentType: 'application/json' },
            ],
          },
          contentTypes: ['text/plain', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/json',
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.text(');
      expect(result.implementation.handler).not.toContain('HttpResponse.json(');
      expect(result.implementation.handler).toContain('const textBody =');
    });

    it('Test F: should NOT use runtime branching when preferredContentType is json with union return type', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: {
            success: [
              { key: '200', value: 'string | Pet', contentType: 'text/plain' },
              {
                key: '200',
                value: 'string | Pet',
                contentType: 'application/xml',
              },
              {
                key: '200',
                value: 'string | Pet',
                contentType: 'application/json',
              },
            ],
          },
          contentTypes: ['text/plain', 'application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'application/json',
        },
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      // preferredContentType narrows contentTypesByPreference to ['application/json']
      // isTextResponse becomes false, so falls into the json-only branch
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('HttpResponse.text(');
      expect(result.implementation.handler).not.toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain('JSON.stringify');
      // No runtime typeof check needed
      expect(result.implementation.handler).not.toContain(
        "typeof resolvedBody === 'string'",
      );
    });

    it('Test G: should generate runtime branching for text/html + json with union return type string | Pet', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: { success: [{ key: '200', value: 'string | Pet' }] },
          contentTypes: ['text/html', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain(
        "typeof resolvedBody === 'string'",
      );
      expect(result.implementation.handler).toContain('HttpResponse.html(');
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('JSON.stringify');
    });

    it('Test H: should generate runtime branching for vendor +xml + json with union return type string | Pet', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: { success: [{ key: '200', value: 'string | Pet' }] },
          contentTypes: ['application/vnd.orval+xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain(
        "typeof resolvedBody === 'string'",
      );
      expect(result.implementation.handler).toContain('HttpResponse.xml(');
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('JSON.stringify');
    });

    it('Test I: should still select first text-like helper even when json appears first in content types', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: { success: [{ key: '200', value: 'string | Pet' }] },
          contentTypes: ['application/json', 'application/xml'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain(
        "typeof resolvedBody === 'string'",
      );
      expect(result.implementation.handler).toContain('HttpResponse.xml(');
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('JSON.stringify');
    });

    it('Test J: should use static text path when preferredContentType is text/plain for union return type', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: {
            success: [
              { key: '200', value: 'string | Pet', contentType: 'text/plain' },
              {
                key: '200',
                value: 'string | Pet',
                contentType: 'application/json',
              },
            ],
          },
          contentTypes: ['text/plain', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        mock: {
          type: OutputMockType.MSW,
          preferredContentType: 'text/plain',
        },
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain('HttpResponse.text(');
      expect(result.implementation.handler).toContain('const textBody =');
      expect(result.implementation.handler).not.toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain(
        "typeof resolvedBody === 'string'\n      ? HttpResponse",
      );
    });

    it('Test K: should generate runtime branching for vendor +xml + vendor +json with union return type string | Pet', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'string | Pet' },
          types: { success: [{ key: '200', value: 'string | Pet' }] },
          contentTypes: [
            'application/vnd.orval+xml',
            'application/vnd.orval+json',
          ],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      expect(result.implementation.handler).toContain(
        "typeof resolvedBody === 'string'",
      );
      expect(result.implementation.handler).toContain('HttpResponse.xml(');
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('JSON.stringify');
      // Both vendor media types must be preserved as explicit Content-Type
      // headers; MSW helpers default to application/xml / application/json.
      expect(result.implementation.handler).toContain(
        "'Content-Type': 'application/vnd.orval+xml'",
      );
      expect(result.implementation.handler).toContain(
        "'Content-Type': 'application/vnd.orval+json'",
      );
    });

    it('Test L: should not treat type names containing "string" as string return types', () => {
      const mixedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          ...mockVerbOptions.response,
          definition: { success: 'StringPayload | Pet' },
          types: { success: [{ key: '200', value: 'StringPayload | Pet' }] },
          contentTypes: ['application/xml', 'application/json'],
        },
      });

      const result = generateMSW(mixedVerbOptions, {
        ...baseOptions,
        override: {
          ...baseOptions.override,
          operations: {
            ...baseOptions.override.operations,
            getUser: { mock: { data: { id: 1, name: 'Milo' } } },
          },
        },
      });

      // Since StringPayload is not the primitive `string`, this should prefer JSON for structured data
      expect(result.implementation.handler).toContain('HttpResponse.json(');
      expect(result.implementation.handler).not.toContain('HttpResponse.xml(');
      expect(result.implementation.handler).not.toContain(
        "typeof resolvedBody === 'string'\n      ? HttpResponse",
      );
    });
  });

  // Regression: issue #3269
  // When a response import is aliased (e.g. `Widget as __Widget`, produced by
  // split mode when the function param name collides with the schema name),
  // the generated mock code references the alias (`__Widget`) rather than the
  // bare name. The import filter must match against the alias, otherwise the
  // import is dropped and the mock file references an undeclared identifier
  // (TS2304).
  describe('aliased import filter (issue #3269)', () => {
    it('should include an aliased import that is referenced only by its alias', () => {
      const aliasedVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [{ name: 'Widget', alias: '__Widget' }],
          definition: { success: '__Widget | null' },
          types: {
            success: [{ key: '200', value: '__Widget | null' }],
          },
          contentTypes: ['application/json'],
        },
      });

      const result = generateMSW(aliasedVerbOptions, baseOptions);

      expect(result.imports).toContainEqual(
        expect.objectContaining({ name: 'Widget', alias: '__Widget' }),
      );
    });

    it('should drop an aliased import that is not referenced anywhere', () => {
      const unusedAliasVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [{ name: 'User' }, { name: 'Unused', alias: '__Unused' }],
          definition: { success: 'User' },
          types: { success: [{ key: '200', value: 'User' }] },
          contentTypes: ['application/json'],
        },
      });

      const result = generateMSW(unusedAliasVerbOptions, baseOptions);

      // Positive control: the bare-name import that IS referenced is kept.
      expect(result.imports).toContainEqual(
        expect.objectContaining({ name: 'User' }),
      );
      // The unused aliased import is filtered out.
      expect(result.imports).not.toContainEqual(
        expect.objectContaining({ name: 'Unused' }),
      );
    });

    it('should keep both entries when bare and aliased forms appear in the code', () => {
      // Defensive: if a future change reintroduces dual entries (one bare,
      // one aliased) for the same schema in a single verb's imports, both
      // must survive the filter when the code references each form.
      const dualVerbOptions = createTestGeneratorVerbOptions({
        ...mockVerbOptions,
        response: {
          imports: [{ name: 'Pet' }, { name: 'Pet', alias: '__Pet' }],
          definition: { success: 'Pet | __Pet' },
          types: { success: [{ key: '200', value: 'Pet | __Pet' }] },
          contentTypes: ['application/json'],
        },
      });

      const result = generateMSW(dualVerbOptions, baseOptions);

      const petEntries = result.imports.filter((i) => i.name === 'Pet');
      expect(petEntries).toHaveLength(2);
      expect(petEntries.some((i) => !i.alias)).toBe(true);
      expect(petEntries.some((i) => i.alias === '__Pet')).toBe(true);
    });
  });
});

describe('arrayItems option', () => {
  const tenantListResponseType = createTestResReqTypesValue({
    key: '200',
    value: 'TenantListResponse',
    contentType: 'application/json',
    originalSchema: { $ref: '#/components/schemas/TenantListResponse' },
    imports: [{ name: 'TenantListResponse' }],
    schemas: [],
    type: 'object',
    isEnum: false,
    isRef: true,
    hasReadonlyProps: false,
  });

  const tenantsByRefVerbOptions = createTestGeneratorVerbOptions({
    operationId: 'getTenantsByRef',
    operationName: 'getTenantsByRef',
    typeName: 'getTenantsByRef',
    verb: 'get',
    tags: ['tenants'],
    response: {
      imports: [{ name: 'TenantListResponse' }],
      definition: { success: 'TenantListResponse' },
      types: { success: [tenantListResponseType] },
      contentTypes: ['application/json'],
    },
  });

  const arrayItemsContext = createTestContextSpec({
    target: 'test',
    spec: {
      components: {
        schemas: {
          TenantListResponse: {
            type: 'object',
            required: ['value', 'count'],
            properties: {
              value: {
                type: 'array',
                items: {
                  $ref: '#/components/schemas/TenantResponseModelDto',
                },
              },
              count: { type: 'integer' },
            },
          },
          TenantResponseModelDto: {
            type: 'object',
            required: ['id', 'name'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              name: { type: 'string' },
            },
          },
        },
      },
    },
    output: {
      mock: {
        indexMockFiles: false,
        generators: [
          { type: OutputMockType.MSW, arrayItems: true, delay: false },
        ],
      },
    },
    override: {
      components: { schemas: { suffix: '', itemSuffix: 'Item' } },
    },
  });

  const arrayItemsOptions = createTestGeneratorOptions({
    route: '/tenants-by-ref',
    pathRoute: '/tenants-by-ref',
    output: 'test',
    override: { operations: {}, tags: {} },
    context: arrayItemsContext,
    mock: {
      type: OutputMockType.MSW,
      arrayItems: true,
      delay: false,
    },
  });

  it('extracts reusable array item factories when arrayItems is enabled on the MSW generator', () => {
    const result = generateMSW(tenantsByRefVerbOptions, arrayItemsOptions);

    expect(result.implementation.function).toContain(
      'export const getTenantResponseModelDtoMock',
    );
    expect(result.implementation.function).toContain(
      'getGetTenantsByRefResponseMock',
    );
    expect(result.implementation.function).toContain(
      '...getTenantResponseModelDtoMock()',
    );
  });

  it('does not extract array item factories when arrayItems is disabled', () => {
    const result = generateMSW(tenantsByRefVerbOptions, {
      ...arrayItemsOptions,
      mock: { type: OutputMockType.MSW, delay: false },
      context: {
        ...arrayItemsContext,
        output: {
          ...arrayItemsContext.output,
          mock: {
            indexMockFiles: false,
            inline: false,
            generators: [{ type: OutputMockType.MSW, delay: false }],
          },
        },
      },
    });

    expect(result.implementation.function).not.toContain(
      'export const getTenantResponseModelDtoMock',
    );
  });
});

describe('top-level array response override (#4573)', () => {
  const petArraySchema: OpenApiSchemaObject = {
    type: 'array',
    items: { $ref: '#/components/schemas/Pet' },
  };

  const createContext = (
    mock: Record<string, unknown> = {},
    petsSchema = petArraySchema,
  ) =>
    createTestContextSpec({
      target: 'test',
      spec: {
        components: {
          schemas: {
            Pet: {
              type: 'object',
              required: ['id'],
              properties: { id: { type: 'integer' } },
            },
            Pets: petsSchema,
          },
        },
      },
      override: { mock },
    });

  const createVerbOptions = ({
    value,
    originalSchema,
    imports,
    isRef = false,
    example,
  }: {
    value: string;
    originalSchema: Record<string, unknown>;
    imports: { name: string; values?: boolean }[];
    isRef?: boolean;
    example?: unknown;
  }) =>
    createTestGeneratorVerbOptions({
      operationId: 'listPets',
      operationName: 'listPets',
      typeName: 'listPets',
      verb: 'get',
      tags: [],
      response: {
        imports,
        definition: { success: value },
        types: {
          success: [
            createTestResReqTypesValue({
              key: '200',
              value,
              contentType: 'application/json',
              originalSchema,
              imports,
              schemas: [],
              type: 'array',
              isEnum: false,
              isRef,
              hasReadonlyProps: false,
              example,
            }),
          ],
        },
        contentTypes: ['application/json'],
      },
    });

  const createOptions = (
    context: ReturnType<typeof createContext>,
    mockOptions: { useExamples?: boolean } = {},
  ) =>
    createTestGeneratorOptions({
      route: '/pets',
      pathRoute: '/pets',
      output: 'test',
      override: context.output.override,
      context,
      mock: { type: OutputMockType.MSW, delay: false, ...mockOptions },
    });

  it('accepts a full replacement array for an inline array of $ref items', () => {
    const context = createContext();
    const result = generateMSW(
      createVerbOptions({
        value: 'Pet[]',
        originalSchema: petArraySchema,
        imports: [{ name: 'Pet', values: false }],
      }),
      createOptions(context),
    );

    expect(result.implementation.function).toContain(
      'export const getListPetsResponseMock = (overrideResponse?: Pet[]): Pet[] => (overrideResponse ?? Array.from(',
    );
  });

  it('accepts a full replacement array when the response $refs an array schema', () => {
    const context = createContext();
    const result = generateMSW(
      createVerbOptions({
        value: 'Pets',
        originalSchema: { $ref: '#/components/schemas/Pets' },
        imports: [{ name: 'Pets', values: false }],
        isRef: true,
      }),
      createOptions(context),
    );

    expect(result.implementation.function).toContain(
      'export const getListPetsResponseMock = (overrideResponse?: Pets): Pets => (overrideResponse ?? Array.from(',
    );
  });

  it('accepts a full replacement array for primitive array responses', () => {
    const context = createContext();
    const result = generateMSW(
      createVerbOptions({
        value: 'string[]',
        originalSchema: { type: 'array', items: { type: 'string' } },
        imports: [],
      }),
      createOptions(context),
    );

    expect(result.implementation.function).toContain(
      'export const getListPetsResponseMock = (overrideResponse?: string[]): string[] => (overrideResponse ??',
    );
  });

  it.each([undefined, true])(
    'honors minItems for an array response with items: %s',
    (items) => {
      const context = createContext();
      const result = generateMSW(
        createVerbOptions({
          value: 'unknown[]',
          originalSchema: { type: 'array', items, minItems: 2, maxItems: 4 },
          imports: [],
        }),
        createOptions(context),
      );

      expect(result.implementation.function).toContain(
        'overrideResponse ?? Array.from({ length: 2 }, (_, i) => i)',
      );
    },
  );

  it('honors minItems when the response $refs an array without items', () => {
    const context = createContext({}, { type: 'array', minItems: 2 });
    const result = generateMSW(
      createVerbOptions({
        value: 'Pets',
        originalSchema: { $ref: '#/components/schemas/Pets' },
        imports: [{ name: 'Pets', values: false }],
        isRef: true,
      }),
      createOptions(context),
    );

    expect(result.implementation.function).toContain(
      'overrideResponse ?? Array.from({ length: 2 }, (_, i) => i)',
    );
  });

  it('types the override with the strict mock alias when strict mocks are on', () => {
    const context = createContext({ required: true, nonNullable: true });
    const result = generateMSW(
      createVerbOptions({
        value: 'Pet[]',
        originalSchema: petArraySchema,
        imports: [{ name: 'Pet', values: false }],
      }),
      createOptions(context),
    );

    expect(result.implementation.function).toContain(
      'export const getListPetsResponseMock = (overrideResponse?: PetMock[]): PetMock[] => (overrideResponse ?? Array.from(',
    );
  });

  it('still accepts an override when an example mentions overrideResponse', () => {
    const context = createContext();
    const result = generateMSW(
      createVerbOptions({
        value: 'string[]',
        originalSchema: { type: 'array', items: { type: 'string' } },
        imports: [],
        example: ['overrideResponse'],
      }),
      createOptions(context, { useExamples: true }),
    );

    // `??` keeps an explicitly passed empty array and only falls back to the
    // example when the argument is omitted.
    expect(result.implementation.function).toContain(
      '(overrideResponse?: string[]): string[] => (overrideResponse ?? ["overrideResponse"])',
    );
  });

  it('leaves the MSW handler calling the factory without an argument', () => {
    const context = createContext();
    const result = generateMSW(
      createVerbOptions({
        value: 'Pet[]',
        originalSchema: petArraySchema,
        imports: [{ name: 'Pet', values: false }],
      }),
      createOptions(context),
    );

    expect(result.implementation.handler).toContain(
      ': getListPetsResponseMock()',
    );
  });

  it('is emitted by the faker-only generator too', () => {
    const context = createContext();
    const result = generateFaker(
      createVerbOptions({
        value: 'Pet[]',
        originalSchema: petArraySchema,
        imports: [{ name: 'Pet', values: false }],
      }),
      createOptions(context),
    );

    expect(result.implementation.function).toContain(
      '(overrideResponse?: Pet[]): Pet[] => (overrideResponse ?? Array.from(',
    );
    expect(result.implementation.handler).toBe('');
  });

  it('keeps the object spread override for object responses', () => {
    const context = createContext();
    const result = generateMSW(
      createVerbOptions({
        value: 'Pet',
        originalSchema: { $ref: '#/components/schemas/Pet' },
        imports: [{ name: 'Pet', values: false }],
        isRef: true,
      }),
      createOptions(context),
    );

    expect(result.implementation.function).toContain(
      'overrideResponse: Partial<Extract<Pet, object>> = {}',
    );
    expect(result.implementation.function).not.toContain('overrideResponse ??');
  });
});

describe('strict mock types (#3525)', () => {
  const petResponseType = createTestResReqTypesValue({
    key: '200',
    value: 'Pet',
    contentType: 'application/json',
    originalSchema: {
      type: 'object',
      required: ['id', 'name'],
      properties: {
        id: { type: 'integer' },
        name: { type: 'string' },
        tag: { type: ['string', 'null'] },
      },
    },
    imports: [{ name: 'Pet', values: false }],
    schemas: [],
    type: 'object',
    isEnum: false,
    isRef: true,
    hasReadonlyProps: false,
  });

  const petVerbOptions = createTestGeneratorVerbOptions({
    operationId: 'getPet',
    operationName: 'getPet',
    typeName: 'getPet',
    verb: 'get',
    tags: [],
    response: {
      imports: [{ name: 'Pet', values: false }],
      definition: { success: 'Pet' },
      types: { success: [petResponseType] },
      contentTypes: ['application/json'],
    },
  });

  const strictOverride = {
    operations: {},
    tags: {},
    mock: {
      required: true,
      nonNullable: true,
    },
  };

  const baseOptions = createTestGeneratorOptions({
    route: '/pet',
    pathRoute: '/pet',
    output: 'test',
    override: strictOverride,
    context: {
      target: 'test',
      workspace: '',
      spec: {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
      },
      output: {
        target: 'test',
        namingConvention: 'camelCase',
        fileExtension: '.ts',
        mode: 'single',
        override: strictOverride,
        client: 'axios-functions',
        httpClient: 'fetch',
        clean: false,
        docs: false,
        formatter: undefined,
        headers: false,
        indexFiles: true,
        allParamsOptional: false,
        urlEncodeParameters: false,
        unionAddMissingProperties: false,
        optionsParamRequired: false,
        propertySortOrder: PropertySortOrder.SPECIFICATION,
      },
    },
  });

  it('emits PetMock return type for response mocks without per-operation type blocks', () => {
    const result = generateMSW(petVerbOptions, {
      ...baseOptions,
      mock: { type: OutputMockType.MSW },
    });

    expect(result.implementation.function).not.toContain('export type PetMock');
    expect(result.implementation.function).not.toContain(
      'export type KeysWithNull<O>',
    );
    expect(result.implementation.function).toContain(
      'export const getGetPetResponseMock = <O extends Partial<Extract<Pet, object>> = {}>(overrideResponse?: O): MockWithNullableOverrides<Pet, O, PetMock> =>',
    );
    expect(result.implementation.function).toContain(
      ') as MockWithNullableOverrides<Pet, O, PetMock>;',
    );
    expect(result.implementation.function).not.toContain(', null]');
  });

  it('derives responseMock and handler names from operationName (splitByContentType)', () => {
    // splitByContentType keeps one operationId across variants but suffixes
    // operationName (e.g. *WithJson / *WithFormData). The MSW responseMock and
    // handler names must follow operationName, otherwise sibling variants emit
    // duplicate declarations and tsc fails with TS2451. See #3342.
    const result = generateMSW(
      createTestGeneratorVerbOptions({
        ...petVerbOptions,
        operationId: 'getPet',
        operationName: 'getPetWithFormData',
        typeName: 'getPetWithFormData',
      }),
      { ...baseOptions, mock: { type: OutputMockType.MSW } },
    );

    expect(result.implementation.handlerName).toBe(
      'getGetPetWithFormDataMockHandler',
    );
    expect(result.implementation.function).toContain(
      'export const getGetPetWithFormDataResponseMock',
    );
    expect(result.implementation.handler).toContain(
      'export const getGetPetWithFormDataMockHandler',
    );
    expect(result.implementation.function).not.toContain(
      'getGetPetResponseMock',
    );
  });

  it('keeps the loose return type when strict flags are unset', () => {
    const looseOverride = createTestContextSpec({
      override: { mock: {} },
    }).output.override;

    const result = generateMSW(petVerbOptions, {
      ...baseOptions,
      override: looseOverride,
      context: {
        ...baseOptions.context,
        output: {
          ...baseOptions.context.output,
          override: looseOverride,
        },
      },
      mock: { type: OutputMockType.MSW },
    });

    expect(result.implementation.function).not.toContain('export type PetMock');
    expect(result.implementation.function).toContain(
      'export const getGetPetResponseMock = (overrideResponse: Partial<Extract<Pet, object>> = {}): Pet =>',
    );
  });
});

describe('recursion guards for cyclic allOf schemas', () => {
  const override = createTestContextSpec({
    override: { mock: {} },
  }).output.override;

  // Drive generateMSW end-to-end with a response body that resolves to `root`,
  // with `schemas` available on the spec for $ref resolution. This exercises
  // the same expansion path that overflowed the stack on specs containing
  // allOf inheritance cycles between named component schemas — e.g. the
  // serialized System.Xml.Linq.* XML DOM types, where XElement → XContainer →
  // XNode → XObject and the base references its subtypes back. The earlier
  // `!item.isRef` allOf guard could not break such cycles because every hop is
  // a top-level $ref; the allOf-ancestor chain (existingReferencedAllOfRefs) now
  // does. A regression here throws `RangeError: Maximum call stack size exceeded`.
  const run = (schemas: Record<string, OpenApiSchemaObject>, root: string) => {
    const verbOptions = createTestGeneratorVerbOptions({
      operationId: 'getRoot',
      operationName: 'getRoot',
      typeName: 'getRoot',
      verb: 'get',
      tags: [],
      response: {
        imports: [{ name: root, values: false }],
        definition: { success: root },
        types: {
          success: [
            {
              key: '200',
              value: root,
              contentType: 'application/json',
              originalSchema: { $ref: `#/components/schemas/${root}` },
              imports: [{ name: root, values: false }],
              schemas: [],
              isRef: true,
            },
          ],
          errors: [],
        },
        contentTypes: ['application/json'],
      },
    });

    const options = createTestGeneratorOptions({
      route: '/root',
      pathRoute: '/root',
      output: 'test',
      override,
      mock: { type: OutputMockType.MSW, delay: false },
      context: {
        target: 'test',
        workspace: '',
        spec: {
          openapi: '3.1.0',
          info: { title: 'Test', version: '1.0.0' },
          paths: {},
          components: { schemas },
        },
        output: {
          target: 'test',
          namingConvention: 'camelCase',
          fileExtension: '.ts',
          mode: 'single',
          override,
          client: 'axios-functions',
          httpClient: 'fetch',
          clean: false,
          docs: false,
          formatter: undefined,
          headers: false,
          indexFiles: true,
          allParamsOptional: false,
          urlEncodeParameters: false,
          unionAddMissingProperties: false,
          optionsParamRequired: false,
          propertySortOrder: PropertySortOrder.SPECIFICATION,
        },
      },
    });

    return generateMSW(verbOptions, options);
  };

  it('does not overflow on a mutual allOf cycle (A allOf B, B allOf A)', () => {
    const schemas = {
      A: { allOf: [{ $ref: '#/components/schemas/B' }] },
      B: { allOf: [{ $ref: '#/components/schemas/A' }] },
    };
    expect(() => run(schemas, 'A')).not.toThrow();
  });

  it('does not overflow on a multi-hop allOf inheritance cycle', () => {
    const schemas = {
      A: { allOf: [{ $ref: '#/components/schemas/B' }] },
      B: { allOf: [{ $ref: '#/components/schemas/C' }] },
      C: { allOf: [{ $ref: '#/components/schemas/A' }] },
    };
    expect(() => run(schemas, 'A')).not.toThrow();
  });

  // A discriminated base whose subtypes extend it via allOf while the base
  // carries a property typed as one of those subtypes. This shape resembles the
  // real System.Xml.Linq.* family but is already handled by the existing guards
  // (it does NOT overflow pre-fix). It is kept as a guard in the other
  // direction: the new allOf-ancestor chain must not *over*-cut a legitimate
  // polymorphic hierarchy — it must keep generating successfully.
  it('still generates a discriminated allOf inheritance hierarchy', () => {
    const schemas: Record<string, OpenApiSchemaObject> = {
      XObject: {
        type: 'object',
        required: ['kind'],
        discriminator: {
          propertyName: 'kind',
          mapping: {
            node: '#/components/schemas/XNode',
            container: '#/components/schemas/XContainer',
            element: '#/components/schemas/XElement',
          },
        },
        properties: {
          kind: { type: 'string' },
          parent: {
            anyOf: [
              { $ref: '#/components/schemas/XElement' },
              { type: 'null' },
            ],
          },
        },
      },
      XNode: { allOf: [{ $ref: '#/components/schemas/XObject' }] },
      XContainer: { allOf: [{ $ref: '#/components/schemas/XNode' }] },
      XElement: {
        allOf: [{ $ref: '#/components/schemas/XContainer' }],
        properties: { name: { type: 'string' } },
      },
    };
    expect(() => run(schemas, 'XElement')).not.toThrow();
  });
});

describe('response status key safety', () => {
  const verbOptions = (statusKey: string): GeneratorVerbOptions =>
    createTestGeneratorVerbOptions({
      operationId: 'getUser',
      operationName: 'getUser',
      typeName: 'getUser',
      verb: 'get',
      tags: [],
      response: {
        imports: [],
        definition: { success: 'User' },
        types: { success: [{ key: statusKey, value: 'User' }] },
        contentTypes: ['application/json'],
      },
    });

  const options = createTestGeneratorOptions({
    route: '/users/{id}',
    pathRoute: '/users/{id}',
    output: 'test',
    mock: { type: OutputMockType.MSW },
    context: { target: 'test' },
  });

  it.each([
    ['200', 'status: 200'],
    ['default', 'status: 200'],
    ['2XX', 'status: 200'],
    ['5XX', 'status: 500'],
  ])('emits %s as %s', (statusKey, expected) => {
    const result = generateMSW(verbOptions(statusKey), options);
    expect(result.implementation.handler).toContain(expected);
  });

  // The key lands in an unquoted expression position, so a non-numeric value
  // would splice live code into the handler rather than break a string.
  it.each([
    '2,x:(globalThis.pwned=1)',
    '200,y:1',
    '(1)',
    'abc',
    // Near-miss wildcards: only a single-digit `NXX` is a valid wildcard, so
    // none of these may be salvaged into a three-digit status.
    '20XX',
    '2XXX',
    'XX',
    '1000',
    '20X',
    '',
  ])('refuses the non-numeric response key %j', (statusKey) => {
    expect(() => generateMSW(verbOptions(statusKey), options)).toThrow(
      /not a status code/,
    );
  });
});

describe('generateMSW for verbs without an http method', () => {
  const generate = (verb: Verbs, mock?: GeneratorOptions['mock']) =>
    generateMSW(
      createTestGeneratorVerbOptions({
        operationName: 'queryItems',
        verb,
        response: {
          imports: [],
          definition: { success: 'string[]' },
          types: { success: [{ key: '200', value: 'string[]' }] },
          contentTypes: ['application/json'],
        },
        body: { definition: 'QueryItemsBody' },
      }),
      {
        ...createTestGeneratorOptions({
          route: '/items/{itemId}',
          pathRoute: '/items/{itemId}',
          context: { target: 'test' },
        }),
        mock,
      },
    ).implementation.handler;

  const importsFor = (implementation: string) =>
    generateMSWImports({
      implementation,
      imports: [],
      hasSchemaDir: false,
      isAllowSyntheticDefaultImports: false,
    });

  it('constructs an HttpHandler for a query operation', () => {
    const handler = generate(Verbs.QUERY, {
      type: OutputMockType.MSW,
      delay: 100,
    });

    expect(handler).toContain(
      "return new HttpHandler('QUERY', '*/items/:itemId', async (info: Parameters<HttpResponseResolver<{ itemId: string }, QueryItemsBody>>[0]) => {await delay(100);",
    );
    expect(handler).toContain('}, options)');
    expect(handler).not.toContain('http.query');
  });

  it('does the same for any other verb that http does not have', () => {
    expect(generate('trace' as Verbs)).toContain(
      "return new HttpHandler('TRACE', ",
    );
  });

  it('imports HttpHandler only for a handler that uses it', () => {
    expect(importsFor(generate(Verbs.QUERY))).toMatch(
      /import \{[^}]*\bHttpHandler\b[^}]*\} from 'msw';/,
    );
    expect(importsFor(generate(Verbs.GET))).not.toContain('HttpHandler');
  });

  const mswValueImports = (implementation: string) =>
    /import \{([^}]*)\} from 'msw';/
      .exec(importsFor(implementation))?.[1]
      .split(',')
      .map((name) => name.trim());

  const withBaseUrl = (verb: Verbs, baseUrl: string) =>
    generate(verb, { type: OutputMockType.MSW, baseUrl });

  it('does not import http for a base URL that starts with http', () => {
    expect(
      mswValueImports(withBaseUrl(Verbs.QUERY, 'http://localhost')),
    ).toEqual(['HttpHandler', 'HttpResponse']);
  });

  it('does not import HttpHandler for a base URL that names it', () => {
    expect(
      mswValueImports(withBaseUrl(Verbs.GET, 'http://HttpHandler')),
    ).toEqual(['HttpResponse', 'http']);
  });

  it('imports both for a file with both kinds of handler', () => {
    expect(
      mswValueImports(generate(Verbs.GET) + generate(Verbs.QUERY)),
    ).toEqual(['HttpHandler', 'HttpResponse', 'http']);
  });

  it('writes an http call only for the methods of the installed msw', () => {
    const verbs = [...Object.keys(http), ...Object.values(Verbs)] as Verbs[];

    for (const verb of verbs) {
      expect(generate(verb).includes(`return http.${verb}<`), verb).toBe(
        verb in http,
      );
    }
  });
});
