import type { QueryKey } from '@tanstack/react-query';

export function customQueryOptionsWithHeaders<T extends { queryKey: QueryKey }>(
  options: T,
  { headers }: { headers?: { Authorization: string }; params?: unknown },
): T {
  return {
    ...options,
    queryKey: [...options.queryKey, headers?.Authorization],
  };
}
