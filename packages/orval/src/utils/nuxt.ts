import type { MutatorOperation, Options, OutputOptions } from '@orval/core';

const isEventStream = ({ responses }: MutatorOperation) =>
  Object.entries(responses).some(
    ([status, response]) =>
      status.startsWith('2') &&
      Object.keys(response?.content ?? {}).some(
        (type) =>
          type.split(';', 1)[0].trim().toLowerCase() === 'text/event-stream',
      ),
  );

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
        isEventStream(operation) || includesResponse(override, operation)
          ? undefined
          : mutator,
      fetch: { ...override.fetch, includeHttpResponseReturnType: false },
    };
  }

  return { ...options, output };
};
