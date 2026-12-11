import type { MutatorOperation, Options, OutputOptions } from '@orval/core';

const mediaTypes = ({ responses }: MutatorOperation, successOnly: boolean) =>
  Object.entries(responses)
    .filter(([status]) => !successOnly || status.startsWith('2'))
    .flatMap(([, response]) => Object.keys(response?.content ?? {}))
    .map((type) => type.split(';', 1)[0].trim().toLowerCase());

// Matches the fetch generator, which returns the raw response for these.
const isStream = (operation: MutatorOperation) => {
  const success = mediaTypes(operation, true);
  return (
    (success.length > 0 &&
      success.every((type) => type === 'text/event-stream')) ||
    mediaTypes(operation, false).some(
      (type) =>
        type === 'application/x-ndjson' || type === 'application/nd-json',
    )
  );
};

const includesResponse = (
  override: NonNullable<OutputOptions['override']>,
  { operationId, tags }: MutatorOperation,
) => {
  let value: boolean | undefined;
  for (const [tag, options] of Object.entries(override.tags ?? {})) {
    if (tags.includes(tag)) {
      value = options.fetch?.includeHttpResponseReturnType ?? value;
    }
  }
  return (
    override.operations?.[operationId]?.fetch?.includeHttpResponseReturnType ??
    value
  );
};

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
    output.client === 'vue-query' &&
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
        isStream(operation) || includesResponse(override, operation)
          ? undefined
          : mutator,
      fetch: { ...override.fetch, includeHttpResponseReturnType: false },
    };
  }

  return { ...options, output };
};
