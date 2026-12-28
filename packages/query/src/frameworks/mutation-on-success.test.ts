import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

import type { PackageJson } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createFrameworkAdapter } from '.';

/**
 * TanStack Query moved the `onSuccess` mutation context parameter twice:
 *
 * - 5.89.0 renamed `context: TContext` to
 *   `onMutateResult: TOnMutateResult | undefined`.
 * - 5.90.2 narrowed it back to `onMutateResult: TOnMutateResult`.
 *
 * Emitting the narrow parameter for 5.89.0/5.90.1 makes the generated handler
 * unassignable to `onSuccess` (TS2322); emitting the wide one for 5.90.2+
 * makes it unable to forward `onMutateResult` to the caller's own handler
 * (TS2345). Every `mutationInvalidates` output hits one or the other.
 * See issue #4180.
 */
const packageJsonFor = (client: string, version: string): PackageJson => ({
  dependencies: {
    [client === 'angular-query'
      ? '@tanstack/angular-query-experimental'
      : `@tanstack/${client}`]: version,
  },
});

/** Solid emits no generated `onSuccess`, so it has nothing to widen. */
const CLIENTS = [
  'react-query',
  'vue-query',
  'svelte-query',
  'angular-query',
] as const;

const onSuccessContext = {
  operationName: 'createPets',
  definitions: '',
  mutationVariablesType: 'CreatePetsMutationVariables',
  generateInvalidateCalls: () =>
    'queryClient.invalidateQueries({ queryKey: getListPetsQueryKey() }),',
  uniqueInvalidates: [],
  promiseTypeName: 'Promise',
};

const onSuccessFor = (
  client: (typeof CLIENTS)[number],
  version: string,
  isRequestOptions: boolean,
) =>
  createFrameworkAdapter({
    outputClient: client,
    packageJson: packageJsonFor(client, version),
  }).generateMutationOnSuccess({ ...onSuccessContext, isRequestOptions });

describe('generateMutationOnSuccess onMutateResult nullability (issue #4180)', () => {
  for (const client of CLIENTS) {
    for (const isRequestOptions of [true, false]) {
      const suffix = isRequestOptions ? ' with request options' : '';

      it(`${client} widens onMutateResult inside the window${suffix}`, () => {
        expect(onSuccessFor(client, '5.89.0', isRequestOptions)).toContain(
          'onMutateResult: TContext | undefined',
        );
      });

      it(`${client} keeps onMutateResult required after it${suffix}`, () => {
        const onSuccess = onSuccessFor(client, '5.90.2', isRequestOptions);

        expect(onSuccess).toContain('onMutateResult: TContext,');
        expect(onSuccess).not.toContain('onMutateResult: TContext |');
      });
    }
  }

  it('keeps the pre-rename context parameter before 5.89.0', () => {
    const onSuccess = onSuccessFor('react-query', '5.62.16', true);

    expect(onSuccess).not.toContain('onMutateResult');
    expect(onSuccess).toContain('context: TContext)');
  });
});

describe('generateMutationOnSuccess returns a promise (issue #4722)', () => {
  // TanStack Query keeps a mutation pending while the promise `onSuccess`
  // returns is pending, so it must cover the invalidation and the caller's own
  // handler alike.
  const run = async (
    client: (typeof CLIENTS)[number],
    isRequestOptions: boolean,
    skipInvalidation = false,
  ) => {
    const javascript = stripTypeScriptTypes(
      onSuccessFor(client, '5.90.2', isRequestOptions),
    );
    const events: string[] = [];
    const later = (event: string) =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          events.push(event);
          resolve();
        }, 5),
      );
    const onSuccess = runInNewContext(`${javascript}\nonSuccess;`, {
      queryClient: { invalidateQueries: () => later('invalidated') },
      mutationOptions: { onSuccess: () => later('caller') },
      options: { skipInvalidation },
      unref: (value: unknown) => value,
      getListPetsQueryKey: () => ['pets'],
    }) as (...args: unknown[]) => unknown;

    await onSuccess(undefined, undefined, undefined, undefined);
    return events;
  };

  for (const client of CLIENTS) {
    for (const isRequestOptions of [true, false]) {
      const suffix = isRequestOptions ? ' with request options' : '';

      it(`${client} waits for the invalidation and the caller's onSuccess${suffix}`, async () => {
        expect((await run(client, isRequestOptions)).toSorted()).toEqual([
          'caller',
          'invalidated',
        ]);
      });
    }

    it(`${client} still waits for the caller's onSuccess with skipInvalidation`, async () => {
      expect(await run(client, true, true)).toEqual(['caller']);
    });
  }
});
