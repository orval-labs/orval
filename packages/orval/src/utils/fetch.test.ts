import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { fetchFollowingRedirects } from './fetch';

const redirectTo = (location: string, status = 302) =>
  new Response(undefined, { status, headers: { location } });

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const sentKeys = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.map(([, init]) =>
    new Headers(init?.headers).get('x-api-key'),
  );

const keyForSource = (url: string) =>
  new URL(url).hostname === 'source.example'
    ? { 'X-API-Key': 'SECRET' }
    : undefined;

describe('fetchFollowingRedirects', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('recomputes the headers for every hop', async () => {
    const fetchMock = stubFetch(
      redirectTo('/moved.json'),
      redirectTo('https://other.example/spec.json'),
      new Response('{}'),
    );

    const response = await fetchFollowingRedirects(
      'https://source.example/spec.json',
      { getHeaders: keyForSource },
    );

    expect(response.ok).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://source.example/spec.json',
      'https://source.example/moved.json',
      'https://other.example/spec.json',
    ]);
    expect(sentKeys(fetchMock)).toEqual(['SECRET', 'SECRET', null]);
  });

  it('sends no headers after a downgrade from https to http', async () => {
    const fetchMock = stubFetch(
      redirectTo('http://source.example/spec.json'),
      new Response('{}'),
    );

    await fetchFollowingRedirects('https://source.example/spec.json', {
      getHeaders: keyForSource,
    });

    expect(sentKeys(fetchMock)).toEqual(['SECRET', null]);
  });

  it('keeps the method and signal on every hop', async () => {
    const fetchMock = stubFetch(redirectTo('/a', 303), new Response());
    const { signal } = new AbortController();

    await fetchFollowingRedirects('https://source.example/', {
      getHeaders: keyForSource,
      init: { method: 'HEAD', signal },
    });

    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({ method: 'HEAD', signal });
    }
  });

  it('refuses a redirect to a non-HTTP URL', async () => {
    const fetchMock = stubFetch(redirectTo('data:application/json,{}'));

    await expect(
      fetchFollowingRedirects('https://source.example/', {
        getHeaders: keyForSource,
      }),
    ).rejects.toThrow('non-HTTP');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up on a redirect loop', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(redirectTo('/loop')));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchFollowingRedirects('https://source.example/loop', {
        getHeaders: keyForSource,
      }),
    ).rejects.toThrow('more than 20 redirects');
    expect(fetchMock).toHaveBeenCalledTimes(21);
  });
});
