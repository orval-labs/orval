/** Redirect hops to follow before giving up, matching the native `fetch`. */
const MAX_REDIRECTS = 20;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

interface FetchFollowingRedirectsOptions {
  /** The configured headers for the host of `url`; called for every hop. */
  getHeaders: (url: string) => Record<string, string> | undefined;
  /** Throws when a redirect from `from` to `to` must not be followed. */
  assertRedirectAllowed?: (to: string, from: string) => void;
  init?: Omit<RequestInit, 'headers' | 'redirect'>;
}

/**
 * A `fetch` that follows redirects itself, so that every hop is sent only the
 * headers configured for the host being contacted.
 *
 * The native `fetch` drops `Authorization` on a cross-origin redirect but
 * forwards custom headers such as `X-API-Key` to whatever host the redirect
 * points at (GHSA-r8fh-8jv3-hq8f). Once a redirect has downgraded `https` to
 * `http`, no headers are sent over the plaintext connection at all.
 */
export async function fetchFollowingRedirects(
  initialUrl: string,
  { getHeaders, assertRedirectAllowed, init }: FetchFollowingRedirectsOptions,
): Promise<Response> {
  let url = initialUrl;
  let wasSecure = false;

  for (let hop = 0; ; hop++) {
    const isSecure = new URL(url).protocol === 'https:';
    wasSecure ||= isSecure;

    const response = await fetch(url, {
      ...init,
      headers: wasSecure && !isSecure ? undefined : getHeaders(url),
      redirect: 'manual',
    });

    const location = response.headers.get('location');
    if (!location || !REDIRECT_STATUSES.has(response.status)) {
      return response;
    }
    // Release the connection; the body of a redirect is never read.
    await response.body?.cancel();

    if (hop >= MAX_REDIRECTS) {
      throw new Error(
        `Refused to follow more than ${MAX_REDIRECTS} redirects (stopped at ${url}).`,
      );
    }

    const next = new URL(location, url);
    if (next.protocol !== 'https:' && next.protocol !== 'http:') {
      throw new Error(
        `Refused to follow a redirect to a non-HTTP URL: ${next.href}`,
      );
    }
    assertRedirectAllowed?.(next.href, url);

    url = next.href;
  }
}
