import { type HttpClient, type HttpHeaders, HttpParams } from '@angular/common/http';
import { fromEvent, lastValueFrom, takeUntil } from 'rxjs';

interface RequestConfig {
  url: string;
  method: string;
  data?: unknown;
  params?: Record<string, string | number | boolean | (string | number | boolean)[]>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface RequestOptions {
  headers?: HttpHeaders | Record<string, string | string[]>;
  params?: HttpParams | Record<string, string>;
  timeout?: number;
  withCredentials?: boolean;
}

/** An Angular mutator whose third argument takes the options of one call. */
export const withOptions = <Result>(
  { url, method, data, headers, signal, params }: RequestConfig,
  http?: HttpClient,
  options?: RequestOptions,
): Promise<Result> => {
  if (!http) {
    throw new Error('HttpClient is required.');
  }
  const defaults = options?.params;
  const merged = defaults instanceof HttpParams
    ? defaults
    : new HttpParams({ fromObject: defaults ?? {} });
  const response = http.request<Result>(method, url, {
    body: data,
    headers,
    ...options,
    params: Object.entries(params ?? {}).reduce((result, [key, value]) => result.delete(key).appendAll({ [key]: value }), merged),
  });
  return lastValueFrom(
    signal ? response.pipe(takeUntil(fromEvent(signal, 'abort'))) : response,
  );
};
