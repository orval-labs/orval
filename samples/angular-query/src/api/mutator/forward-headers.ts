import type { HttpClient } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

/** Passes the headers to `HttpClient` as they are. */
export const forwardHeaders = <Result>(
  {
    url,
    method,
    data,
    headers,
  }: {
    url: string;
    method: string;
    data?: unknown;
    headers?: any;
    signal?: AbortSignal;
  },
  http?: HttpClient,
): Promise<Result> => {
  if (!http) {
    throw new Error('HttpClient is required.');
  }
  return lastValueFrom(
    http.request<Result>(method, url, { body: data, headers }),
  );
};
