import type { HttpClient } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

/** Gets the body as the caller passed it, so it has to serialize a `bigint`. */
export const bigintJsonBody = <Result>(
  {
    url,
    method,
    data,
    headers,
    params,
  }: {
    url: string;
    method: string;
    data?: { id: bigint };
    headers?: Record<string, string>;
    params?: Record<
      string,
      string | number | boolean | (string | number | boolean)[]
    >;
    signal?: AbortSignal;
  },
  http?: HttpClient,
): Promise<Result> => {
  if (!http) {
    throw new Error('HttpClient is required.');
  }
  return lastValueFrom(
    http.request<Result>(method, url, {
      body: JSON.stringify({ id: data?.id.toString() }),
      headers,
      params,
    }),
  );
};
