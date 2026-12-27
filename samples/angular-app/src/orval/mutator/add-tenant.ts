import type { HttpResourceRequest } from '@angular/common/http';

export const addTenant = (
  request: string | HttpResourceRequest,
): HttpResourceRequest => ({
  ...(typeof request === 'string' ? { url: request } : request),
  headers: { 'X-Tenant': '1', accept: '*/*' },
});
