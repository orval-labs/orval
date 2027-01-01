import type { ContextSpec, GeneratorVerbOptions } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createTestGeneratorVerbOptions } from '../../core/src/test-utils';
import { getAngularRequestError } from './angular-error';

describe('getAngularRequestError (#4939)', () => {
  const typeFor = (
    success: {
      value: string;
      contentType: string;
      originalSchema?: { type: 'string' };
    }[],
    errors = 'Problem',
    { choosesAccept = true, reservedSchemaNames = new Set<string>() } = {},
  ) => {
    const verbOptions = createTestGeneratorVerbOptions({
      operationName: 'items',
      typeName: 'items',
    }) as GeneratorVerbOptions;
    verbOptions.response = {
      ...verbOptions.response,
      definition: {
        success: success.map(({ value }) => value).join(' | '),
        errors,
      },
      types: {
        success: success.map((type) => ({ ...type, key: '200' })),
        errors: [],
      },
      isBlob: success.length === 1 && success[0].value === 'Blob',
    } as never;
    const context = {
      reservedSchemaNames,
      output: {
        httpClient: 'angular',
        override: { components: { schemas: { prefix: '', suffix: '' } } },
      },
      spec: {},
    } as unknown as ContextSpec;
    return getAngularRequestError(verbOptions, context, choosesAccept).type;
  };

  const text = {
    value: 'string',
    contentType: 'text/plain',
    originalSchema: { type: 'string' as const },
  };
  const blob = { value: 'Blob', contentType: 'application/octet-stream' };
  const json = { value: 'Item', contentType: 'application/json' };

  it.each([
    { response: 'JSON', success: [json], body: 'Problem' },
    { response: 'text', success: [text], body: 'string' },
    { response: 'blob', success: [blob], body: 'Blob' },
  ])('has the body $body for a $response request', ({ success, body }) => {
    expect(typeFor(success)).toBe(`$HttpErrorResponseWithBody<${body}>`);
  });

  it('joins the bodies when the caller chooses the media type', () => {
    expect(typeFor([json, text, blob])).toMatch(
      /^\$HttpErrorResponseWithBody<(?=.*Problem)(?=.*string)(?=.*Blob)[^>]+>$/,
    );
  });

  it('has an unknown body without error responses', () => {
    expect(typeFor([json], '')).toBe('$HttpErrorResponseWithBody<unknown>');
  });

  it('types the body of a text request without error responses', () => {
    expect(typeFor([text], '')).toBe('$HttpErrorResponseWithBody<string>');
  });

  it('has the body of the default media type without a choice', () => {
    expect(
      typeFor([text, blob, json], 'Problem', { choosesAccept: false }),
    ).toBe('$HttpErrorResponseWithBody<Problem>');
  });

  it('numbers the type when an import has its name', () => {
    expect(
      typeFor([json], 'Problem', {
        reservedSchemaNames: new Set(['$HttpErrorResponseWithBody']),
      }),
    ).toBe('$HttpErrorResponseWithBody2<Problem>');
  });

  it('names the global Blob when an import has its name', () => {
    expect(
      typeFor([blob], '', { reservedSchemaNames: new Set(['Blob']) }),
    ).toBe('$HttpErrorResponseWithBody<globalThis.Blob>');
  });

  it('drops void from error unions and types a bodyless error as null', () => {
    expect(typeFor([json], "'a | void | b' | void")).toBe(
      "$HttpErrorResponseWithBody<'a | void | b'>",
    );
    expect(typeFor([json], 'void')).toBe('$HttpErrorResponseWithBody<null>');
    expect(typeFor([json], 'Problem | void')).toBe(
      '$HttpErrorResponseWithBody<Problem>',
    );
    expect(typeFor([json], '{ code: string | number } | void')).toBe(
      '$HttpErrorResponseWithBody<{ code: string | number }>',
    );
    expect(typeFor([json, text], 'void')).toBe(
      '$HttpErrorResponseWithBody<string>',
    );
  });
});
