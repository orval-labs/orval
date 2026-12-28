import { HttpContext, HttpHeaders } from '@angular/common/http';

import type { SwaggerPetstoreService } from '../generated/angular/petstore/endpoints';

declare const service: SwaggerPetstoreService;
declare const ids: readonly number[];

// On Angular 22 the request options come from Angular's
// `HttpClientCommonOptions` (#4898). It accepts every option of the interface
// that Orval writes for older versions.
service.showPetById('1', undefined, {
  headers: new HttpHeaders(),
  context: new HttpContext(),
  params: { page: 1, tags: ['cat', 'dog'] },
  reportProgress: true,
  reportUploadProgress: true,
  reportDownloadProgress: true,
  withCredentials: true,
  credentials: 'include',
  keepalive: true,
  priority: 'high',
  cache: 'no-store',
  mode: 'cors',
  redirect: 'follow',
  referrer: 'about:client',
  integrity: '',
  referrerPolicy: 'no-referrer',
  transferCache: { includeHeaders: ['ETag'] },
  timeout: 1000,
});
service.showPetById('1', undefined, { observe: 'events', timeout: 1000 });
service.showPetById('1', undefined, { observe: 'response', timeout: 1000 });

// Angular accepts readonly arrays, the written interface does not.
service.showPetById('1', undefined, { params: { ids } });

// @ts-expect-error The generated method decides the response type.
service.showPetById('1', undefined, { responseType: 'blob' });
