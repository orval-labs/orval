import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { getListTodosQueryOptions } from '../todos.openapi.yaml';
import { OpenTodos } from './todos';

const render = (queryClient: QueryClient) =>
  renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <OpenTodos />
    </QueryClientProvider>,
  );

describe('the hook imported from the spec', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the todos', async () => {
    const fetch = vi.fn(async () =>
      Response.json([{ id: 1, title: 'Feed the cat', done: false }]),
    );
    vi.stubGlobal('fetch', fetch);
    const queryClient = new QueryClient();

    expect(render(queryClient)).toBe('<p>Loading</p>');

    await queryClient.prefetchQuery(getListTodosQueryOptions({ done: false }));

    expect(render(queryClient)).toBe('<ul><li>Feed the cat</li></ul>');
    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:3000/todos?done=false',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});
