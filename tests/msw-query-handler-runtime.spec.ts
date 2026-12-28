import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, test } from 'vite-plus/test';

import {
  listItems,
  queryItem,
  queryItems,
} from './generated/mock/msw-query-method/endpoints';
import {
  getListItemsMockHandler,
  getQueryItemMockHandler,
  getQueryItemsMockHandler,
} from './generated/mock/msw-query-method/endpoints.msw';

// MSW's `http` object has no `query`, so these handlers have to match QUERY
// requests on a real interceptor.

const server = setupServer(
  getListItemsMockHandler(['from get']),
  getQueryItemsMockHandler(['from query']),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test('GET and QUERY on one path each reach their own handler', async () => {
  expect((await listItems()).data).toEqual(['from get']);
  expect((await queryItems({ name: 'Rex' })).data).toEqual(['from query']);
});

test('a GET does not use up a QUERY handler registered with once', async () => {
  server.use(getQueryItemsMockHandler(['once'], { once: true }));

  expect((await listItems()).data).toEqual(['from get']);
  expect((await queryItems()).data).toEqual(['once']);
  expect((await queryItems()).data).toEqual(['from query']);
});

test('the resolver reads the request body and the path params', async () => {
  const seen: unknown[] = [];
  server.use(
    getQueryItemsMockHandler(async ({ request }) => [
      (await request.json()).name ?? '',
    ]),
    getQueryItemMockHandler(({ params }) => {
      seen.push(params.itemId);
    }),
  );

  expect((await queryItems({ name: 'Rex' })).data).toEqual(['Rex']);
  expect((await queryItem('42')).status).toBe(204);
  expect(seen).toEqual(['42']);
});
