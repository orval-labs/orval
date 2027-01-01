import type { HttpClient, HttpHeaders } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

interface RequestConfig {
  url: string;
  method: string;
  signal?: AbortSignal;
}

interface RequestOptions {
  headers?: HttpHeaders;
  params?: Record<string, string>;
  timeout?: number;
  withCredentials?: boolean;
}

/** An Angular mutator that reads the headers of one call as `HttpHeaders`. */
export const withHttpHeaders = <Result>(
  { url, method }: RequestConfig,
  http: HttpClient,
  options?: RequestOptions,
): Promise<Result> =>
  lastValueFrom(
    http.request<Result>(method, url, {
      headers: {
        'X-Seen-Tenant': options?.headers?.get('x-tenant') ?? 'none',
        'X-Seen-Extra': options?.headers?.get('x-extra') ?? 'none',
      },
    }),
  );
