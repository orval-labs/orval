import type { HttpClient } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

interface ItemHeaders {
  'X-Since'?: Date | null;
  'X-Tags'?: (string | null)[] | null;
  [name: string]: unknown;
}

/** Relies on the declared types: a `Date` has to arrive as a `Date`. */
const toHttpHeaders = ({
  'X-Since': since,
  'X-Tags': tags,
  ...others
}: ItemHeaders) => ({
  ...Object.fromEntries(
    Object.entries(others).map(([name, value]) => [name, String(value)]),
  ),
  ...(since && { 'X-Since': since.toISOString() }),
  ...(tags && { 'X-Tags': tags.map(String) }),
});

/** Sends the headers through `HttpClient`, or a default without any. */
export const forwardHeaders = <Result>(
  {
    url,
    method,
    data,
    headers = { 'X-Default': 'yes' },
  }: {
    url: string;
    method: string;
    data?: unknown;
    headers?: ItemHeaders;
    signal?: AbortSignal;
  },
  http?: HttpClient,
): Promise<Result> => {
  if (!http) {
    throw new Error('HttpClient is required.');
  }
  return lastValueFrom(
    http.request<Result>(method, url, {
      body: data,
      headers: toHttpHeaders(headers),
    }),
  );
};
