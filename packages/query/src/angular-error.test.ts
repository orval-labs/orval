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
    return getAngularRequestError(verbOptions, {
      output: {
        httpClient: 'angular',
        override: { components: { schemas: { prefix: '', suffix: '' } } },
      },
      spec: {},
    } as unknown as ContextSpec).type;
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
});
