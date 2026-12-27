import { HttpParams } from '@angular/common/http';

/** Sends objects as JSON and marks the request as filtered. */
export const paramsFilter = (
  params: Record<string, unknown>,
): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(params).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : JSON.stringify(value),
    ]),
  ),
  filtered: 'yes',
});

/** Sends all params as JSON in one `serialized` param. */
export const paramsSerializer = (params: Record<string, unknown>) =>
  new HttpParams({
    fromObject: {
      serialized: JSON.stringify(params, (_, value: unknown) =>
        typeof value === 'bigint' ? `${value}n` : value,
      ),
    },
  });
