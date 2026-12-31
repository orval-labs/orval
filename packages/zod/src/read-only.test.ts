import { runInNewContext } from 'node:vm';

import type { OpenApiSchemaObject } from '@orval/core';
import { OutputClient } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';
import * as zod from 'zod';
import * as zodV3 from 'zod/v3';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { generateZod } from './index';

const generate = (
  schema: OpenApiSchemaObject,
  strictBody = false,
  version?: 3 | 4,
) =>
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
        output: {
          override: {
            zod: { unsupported: 'error', ...(version && { version }) },
          },
        },
      },
    }),
    OutputClient.ZOD,
  );

const validators = (implementation: string, version: 3 | 4 = 4) =>
  runInNewContext(
    `${implementation.replaceAll('export const ', 'const ')};\n[CreatePetBody, CreatePetResponse]`,
    { zod: version === 3 ? zodV3 : zod },
  ) as zod.ZodType[];

const allReadOnly: OpenApiSchemaObject = {
  type: 'object',
  properties: { id: { type: 'string', readOnly: true } },
};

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

  it('keeps the other requirements of an allOf member whose properties are all readOnly', async () => {
    const { implementation } = await generate({
      allOf: [
        {
          type: 'object',
          required: ['name'],
          properties: { id: { type: 'string', readOnly: true } },
        },
        { type: 'object', properties: { name: { type: 'string' } } },
      ],
    });
    const [body] = validators(implementation);

    expect(body.safeParse({}).success).toBe(false);
    expect(body.safeParse({ name: 'Rex' }).success).toBe(true);
  });

  it('keeps rejecting null when an allOf member whose properties are all readOnly is dropped', async () => {
    const { implementation } = await generate({
      allOf: [
        allReadOnly,
        { type: ['object', 'null'], properties: { name: { type: 'string' } } },
      ],
    });
    const [body] = validators(implementation);

    expect(body.safeParse(null).success).toBe(false);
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

  describe.each([3, 4] as const)('strict mode (Zod %i)', (version) => {
    const strictValidators = async (schema: OpenApiSchemaObject) => {
      const { implementation } = await generate(schema, true, version);
      return validators(implementation, version);
    };

    it('rejects unknown keys in a nested object whose properties are all readOnly', async () => {
      const [body] = await strictValidators({
        type: 'object',
        required: ['meta'],
        properties: { meta: allReadOnly },
      });

      expect(body.safeParse({ meta: {} }).success).toBe(true);
      expect(body.safeParse({ meta: { extra: 1 } }).success).toBe(false);
    });

    it('rejects unknown keys in an anyOf branch whose properties are all readOnly', async () => {
      const [body] = await strictValidators({
        anyOf: [
          allReadOnly,
          {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' } },
          },
        ],
      });

      expect(body.safeParse({}).success).toBe(true);
      expect(body.safeParse({ extra: 1 }).success).toBe(false);
    });

    it('merges strict allOf siblings of a member whose properties are all readOnly', async () => {
      const [body] = await strictValidators({
        allOf: [
          allReadOnly,
          { type: 'object', properties: { name: { type: 'string' } } },
          { type: 'object', properties: { tag: { type: 'string' } } },
        ],
      });

      expect(body.safeParse({ name: 'Rex', tag: 'dog' }).success).toBe(true);
      expect(body.safeParse({ name: 'Rex', extra: 1 }).success).toBe(false);
    });

    it('keeps an allOf of only readOnly properties closed', async () => {
      const [body] = await strictValidators({ allOf: [allReadOnly] });

      expect(body.safeParse({}).success).toBe(true);
      expect(body.safeParse({ extra: 1 }).success).toBe(false);
    });
  });
});

const account: OpenApiSchemaObject = {
  type: 'object',
  required: ['name', 'password'],
  properties: {
    name: { type: 'string' },
    password: { type: 'string', writeOnly: true },
  },
};

describe('writeOnly properties in responses', () => {
  it('omits writeOnly properties from responses but keeps them in request bodies', async () => {
    const { implementation } = await generate(account);
    const [body, response] = validators(implementation);

    expect(response.safeParse({ name: 'Ann' }).success).toBe(true);
    expect(body.safeParse({ name: 'Ann' }).success).toBe(false);
    expect(body.safeParse({ name: 'Ann', password: 's3cret' }).success).toBe(
      true,
    );
  });

  it('omits writeOnly properties of allOf members', async () => {
    const { implementation } = await generate({
      allOf: [
        account,
        {
          type: 'object',
          required: ['role'],
          properties: { role: { type: 'string' } },
        },
      ],
    });
    const [body, response] = validators(implementation);

    expect(response.safeParse({ name: 'Ann', role: 'admin' }).success).toBe(
      true,
    );
    expect(body.safeParse({ name: 'Ann', role: 'admin' }).success).toBe(false);
  });

  it('keeps the other requirements of an allOf member whose properties are all writeOnly', async () => {
    const { implementation } = await generate({
      allOf: [
        {
          type: 'object',
          required: ['name'],
          properties: { password: { type: 'string', writeOnly: true } },
        },
        { type: 'object', properties: { name: { type: 'string' } } },
      ],
    });
    const [, response] = validators(implementation);

    expect(response.safeParse({}).success).toBe(false);
    expect(response.safeParse({ name: 'Ann' }).success).toBe(true);
  });

  it('keeps rejecting null when an allOf member whose properties are all writeOnly is dropped', async () => {
    const { implementation } = await generate({
      allOf: [
        {
          type: 'object',
          properties: { password: { type: 'string', writeOnly: true } },
        },
        { type: ['object', 'null'], properties: { name: { type: 'string' } } },
      ],
    });
    const [, response] = validators(implementation);

    expect(response.safeParse(null).success).toBe(false);
    expect(response.safeParse({ name: 'Ann' }).success).toBe(true);
  });

  it('omits writeOnly properties of nested objects and array items', async () => {
    const { implementation } = await generate({
      type: 'object',
      required: ['owner', 'members'],
      properties: {
        owner: account,
        members: { type: 'array', items: account },
      },
    });
    const [body, response] = validators(implementation);
    const team = { owner: { name: 'Ann' }, members: [{ name: 'Bob' }] };

    expect(response.safeParse(team).success).toBe(true);
    expect(body.safeParse(team).success).toBe(false);
  });
});
