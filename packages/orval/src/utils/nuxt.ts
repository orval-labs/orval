import {
  filterByContentType,
  mergeDeep,
  type MutatorOperation,
  normalizeRuntimeValidation,
  type OperationOptions,
  type Options,
  type OutputOptions,
} from '@orval/core';

import { normalizeOperationFetchOptions } from './options';

// The returned function declares its parameters so that Orval sees it accepts
// request options.
export const fetchSource = `import { useRequestFetch } from '#app';

export type ErrorType<E> = Error & { data?: E; status?: number };

type ApiFetch = <T>(url: string, options: RequestInit) => Promise<T>;

export const useApiFetch = (): ApiFetch => {
  const requestFetch: ApiFetch = useRequestFetch();
  return (url, options) => requestFetch(url, options);
};
`;

type Override = NonNullable<OutputOptions['override']>;

const normalizeLevel = ({ fetch, ...rest }: OperationOptions) => ({
  ...rest,
  ...(fetch ? { fetch: normalizeOperationFetchOptions(fetch) } : {}),
});

// Project, tag and operation options, merged as the generator merges them.
const operationOverride = (
  override: Override,
  { operationId, tags }: MutatorOperation,
): Override => {
  let tagOverride: OperationOptions = {};
  for (const [tag, options] of Object.entries(override.tags ?? {})) {
    if (tags.includes(tag)) {
      tagOverride = mergeDeep(tagOverride, normalizeLevel(options));
    }
  }
  return mergeDeep(
    mergeDeep(override, tagOverride),
    normalizeLevel(override.operations?.[operationId] ?? {}),
  );
};

const mediaTypes = (
  { responses }: MutatorOperation,
  { contentType }: Override,
  successOnly: boolean,
) => {
  const statuses = Object.keys(responses);
  // `default` is the success response when no `2xx` one is declared.
  const hasSuccess = statuses.some((status) => status.startsWith('2'));
  const isSuccess = (status: string) =>
    hasSuccess ? status.startsWith('2') : status === 'default';
  return Object.entries(responses)
    .filter(([status]) => !successOnly || isSuccess(status))
    .flatMap(([, response]) =>
      filterByContentType(
        Object.keys(response?.content ?? {}).map((type) => ({
          contentType: type,
        })),
        contentType,
      ),
    )
    .map(({ contentType }) =>
      contentType.split(';', 1)[0].trim().toLowerCase(),
    );
};

const keepsDefaultFetch = (
  client: OutputOptions['client'],
  override: Override,
  operation: MutatorOperation,
) => {
  const options = operationOverride(override, operation);
  const success = mediaTypes(operation, options, true);
  return (
    // Only the default fetch applies these.
    (client === 'pinia-colada' &&
      (normalizeRuntimeValidation(options.fetch?.runtimeValidation).enabled ||
        !!options.fetch?.jsonReviver ||
        options.fetch?.useRuntimeFetcher === true)) ||
    // The fetch generator returns the raw response for these.
    options.fetch?.includeHttpResponseReturnType === true ||
    (success.length > 0 &&
      success.every((type) => type === 'text/event-stream')) ||
    success.some(
      (type) =>
        type === 'application/x-ndjson' ||
        type === 'application/ndjson' ||
        type === 'application/nd-json',
    )
  );
};

/**
 * Folder for a project's default output. Characters other than letters,
 * digits, `_` and `-` become `-`, so a name can't look like a file
 * (`account.v1`), leave `gen/` (`../x`) or be invalid on Windows (`a:b`).
 */
export const projectFolder = (name: string) => name.replaceAll(/[^\w-]/g, '-');

/** `schemas` without a `client` generates only the types, as in the CLI. */
export const usesDefaultTarget = (output: Options['output']) =>
  typeof output !== 'string' &&
  !output?.target &&
  !(output?.schemas && !output.client);

/** Defaults the Nuxt module adds to one Orval project. */
export const withNuxtDefaults = (
  options: Options,
  target: string,
  fetchPath: string,
): Options => {
  const output =
    typeof options.output === 'string'
      ? { target: options.output }
      : { ...options.output };
  if (usesDefaultTarget(options.output)) output.target = target;

  const override = output.override ?? {};
  if (
    (output.client === 'vue-query' || output.client === 'pinia-colada') &&
    output.httpClient !== 'axios' &&
    output.httpClient !== 'ky' &&
    !override.mutator &&
    !override.mutatorForOperation &&
    override.fetch?.includeHttpResponseReturnType !== true &&
    override.fetch?.runtimeImplementationStyle !== 'shared'
  ) {
    const mutator = { path: fetchPath, name: 'useApiFetch' };
    output.override = {
      ...override,
      mutatorForOperation: (operation) =>
        keepsDefaultFetch(output.client, override, operation)
          ? undefined
          : mutator,
      fetch: { ...override.fetch, includeHttpResponseReturnType: false },
    };
  }

  return { ...options, output };
};
