import type { HttpClient, HttpHeaders } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

interface RequestConfig {
  url: string;
  method: string;
  params?: Record<
    string,
    string | number | boolean | (string | number | boolean)[]
  >;
  data?: unknown;
  headers?: Record<string, string | string[]>;
  signal?: AbortSignal;
  responseType?: 'arraybuffer' | 'blob' | 'json' | 'text';
}

interface RequestOptions {
  headers?: HttpHeaders | Record<string, string | string[]>;
  timeout?: number;
  withCredentials?: boolean;
}

// The third argument of an angular-query mutator takes the options of one call.
export const customClientWithOptions = <Result>(
  { url, method, params, data, headers }: RequestConfig,
  http?: HttpClient,
  options?: RequestOptions,
): Promise<Result> => {
  if (!http) {
    throw new Error('HttpClient is required.');
  }
  return lastValueFrom(
    http.request<Result>(method, url, {
      params,
      body: data,
      headers,
      ...options,
    }),
  );
};
