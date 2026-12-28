import type { HttpClient, HttpParams } from '@angular/common/http';
import type { Observable } from 'rxjs';

type QueryParamValue = string | number | boolean;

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
    params?: HttpParams | Record<string, QueryParamValue | QueryParamValue[]>;
    data?: unknown;
    headers?: Record<string, string | string[]>;
    responseType?: 'json' | 'text' | 'blob' | 'arraybuffer';
  },
  http: HttpClient,
): Observable<Result> =>
  http.request<Result>(method, url, {
    params,
    body: data,
    headers,
    responseType: responseType as 'json',
  });

export default responseType;
