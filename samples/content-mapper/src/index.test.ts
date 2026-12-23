import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { addCat, listCatNames } from './index';

const respond = (status: number, body: unknown) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  );

describe('the client imported from the spec', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists the cats', async () => {
    const fetch = respond(200, [
      { id: 1, name: 'Tom', tag: 'cat' },
      { id: 2, name: 'Rex', tag: 'dog' },
    ]);
    vi.stubGlobal('fetch', fetch);

    expect(await listCatNames()).toEqual(['Tom']);
    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:3000/pets?limit=10',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('creates a cat', async () => {
    const fetch = respond(201, { id: 3, name: 'Kitty', tag: 'cat' });
    vi.stubGlobal('fetch', fetch);

    expect(await addCat('Kitty')).toEqual({ id: 3, name: 'Kitty', tag: 'cat' });
    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:3000/pets',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Kitty', tag: 'cat' }),
      }),
    );
  });
});
