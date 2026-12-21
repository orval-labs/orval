import {
  filterByContentType,
  mergeDeep,
  type MutatorOperation,
  type OperationOptions,
  type Options,
  type OutputOptions,
} from '@orval/core';

type Override = NonNullable<OutputOptions['override']>;

// Project, tag and operation options, merged as the generator merges them.
const operationOverride = (
  override: Override,
  { operationId, tags }: MutatorOperation,
): Override => {
  let tagOverride: OperationOptions = {};
  for (const [tag, options] of Object.entries(override.tags ?? {})) {
    if (tags.includes(tag)) tagOverride = mergeDeep(tagOverride, options);
  }
  return mergeDeep(
    mergeDeep(override, tagOverride),
    override.operations?.[operationId] ?? {},
  );
};

const mediaTypes = (
  { responses }: MutatorOperation,
  { contentType }: Override,
  successOnly: boolean,
) =>
  Object.entries(responses)
    .filter(([status]) => !successOnly || status.startsWith('2'))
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

// The fetch generator returns the raw response for these.
const keepsDefaultFetch = (override: Override, operation: MutatorOperation) => {
  const options = operationOverride(override, operation);
  const success = mediaTypes(operation, options, true);
  return (
    options.fetch?.includeHttpResponseReturnType === true ||
    (success.length > 0 &&
      success.every((type) => type === 'text/event-stream')) ||
    mediaTypes(operation, options, false).some(
      (type) =>
        type === 'application/x-ndjson' || type === 'application/nd-json',
    )
  );
};

/**
 * Folder for a project's default output. Characters other than letters,
 * digits, `_` and `-` become `-`, so a name can't look like a file
 * (`account.v1`), leave `gen/` (`../x`) or be invalid on Windows (`a:b`).
 */
export const projectFolder = (name: string) => name.replaceAll(/[^\w-]/g, '-');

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
  output.target ??= target;

  const override = output.override ?? {};
  if (
    (output.client === 'vue-query' || output.client === 'pinia-colada') &&
    output.httpClient !== 'axios' &&
    !override.mutator &&
    !override.mutatorForOperation &&
    override.fetch?.includeHttpResponseReturnType !== true &&
    override.fetch?.runtimeImplementationStyle !== 'shared'
  ) {
    const mutator = { path: fetchPath, name: 'useApiFetch' };
    output.override = {
      ...override,
      mutatorForOperation: (operation) =>
        keepsDefaultFetch(override, operation) ? undefined : mutator,
      fetch: { ...override.fetch, includeHttpResponseReturnType: false },
    };
  }

  return { ...options, output };
};
