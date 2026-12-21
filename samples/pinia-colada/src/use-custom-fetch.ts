import { inject } from 'vue';
import { customFetch } from './custom-fetch';

export type ErrorType<E> = Error & { data?: E };

// Runs in the composable's setup, where `inject` is available.
export const useCustomFetch = () => {
  const headers = inject<Record<string, string>>('api-headers', {});
  return <T>(url: string, options: RequestInit): Promise<T> =>
    customFetch<T>(url, {
      ...options,
      headers: { ...headers, ...(options.headers as Record<string, string>) },
    });
};
