import { Hono } from 'hono';
import { createFactory } from 'hono/factory';
import { describe, expect, it } from 'vite-plus/test';
import * as z3 from 'zod/v3';
import * as z4 from 'zod/v4';
import * as zm from 'zod/v4-mini';

import { zValidator } from './zValidator';

describe('zValidator header casing', () => {
  it.each([
    ['Title-Case', 'Idempotency-Key'],
    ['lowercase', 'idempotency-key'],
    ['UPPERCASE', 'IDEMPOTENCY-KEY'],
  ])('matches mixed-case header key sent as %s', async (_label, headerName) => {
    const HeaderSchema = z4.object({
      'Idempotency-Key': z4.string().min(1),
    });
    const app = new Hono().post(
      '/sync',
      zValidator('header', HeaderSchema),
      (c) => c.json(c.req.valid('header')),
    );

    const res = await app.request('/sync', {
      method: 'POST',
      headers: { [headerName]: 'key-123' },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ 'Idempotency-Key': 'key-123' });
  });

  it.each([
    ['zod v4 object', z4.object({ 'Idempotency-Key': z4.string().min(1) })],
    [
      'zod v4 looseObject',
      z4.looseObject({ 'Idempotency-Key': z4.string().min(1) }),
    ],
    [
      'zod v4 preprocess',
      z4.preprocess(
        (v) => v,
        z4.object({ 'Idempotency-Key': z4.string().min(1) }),
      ),
    ],
    [
      'zod v4 transform',
      z4
        .object({ 'Idempotency-Key': z4.string().min(1) })
        .transform((h) => ({ ...h, seen: true })),
    ],
    [
      'zod v4 brand',
      z4.object({ 'Idempotency-Key': z4.string().min(1) }).brand('Header'),
    ],
    ['zod v3 object', z3.object({ 'Idempotency-Key': z3.string().min(1) })],
    [
      'zod v3 preprocess',
      z3.preprocess(
        (v) => v,
        z3.object({ 'Idempotency-Key': z3.string().min(1) }),
      ),
    ],
    [
      'zod v3 brand',
      z3.object({ 'Idempotency-Key': z3.string().min(1) }).brand('Header'),
    ],
    [
      'zod v3 refine',
      z3
        .object({ 'Idempotency-Key': z3.string().min(1) })
        .refine((h) => h['Idempotency-Key'].startsWith('key-')),
    ],
    [
      'zod v3 transform',
      z3
        .object({ 'Idempotency-Key': z3.string().min(1) })
        .transform((h) => ({ ...h, seen: true })),
    ],
    ['zod v4-mini object', zm.object({ 'Idempotency-Key': zm.string() })],
    [
      'zod v4-mini pipe(transform, object)',
      zm.pipe(
        zm.transform((v) => v),
        zm.object({ 'Idempotency-Key': zm.string() }),
      ),
    ],
  ])('validates mixed-case headers with %s', async (_label, schema) => {
    const app = new Hono().post('/sync', zValidator('header', schema), (c) =>
      c.json(c.req.valid('header')),
    );

    const res = await app.request('/sync', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'key-123' },
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json['Idempotency-Key']).toBe('key-123');
  });

  it('rejects missing or invalid required headers with 400', async () => {
    const HeaderSchema = z4.object({
      'X-EXAMPLE': z4.enum(['ONE', 'TWO']),
    });
    const app = new Hono().get(
      '/pets',
      zValidator('header', HeaderSchema),
      (c) => c.json(c.req.valid('header')),
    );

    const missing = await app.request('/pets');
    expect(missing.status).toBe(400);

    const invalid = await app.request('/pets', {
      headers: { 'X-EXAMPLE': 'NOPE' },
    });
    expect(invalid.status).toBe(400);
  });

  it('invokes custom hook for header validation and honors custom Response', async () => {
    const HeaderSchema = z4.object({
      'Idempotency-Key': z4.string().min(1),
    });
    const app = new Hono().post(
      '/sync',
      zValidator('header', HeaderSchema, (result, c) => {
        if (!result.success) {
          return c.json({ target: result.target, custom: true }, 422);
        }
      }),
      (c) => c.json(c.req.valid('header')),
    );

    const res = await app.request('/sync', { method: 'POST' });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ target: 'header', custom: true });
  });

  it('handles Object.prototype header names safely', async () => {
    const HeaderSchema = z4.object({
      'X-Custom': z4.string(),
    });
    const app = new Hono().get(
      '/test',
      zValidator('header', HeaderSchema),
      (c) => c.json(c.req.valid('header')),
    );

    const res = await app.request('/test', {
      headers: {
        'X-Custom': 'ok',
        toString: 'evil',
        constructor: 'evil',
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ 'X-Custom': 'ok' });
  });
});

describe('zValidator optional JSON requestBody', () => {
  it('accepts empty body as undefined and rejects whitespace or malformed JSON', async () => {
    const SyncBody = z4.object({
      full: z4.boolean().default(false),
    });
    const app = new Hono().post(
      '/sync',
      zValidator('json', SyncBody, { optional: true }),
      (c) => {
        const body = c.req.valid('json');
        return c.json({ isUndefined: body === undefined, body });
      },
    );

    const emptyWithContentType = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(emptyWithContentType.status).toBe(200);
    expect(await emptyWithContentType.json()).toEqual({ isUndefined: true });

    const whitespaceBody = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '   \n\t  ',
    });
    expect(whitespaceBody.status).toBe(400);
    expect(await whitespaceBody.text()).toBe('Malformed JSON in request body');

    const malformedVendorJson = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.foo2+json' },
      body: '{bad',
    });
    expect(malformedVendorJson.status).toBe(400);
    expect(await malformedVendorJson.text()).toBe(
      'Malformed JSON in request body',
    );

    const bomOnlyBody = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: new Uint8Array([0xef, 0xbb, 0xbf]),
    });
    expect(bomOnlyBody.status).toBe(400);
    expect(await bomOnlyBody.text()).toBe('Malformed JSON in request body');

    const malformedMultiPlusJson = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/foo+bar+json' },
      body: '{bad',
    });
    expect(malformedMultiPlusJson.status).toBe(400);
    expect(await malformedMultiPlusJson.text()).toBe(
      'Malformed JSON in request body',
    );

    const noContentType = await app.request('/sync', { method: 'POST' });
    expect(noContentType.status).toBe(200);
    expect(await noContentType.json()).toEqual({ isUndefined: true });

    const explicitEmptyObj = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(explicitEmptyObj.status).toBe(200);
    expect(await explicitEmptyObj.json()).toEqual({
      isUndefined: false,
      body: { full: false },
    });

    const explicitPayload = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'Application/JSON; charset=utf-8' },
      body: JSON.stringify({ full: true }),
    });
    expect(explicitPayload.status).toBe(200);
    expect(await explicitPayload.json()).toEqual({
      isUndefined: false,
      body: { full: true },
    });
  });

  it('distinguishes absent body from empty object when schema has required fields', async () => {
    const CancelBody = z4.object({
      reason: z4.string().min(1),
    });
    const app = new Hono().post(
      '/cancel',
      zValidator('json', CancelBody, { optional: true }),
      (c) => c.json({ reason: c.req.valid('json')?.reason ?? null }),
    );

    const emptyRes = await app.request('/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ reason: null });

    const emptyObjectRes = await app.request('/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(emptyObjectRes.status).toBe(400);

    const validRes = await app.request('/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'timeout' }),
    });
    expect(validRes.status).toBe(200);
    expect(await validRes.json()).toEqual({ reason: 'timeout' });
  });

  it('supports optional array bodies and rejects invalid or malformed JSON', async () => {
    const TagsBody = z4.array(z4.string());
    const app = new Hono().post(
      '/tags',
      zValidator('json', TagsBody, { optional: true }),
      (c) => c.json({ tags: c.req.valid('json') ?? [] }),
    );

    const emptyRes = await app.request('/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ tags: [] });

    const validRes = await app.request('/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['a', 'b']),
    });
    expect(validRes.status).toBe(200);
    expect(await validRes.json()).toEqual({ tags: ['a', 'b'] });

    const wrongShapeRes = await app.request('/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(wrongShapeRes.status).toBe(400);

    const nullBodyRes = await app.request('/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    });
    expect(nullBodyRes.status).toBe(400);

    const malformedRes = await app.request('/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad',
    });
    expect(malformedRes.status).toBe(400);
    expect(await malformedRes.text()).toBe('Malformed JSON in request body');
  });

  it('still rejects empty JSON body when optional is not enabled', async () => {
    const RequiredBody = z4.object({
      full: z4.boolean().default(false),
    });
    const app = new Hono().post(
      '/required',
      zValidator('json', RequiredBody),
      (c) => c.json(c.req.valid('json')),
    );

    const res = await app.request('/required', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(400);
  });

  it('supports custom hooks alongside { optional: true }', async () => {
    const SyncBody = z4.object({
      full: z4.boolean(),
    });
    const seen: unknown[] = [];
    const app = new Hono().post(
      '/sync',
      zValidator(
        'json',
        SyncBody,
        (result, c) => {
          seen.push({
            target: result.target,
            success: result.success,
            data: result.data,
          });
          if (!result.success) {
            return c.json({ invalid: true }, 422);
          }
        },
        { optional: true },
      ),
      (c) => c.json({ body: c.req.valid('json') ?? null }),
    );

    const emptyRes = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ body: null });
    expect(seen[0]).toEqual({
      target: 'json',
      success: true,
      data: undefined,
    });

    const invalidRes = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full: 'nope' }),
    });
    expect(invalidRes.status).toBe(422);
    expect(await invalidRes.json()).toEqual({ invalid: true });
  });

  it('composes cleanly with createFactory and header + optional json validators', async () => {
    const factory = createFactory();
    const HeaderSchema = z4.object({
      'Idempotency-Key': z4.string().min(1),
    });
    const BodySchema = z4.object({
      full: z4.boolean().default(false),
    });

    const handlers = factory.createHandlers(
      zValidator('header', HeaderSchema),
      zValidator('json', BodySchema, { optional: true }),
      async (c) => {
        const header = c.req.valid('header');
        const body = c.req.valid('json');
        return c.json({
          key: header['Idempotency-Key'],
          full: body?.full ?? false,
        });
      },
    );

    const app = new Hono().post('/sync', ...handlers);

    const res = await app.request('/sync', {
      method: 'POST',
      headers: {
        'Idempotency-Key': 'req-1',
        'Content-Type': 'application/json',
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ key: 'req-1', full: false });
  });

  it('supports four-argument calls when hook is undefined', async () => {
    const SyncBody = z4.object({ full: z4.boolean().default(false) });
    const app = new Hono().post(
      '/sync',
      zValidator('json', SyncBody, undefined, { optional: true }),
      (c) => c.json({ isUndefined: c.req.valid('json') === undefined }),
    );

    const res = await app.request('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ isUndefined: true });
  });

  it('returns 400 when reading an optional JSON request body stream fails', async () => {
    const SyncBody = z4.object({ full: z4.boolean().default(false) });
    const app = new Hono().post(
      '/sync',
      zValidator('json', SyncBody, { optional: true }),
      (c) => c.json({ body: c.req.valid('json') }),
    );

    const failingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('stream aborted'));
      },
    });
    const req = new Request('http://localhost/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: failingStream,
      duplex: 'half',
    } as RequestInit);

    const res = await app.fetch(req);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('Malformed JSON in request body');
  });

  it('preserves existing explicit type-argument positions and Parameters<typeof zValidator>', async () => {
    const targetParam: Parameters<typeof zValidator>[0] = 'query';
    expect(targetParam).toBe('query');

    const BodySchema = z4.object({ name: z4.string() });
    type Env = { Variables: Record<string, never> };
    const middleware = zValidator<
      typeof BodySchema,
      'json',
      Env,
      '/typed',
      z4.input<typeof BodySchema>
    >('json', BodySchema);
    const app = new Hono<Env>().post('/typed', middleware, (c) =>
      c.json(c.req.valid('json')),
    );

    const res = await app.request('/typed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'alice' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: 'alice' });
  });
});
