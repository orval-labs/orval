import type { HttpClient } from '@angular/common/http';
import type { Observable } from 'rxjs';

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
  },
  http: HttpClient,
): Observable<Result> =>
  http.request<Result>(method, url, { body: data, headers });
