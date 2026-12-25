import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it } from 'vite-plus/test';

import {
  getListPetsMockHandler,
  getPetMock,
  getPetstoreMock,
  listPets,
  showPetById,
  type Pet,
} from '../petstore.openapi.yaml';

// The handlers of every operation, imported from the spec with the client.
const server = setupServer(...getPetstoreMock());

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it('answers with generated data', async () => {
  const { status, data } = await showPetById(1);

  expect(status).toBe(200);
  expect(data).toMatchObject({
    id: expect.any(Number),
    name: expect.any(String),
  });
});

it('answers with the given pets', async () => {
  const pets: Pet[] = [{ ...getPetMock(), name: 'Tom' }, getPetMock()];
  server.use(getListPetsMockHandler(pets));

  const { data } = await listPets();

  expect(data).toEqual(JSON.parse(JSON.stringify(pets)));
  expect(data[0].name).toBe('Tom');
});
