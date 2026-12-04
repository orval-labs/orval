import { HTTP_STATUS_CODE_SHARED_TYPES } from '@orval/core';

// `RequestInit['headers']` is declared per runtime, and the old narrowing
// chain only fitted the DOM's declaration, leaving `return h` unsound in two
// separate ways:
//
//  - Outside the DOM the non-record member need not be an array —
//    `@cloudflare/workers-types` uses `Iterable<Iterable<string>>`, which
//    `Array.isArray` cannot exclude (#4034). Narrowing on iterability covers
//    every declaration, since the record is the only non-iterable member.
//    That also fixes the runtime half: spreading an iterable as an object
//    silently dropped every header. Each entry is materialized because
//    `Object.fromEntries` reads `[0]`/`[1]` rather than iterating, so a
//    non-indexable entry (`new Set([new Set(['X-Trace', '1'])])`) would
//    otherwise yield a single `undefined` key and lose the real header.
//  - The record member's values are not always `string`. Hono's header
//    record admits `undefined` (#4029), which the declared return type does
//    not. Building the result entry by entry keeps that guarantee by
//    construction, and skipping the `undefined` values is what the caller
//    wants anyway: passed through, they reach the wire as the literal text
//    "undefined".
// Walk higher-priority sources first. Record a source's names only after
// collecting its entries, so repeated headers within that source keep their
// spelling and the same object-entry semantics as before.
// The resulting record has the values accepted by the current RequestInit
// declaration. DOM accepts strings, while some other runtimes accept arrays.
// Custom mutators can accept undefined record values even with DOM types;
// those entries are filtered before the result becomes RequestInit headers.
// Typed header parameters can be numbers, booleans or bigints (`useBigInt`) and
// are sent as strings, the way `fetch` serializes header values. Arrays are kept.
export const GET_HEADERS_HELPER = `  const getHeaders = (...sources: (RequestInit['headers'] | Record<string, string | number | boolean | bigint | readonly string[] | undefined>)[]) => {
    const seen = new Set<string>();
    const layers: [string, string | readonly string[]][][] = [];
    for (const source of sources.reverse()) {
      if (!source) continue;
      const entries = source instanceof Headers
        ? source.entries()
        : Symbol.iterator in source
          ? Array.from(source as Iterable<Iterable<string>>, (entry) => Array.from(entry) as [string, string])
          : Object.entries<string | number | boolean | bigint | readonly string[] | undefined>(source);
      const layer: [string, string | readonly string[]][] = [];
      for (const [name, value] of entries) {
        if (value !== undefined && !seen.has(name.toLowerCase())) layer.push([name, typeof value === 'object' ? value : String(value)]);
      }
      for (const [name] of layer) seen.add(name.toLowerCase());
      layers.push(layer);
    }
    return Object.fromEntries(layers.reverse().flat()) as Extract<RequestInit['headers'], Record<string, unknown>>;
  };
`;

/**
 * Helpers emitted into generated clients that stream a `text/event-stream`
 * response. `sse` decodes the wire format, parses every event's `data`
 * payload as JSON (a non-JSON payload falls back to the raw string) and
 * hands the events back as an async iterable.
 */
export const SSE_HELPER = `  type SSEEvent = { event: string; data: string; id?: string; retry?: number };
  const decodeSse = (chunk: string): SSEEvent[] =>
    chunk
      .split(/\\r?\\n\\r?\\n/)
      .filter((block) => block.trim().length > 0)
      .map((block) => {
        let event = 'message';
        let id: string | undefined;
        let retry: number | undefined;
        const dataLines: string[] = [];
        for (const line of block.split(/\\r?\\n/)) {
          if (!line || line.startsWith(':')) continue;
          const separator = line.indexOf(':');
          const field = separator === -1 ? line : line.slice(0, separator);
          let value = separator === -1 ? '' : line.slice(separator + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'data') dataLines.push(value);
          else if (field === 'event') event = value;
          else if (field === 'id') id = value;
          else if (field === 'retry') retry = Number(value);
        }
        return {
          event,
          data: dataLines.join('\\n'),
          ...(id !== undefined ? { id } : {}),
          ...(retry !== undefined ? { retry } : {}),
        };
      });
  const sse = <T>(
    res: Response,
    connect?: (lastEventId: string) => Promise<Response>,
    opts: {
      signal?: AbortSignal | null;
      initialRetryMs?: number;
      maxRetryMs?: number;
    } = {},
  ): AsyncIterable<T> => {
    const signal = opts.signal;
    const maxRetryMs = Math.max(opts.maxRetryMs ?? 30000, 0);
    const initialRetryMs = Math.min(opts.initialRetryMs ?? 1000, maxRetryMs);
    // A retry field from the server wins over the local backoff and outlives
    // individual connections, as it does in the EventSource algorithm.
    let serverRetryMs: number | undefined;
    let retryMs = initialRetryMs;
    const decoder = new globalThis.TextDecoder();
    const parseValue = (value: string): unknown => {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    };
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        if (signal?.aborted) {
          resolve();
          return;
        }
        let timer: ReturnType<typeof setTimeout>;
        const stop = () => {
          globalThis.clearTimeout(timer);
          resolve();
        };
        timer = globalThis.setTimeout(() => {
          signal?.removeEventListener('abort', stop);
          resolve();
        }, ms);
        signal?.addEventListener('abort', stop, { once: true });
      });
    return {
      [Symbol.asyncIterator]: async function* () {
        let current: Response | null = res;
        let lastEventId = '';
        while (current && !signal?.aborted) {
          const reader = current.body?.getReader();
          if (!reader) return;
          let buffer = '';
          let eventsSeen = 0;
          try {
            for (;;) {
              let chunk: ReadableStreamReadResult<Uint8Array> | undefined;
              try {
                chunk = await reader.read();
              } catch {
                // A dropped connection is a reason to reconnect, not to fail:
                // only an abort ends the stream.
                if (signal?.aborted) return;
              }
              if (!chunk) break;
              if (chunk.value) buffer += decoder.decode(chunk.value, { stream: true });
              if (chunk.done) {
                buffer += decoder.decode();
                for (const ev of decodeSse(buffer)) {
                  eventsSeen += 1;
                  if (ev.id !== undefined) lastEventId = ev.id;
                  if (ev.retry !== undefined && Number.isFinite(ev.retry)) {
                    serverRetryMs = Math.min(Math.max(ev.retry, 0), maxRetryMs);
                  }
                  if (ev.data !== '') yield parseValue(ev.data) as T;
                }
                break;
              }
              // Only whole blocks are decoded here: the splitter also returns
              // the trailing partial block, and yielding it early would emit a
              // broken payload (and emit it again once the rest arrives).
              const boundary = /\\r?\\n\\r?\\n/g;
              let consumed = 0;
              while (boundary.exec(buffer) !== null) {
                consumed = boundary.lastIndex;
              }
              if (consumed > 0) {
                const events = decodeSse(buffer.slice(0, consumed));
                buffer = buffer.slice(consumed);
                for (const ev of events) {
                  eventsSeen += 1;
                  if (ev.id !== undefined) lastEventId = ev.id;
                  if (ev.retry !== undefined && Number.isFinite(ev.retry)) {
                    serverRetryMs = Math.min(Math.max(ev.retry, 0), maxRetryMs);
                  }
                  if (ev.data !== '') yield parseValue(ev.data) as T;
                }
              }
            }
          } finally {
            reader.cancel().catch(() => undefined);
          }
          if (!connect || signal?.aborted) return;
          // A connection that carried nothing is the one worth backing off from.
          retryMs = eventsSeen > 0 ? initialRetryMs : Math.min(retryMs * 2, maxRetryMs);
          await wait(serverRetryMs ?? retryMs);
          if (signal?.aborted) return;
          let next: Response;
          try {
            next = await connect(lastEventId);
          } catch (error) {
            if (signal?.aborted) return;
            throw error;
          }
          if (!next.ok) {
            throw new globalThis.Error(
              'SSE reconnect failed with status ' + next.status,
            );
          }
          current = next;
        }
      },
    };
  };
`;

// A union of more than eight codes is split into private aliases of eight,
// which a formatter keeps on one line each instead of one line per code.
const STATUS_CODES_PER_LINE = 8;
// `HTTPStatusCodes` is derived from the wildcard lookup in the template.
const statusCodeTypes = HTTP_STATUS_CODE_SHARED_TYPES.filter(
  ({ name }) => name !== 'HTTPStatusCodes',
)
  .map(({ name, code }) => {
    const codes = code.match(/\b[1-5]\d\d\b/g) ?? [];
    if (codes.length <= STATUS_CODES_PER_LINE) return `export ${code}`;
    const parts = Array.from(
      { length: Math.ceil(codes.length / STATUS_CODES_PER_LINE) },
      (_, index) => ({
        name: `${name}${String.fromCodePoint(65 + index)}`,
        codes: codes.slice(
          index * STATUS_CODES_PER_LINE,
          (index + 1) * STATUS_CODES_PER_LINE,
        ),
      }),
    );
    return [
      ...parts.map((part) => `type ${part.name} = ${part.codes.join(' | ')};`),
      `export type ${name} = ${parts.map((part) => part.name).join(' | ')};`,
    ].join('\n');
  })
  .join('\n');

// The runtime names fetch types only through `RequestInit`: `BodyInit` and
// `HeadersInit` are DOM-lib globals that other runtimes, such as Bun, don't
// declare (#4344). `ClientConfig.mutator` types `schema` as optional `never`:
// a mutator typed for `includeSchemaInArguments` may declare any optional
// `schema` (`schema?: ZodType`), but not a required one, since operations
// without a validated response pass none.
//
// The template carries no comments of its own, since they would ship in every
// generated runtime. In `serializeQuery`, `encodedEntries` are pre-encoded and
// bypass `URLSearchParams`: delimited arrays are joined with a percent-encoded
// separator (URLSearchParams would write a space as '+'), and deepObject
// params keep their brackets. Plain-object form params are flattened into
// their own keys, or written as one key of comma-joined prop,value pairs. In
// `execute`, a download's error body is text, decoded by the declared error
// media types (`errorResponseType`). An empty error body skips
// `validateResponse`: there is nothing to validate.
export const RUNTIME_TEMPLATE = `${statusCodeTypes}

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS';

export type CallOptions = RequestInit & { fetch?: typeof globalThis.fetch };

export interface ExecuteArgs<Options extends object = CallOptions> {
  url: string;
  method: HttpMethod;
  body?: unknown;
  contentType?: string;
  accept?: string;
  headers?:
    | RequestInit['headers']
    | Record<
        string,
        string | number | boolean | bigint | readonly string[] | undefined
      >;
  responseType?: 'void' | 'text' | 'auto' | 'blob' | 'stream';
  noContentStatuses?: number[];
  isJsonResponse?: (res: Response) => boolean;
  encodeBody?: (body: never) => NonNullable<RequestInit['body']>;
  reviver?: (key: string, value: unknown) => unknown;
  deserializeResponseDates?: (data: unknown, status: number) => unknown;
  validateResponse?: (data: unknown, status: number) => unknown;
  throwOnError?: boolean;
  returnData?: boolean;
  serializeResponseHeaders?: boolean;
  schema?: unknown;
  errorResponses?: ErrorResponseMeta[];
  errorResponseType?: 'text' | 'auto';
  options?: Options & CallOptions;
}

export interface ErrorResponseMeta {
  status: number;
  contentType: string;
}

export interface ClientConfig {
  mutator?: <T>(
    url: string,
    init: RequestInit & { schema?: never },
    meta: { errorResponses: ErrorResponseMeta[] },
  ) => Promise<T>;
}

export interface TypedResponse<T> extends Response {
  json(): Promise<T>;
}

export interface Stream<T> {
  readonly __orvalStream: T;
}

type WildcardStatus = {
  '1XX': HTTPStatusCode1xx;
  '2XX': HTTPStatusCode2xx;
  '3XX': HTTPStatusCode3xx;
  '4XX': HTTPStatusCode4xx;
  '5XX': HTTPStatusCode5xx;
};
type WildcardKey = keyof WildcardStatus;
export type HTTPStatusCodes = WildcardStatus[WildcardKey];
type DeclaredStatuses<R> = {
  [K in Exclude<keyof R, 'default'>]: StatusFor<R, K>;
}[Exclude<keyof R, 'default'>];
type StatusFor<R, K extends keyof R> = K extends number
  ? K
  : K extends WildcardKey
    ? Exclude<WildcardStatus[K], Extract<keyof R, number>>
    : K extends 'default'
      ? [Exclude<keyof R, 'default'>] extends [never]
        ? number
        : Exclude<HTTPStatusCodes, DeclaredStatuses<R>>
      : never;

export type ResponseOf<R, H = Headers, Keys extends keyof R = keyof R> = {
  [K in Keys]: R[K] extends Stream<infer T>
    ? { stream: TypedResponse<T>; status: StatusFor<R, K>; headers: H }
    : { data: R[K]; status: StatusFor<R, K>; headers: H };
}[Keys];

export type StatusOf<Res, S extends number> = Res extends {
  status: infer St extends number;
}
  ? S extends St
    ? Res
    : never
  : never;

export interface QueryMeta {
  explode?: string[];
  repeat?: string[];
  brackets?: string[];
  comma?: string[];
  pipeDelimited?: string[];
  spaceDelimited?: string[];
  deepObject?: string[];
  flattenObject?: string[];
  commaObject?: string[];
}

const stringifyValue = (value: unknown) =>
  value instanceof Date
    ? value.toISOString()
    : Array.isArray(value)
      ? value.join(',')
      : typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value);

export const serializeQuery = (
  params: Record<string, unknown> | undefined,
  meta: QueryMeta = {},
): string => {
  const normalizedParams = new URLSearchParams();
  const encodedEntries: string[] = [];

  Object.entries(params || {}).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      const delimiter = meta.pipeDelimited?.includes(key)
        ? '%7C'
        : meta.spaceDelimited?.includes(key)
          ? '%20'
          : undefined;
      if (delimiter) {
        encodedEntries.push(
          encodeURIComponent(key) +
            '=' +
            value
              .map((v) => encodeURIComponent(stringifyValue(v)))
              .join(delimiter),
        );
        return;
      }
      const repeated = meta.explode?.includes(key) || meta.repeat?.includes(key);
      if (repeated || meta.brackets?.includes(key)) {
        const name = repeated ? key : key + '[]';
        value.forEach((v) => normalizedParams.append(name, stringifyValue(v)));
        return;
      }
      if (meta.comma?.includes(key)) {
        normalizedParams.append(key, value.map(stringifyValue).join(','));
        return;
      }
    } else if (
      typeof value === 'object' &&
      value !== null &&
      !(value instanceof Date) &&
      (meta.flattenObject?.includes(key) || meta.commaObject?.includes(key))
    ) {
      const commaParts: string[] = [];
      Object.entries(value).forEach(([subKey, subValue]) => {
        const items = (Array.isArray(subValue) ? subValue : [subValue])
          .filter((v) => v !== undefined)
          .map(stringifyValue);
        if (meta.flattenObject?.includes(key)) {
          items.forEach((item) => normalizedParams.append(subKey, item));
        } else if (items.length > 0) {
          commaParts.push(subKey, ...items);
        }
      });
      if (commaParts.length > 0) {
        normalizedParams.append(key, commaParts.join(','));
      }
      return;
    } else if (
      typeof value === 'object' &&
      value !== null &&
      meta.deepObject?.includes(key)
    ) {
      Object.entries(value).forEach(([subKey, subValue]) => {
        if (subValue !== undefined) {
          encodedEntries.push(
            encodeURIComponent(key) +
              '[' +
              encodeURIComponent(subKey) +
              ']=' +
              encodeURIComponent(stringifyValue(subValue)),
          );
        }
      });
      return;
    }

    if (value !== undefined) {
      normalizedParams.append(key, stringifyValue(value));
    }
  });

  return [normalizedParams.toString(), encodedEntries.join('&')]
    .filter(Boolean)
    .join('&');
};

${GET_HEADERS_HELPER.replace(/^ {2}/gm, '')}
const encodeRequestBody = (args: ExecuteArgs): RequestInit['body'] => {
  if (args.body === undefined) return undefined;
  if (args.encodeBody) return args.encodeBody(args.body as never);
  if (!args.contentType || args.contentType.toLowerCase().includes('json')) {
    return JSON.stringify(args.body);
  }
  return args.body as NonNullable<RequestInit['body']>;
};

const getResponseHeaders = (res: Response, args: ExecuteArgs) =>
  args.serializeResponseHeaders
    ? Object.fromEntries(
        [...res.headers.entries()].filter(([name]) => name !== 'set-cookie'),
      )
    : res.headers;

const decodeResponseBody = async (
  res: Response,
  {
    responseType,
    noContentStatuses,
    isJsonResponse,
    reviver,
    deserializeResponseDates,
    validateResponse,
  }: ExecuteArgs,
  parse: (body: string, reviver?: ExecuteArgs['reviver']) => unknown = JSON.parse,
): Promise<unknown> => {
  const parseJson = (body: string) => {
    const data: unknown = parse(body, reviver);
    return deserializeResponseDates
      ? deserializeResponseDates(data, res.status)
      : data;
  };

  const noContent = [204, 205, 304].includes(res.status);
  if (responseType === 'blob') {
    if (noContent) return noContentStatuses?.includes(res.status) ? undefined : null;
    if (!isJsonResponse?.(res)) return await res.blob();
    const body = await res.text();
    const data = body ? parseJson(body) : {};
    return validateResponse && (body || res.ok)
      ? validateResponse(data, res.status)
      : data;
  }

  const body = noContent ? null : await res.text();

  if (responseType === 'text') return body !== null ? body : '';

  if (responseType === 'auto' || responseType === 'void' || validateResponse) {
    const empty = responseType === 'void' ? undefined : {};
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!contentType.includes('json')) {
      if (body) return body;
      // An empty body declared as non-JSON (e.g. text/plain) is a string.
      return body !== null && contentType && responseType !== 'void'
        ? ''
        : empty;
    }
    const data = body ? parseJson(body) : empty;
    return validateResponse && (body || res.ok)
      ? validateResponse(data, res.status)
      : data;
  }

  return body ? parseJson(body) : {};
};

export const prepareRequest = <Options extends object = CallOptions>(args: ExecuteArgs<Options>) => {
  const callOptions: CallOptions = args.options ?? {};
  const { fetch: fetchFn = globalThis.fetch, ...options } = callOptions;
  const init: RequestInit = {
    ...options,
    method: args.method,
    headers: getHeaders(
      {
        ...(args.contentType && args.contentType !== 'multipart/form-data'
          ? { 'Content-Type': args.contentType }
          : {}),
        ...(args.accept ? { Accept: args.accept } : {}),
      },
      args.headers,
      callOptions.headers,
    ),
  };
  const body = encodeRequestBody(args);
  if (body === undefined) delete init.body;
  else init.body = body;

  return { fetchFn, init };
};

export const execute = async <R>(
  args: ExecuteArgs,
  config?: ClientConfig,
): Promise<R> => {
  const { fetchFn, init } = prepareRequest(args);

  if (config?.mutator) {
    const mutatorInit =
      args.schema === undefined
        ? init
        : { ...init, schema: args.schema as never };
    return config.mutator<R>(args.url, mutatorInit, {
      errorResponses: args.errorResponses ?? [],
    });
  }

  const res = await fetchFn(args.url, init);

  if (args.throwOnError && !res.ok) {
    const {
      deserializeResponseDates: _deserializeResponseDates,
      validateResponse: _validateResponse,
      responseType: _responseType,
      ...errorArgs
    } = args;
    const responseType =
      args.responseType === 'blob' ? args.errorResponseType : args.responseType;
    const err = Object.assign(new globalThis.Error(), { status: res.status });
    const info = await decodeResponseBody(
      res,
      {
        ...errorArgs,
        ...(responseType !== undefined ? { responseType } : {}),
      },
      (body, reviver) => {
        try {
          return JSON.parse(body, reviver);
        } catch (cause) {
          Object.defineProperty(err, 'cause', { value: cause, configurable: true, writable: true });
          throw err;
        }
      },
    );
    throw Object.assign(err, { info });
  }

  const headers = getResponseHeaders(res, args);
  if (args.responseType === 'stream') {
    return (
      args.returnData ? res : { status: res.status, stream: res, headers }
    ) as R;
  }

  const data = await decodeResponseBody(res, args);
  return (args.returnData ? data : { data, status: res.status, headers }) as R;
};
`;

/**
 * Builds the global-mutator adapter. Inferred mutators are specialized by each
 * endpoint, so this module preserves their constraints and actual return types.
 */
export const clientConfigTemplate = ({
  runtimeImportPath,
  mutatorImport,
  mutatorName,
  inferred = false,
  hasSecondArg = true,
  hasThirdArg = false,
  mutatorAlias = `${mutatorName}Fetcher`,
}: {
  runtimeImportPath: string;
  mutatorImport: string;
  mutatorName: string;
  inferred?: boolean;
  hasSecondArg?: boolean;
  hasThirdArg?: boolean;
  mutatorAlias?: string;
}) => {
  // Like the non-inferred config, a three-argument mutator always receives the
  // error responses, empty when the operation declares none.
  const passesErrorResponses = inferred && hasSecondArg && hasThirdArg;
  const imports = `import * as runtime from '${runtimeImportPath}';
import type { ${passesErrorResponses ? 'ErrorResponseMeta, ' : ''}ExecuteArgs } from '${runtimeImportPath}';
${mutatorImport}
`;
  if (inferred) {
    return `${imports}export { ${mutatorName} as ${mutatorAlias} };

export type CallOptions = ${hasSecondArg ? `Parameters<typeof ${mutatorName}>[1]` : 'RequestInit'};
${hasSecondArg ? '\ntype MutatorOptions = RequestInit & Partial<NonNullable<CallOptions>>;\n' : ''}
export const execute = <Result>(
  args: ExecuteArgs<NonNullable<CallOptions>>,
  fetcher: (url: string${hasSecondArg ? ', options: MutatorOptions' : ''}${passesErrorResponses ? ', meta: { errorResponses: ErrorResponseMeta[] }' : ''}) => Result,
) => {
  ${
    hasSecondArg
      ? `const { init } = runtime.prepareRequest(args);
  const options = { ...args.options, ...init };
  if (init.body === undefined) delete options.body;
  const mutatorOptions = args.schema === undefined ? options : { ...options, schema: args.schema as never };
  return fetcher(args.url, mutatorOptions${passesErrorResponses ? ', { errorResponses: args.errorResponses ?? [] }' : ''});`
      : 'return fetcher(args.url);'
  }
};
`;
  }
  return `${imports}const config = { mutator: ${mutatorName} };

export const execute = <R>(args: ExecuteArgs) =>
  runtime.execute<R>(args, config);
`;
};
