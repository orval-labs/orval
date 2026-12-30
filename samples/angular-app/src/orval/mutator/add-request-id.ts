import type { HttpResourceRequest } from '@angular/common/http';

/** Keeps the headers of the request and replaces its tenant and timeout. */
export const addRequestId = (
  request: string | HttpResourceRequest,
): HttpResourceRequest => {
  const { headers, ...rest }: HttpResourceRequest =
    typeof request === 'string' ? { url: request } : request;
  return {
    ...rest,
    timeout: (rest.timeout ?? 0) + 1,
    headers: { ...headers, 'X-Tenant': 'mutator', 'X-Request-Id': '42' },
  };
};
