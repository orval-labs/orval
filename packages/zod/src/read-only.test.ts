import { runInNewContext } from 'node:vm';

import type { OpenApiSchemaObject } from '@orval/core';
import { OutputClient } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';
import * as zod from 'zod';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { generateZod } from './index';

const generate = (schema: OpenApiSchemaObject, strictBody = false) =>
  generateZod(
    createTestGeneratorVerbOptions({
      pathRoute: '/pets',
      verb: 'post',
      operationName: 'createPet',
      typeName: 'createPet',
      override: {
        zod: {
          generate: { body: true, response: true },
          ...(strictBody && {
            strict: {
              param: false,
              query: false,
              header: false,
              body: true,
              response: false,
            },
          }),
        },
      },
    }),
    createTestGeneratorOptions({
      pathRoute: '/pets',
      context: {
        spec: {
          paths: {
            '/pets': {
              post: {
                operationId: 'createPet',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema } },
                },
                responses: {
                  '200': {
                    description: 'OK',
                    content: { 'application/json': { schema } },
                  },
                },
              },
            },
          },
        },
        output: { override: { zod: { unsupported: 'error' } } },
      },
    }),
    OutputClient.ZOD,
  );

const validators = (implementation: string) =>
  runInNewContext(
    `${implementation.replaceAll('export const ', 'const ')};\n[CreatePetBody, CreatePetResponse]`,
    { zod },
  ) as zod.ZodType[];

const entity: OpenApiSchemaObject = {
  type: 'object',
  required: ['id', 'name'],
  properties: {
    id: { type: 'string', readOnly: true },
    name: { type: 'string' },
  },
};

describe('readOnly properties in request bodies', () => {
  it('omits readOnly properties of allOf members', async () => {
    const { implementation } = await generate({
      allOf: [
        entity,
        {
          type: 'object',
          required: ['tag'],
          properties: { tag: { type: 'string' } },
        },
      ],
    });
    const [body, response] = validators(implementation);

    expect(body.safeParse({ name: 'Rex', tag: 'dog' }).success).toBe(true);
    expect(response.safeParse({ name: 'Rex', tag: 'dog' }).success).toBe(false);
    expect(
      response.safeParse({ id: '1', name: 'Rex', tag: 'dog' }).success,
    ).toBe(true);
  });

  it('omits readOnly properties of nested objects and array items', async () => {
    const { implementation } = await generate({
      type: 'object',
      required: ['owner', 'pets'],
      properties: {
        owner: entity,
        pets: { type: 'array', items: entity },
      },
    });
    const [body, response] = validators(implementation);
    const request = { owner: { name: 'Ann' }, pets: [{ name: 'Rex' }] };

    expect(body.safeParse(request).success).toBe(true);
    expect(response.safeParse(request).success).toBe(false);
  });

  it('keeps an object whose properties are all readOnly closed', async () => {
    const { implementation } = await generate({
      type: 'object',
      required: ['meta'],
      properties: {
        meta: {
          type: 'object',
          properties: { id: { type: 'string', readOnly: true } },
        },
      },
    });
    const [body] = validators(implementation);

    expect(implementation).not.toContain('looseObject');
    expect(body.safeParse({ meta: {} }).success).toBe(true);
  });

  it('merges an allOf member whose properties are all readOnly in strict mode', async () => {
    const { implementation } = await generate(
      {
        allOf: [
          {
            type: 'object',
            properties: { id: { type: 'string', readOnly: true } },
          },
          {
            type: 'object',
            properties: { name: { type: 'string' } },
            additionalProperties: true,
          },
        ],
      },
      true,
    );
    const [body] = validators(implementation);

    expect(body.safeParse({ name: 'Rex' }).success).toBe(true);
  });

  it('keeps an anyOf branch whose properties are all readOnly closed', async () => {
    const { implementation } = await generate(
      {
        anyOf: [
          {
            type: 'object',
            properties: { id: { type: 'string', readOnly: true } },
          },
          {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' } },
          },
        ],
      },
      true,
    );
    const [body] = validators(implementation);

    expect(implementation).not.toContain('looseObject');
    expect(body.safeParse({}).success).toBe(true);
    expect(body.safeParse({ name: 'Rex' }).success).toBe(true);
  });
});
