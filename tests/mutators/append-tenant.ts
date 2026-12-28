/** Puts the tenant at the end of the query key. */
export const appendTenant = <T extends { queryKey: readonly unknown[] }>(
  options: T,
) => ({
  ...options,
  queryKey: [...options.queryKey, 'tenant-a'],
});
