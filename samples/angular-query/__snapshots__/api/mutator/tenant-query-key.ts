/** Puts the tenant at the start of the query key. */
export const tenantQueryKey = (
  _properties: Record<string, unknown>,
  { url }: { url: string; queryOptions?: unknown },
) => ['tenant-a', url] as const;
