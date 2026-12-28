import type { HttpClient } from '@angular/common/http';
import type { Observable } from 'rxjs';

type AngularQueryParams = Record<
  string,
  string | number | boolean | ReadonlyArray<string | number | boolean>
>;

type AngularHeaders = Record<string, string | readonly string[]>;

const responseType = <Result>(
  {
    url,
    method,
    params,
    data,
    headers,
    responseType = 'json',
  }: {
    url: string;
    method: string;
    params?: AngularQueryParams;
    data?: unknown;
    headers?: AngularHeaders;
    responseType?: 'json' | 'text' | 'blob' | 'arraybuffer';
  },
  http: HttpClient,
): Observable<Result> =>
  http.request<Result>(method, url, {
    params,
    body: data,
    headers: headers as Record<string, string | string[]> | undefined,
    responseType: responseType as 'json',
  });

export default responseType;
