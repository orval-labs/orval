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
): Observable<Result> => {
  const normalizedHeaders = headers as
    | Record<string, string | string[]>
    | undefined;
  if (responseType === 'text') {
    return http.request(method, url, {
      params,
      body: data,
      headers: normalizedHeaders,
      responseType: 'text',
    }) as Observable<Result>;
  }
  if (responseType === 'blob') {
    return http.request(method, url, {
      params,
      body: data,
      headers: normalizedHeaders,
      responseType: 'blob',
    }) as Observable<Result>;
  }
  if (responseType === 'arraybuffer') {
    return http.request(method, url, {
      params,
      body: data,
      headers: normalizedHeaders,
      responseType: 'arraybuffer',
    }) as Observable<Result>;
  }
  return http.request<Result>(method, url, {
    params,
    body: data,
    headers: normalizedHeaders,
    responseType: 'json',
  });
};

export default responseType;
