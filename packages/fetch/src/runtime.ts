import {
  getJsonReplacerArgument,
  HTTP_STATUS_CODE_SHARED_TYPES,
} from '@orval/core';

import { NDJSON_CONTENT_TYPE_REGEX } from './response-helpers';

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
// collecting its entries, so names of a record that differ only in case are all
// kept. Tuples can repeat a name, in any case. Their values are joined in order,
// as `Headers` does, with a comma, or a semicolon for `Cookie`. The joined
// header has the first spelling of the name.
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
        if (value === undefined || seen.has(name.toLowerCase())) continue;
        const repeated = Symbol.iterator in source && layer.find(([key]) => key.toLowerCase() === name.toLowerCase());
        if (repeated) repeated[1] = [repeated[1], value].join(name.toLowerCase() === 'cookie' ? '; ' : ', ');
        else layer.push([name, typeof value === 'object' ? value : String(value)]);
      }
      for (const [name] of layer) seen.add(name.toLowerCase());
      layers.push(layer);
    }
    return Object.fromEntries(layers.reverse().flat()) as Extract<RequestInit['headers'], Record<string, unknown>>;
  };
`;

// Makes an ndjson `Response` iterable by its parsed lines. The response itself
// is returned, so callers can still read `body` on their own. A non-ok response
// throws `{ status, info }` once iterated, and an abort or a malformed line
// rejects: a stream cut short must not look like a complete one.
// `transformEntry` validates each parsed line, and an error it throws rejects
// too. Structural types keep the helper compiling in non-DOM runtimes, as in
// the SSE helper.
export const NDJSON_STREAM_HELPER = `  const toNdJsonStream = <T,>(
    response: Response,
    reviver?: (key: string, value: unknown) => unknown,
    transformEntry?: (entry: T) => T,
  ): Response & AsyncIterable<T> =>
    globalThis.Object.assign(response, {
      async *[Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
        const parseLine = (line: string): T => {
          const entry = JSON.parse(line, reviver) as T;
          return transformEntry ? transformEntry(entry) : entry;
        };
        if (!response.ok) {
          const text = await response.text();
          let info: unknown = text;
          try {
            info = JSON.parse(text, reviver);
          } catch {
            // Not JSON: keep the raw text.
          }
          throw globalThis.Object.assign(new globalThis.Error(), {
            status: response.status,
            info,
          });
        }
        const { body } = response as {
          body?: {
            getReader(): {
              read(): Promise<{ done: boolean; value?: Uint8Array }>;
              cancel(): Promise<unknown>;
              releaseLock(): void;
            };
          } | null;
        };
        if (!body) return;
        const { TextDecoder } = globalThis as unknown as {
          TextDecoder: new () => {
            decode(input?: Uint8Array, options?: { stream?: boolean }): string;
          };
        };
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let pending: string[] = [];
        let separator = '\\n';
        let depth = 0;
        let scanned = 0;
        let isDone = false;
        try {
          while (!isDone) {
            const chunk = await reader.read();
            isDone = chunk.done;
            const text = isDone
              ? decoder.decode()
              : decoder.decode(chunk.value, { stream: true });
            // Records of a JSON text sequence (RFC 7464) start with 0x1E and
            // may contain newlines. JSON itself never contains a raw 0x1E.
            if (text.includes('\\x1e')) separator = '\\x1e';
            const lines = text.split(separator);
            const rest = lines.pop() ?? '';
            for (const end of lines) {
              const line = [...pending, end].join('');
              pending = [];
              depth = 0;
              scanned = 0;
              if (line.trim()) yield parseLine(line);
            }
            if (rest) pending.push(rest);
            // The next 0x1E can be long in coming, so a record that a newline
            // completes is yielded without waiting for it. A JSON string has no
            // raw newline, so the brackets of each new part can be counted
            // apart, which parses a record of many lines only once.
            if (separator === '\\x1e' && rest.endsWith('\\n')) {
              const part = pending.slice(scanned).join('');
              scanned = pending.length;
              let isString = false;
              for (const token of part.match(/\\\\.|["[\\]{}]/g) ?? []) {
                if (token === '"') isString = !isString;
                else if (!isString && token.length === 1) {
                  depth += token === '{' || token === '[' ? 1 : -1;
                }
              }
              if (depth <= 0) {
                const record = pending.join('');
                pending = [];
                depth = 0;
                scanned = 0;
                if (record.trim()) yield parseLine(record);
              }
            }
          }
          const line = pending.join('');
          if (line.trim()) yield parseLine(line);
        } finally {
          // Not awaited: a cloned body settles its cancel only once the
          // sibling is cancelled too.
          if (!isDone) void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      },
    });
`;

// WHATWG Server-Sent Events parser and reconnect loop shared by the inline and
// shared-runtime fetch clients. Structural global/body/signal types keep the
// emitted helper compiling in non-DOM runtimes (Bun, Node, Workers) as well as
// under strict and exactOptionalPropertyTypes settings. An empty `data:` field
// dispatches `''` when the event type admits a string (`text` / `auto`); typed
// JSON streams skip it, since an empty string is not a JSON value. With
// `isFullEvent` (`sseEvent: 'full'`) every event is yielded with its name and
// the last event ID, and such an empty one with `data: undefined`. `parseModes`
// may map status keys to modes when success statuses declare different event
// types. A dropped POST or PATCH stream is replayed only when the caller passes
// `reconnect: true`, since resending it can repeat a non-idempotent request.
// A `ReadableStream` request body is never replayed: the first request
// consumes it. `transformEvent` decodes each parsed event (`useDatesTransform`
// and `formatType`) and validates it (`runtimeValidation.streamEvents`), and an
// error it throws ends the stream like a parse error.
// `fetchFn` may be a custom mutator that resolves to the raw `Response`, so
// reconnects go through it too. An error it throws marked `orvalSseFatal`
// breaks that contract, so it ends the stream instead of being retried.
// `shouldRetry` decides whether a non-ok reconnect response is retried; the
// default retries everything but a 4xx other than 408 and 429. `onRetry` sees
// every failed attempt that is retried: the thrown error, or the non-ok or
// bodyless `Response`. `attempt` counts consecutive failures from 1 and
// restarts once an event arrives. `onOpen` sees each stream response before
// its body is read: the first one and every reconnect. `onDisconnect` is called
// when an open stream ends and will be reconnected, with the read error, or
// with nothing when the server closed the body cleanly. An error any of these
// callbacks throws ends the stream with that error. `connect` issues the first request; with
// `retryInitial` it retries that request with the same policy and backoff,
// and returns the last response once `shouldRetry` declines it. The failures
// it saw before an ok response carry over to that response's stream, so the
// attempt count stays consecutive until the first event.
export const SSE_STREAM_HELPER = `  const createEventStream = (() => {
    const failedAttempts = new globalThis.WeakMap<object, number>();
    return globalThis.Object.assign(<T, TEvent = T>(
    initialResponse: Response,
    fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
    url: string,
    init: RequestInit,
    sseOptions?: {
      retryDelay?: number | undefined;
      maxRetryDelay?: number | undefined;
      reconnect?: boolean | undefined;
      shouldRetry?: ((response: Response, attempt: number) => boolean) | undefined;
      onRetry?: ((error: unknown, attempt: number) => void) | undefined;
      onOpen?: ((response: Response) => void) | undefined;
      onDisconnect?: ((error?: unknown) => void) | undefined;
    },
    reviver?: (key: string, value: unknown) => unknown,
    isNoContentStatus?: (status: number) => boolean,
    parseModes:
      | 'json'
      | 'text'
      | 'auto'
      | Partial<Record<string, 'json' | 'text' | 'auto'>> = 'json',
    transformEvent?: (data: T) => T,
    isFullEvent?: boolean,
  ): AsyncIterable<TEvent> => ({
    async *[Symbol.asyncIterator]() {
      const g = globalThis as unknown as {
        TextDecoder: new () => {
          decode(input?: Uint8Array, options?: { stream?: boolean }): string;
        };
        TextEncoder: new () => {
          encode(input?: string): Uint8Array;
        };
        setTimeout: (cb: () => void, ms: number) => unknown;
        clearTimeout: (id: unknown) => void;
      };
      const MAX_SSE_BUFFER_SIZE = 16 * 1024 * 1024;
      const signal =
        (
          init as {
            signal?: {
              readonly aborted: boolean;
              addEventListener(
                type: 'abort',
                listener: () => void,
                options?: { once?: boolean },
              ): void;
              removeEventListener(type: 'abort', listener: () => void): void;
            } | null;
          }
        ).signal ?? undefined;
      const initialStatus = initialResponse.status;
      const statusKey = String(initialStatus);
      const parseMode =
        typeof parseModes === 'string'
          ? parseModes
          : (parseModes[statusKey] ??
            parseModes[\`\${statusKey.charAt(0)}XX\`] ??
            'auto');
      const method = (init.method ?? 'GET').toUpperCase();
      // A stream body is consumed by the first request and cannot be resent.
      const hasStreamBody =
        typeof (init.body as { getReader?: unknown } | null | undefined)
          ?.getReader === 'function';
      const canReconnect =
        !hasStreamBody &&
        (sseOptions?.reconnect ?? (method !== 'POST' && method !== 'PATCH'));
      // Timers treat delays above 2^31 - 1 ms as 1 ms.
      const maxDelay = Math.min(
        2147483647,
        Math.max(0, sseOptions?.maxRetryDelay ?? 30000),
      );
      let baseDelay = Math.max(0, sseOptions?.retryDelay ?? 3000);
      let currentDelay = Math.min(baseDelay, maxDelay);
      let lastEventId = '';
      let lastEventIdBuffer = '';
      let hasServerEventId = false;
      let hasServerEventIdBuffer = false;
      let res: Response | undefined = initialResponse;
      let isInitial = true;
      let attempt = failedAttempts.get(initialResponse) ?? 0;
      const shouldRetry =
        sseOptions?.shouldRetry ??
        ((response: Response) =>
          !(response.status >= 400 && response.status < 500) ||
          response.status === 408 ||
          response.status === 429);
      const notifyRetry = (error: unknown) => {
        sseOptions?.onRetry?.(error, attempt);
      };

      const cancelBody = (response: Response) => {
        const body = (
          response as { body?: { cancel?(): Promise<unknown> } | null }
        ).body;
        void body?.cancel?.().catch(() => {});
      };

      if (signal?.aborted) {
        cancelBody(res);
        return;
      }

      const waitDelay = (ms: number) =>
        new globalThis.Promise<boolean>((resolve) => {
          if (signal?.aborted) {
            resolve(false);
            return;
          }
          const onAbort = () => {
            g.clearTimeout(timer);
            resolve(false);
          };
          const timer = g.setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve(true);
          }, ms);
          signal?.addEventListener('abort', onAbort, { once: true });
        });

      const mergeLastEventId = (
        headers: RequestInit['headers'],
        id: string,
      ): NonNullable<RequestInit['headers']> => {
        const entries: [string, string][] = [];
        if (headers) {
          const raw =
            headers instanceof Headers
              ? headers.entries()
              : Symbol.iterator in headers
                ? Array.from(
                    headers as Iterable<Iterable<string>>,
                    (entry) => Array.from(entry) as [string, string],
                  )
                : globalThis.Object.entries(headers as Record<string, string>);
          for (const [k, v] of raw) {
            if (k.toLowerCase() !== 'last-event-id') entries.push([k, v]);
          }
        }
        if (id) {
          const encodedId = Array.from(
            new g.TextEncoder().encode(id),
            (byte) => String.fromCharCode(byte),
          ).join('');
          entries.push(['Last-Event-ID', encodedId]);
        }
        return globalThis.Object.fromEntries(entries) as NonNullable<RequestInit['headers']>;
      };

      while (!signal?.aborted) {
        if (!res) {
          if (!canReconnect) return;
          const shouldContinue = await waitDelay(currentDelay);
          if (!shouldContinue || signal?.aborted) return;
          const reconnectInit: RequestInit =
            lastEventId || hasServerEventId
              ? { ...init, headers: mergeLastEventId(init.headers, lastEventId) }
              : init;
          try {
            res = await fetchFn(url, reconnectInit);
          } catch (err) {
            if (signal?.aborted) return;
            if (
              (err as { orvalSseFatal?: unknown } | null)?.orvalSseFatal === true
            ) {
              throw err;
            }
            currentDelay = Math.min(currentDelay * 2, maxDelay);
            attempt++;
            notifyRetry(err);
            continue;
          }
          // An abort that lands while the reconnect is in flight ends the
          // stream without consulting the retry callbacks.
          if (signal?.aborted) {
            cancelBody(res);
            return;
          }
        }

        const wasInitial = isInitial;
        isInitial = false;
        if (res.status === 204 || isNoContentStatus?.(res.status)) {
          cancelBody(res);
          return;
        }
        if (!res.ok) {
          const failed = res;
          res = undefined;
          let retry = false;
          try {
            if (!wasInitial) {
              attempt++;
              retry = shouldRetry(failed, attempt);
            }
          } finally {
            cancelBody(failed);
          }
          if (!retry || signal?.aborted) return;
          currentDelay = Math.min(currentDelay * 2, maxDelay);
          notifyRetry(failed);
          continue;
        }
        if (!wasInitial && res.status !== initialStatus) {
          cancelBody(res);
          return;
        }

        const mediaType =
          res.headers
            .get('content-type')
            ?.split(';', 1)[0]
            ?.trim()
            .toLowerCase() ?? '';
        if (mediaType !== 'text/event-stream') {
          cancelBody(res);
          return;
        }

        const body = (
          res as {
            body?: {
              getReader(): {
                read(): Promise<{ done: boolean; value?: Uint8Array }>;
                cancel(): Promise<unknown>;
                releaseLock(): void;
              };
            } | null;
          }
        ).body;
        if (!body) {
          if (!wasInitial) currentDelay = Math.min(currentDelay * 2, maxDelay);
          if (canReconnect) {
            attempt++;
            notifyRetry(res);
          }
          res = undefined;
          continue;
        }
        const openedResponse = res;
        res = undefined;

        lastEventIdBuffer = lastEventId;
        hasServerEventIdBuffer = hasServerEventId;
        const reader = body.getReader();
        const decoder = new g.TextDecoder();
        let lineParts: string[] = [];
        let lineLength = 0;
        let isFirstChunk = true;
        let skipLeadingLf = false;
        let dataLines: string[] = [];
        let dataLength = 0;
        let eventType = '';
        let receivedEvent = false;
        let receivedRetry = false;
        let streamDone = false;
        let isFatal = false;
        let readFailed = false;
        let readError: unknown;

        const onAbortRead = () => {
          void reader.cancel().catch(() => {});
        };
        signal?.addEventListener('abort', onAbortRead, { once: true });

        const dispatchEvent = (): { data: string; event: string } | undefined => {
          if (hasServerEventIdBuffer) {
            lastEventId = lastEventIdBuffer;
            hasServerEventId = true;
          }
          const type = eventType || 'message';
          eventType = '';
          if (dataLines.length === 0) return undefined;
          const data = dataLines.join('\\n');
          dataLines = [];
          dataLength = 0;
          if (data === '' && parseMode === 'json' && !isFullEvent) return undefined;
          return { data, event: type };
        };

        const processLine = (
          line: string,
        ): { data: string; event: string } | undefined => {
          if (line === '') return dispatchEvent();
          if (line.startsWith(':')) return undefined;
          const colonIdx = line.indexOf(':');
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'data') {
            dataLength += (dataLines.length > 0 ? 1 : 0) + value.length;
            if (dataLength > MAX_SSE_BUFFER_SIZE) {
              isFatal = true;
              throw new globalThis.Error('SSE event data buffer limit exceeded');
            }
            dataLines.push(value);
          } else if (field === 'event') {
            eventType = value;
          } else if (field === 'id') {
            if (!value.includes('\\0')) {
              lastEventIdBuffer = value;
              hasServerEventIdBuffer = true;
            }
          } else if (field === 'retry') {
            if (/^\\d+$/.test(value)) {
              baseDelay = Number(value);
              currentDelay = Math.min(baseDelay, maxDelay);
              receivedRetry = true;
            }
          }
          return undefined;
        };

        try {
          if (sseOptions?.onOpen) {
            try {
              sseOptions.onOpen(openedResponse);
            } catch (err) {
              isFatal = true;
              throw err;
            }
          }
          while (!signal?.aborted) {
            const { done, value } = await reader.read();
            if (signal?.aborted) return;
            if (done) {
              streamDone = true;
              break;
            }
            let text = decoder.decode(value, { stream: true });
            if (text.length === 0) continue;
            if (isFirstChunk) {
              isFirstChunk = false;
              if (text.startsWith('\\uFEFF')) text = text.slice(1);
              if (text.length === 0) continue;
            }
            let start = 0;
            if (skipLeadingLf) {
              skipLeadingLf = false;
              if (text.charCodeAt(0) === 10) start = 1;
            }
            for (let i = start; i < text.length; i++) {
              const code = text.charCodeAt(i);
              if (code === 13 || code === 10) {
                if (lineLength + (i - start) > MAX_SSE_BUFFER_SIZE) {
                  isFatal = true;
                  throw new globalThis.Error('SSE line buffer limit exceeded');
                }
                if (i > start) lineParts.push(text.slice(start, i));
                const line =
                  lineParts.length === 0
                    ? ''
                    : lineParts.length === 1
                      ? (lineParts[0] ?? '')
                      : lineParts.join('');
                lineParts = [];
                lineLength = 0;
                if (code === 13) {
                  if (i + 1 < text.length) {
                    if (text.charCodeAt(i + 1) === 10) i++;
                  } else {
                    skipLeadingLf = true;
                  }
                }
                start = i + 1;
                const event = processLine(line);
                if (event) {
                  receivedEvent = true;
                  currentDelay = Math.min(baseDelay, maxDelay);
                  attempt = 0;
                  const hasData = event.data !== '' || parseMode !== 'json';
                  let parsed: T | undefined;
                  if (parseMode === 'text') {
                    parsed = event.data as T;
                  } else if (hasData) {
                    // The reviver only runs once the text is valid JSON, so
                    // an error after it was called is fatal even in auto mode.
                    let reviverCalled = false;
                    try {
                      parsed = JSON.parse(
                        event.data,
                        reviver
                          ? function (this: unknown, key: string, value: unknown) {
                              reviverCalled = true;
                              return reviver.call(this, key, value);
                            }
                          : undefined,
                      ) as T;
                    } catch (err) {
                      if (parseMode === 'auto' && !reviverCalled) {
                        parsed = event.data as T;
                      } else {
                        isFatal = true;
                        throw err;
                      }
                    }
                  }
                  if (transformEvent && hasData) {
                    try {
                      parsed = transformEvent(parsed as T);
                    } catch (err) {
                      isFatal = true;
                      throw err;
                    }
                  }
                  yield (
                    isFullEvent
                      ? {
                          event: event.event,
                          data: parsed,
                          ...(hasServerEventId ? { id: lastEventId } : {}),
                        }
                      : parsed
                  ) as TEvent;
                  if (signal?.aborted) return;
                }
              }
            }
            if (start < text.length) {
              lineLength += text.length - start;
              if (lineLength > MAX_SSE_BUFFER_SIZE) {
                isFatal = true;
                throw new globalThis.Error('SSE line buffer limit exceeded');
              }
              lineParts.push(start === 0 ? text : text.slice(start));
            }
          }
        } catch (err) {
          if (isFatal) throw err;
          if (signal?.aborted) return;
          if (!canReconnect) throw err;
          readFailed = true;
          readError = err;
        } finally {
          signal?.removeEventListener('abort', onAbortRead);
          // Not awaited: a teed or cloned body settles its cancel only once
          // the sibling is cancelled too, which would hold back the error.
          if (!streamDone) void reader.cancel().catch(() => {});
          reader.releaseLock();
        }

        if (signal?.aborted) return;
        if (!wasInitial && !receivedEvent && !receivedRetry) {
          currentDelay = Math.min(currentDelay * 2, maxDelay);
        }
        if (!canReconnect) return;
        sseOptions?.onDisconnect?.(readFailed ? readError : undefined);
        if (signal?.aborted) return;
        if (readFailed) {
          attempt++;
          notifyRetry(readError);
        }
      }
    },
  }), {
    connect: async (
      fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
      url: string,
      init: RequestInit,
      sseOptions?: {
        retryDelay?: number | undefined;
        maxRetryDelay?: number | undefined;
        retryInitial?: boolean | undefined;
        shouldRetry?: ((response: Response, attempt: number) => boolean) | undefined;
        onRetry?: ((error: unknown, attempt: number) => void) | undefined;
      },
    ): Promise<Response> => {
      // A stream body is consumed by the first request and cannot be resent.
      if (
        !sseOptions?.retryInitial ||
        typeof (init.body as { getReader?: unknown } | null | undefined)
          ?.getReader === 'function'
      ) {
        return fetchFn(url, init);
      }
      const g = globalThis as unknown as {
        setTimeout: (cb: () => void, ms: number) => unknown;
        clearTimeout: (id: unknown) => void;
      };
      const signal =
        (
          init as {
            signal?: {
              readonly aborted: boolean;
              readonly reason?: unknown;
              addEventListener(
                type: 'abort',
                listener: () => void,
                options?: { once?: boolean },
              ): void;
              removeEventListener(type: 'abort', listener: () => void): void;
            } | null;
          }
        ).signal ?? undefined;
      const shouldRetry =
        sseOptions.shouldRetry ??
        ((response: Response) =>
          !(response.status >= 400 && response.status < 500) ||
          response.status === 408 ||
          response.status === 429);
      const maxDelay = Math.min(
        2147483647,
        Math.max(0, sseOptions.maxRetryDelay ?? 30000),
      );
      let delay = Math.min(Math.max(0, sseOptions.retryDelay ?? 3000), maxDelay);
      for (let attempt = 1; ; attempt++) {
        let failure: unknown;
        let res: Response | undefined;
        try {
          res = await fetchFn(url, init);
        } catch (err) {
          if (
            signal?.aborted ||
            (err as { orvalSseFatal?: unknown } | null)?.orvalSseFatal === true
          ) {
            throw err;
          }
          failure = err;
        }
        if (res) {
          if (res.ok) {
            if (attempt > 1) failedAttempts.set(res, attempt - 1);
            return res;
          }
          if (signal?.aborted) return res;
          const cancelFailed = (response: Response) => {
            void (
              response as { body?: { cancel?(): Promise<unknown> } | null }
            ).body?.cancel?.().catch(() => {});
          };
          let retry: boolean;
          try {
            retry = shouldRetry(res, attempt);
          } catch (err) {
            cancelFailed(res);
            throw err;
          }
          // A declined response is returned unread, for the caller to decode.
          if (!retry || signal?.aborted) return res;
          failure = res;
          cancelFailed(res);
        }
        sseOptions.onRetry?.(failure, attempt);
        const waited = await new globalThis.Promise<boolean>((resolve) => {
          if (signal?.aborted) {
            resolve(false);
            return;
          }
          const onAbort = () => {
            g.clearTimeout(timer);
            resolve(false);
          };
          const timer = g.setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve(true);
          }, delay);
          signal?.addEventListener('abort', onAbort, { once: true });
        });
        if (!waited) throw signal?.reason;
        delay = Math.min(delay * 2, maxDelay);
      }
    },
  });
  })();
`;

/**
 * Rejects what a custom mutator resolved to for an SSE operation unless it is a
 * `Response`, bodyless or not. A parsed body, even one shaped like
 * `{ status, ok, headers, data }`, has no `text()`. `instanceof` would reject a
 * `Response` from another realm or a fetch polyfill. A body the mutator already
 * read or locked would yield no events and reconnect without end, so it is
 * rejected too. The error is marked fatal so a reconnect rethrows it instead
 * of retrying.
 */
export const getSseResponseContractCheck = (
  responseName: string,
  mutatorName: string,
) => `if (
      typeof (${responseName} as { status?: unknown } | null)?.status !== 'number' ||
      typeof (${responseName} as { headers?: { get?: unknown } } | null)?.headers?.get !== 'function' ||
      typeof (${responseName} as { text?: unknown } | null)?.text !== 'function' ||
      (${responseName} as { bodyUsed?: unknown } | null)?.bodyUsed === true ||
      (${responseName} as { body?: { locked?: unknown } | null } | null)?.body?.locked === true
    ) {
      throw globalThis.Object.assign(new globalThis.TypeError(${JSON.stringify(
        `${mutatorName} must resolve to the raw Response for a text/event-stream operation`,
      )}), { orvalSseFatal: true });
    }`;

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
// `execute`, a thrown error body is decoded by `errorResponseType` when set
// (a download's error body is text, decoded by the declared error media
// types), and otherwise like a success body. An empty error body skips
// `validateResponse`: there is nothing to validate. `stringifyJson` converts
// bigints even without `useBigInt`: outputs with different settings can share
// one `runtimeOutputPath`, so the runtime must not depend on them.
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

export interface SseOptions {
  retryDelay?: number;
  maxRetryDelay?: number;
  reconnect?: boolean;
  retryInitial?: boolean;
  shouldRetry?: (response: Response, attempt: number) => boolean;
  onRetry?: (error: unknown, attempt: number) => void;
  onOpen?: (response: Response) => void;
  onDisconnect?: (error?: unknown) => void;
}

export type SseCallOptions = CallOptions & SseOptions;

// \`true\` changes the return type, so then the flag has to be there.
export type ResultCallOptions<ThrowOnError extends boolean = boolean> =
  CallOptions & { throwOnError?: ThrowOnError } & ([ThrowOnError] extends [true]
      ? { throwOnError: ThrowOnError }
      : unknown);

export type ResultOf<
  Data,
  R = { default: unknown },
  ThrowOnError extends boolean = false,
> = ThrowOnError extends true
  ? Data
  :
      | { data: Data; error: undefined }
      | { data: undefined; error: ErrorOf<R> };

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
  responseType?: 'void' | 'text' | 'auto' | 'blob' | 'stream' | 'sse';
  sseDataParseMode?:
    | 'json'
    | 'text'
    | 'auto'
    | Partial<Record<string, 'json' | 'text' | 'auto'>>;
  isFullSseEvent?: boolean;
  noContentStatuses?: number[];
  isNoContentStatus?: (status: number) => boolean;
  isJsonResponse?: (res: Response) => boolean;
  isBodylessTextResponse?: (status: number) => boolean;
  streamsNdJson?: boolean;
  isErrorData?: (status: number) => boolean;
  isBlobError?: (res: Response) => boolean;
  encodeBody?: (body: never) => NonNullable<RequestInit['body']>;
  reviver?: (key: string, value: unknown) => unknown;
  deserializeResponseDates?: (
    data: unknown,
    status: number,
    contentType?: string | null,
  ) => unknown;
  validateResponse?: (data: unknown, status: number) => unknown;
  throwOnError?: boolean;
  returnData?: boolean;
  serializeResponseHeaders?: boolean;
  schema?: unknown;
  errorResponses?: ErrorResponseMeta[];
  security?: SecurityRequirement[];
  errorResponseType?: 'text' | 'auto';
  emptyBodyAsUndefined?: boolean;
  options?: Options & CallOptions;
}

export interface ErrorResponseMeta {
  status: number;
  contentType: string;
}

/** An OpenAPI security requirement: scheme name to scopes. */
export type SecurityRequirement = Record<string, string[]>;

export interface MutatorMeta {
  errorResponses: ErrorResponseMeta[];
  security?: SecurityRequirement[];
}

export interface ClientConfig {
  mutator?: <T>(
    url: string,
    init: RequestInit & { schema?: never },
    meta: MutatorMeta,
  ) => Promise<T>;
  fetch?: typeof globalThis.fetch;
}

export interface TypedResponse<T> extends Response {
  json(): Promise<T>;
}

export interface Stream<T> {
  readonly __orvalStream: T;
}

export interface NdJsonStream<T> {
  readonly __orvalNdJsonStream: T;
}

export interface EventStream<T> {
  readonly __orvalEventStream: T;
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

export type ErrorOf<R> =
  | {
      [K in keyof R]: Error & {
        // The finite default branch only covers failed responses.
        status: Exclude<StatusFor<R, K>, K extends 'default' ? HTTPStatusCode2xx : never>;
        info?: R[K];
      };
    }[keyof R]
  | (Error & { status?: never; info?: never });

export type ResponseOf<R, H = Headers, Keys extends keyof R = keyof R> = {
  [K in Keys]: R[K] extends Stream<infer T>
    ? { stream: TypedResponse<T>; status: StatusFor<R, K>; headers: H }
    : R[K] extends NdJsonStream<infer T>
      ? { stream: TypedResponse<T> & AsyncIterable<T>; status: StatusFor<R, K>; headers: H }
      : R[K] extends EventStream<infer T>
        ? { stream: AsyncIterable<T>; status: StatusFor<R, K>; headers: H }
        : [Extract<R[K], NdJsonStream<unknown>>] extends [never]
          ? { data: R[K]; status: StatusFor<R, K>; headers: H }
          :
              | { data: Exclude<R[K], NdJsonStream<unknown>>; status: StatusFor<R, K>; headers: H }
              | (Extract<R[K], NdJsonStream<unknown>> extends NdJsonStream<infer T>
                  ? { stream: TypedResponse<T> & AsyncIterable<T>; status: StatusFor<R, K>; headers: H }
                  : never);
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
  json?: string[];
  /** Parameters whose dates are sent as \`YYYY-MM-DD\`. */
  dateOnly?: string[];
  /** The same for the properties of an object parameter. */
  dateOnlyProperties?: [parameter: string, properties: string[]][];
}

const stringifyJson = (value: unknown) =>
  JSON.stringify(value${getJsonReplacerArgument(true)});

const stringifyValue = (value: unknown, isDay?: boolean): string =>
  value instanceof Date
    ? isDay
      ? value.toISOString().slice(0, 10)
      : value.toISOString()
    : Array.isArray(value)
      ? value
          .map((v) => (v instanceof Date ? stringifyValue(v, isDay) : v))
          .join(',')
      : typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean' ||
          typeof value === 'bigint'
        ? String(value)
        : stringifyJson(value);

export const serializeQuery = (
  params: Record<string, unknown> | undefined,
  meta: QueryMeta = {},
): string => {
  const normalizedParams = new URLSearchParams();
  const encodedEntries: string[] = [];
  const dateOnlyProperties = new Map(meta.dateOnlyProperties);

  Object.entries(params || {}).forEach(([key, value]) => {
    const isDay = meta.dateOnly?.includes(key);
    const isDayProperty = (name: string) =>
      dateOnlyProperties.get(key)?.includes(name);
    if (typeof value === 'object' && meta.json?.includes(key)) {
      normalizedParams.append(key, stringifyJson(value));
      return;
    }
    if (Array.isArray(value)) {
      if (value.length === 0) return;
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
              .map((v) => encodeURIComponent(stringifyValue(v, isDay)))
              .join(delimiter),
        );
        return;
      }
      const repeated = meta.explode?.includes(key) || meta.repeat?.includes(key);
      if (repeated || meta.brackets?.includes(key)) {
        const name = repeated ? key : key + '[]';
        value.forEach((v) =>
          normalizedParams.append(name, stringifyValue(v, isDay)),
        );
        return;
      }
      if (meta.comma?.includes(key)) {
        normalizedParams.append(
          key,
          value.map((v) => stringifyValue(v, isDay)).join(','),
        );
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
          .map((v) => stringifyValue(v, isDayProperty(subKey)));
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
              encodeURIComponent(stringifyValue(subValue, isDayProperty(subKey))),
          );
        }
      });
      return;
    }

    if (value !== undefined) {
      normalizedParams.append(key, stringifyValue(value, isDay));
    }
  });

  return [normalizedParams.toString(), encodedEntries.join('&')]
    .filter(Boolean)
    .join('&');
};

${GET_HEADERS_HELPER.replace(/^ {2}/gm, '')}
${SSE_STREAM_HELPER.replace(/^ {2}/gm, '')}
${NDJSON_STREAM_HELPER.replace(/^ {2}/gm, '')}
const encodeRequestBody = (args: ExecuteArgs): RequestInit['body'] => {
  if (args.body === undefined) return undefined;
  if (args.encodeBody) return args.encodeBody(args.body as never);
  if (!args.contentType || args.contentType.toLowerCase().includes('json')) {
    return stringifyJson(args.body);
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
    isBodylessTextResponse,
    reviver,
    deserializeResponseDates,
    validateResponse,
    emptyBodyAsUndefined,
  }: ExecuteArgs,
  parse: (body: string, reviver?: ExecuteArgs['reviver']) => unknown = JSON.parse,
): Promise<unknown> => {
  const parseJson = (body: string) => {
    const data: unknown = parse(body, reviver);
    return deserializeResponseDates
      ? deserializeResponseDates(data, res.status, res.headers?.get?.('content-type'))
      : data;
  };

  const noContent = [204, 205, 304].includes(res.status);
  if (noContent && emptyBodyAsUndefined) return undefined;
  const empty =
    emptyBodyAsUndefined || responseType === 'void' ? undefined : {};
  if (responseType === 'blob') {
    if (noContent) return noContentStatuses?.includes(res.status) ? undefined : null;
    if (!isJsonResponse?.(res)) return await res.blob();
    const body = await res.text();
    const data = body ? parseJson(body) : empty;
    return validateResponse && (body || res.ok)
      ? validateResponse(data, res.status)
      : data;
  }

  const body = noContent ? null : await res.text();

  if (responseType === 'text') return body !== null ? body : '';

  if (responseType === 'auto' || responseType === 'void' || validateResponse) {
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!contentType.includes('json') || ${NDJSON_CONTENT_TYPE_REGEX}.test(contentType)) {
      if (body) return body;
      // An empty body declared as non-JSON (e.g. text/plain) is a string.
      return (body !== null || isBodylessTextResponse?.(res.status)) &&
        contentType &&
        responseType !== 'void'
        ? ''
        : empty;
    }
    const data = body ? parseJson(body) : empty;
    return validateResponse && (body || res.ok)
      ? validateResponse(data, res.status)
      : data;
  }

  return body ? parseJson(body) : empty;
};

export const prepareRequest = <Options extends object = CallOptions>(
  args: ExecuteArgs<Options>,
  defaultFetch: typeof globalThis.fetch = globalThis.fetch,
) => {
  const callOptions: SseCallOptions = args.options ?? {};
  const {
    fetch: fetchFn = defaultFetch,
    retryDelay: _retryDelay,
    maxRetryDelay: _maxRetryDelay,
    reconnect: _reconnect,
    retryInitial: _retryInitial,
    shouldRetry: _shouldRetry,
    onRetry: _onRetry,
    onOpen: _onOpen,
    onDisconnect: _onDisconnect,
    ...options
  } = callOptions;
  const body = encodeRequestBody(args);
  const init: RequestInit = {
    ...options,
    method: args.method,
    headers: getHeaders(
      {
        ...(body !== undefined &&
        args.contentType &&
        args.contentType !== 'multipart/form-data'
          ? { 'Content-Type': args.contentType }
          : {}),
        ...(args.accept ? { Accept: args.accept } : {}),
      },
      args.headers,
      callOptions.headers,
    ),
  };
  if (body === undefined) delete init.body;
  else init.body = body;

  return { fetchFn, init };
};

const decodeSseErrorBody = async (
  res: Response,
  reviver?: ExecuteArgs['reviver'],
): Promise<unknown> => {
  const body = [204, 205, 304].includes(res.status) ? null : await res.text();
  if (!body) return {};
  const mediaType =
    res.headers
      .get('content-type')
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase() ?? '';
  if (
    mediaType === 'application/json' ||
    mediaType.endsWith('+json') ||
    mediaType === 'application/x-ndjson' ||
    mediaType === 'application/nd-json'
  ) {
    try {
      return JSON.parse(body, reviver);
    } catch {
      return body;
    }
  }
  return body;
};

export const getMutatorMeta = (
  args: Pick<ExecuteArgs, 'errorResponses' | 'security'>,
): MutatorMeta => ({
  errorResponses: args.errorResponses ?? [],
  ...(args.security ? { security: args.security } : {}),
});

export const execute = async <R,>(
  args: ExecuteArgs,
  config?: ClientConfig,
): Promise<R> => {
  const prepared = prepareRequest(args, config?.fetch);
  const { init } = prepared;
  const mutator = config?.mutator;

  if (mutator && args.responseType !== 'sse') {
    const mutatorInit =
      args.schema === undefined
        ? init
        : { ...init, schema: args.schema as never };
    return mutator<R>(args.url, mutatorInit, getMutatorMeta(args));
  }

  const fetchFn: (url: string, init?: RequestInit) => Promise<Response> =
    mutator
      ? async (url, requestInit) => {
          const response = await mutator<Response>(
            url,
            requestInit ?? {},
            getMutatorMeta(args),
          );
          ${getSseResponseContractCheck('response', 'The mutator')}
          return response;
        }
      : prepared.fetchFn;

  const res =
    args.responseType === 'sse'
      ? await createEventStream.connect(
          fetchFn,
          args.url,
          init,
          args.options as SseOptions | undefined,
        )
      : await fetchFn(args.url, init);

  if (args.throwOnError && !res.ok) {
    const err = Object.assign(new globalThis.Error(), { status: res.status });
    if (args.responseType === 'sse') {
      const info = await decodeSseErrorBody(res, args.reviver);
      throw Object.assign(err, { info });
    }
    const {
      deserializeResponseDates: _deserializeResponseDates,
      validateResponse: _validateResponse,
      responseType: _responseType,
      ...errorArgs
    } = args;
    const responseType =
      args.errorResponseType ??
      (args.responseType === 'blob' ? undefined : args.responseType);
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
  if (
    !res.ok &&
    args.isErrorData?.(res.status) &&
    !${NDJSON_CONTENT_TYPE_REGEX}.test(res.headers.get('content-type') ?? '')
  ) {
    const data = await decodeResponseBody(
      res,
      { ...args, responseType: args.isBlobError?.(res) ? 'blob' : 'auto' },
      (body, reviver) => {
        try {
          JSON.parse(body);
        } catch {
          return body;
        }
        // Outside the \`try\`, so an error thrown by the reviver is not hidden.
        return JSON.parse(body, reviver);
      },
    );
    return { data, status: res.status, headers } as R;
  }

  if (
    args.responseType === 'stream' ||
    (args.streamsNdJson &&
      res.ok &&
      ${NDJSON_CONTENT_TYPE_REGEX}.test(res.headers.get('content-type') ?? ''))
  ) {
    // An operation that also returns JSON validates that body, not its lines.
    const validateResponse = args.streamsNdJson
      ? undefined
      : args.validateResponse;
    const stream = toNdJsonStream(
      res,
      args.reviver,
      validateResponse
        ? (entry: unknown) => validateResponse(entry, res.status)
        : undefined,
    );
    return (
      args.returnData ? stream : { status: res.status, stream, headers }
    ) as R;
  }

  if (args.responseType === 'sse') {
    // Validation converts the dates of an event itself.
    const transformEvent =
      args.validateResponse ?? args.deserializeResponseDates;
    if (!res.ok) {
      const data = await decodeSseErrorBody(res, args.reviver);
      if (args.returnData) {
        throw Object.assign(new globalThis.Error(), {
          status: res.status,
          info: data,
        });
      }
      return { data, status: res.status, headers } as R;
    }
    const isSseNoContent =
      args.noContentStatuses || args.isNoContentStatus
        ? (status: number) =>
            Boolean(
              args.noContentStatuses?.includes(status) ||
                args.isNoContentStatus?.(status),
            )
        : undefined;
    if (isSseNoContent?.(res.status)) {
      const body = (
        res as { body?: { cancel?(): Promise<unknown> } | null }
      ).body;
      void body?.cancel?.().catch(() => {});
      return (
        args.returnData
          ? undefined
          : { data: undefined, status: res.status, headers }
      ) as R;
    }
    const stream = createEventStream(
      res,
      fetchFn,
      args.url,
      init,
      args.options as SseOptions | undefined,
      args.reviver,
      isSseNoContent,
      args.sseDataParseMode,
      transformEvent
        ? (data: unknown) => transformEvent(data, res.status)
        : undefined,
      args.isFullSseEvent,
    );
    return (
      args.returnData ? stream : { status: res.status, stream, headers }
    ) as R;
  }

  const data = await decodeResponseBody(res, args);
  return (args.returnData ? data : { data, status: res.status, headers }) as R;
};

export const executeResult = async <
  Data,
  R = { default: unknown },
  ThrowOnError extends boolean = false,
>(
  getArgs: () => ExecuteArgs<ResultCallOptions>,
  throwOnError?: ThrowOnError,
  config?: ClientConfig,
): Promise<ResultOf<Data, R, ThrowOnError>> => {
  try {
    const args = getArgs();
    const { throwOnError: _throwOnError, ...options } = args.options ?? {};
    const data = await execute<Data>(
      { ...args, options, emptyBodyAsUndefined: true },
      config,
    );
    return (
      throwOnError ? data : { data, error: undefined }
    ) as ResultOf<Data, R, ThrowOnError>;
  } catch (cause) {
    if (throwOnError) throw cause;
    const { name, message } = (cause ?? {}) as {
      name?: unknown;
      message?: unknown;
    };
    const error =
      typeof name === 'string' && typeof message === 'string'
        ? cause
        : Object.assign(
            new globalThis.Error(
              [cause, message].find(
                (text): text is string => typeof text === 'string',
              ) ?? 'Request failed',
            ),
            { cause },
          );
    return { data: undefined, error } as ResultOf<Data, R, ThrowOnError>;
  }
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
  // `hasSecondArg` is assumed for a factory-created mutator whose arity can't be
  // read, so `CallOptions` falls back to `RequestInit` for a one-argument one.
  const passesErrorResponses = inferred && hasSecondArg && hasThirdArg;
  const imports = `import * as runtime from '${runtimeImportPath}';
import type { ${passesErrorResponses ? 'MutatorMeta, ' : ''}ExecuteArgs } from '${runtimeImportPath}';
${mutatorImport}
`;
  if (inferred) {
    return `${imports}export { ${mutatorName} as ${mutatorAlias} };

${hasSecondArg ? 'type SecondParameter<TArgs extends unknown[]> = TArgs extends { length: 0 | 1 } ? RequestInit : TArgs[1];\n\n' : ''}export type CallOptions = ${hasSecondArg ? `SecondParameter<Parameters<typeof ${mutatorName}>>` : 'RequestInit'};
${hasSecondArg ? '\ntype MutatorOptions = RequestInit & Partial<NonNullable<CallOptions>>;\n' : ''}
export const execute = <Result,>(
  args: ExecuteArgs<NonNullable<CallOptions>>,
  fetcher: (url: string${hasSecondArg ? ', options: MutatorOptions' : ''}${passesErrorResponses ? ', meta: MutatorMeta' : ''}) => Result,
) => {
  ${
    hasSecondArg
      ? `const { init } = runtime.prepareRequest(args);
  const options = { ...args.options, ...init };
  if (init.body === undefined) delete options.body;
  const mutatorOptions = args.schema === undefined ? options : { ...options, schema: args.schema as never };
  return fetcher(args.url, mutatorOptions${passesErrorResponses ? ', runtime.getMutatorMeta(args)' : ''});`
      : 'return fetcher(args.url);'
  }
};
`;
  }
  return `${imports}const config = { mutator: ${mutatorName} };

export const execute = <R,>(args: ExecuteArgs) =>
  runtime.execute<R>(args, config);
`;
};

/** Builds the adapter that makes `clientFetch` the runtime's default `fetch`. */
export const clientFetchConfigTemplate = (
  runtimeImportPath: string,
  clientFetchImport: string,
) => `import * as runtime from '${runtimeImportPath}';
import type { ClientConfig, ExecuteArgs, ResultCallOptions } from '${runtimeImportPath}';
${clientFetchImport}

const config: ClientConfig = { fetch: clientFetch };

export const execute = <R,>(args: ExecuteArgs) =>
  runtime.execute<R>(args, config);

export const executeResult = <
  Data,
  Info = unknown,
  ThrowOnError extends boolean = false,
>(
  getArgs: () => ExecuteArgs<ResultCallOptions>,
  throwOnError?: ThrowOnError,
) =>
  runtime.executeResult<Data, Info, ThrowOnError>(getArgs, throwOnError, config);
`;
