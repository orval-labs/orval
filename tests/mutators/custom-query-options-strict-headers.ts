import type { QueryKey } from '@tanstack/react-query';

export function customQueryOptionsStrictHeaders<
  T extends { queryKey: QueryKey },
>(
  options: T,
  // Typed strictly, so a helper that passes `headers` as possibly undefined
  // does not compile.
  { headers }: { headers: { 'X-Token': string } },
): T {
  return {
    ...options,
    queryKey: [headers['X-Token'], ...options.queryKey],
  };
}
