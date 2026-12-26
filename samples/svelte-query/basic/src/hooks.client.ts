import type { ClientInit } from '@sveltejs/kit/hooks';

// SvelteKit waits for `init` before it renders the page. MSW is then ready for
// the first request.
export const init: ClientInit = async () => {
  if (import.meta.env.DEV) {
    const { worker } = await import('./mocks/browser');
    await worker.start({ onUnhandledRequest: 'bypass' }).catch(console.warn);
  }
};
