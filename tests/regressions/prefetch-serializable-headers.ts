import type { listPetsResponseSuccess } from '../generated/react-query/prefetch-serializable-headers/endpoints';

declare const response: listPetsResponseSuccess;

// With `serializeResponseHeaders`, headers are a plain object, so a query cache
// built from the response survives `dehydrate()`.
response.headers satisfies Record<string, string>;

// @ts-expect-error - headers must not be a `Headers` instance.
response.headers.get('content-type');
