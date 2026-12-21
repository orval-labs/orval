import { inject } from 'vue';
import { customFetch } from './custom-fetch';

export type ErrorType<E> = Error & { data?: E };

// Runs in the composable's setup, where `inject` is available.
export const useCustomFetch = () => {
  const apiHeaders = inject<Record<string, string>>('api-headers', {});
  return <T>(url: string, options: RequestInit): Promise<T> => {
    const headers = new Headers(apiHeaders);
    new Headers(options.headers).forEach((value, name) =>
      headers.set(name, value),
    );
    return customFetch<T>(url, { ...options, headers });
  };
};
