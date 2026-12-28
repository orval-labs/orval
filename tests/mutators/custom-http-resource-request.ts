import type { HttpResourceRequest } from '@angular/common/http';

export const addTenant = (
  request: string | HttpResourceRequest,
): string | HttpResourceRequest =>
  typeof request === 'string'
    ? `${request}?tenant=1`
    : { ...request, headers: { 'X-Tenant': '1', accept: '*/*' } };
