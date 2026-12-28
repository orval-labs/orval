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
    responseType: responseType as 'json',
  });

export default responseType;
