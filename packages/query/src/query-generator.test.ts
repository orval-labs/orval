import type {
  GeneratorMutator,
  GetterBody,
  GetterParams,
  GetterProps,
  GetterResponse,
  OpenApiOperationObject,
  OutputClient,
} from '@orval/core';
import { GetterPropType, OutputHttpClient, Verbs } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../../core/src/test-utils';
import { createFrameworkAdapter } from './frameworks';
import {
  allowUndefinedParam,
  getBuilderQueryFnProperty,
  getHookDoc,
  getInfinitePageParamType,
  getInfiniteQueryBody,
  getMutationInvalidatesConflictWarning,
  getQueryFnProperty,
  getQueryKeyVerbPrefix,
  getSuppressedInfiniteQueryWarning,
  hasQueryParam,
  makeOptionalParam,
  resolveInfiniteQueryParam,
  resolveQueryHookKinds,
  resolveUseSkipToken,
  widenOptionalPropsToUndefined,
  wrapPropsBodyWithMutatorBodyType,
} from './query-generator';
import { QueryType } from './query-options';

const ruleFor = (op: string) => ({
  onMutations: [op],
  invalidates: ['listPets'],
});

describe('getMutationInvalidatesConflictWarning', () => {
  it('returns undefined when mutationInvalidates is missing', () => {
    expect(
      getMutationInvalidatesConflictWarning({
        operationName: 'createPets',
        isMutation: false,
        isQuery: true,
        mutationInvalidates: undefined,
      }),
    ).toBeUndefined();
  });

  it('returns undefined when mutationInvalidates is empty', () => {
    expect(
      getMutationInvalidatesConflictWarning({
        operationName: 'createPets',
        isMutation: false,
        isQuery: true,
        mutationInvalidates: [],
      }),
    ).toBeUndefined();
  });

  it('returns undefined when the operation is generated as a Mutation', () => {
    expect(
      getMutationInvalidatesConflictWarning({
        operationName: 'createPets',
        isMutation: true,
        isQuery: false,
        mutationInvalidates: [ruleFor('createPets')],
      }),
    ).toBeUndefined();
  });

  it('returns undefined when no rule references the operation', () => {
    expect(
      getMutationInvalidatesConflictWarning({
        operationName: 'createPets',
        isMutation: false,
        isQuery: true,
        mutationInvalidates: [ruleFor('deletePetById')],
      }),
    ).toBeUndefined();
  });

  it('warns and identifies the operation as a Query when isQuery is true', () => {
    const message = getMutationInvalidatesConflictWarning({
      operationName: 'createPets',
      isMutation: false,
      isQuery: true,
      mutationInvalidates: [ruleFor('createPets')],
    });

    expect(message).toBeDefined();
    expect(message).toContain("'createPets'");
    expect(message).toContain('Query hook');
    expect(message).toContain('not a Mutation');
    expect(message).toContain('onMutations');
  });

  it('warns and identifies the operation as no hook when neither flag is true', () => {
    const message = getMutationInvalidatesConflictWarning({
      operationName: 'createPets',
      isMutation: false,
      isQuery: false,
      mutationInvalidates: [ruleFor('createPets')],
    });

    expect(message).toBeDefined();
    expect(message).toContain("'createPets'");
    expect(message).toContain('plain function');
  });

  it('treats `undefined` isMutation as "not a Mutation"', () => {
    expect(
      getMutationInvalidatesConflictWarning({
        operationName: 'createPets',
        isMutation: undefined,
        isQuery: true,
        mutationInvalidates: [ruleFor('createPets')],
      }),
    ).toBeDefined();
  });

  it('finds the conflict even when the matching rule is not the first', () => {
    const message = getMutationInvalidatesConflictWarning({
      operationName: 'createPets',
      isMutation: false,
      isQuery: true,
      mutationInvalidates: [ruleFor('deletePetById'), ruleFor('createPets')],
    });

    expect(message).toBeDefined();
    expect(message).toContain("'createPets'");
  });
});

describe('getQueryKeyVerbPrefix', () => {
  it('returns undefined for GET so existing GET keys remain unchanged', () => {
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.GET,
        useOperationIdAsQueryKey: false,
      }),
    ).toBeUndefined();
  });

  it('returns the uppercased verb for non-GET verbs to disambiguate cache keys', () => {
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.POST,
        useOperationIdAsQueryKey: false,
      }),
    ).toBe('POST');
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.PUT,
        useOperationIdAsQueryKey: false,
      }),
    ).toBe('PUT');
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.PATCH,
        useOperationIdAsQueryKey: false,
      }),
    ).toBe('PATCH');
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.DELETE,
        useOperationIdAsQueryKey: false,
      }),
    ).toBe('DELETE');
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.HEAD,
        useOperationIdAsQueryKey: false,
      }),
    ).toBe('HEAD');
  });

  it('returns undefined when useOperationIdAsQueryKey is true (operation IDs are already verb+path unique)', () => {
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.POST,
        useOperationIdAsQueryKey: true,
      }),
    ).toBeUndefined();
  });

  it('treats undefined useOperationIdAsQueryKey as falsy', () => {
    expect(
      getQueryKeyVerbPrefix({
        verb: Verbs.POST,
        useOperationIdAsQueryKey: undefined,
      }),
    ).toBe('POST');
  });
});

describe('resolveQueryHookKinds', () => {
  const body = {} as GetterBody;
  const response = {
    contentTypes: [],
    types: { success: [], errors: [] },
  } as unknown as GetterResponse;
  const operation = {} as OpenApiOperationObject;
  const resolve = (
    verb: Verbs,
    query: Parameters<typeof resolveQueryHookKinds>[0]['query'],
    op: OpenApiOperationObject = operation,
  ) =>
    resolveQueryHookKinds({
      verb,
      operation: op,
      response,
      query,
      operationQueryOptions: undefined,
      queryParams: undefined,
      body,
      props: [],
      context: createTestContextSpec(),
    });

  it('keeps GET as a Query and non-GET as a Mutation by default', () => {
    expect(resolve(Verbs.GET, {})).toMatchObject({
      isQuery: true,
      isMutation: false,
    });
    expect(resolve(Verbs.POST, {})).toMatchObject({
      isQuery: false,
      isMutation: true,
    });
  });

  it('marks a non-GET operation as a Query when the predicate matches', () => {
    const isQuery = (_operation: OpenApiOperationObject, verb: Verbs) =>
      verb === Verbs.POST;

    expect(resolve(Verbs.POST, { isQuery })).toMatchObject({
      isQuery: true,
      isMutation: false,
    });
  });

  it('passes the operation object to the predicate', () => {
    const op = { 'x-read-only': true } as OpenApiOperationObject;

    expect(
      resolve(
        Verbs.POST,
        {
          isQuery: (candidate) =>
            (candidate as Record<string, unknown>)['x-read-only'] === true,
        },
        op,
      ),
    ).toMatchObject({ isQuery: true, isMutation: false });
  });

  it('applies global suspense and infinite flags to a predicate match', () => {
    expect(
      resolve(Verbs.POST, {
        isQuery: () => true,
        useSuspenseQuery: true,
        useInfinite: true,
        useSuspenseInfiniteQuery: true,
      }),
    ).toMatchObject({
      isQuery: true,
      isMutation: false,
      effectiveUseSuspenseQuery: true,
      effectiveUseInfinite: true,
      effectiveUseSuspenseInfiniteQuery: true,
    });
  });

  it('keeps global suspense and infinite flags off an unmarked non-GET', () => {
    expect(
      resolve(Verbs.POST, {
        useSuspenseQuery: true,
        useInfinite: true,
        useSuspenseInfiniteQuery: true,
      }),
    ).toMatchObject({
      isQuery: false,
      isMutation: true,
      effectiveUseSuspenseQuery: false,
      effectiveUseInfinite: false,
      effectiveUseSuspenseInfiniteQuery: false,
    });
  });

  it('never demotes a GET when the predicate returns false', () => {
    expect(resolve(Verbs.GET, { isQuery: () => false })).toMatchObject({
      isQuery: true,
      isMutation: false,
    });
  });

  it('accepts the predicate from a per-operation override', () => {
    expect(
      resolveQueryHookKinds({
        verb: Verbs.POST,
        operation,
        response,
        query: {},
        operationQueryOptions: { isQuery: () => true },
        queryParams: undefined,
        body,
        props: [],
        context: createTestContextSpec(),
      }),
    ).toMatchObject({ isQuery: true, isMutation: false });
  });

  it('lets an explicit per-operation useQuery: false win over the predicate', () => {
    expect(
      resolveQueryHookKinds({
        verb: Verbs.POST,
        operation,
        response,
        query: { isQuery: () => true },
        operationQueryOptions: { useQuery: false },
        queryParams: undefined,
        body,
        props: [],
        context: createTestContextSpec(),
      }),
    ).toMatchObject({ isQuery: false, isMutation: false });
  });

  it('lets an explicit useMutation win over the predicate', () => {
    expect(
      resolveQueryHookKinds({
        verb: Verbs.POST,
        operation,
        response,
        query: { isQuery: () => true },
        operationQueryOptions: { useMutation: true },
        queryParams: undefined,
        body,
        props: [],
        context: createTestContextSpec(),
      }),
    ).toMatchObject({ isQuery: false, isMutation: true });
  });

  it('keeps the non-GET query tie-break when both hook kinds are explicit', () => {
    expect(
      resolveQueryHookKinds({
        verb: Verbs.POST,
        operation,
        response,
        query: { isQuery: () => true },
        operationQueryOptions: { useQuery: true, useMutation: true },
        queryParams: undefined,
        body,
        props: [],
        context: createTestContextSpec(),
      }),
    ).toMatchObject({ isQuery: true, isMutation: false });
  });
});

describe('hasQueryParam', () => {
  it('returns true when the configured infinite query param is present', () => {
    expect(
      hasQueryParam(
        {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          paramNames: ['cursor', 'limit'],
        },
        'cursor',
      ),
    ).toBe(true);
  });

  it('returns false when the configured infinite query param is missing', () => {
    expect(
      hasQueryParam(
        {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          paramNames: ['limit'],
        },
        'cursor',
      ),
    ).toBe(false);
  });

  it('preserves older transformed query params that do not expose names', () => {
    expect(
      hasQueryParam(
        {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
        },
        'cursor',
      ),
    ).toBe(true);
  });
});

describe('resolveInfiniteQueryParam', () => {
  const paramsWith = (...paramNames: string[]) => ({
    schema: { name: 'ListPetsParams', model: '', imports: [] },
    deps: [],
    isOptional: true,
    paramNames,
  });

  it('allows infinite hooks without a page param when the option is unset', () => {
    expect(
      resolveInfiniteQueryParam(paramsWith('page'), undefined),
    ).toStrictEqual({
      queryParam: undefined,
      infiniteHookAllowed: true,
    });
  });

  it('treats an empty array as no configuration', () => {
    expect(resolveInfiniteQueryParam(paramsWith('page'), [])).toStrictEqual({
      queryParam: undefined,
      infiniteHookAllowed: true,
    });
  });

  it('resolves a single configured name that the operation declares', () => {
    expect(
      resolveInfiniteQueryParam(paramsWith('page', 'limit'), 'page'),
    ).toStrictEqual({ queryParam: 'page', infiniteHookAllowed: true });
  });

  it('suppresses the infinite hook when the single configured name is absent', () => {
    expect(
      resolveInfiniteQueryParam(paramsWith('limit'), 'page'),
    ).toStrictEqual({ queryParam: undefined, infiniteHookAllowed: false });
  });

  it('picks the first candidate the operation declares', () => {
    expect(
      resolveInfiniteQueryParam(paramsWith('limit', 'cursor.marker'), [
        'page',
        'cursor.marker',
      ]),
    ).toStrictEqual({ queryParam: 'cursor.marker', infiniteHookAllowed: true });
  });

  it('prefers the earlier candidate when the operation declares several', () => {
    expect(
      resolveInfiniteQueryParam(paramsWith('cursor.marker', 'page'), [
        'page',
        'cursor.marker',
      ]),
    ).toStrictEqual({ queryParam: 'page', infiniteHookAllowed: true });
  });

  it('suppresses the infinite hook when the operation declares no candidate', () => {
    expect(
      resolveInfiniteQueryParam(paramsWith('limit'), ['page', 'cursor.marker']),
    ).toStrictEqual({ queryParam: undefined, infiniteHookAllowed: false });
  });

  it('ignores blank candidates', () => {
    expect(
      resolveInfiniteQueryParam(paramsWith('page'), ['', 'page']),
    ).toStrictEqual({ queryParam: 'page', infiniteHookAllowed: true });
  });

  it('resolves the first candidate for transformed params that do not expose names', () => {
    expect(
      resolveInfiniteQueryParam(
        {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
        },
        ['page', 'cursor.marker'],
      ),
    ).toStrictEqual({ queryParam: 'page', infiniteHookAllowed: true });
  });

  it('suppresses the infinite hook when the operation has no query params', () => {
    expect(
      resolveInfiniteQueryParam(undefined, ['page', 'cursor.marker']),
    ).toStrictEqual({ queryParam: undefined, infiniteHookAllowed: false });
  });
});

describe('getSuppressedInfiniteQueryWarning', () => {
  const paramsWith = (...paramNames: string[]) => ({
    schema: { name: 'ElementFilterParams', model: '', imports: [] },
    deps: [],
    isOptional: true,
    paramNames,
  });

  const base = {
    operationName: 'searchPageableElementsByFilter',
    infiniteHookAllowed: false,
    configuredInfiniteQueryParam: 'offset',
    queryParams: undefined,
  };

  it('returns undefined when the infinite hook was not suppressed', () => {
    expect(
      getSuppressedInfiniteQueryWarning({
        ...base,
        infiniteHookAllowed: true,
        operationUseInfinite: true,
      }),
    ).toBeUndefined();
  });

  it('returns undefined when the operation did not opt in explicitly', () => {
    expect(getSuppressedInfiniteQueryWarning(base)).toBeUndefined();
  });

  it('returns undefined when the operation opted out explicitly', () => {
    expect(
      getSuppressedInfiniteQueryWarning({
        ...base,
        operationUseInfinite: false,
        operationUseSuspenseInfiniteQuery: false,
      }),
    ).toBeUndefined();
  });

  it('warns when an explicit useInfinite opt-in was suppressed', () => {
    const warning = getSuppressedInfiniteQueryWarning({
      ...base,
      operationUseInfinite: true,
    });

    expect(warning).toContain("'searchPageableElementsByFilter'");
    expect(warning).toContain("'offset'");
    expect(warning).toContain('declares no query parameters');
  });

  it('warns for an explicit useSuspenseInfiniteQuery opt-in too', () => {
    expect(
      getSuppressedInfiniteQueryWarning({
        ...base,
        operationUseSuspenseInfiniteQuery: true,
      }),
    ).toContain("'searchPageableElementsByFilter'");
  });

  it('lists the query parameters the operation does declare', () => {
    const warning = getSuppressedInfiniteQueryWarning({
      ...base,
      operationUseInfinite: true,
      queryParams: paramsWith('limit', 'sort'),
    });

    expect(warning).toContain("'limit', 'sort'");
    expect(warning).not.toContain('declares no query parameters');
  });

  it('lists every configured candidate', () => {
    const warning = getSuppressedInfiniteQueryWarning({
      ...base,
      operationUseInfinite: true,
      configuredInfiniteQueryParam: ['offset', 'cursor'],
    });

    expect(warning).toContain("'offset', 'cursor'");
  });
});

describe('wrapPropsBodyWithMutatorBodyType', () => {
  const mutatorWithBodyType = {
    name: 'customMutator',
    path: './mutator.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: false,
    hasThirdArg: false,
    isHook: false,
    bodyTypeName: 'BodyType',
  } satisfies GeneratorMutator;
  const mutatorWithoutBodyType = {
    name: 'customMutator',
    path: './mutator.ts',
    default: false,
    hasErrorType: false,
    errorTypeName: '',
    hasSecondArg: false,
    hasThirdArg: false,
    isHook: false,
  } satisfies GeneratorMutator;
  const bodyOf = (definition: string): GetterBody =>
    ({
      definition,
      originalSchema: { content: {} },
      imports: [],
      implementation: '',
      schemas: [],
      contentType: '',
      isOptional: true,
      isBlob: false,
    }) satisfies GetterBody;

  // Solid hook parameters are `MaybeAccessor<…>` (#3195).
  it('wraps a body inside a solid MaybeAccessor', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'createPetsBody: MaybeAccessor<CreatePetsBody>',
        body: bodyOf('CreatePetsBody'),
        mutator: mutatorWithBodyType,
      }),
    ).toBe('createPetsBody: MaybeAccessor<BodyType<CreatePetsBody>>');
  });

  it('returns propsString unchanged when mutator is undefined', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'createPetsBody: CreatePetsBody',
        body: bodyOf('CreatePetsBody'),
        mutator: undefined,
      }),
    ).toBe('createPetsBody: CreatePetsBody');
  });

  it('returns propsString unchanged when mutator has no bodyTypeName', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'createPetsBody: CreatePetsBody',
        body: bodyOf('CreatePetsBody'),
        mutator: mutatorWithoutBodyType,
      }),
    ).toBe('createPetsBody: CreatePetsBody');
  });

  it('returns propsString unchanged when body has no definition', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'foo: number',
        body: bodyOf(''),
        mutator: mutatorWithBodyType,
      }),
    ).toBe('foo: number');
  });

  it('wraps a required body parameter', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'createPetsBody: CreatePetsBody, params: P',
        body: bodyOf('CreatePetsBody'),
        mutator: mutatorWithBodyType,
      }),
    ).toBe('createPetsBody: BodyType<CreatePetsBody>, params: P');
  });

  it('wraps an optional body parameter while preserving the `?`', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'createPetsBody?: CreatePetsBody, params?: P',
        body: bodyOf('CreatePetsBody'),
        mutator: mutatorWithBodyType,
      }),
    ).toBe('createPetsBody?: BodyType<CreatePetsBody>, params?: P');
  });

  it('wraps a `undefined | T` body parameter (the definedInitialData transform)', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString:
          'createPetsBody: undefined | CreatePetsBody, params: undefined | P',
        body: bodyOf('CreatePetsBody'),
        mutator: mutatorWithBodyType,
      }),
    ).toBe(
      'createPetsBody: undefined | BodyType<CreatePetsBody>, params: undefined | P',
    );
  });

  it('escapes regex metacharacters in body.definition (e.g. arrays, unions)', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'pets: Pet[]',
        body: bodyOf('Pet[]'),
        mutator: mutatorWithBodyType,
      }),
    ).toBe('pets: BodyType<Pet[]>');

    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'animal: Pet | Cat',
        body: bodyOf('Pet | Cat'),
        mutator: mutatorWithBodyType,
      }),
    ).toBe('animal: BodyType<Pet | Cat>');
  });

  it('only wraps the body prop, not other props with similar shapes', () => {
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: 'params: SomethingElse, createPetsBody: CreatePetsBody',
        body: bodyOf('CreatePetsBody'),
        mutator: mutatorWithBodyType,
      }),
    ).toBe('params: SomethingElse, createPetsBody: BodyType<CreatePetsBody>');
  });
});

describe('makeOptionalParam', () => {
  it('rewrites a required name to optional', () => {
    expect(makeOptionalParam('params: ListPetsParams')).toBe(
      'params?: ListPetsParams',
    );
  });

  it('leaves params with a default value untouched', () => {
    expect(makeOptionalParam('params: ListPetsParams = {}')).toBe(
      'params: ListPetsParams = {}',
    );
  });

  it.each([
    ["aB: 'a=b'[]", "aB?: 'a=b'[]"],
    ["aB: \"it's=\" | 'x\\'='", "aB?: \"it's=\" | 'x\\'='"],
  ])('widens %s, whose literal type contains `=` (#4973)', (impl, widened) => {
    expect(makeOptionalParam(impl)).toBe(widened);
  });

  it('widens a template literal type that contains `=`', () => {
    expect(makeOptionalParam('aB: `a=b`')).toBe('aB?: `a=b`');
  });

  it('leaves a function type with template literals unchanged', () => {
    expect(makeOptionalParam("cb: (value: `a'b`) => `c'd`")).toBe(
      "cb: (value: `a'b`) => `c'd`",
    );
  });

  it('leaves a function type unchanged', () => {
    expect(makeOptionalParam('string: () => string')).toBe(
      'string: () => string',
    );
  });

  it('widens a literal type that contains `=>`', () => {
    expect(makeOptionalParam("aB: 'a=>b'")).toBe("aB?: 'a=>b'");
  });

  it('leaves a function type with a double-quoted apostrophe unchanged', () => {
    expect(makeOptionalParam(`cb: (value: "a'b") => 'c'`)).toBe(
      `cb: (value: "a'b") => 'c'`,
    );
  });

  it('passes through generics with `<...>` payload', () => {
    expect(makeOptionalParam('params: MaybeRef<ListPetsParams>')).toBe(
      'params?: MaybeRef<ListPetsParams>',
    );
  });

  // Pin: destructured params without a default fall through unchanged (the
  // leading `\w+` anchor fails to match). Toolchain only emits destructured
  // params *with* defaults today, but pin the behaviour so a future regex
  // tweak cannot silently change it.
  it('leaves destructured params without a default unchanged', () => {
    expect(makeOptionalParam('{ a }: T')).toBe('{ a }: T');
  });

  it('returns empty input unchanged', () => {
    expect(makeOptionalParam('')).toBe('');
  });
});

describe('allowUndefinedParam', () => {
  it('widens required `name: T` to `name: T | undefined`', () => {
    expect(allowUndefinedParam('params: ListPetsParams')).toBe(
      'params: ListPetsParams | undefined',
    );
  });

  it('normalises optional `name?: T` to required `name: T | undefined`', () => {
    expect(allowUndefinedParam('params?: ListPetsParams')).toBe(
      'params: ListPetsParams | undefined',
    );
  });

  it('leaves params with a default value untouched', () => {
    expect(
      allowUndefinedParam('{ version = 1 }: ListPetsPathParameters = {}'),
    ).toBe('{ version = 1 }: ListPetsPathParameters = {}');
  });

  it.each([
    ["aB: 'a=b'[]", "aB: 'a=b'[] | undefined"],
    ["aB?: 'a=b'[]", "aB: 'a=b'[] | undefined"],
  ])('widens %s, whose type contains `=` (#4973)', (impl, widened) => {
    expect(allowUndefinedParam(impl)).toBe(widened);
  });

  it('widens a template literal type that contains `=`', () => {
    expect(allowUndefinedParam('aB?: `a=b`')).toBe('aB: `a=b` | undefined');
  });

  it('leaves a function type with template literals unchanged', () => {
    expect(allowUndefinedParam("cb: (value: `a'b`) => `c'd`")).toBe(
      "cb: (value: `a'b`) => `c'd`",
    );
  });

  it('leaves a function type unchanged, keeping its return type', () => {
    expect(allowUndefinedParam('string: () => string')).toBe(
      'string: () => string',
    );
  });

  it('widens a literal type that contains `=>`', () => {
    expect(allowUndefinedParam("aB?: 'a=>b'")).toBe("aB: 'a=>b' | undefined");
  });

  it('leaves a function type with a double-quoted apostrophe unchanged', () => {
    expect(allowUndefinedParam(`cb: (value: "a'b") => 'c'`)).toBe(
      `cb: (value: "a'b") => 'c'`,
    );
  });

  it('preserves generic payload', () => {
    expect(allowUndefinedParam('params: MaybeRef<ListPetsParams>')).toBe(
      'params: MaybeRef<ListPetsParams> | undefined',
    );
  });

  it('widens required and optional non-ASCII identifiers', () => {
    expect(allowUndefinedParam('编号: string')).toBe(
      '编号: string | undefined',
    );
    expect(allowUndefinedParam('编号?: string')).toBe(
      '编号: string | undefined',
    );
  });

  it('leaves destructured params without a default unchanged', () => {
    expect(allowUndefinedParam('{ a }: T')).toBe('{ a }: T');
  });

  it('returns empty input unchanged', () => {
    expect(allowUndefinedParam('')).toBe('');
  });

  // Regression for the pipeline that drives `set*QueryData` props: an
  // optional body prop is widened to `body: T | undefined`, then
  // `wrapPropsBodyWithMutatorBodyType` must still wrap the body type as
  // `BodyType<T>`. If the union order ever swaps to `undefined | T`, the
  // wrap regex would still match — but verify the happy path explicitly so
  // future regex tweaks cannot break body wrapping silently.
  it('composes with wrapPropsBodyWithMutatorBodyType for optional body params', () => {
    const widened = allowUndefinedParam('createPetsBody?: CreatePetsBody');
    expect(widened).toBe('createPetsBody: CreatePetsBody | undefined');
    expect(
      wrapPropsBodyWithMutatorBodyType({
        propsString: widened,
        body: {
          definition: 'CreatePetsBody',
          originalSchema: { content: {} },
          imports: [],
          implementation: '',
          schemas: [],
          contentType: '',
          isOptional: true,
          isBlob: false,
        } satisfies GetterBody,
        mutator: {
          name: 'customMutator',
          path: './mutator.ts',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
          bodyTypeName: 'BodyType',
        } satisfies GeneratorMutator,
      }),
    ).toBe('createPetsBody: BodyType<CreatePetsBody> | undefined');
  });
});

describe('widenOptionalPropsToUndefined', () => {
  const prop = (name: string, definition: string, implementation: string) =>
    ({
      name,
      definition,
      implementation,
      default: false,
      required: false,
      type: GetterPropType.PARAM,
    }) satisfies GetterProps[number];

  it('widens an optional prop on the requested field only', () => {
    const [widened] = widenOptionalPropsToUndefined(
      [prop('params', 'params?: ListPetsParams', 'params?: ListPetsParams')],
      'implementation',
    );

    // The space after `?:` survives the replacement; prettier normalises the
    // generated output, so the raw form carries a double space.
    expect(widened.implementation).toBe('params: undefined |  ListPetsParams');
    expect(widened.definition).toBe('params?: ListPetsParams');
  });

  it('emits the `undefined |` prefix form that the mutator body swap matches', () => {
    const [widened] = widenOptionalPropsToUndefined(
      [prop('params', 'params?: ListPetsParams', 'params?: ListPetsParams')],
      'definition',
    );

    expect(widened.definition).toMatch(
      /^params: undefined \|\s+ListPetsParams$/,
    );
    expect(widened.definition).not.toContain('ListPetsParams | undefined');
  });

  it('leaves an already-required prop untouched', () => {
    const input = [
      prop('params', 'params: ListPetsParams', 'params: ListPetsParams'),
    ];

    expect(widenOptionalPropsToUndefined(input, 'implementation')[0]).toBe(
      input[0],
    );
  });

  it('leaves a prop carrying a default untouched, since TS1016 does not apply to it', () => {
    const input = [
      prop(
        'pathParams',
        '{ version = 1 }: ListPetsPathParameters = {}',
        '{ version = 1 }: ListPetsPathParameters = {}',
      ),
    ];

    expect(widenOptionalPropsToUndefined(input, 'implementation')[0]).toBe(
      input[0],
    );
  });

  it('treats a regex metacharacter in the prop name literally', () => {
    const [widened] = widenOptionalPropsToUndefined(
      [prop('a.b', 'a.b?: string', 'a.b?: string')],
      'implementation',
    );

    expect(widened.implementation).toMatch(/^a\.b: undefined \|\s+string$/);
  });
});

const skipParam = (name: string): GetterParams[number] => ({
  name,
  definition: `${name}: string`,
  implementation: `${name}: string`,
  default: undefined,
  required: true,
  imports: [],
});

describe('getQueryFnProperty', () => {
  it('returns a plain queryFn when useSkipToken is off', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: false,
        params: [skipParam('petId')],
        type: QueryType.QUERY,
      }),
    ).toBe('queryFn');
  });

  it('returns a plain queryFn when the operation has no params to hold on', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: true,
        params: [],
        type: QueryType.QUERY,
      }),
    ).toBe('queryFn');
  });

  it('holds the query with skipToken until the param is resolved', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: true,
        params: [skipParam('petId')],
        type: QueryType.QUERY,
      }),
    ).toBe(
      'queryFn: petId === null || petId === undefined ? skipToken : queryFn',
    );
  });

  it('holds the query when any one of several params is unresolved', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: true,
        params: [skipParam('version'), skipParam('petId')],
        type: QueryType.QUERY,
      }),
    ).toBe(
      'queryFn: version === null || version === undefined || petId === null || petId === undefined ? skipToken : queryFn',
    );
  });

  it('holds an infinite query, which accepts skipToken', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: true,
        params: [skipParam('petId')],
        type: QueryType.INFINITE,
      }),
    ).toContain('skipToken');
  });

  it('never holds a suspense query, whose queryFn excludes SkipToken', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: true,
        params: [skipParam('petId')],
        type: QueryType.SUSPENSE_QUERY,
      }),
    ).toBe('queryFn');
  });

  it('never holds a suspense infinite query, for the same reason', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: true,
        params: [skipParam('petId')],
        type: QueryType.SUSPENSE_INFINITE,
      }),
    ).toBe('queryFn');
  });

  it('inlines a custom queryFnExpression so TypeScript narrows path params', () => {
    expect(
      getQueryFnProperty({
        useSkipToken: true,
        params: [skipParam('petId')],
        type: QueryType.QUERY,
        queryFnExpression: '({ signal }) => showPetById(http, petId, signal)',
      }),
    ).toBe(
      'queryFn: petId === null || petId === undefined ? skipToken : ({ signal }) => showPetById(http, petId, signal)',
    );
  });
});

describe('getBuilderQueryFnProperty', () => {
  it('falls back to the generated queryFn after the caller spread', () => {
    expect(getBuilderQueryFnProperty('queryFn')).toBe(
      'queryFn: queryOptions?.queryFn ?? queryFn',
    );
  });

  it('parenthesises a skipToken conditional, which ?? cannot take bare', () => {
    expect(
      getBuilderQueryFnProperty(
        'queryFn: petId === null || petId === undefined ? skipToken : queryFn',
      ),
    ).toBe(
      'queryFn: queryOptions?.queryFn ?? (petId === null || petId === undefined ? skipToken : queryFn)',
    );
  });
});

describe('resolveUseSkipToken', () => {
  const adapterFor = (outputClient: OutputClient) =>
    createFrameworkAdapter({ outputClient, queryVersion: 5 });

  it('applies to react-query v5', () => {
    expect(resolveUseSkipToken(true, adapterFor('react-query'))).toBe(true);
  });

  it('does not apply to react-query v4, which has no skipToken', () => {
    const adapter = createFrameworkAdapter({
      outputClient: 'react-query',
      queryVersion: 4,
    });
    expect(resolveUseSkipToken(true, adapter)).toBe(false);
  });

  it('applies to angular-query when the package supports skipToken', () => {
    const experimental = createFrameworkAdapter({
      outputClient: 'angular-query',
      packageJson: {
        dependencies: { '@tanstack/angular-query-experimental': '5.28.0' },
      },
    });
    const stable = createFrameworkAdapter({
      outputClient: 'angular-query',
      packageJson: {
        dependencies: { '@tanstack/angular-query': '5.108.0' },
      },
    });
    const oldExperimental = createFrameworkAdapter({
      outputClient: 'angular-query',
      packageJson: {
        dependencies: { '@tanstack/angular-query-experimental': '5.27.0' },
      },
    });

    expect(resolveUseSkipToken(true, experimental)).toBe(true);
    expect(resolveUseSkipToken(true, stable)).toBe(true);
    expect(resolveUseSkipToken(true, oldExperimental)).toBe(false);
    expect(resolveUseSkipToken(true, adapterFor('angular-query'))).toBe(false);
  });

  // The other v5 adapters set `hasQueryV5` too, but `skipToken` is not wired
  // up for them and their `enabled` guards differ (vue unwraps refs).
  it.each<OutputClient>(['vue-query', 'svelte-query', 'solid-query'])(
    'does not apply to %s v5',
    (outputClient) => {
      expect(resolveUseSkipToken(true, adapterFor(outputClient))).toBe(false);
    },
  );

  it('is off when the option is unset', () => {
    expect(resolveUseSkipToken(undefined, adapterFor('react-query'))).toBe(
      false,
    );
  });
});

// #4025: a page param that lives in the JSON request body of a `POST`.
describe('infinite query page param in the request body', () => {
  const filterBody = (overrides: Partial<GetterBody> = {}): GetterBody => ({
    definition: 'ElementFilter',
    originalSchema: {
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ElementFilter' },
        },
      },
    },
    imports: [],
    implementation: 'elementFilter',
    schemas: [],
    contentType: 'application/json',
    isOptional: false,
    isBlob: false,
    ...overrides,
  });

  const bodyProps = [
    {
      name: 'elementFilter',
      definition: 'elementFilter: ElementFilter',
      implementation: 'elementFilter: ElementFilter',
      default: false,
      required: true,
      type: GetterPropType.BODY,
    },
  ] satisfies GetterProps;

  const context = createTestContextSpec({
    spec: {
      components: {
        schemas: {
          ElementFilter: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              offset: { type: 'integer' },
            },
          },
        },
      },
    },
  });

  describe('getInfiniteQueryBody', () => {
    it('reads the property names of a referenced JSON body schema', () => {
      expect(
        getInfiniteQueryBody(filterBody(), bodyProps, context),
      ).toStrictEqual({ propertyNames: ['name', 'offset'] });
    });

    it('reads the property names of an inline JSON body schema', () => {
      expect(
        getInfiniteQueryBody(
          filterBody({
            originalSchema: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { cursor: { type: 'string' } },
                  },
                },
              },
            },
          }),
          bodyProps,
          context,
        ),
      ).toStrictEqual({ propertyNames: ['cursor'] });
    });

    it('leaves the property names unknown for a composed body schema', () => {
      expect(
        getInfiniteQueryBody(
          filterBody({
            originalSchema: {
              content: {
                'application/json': {
                  schema: {
                    allOf: [{ $ref: '#/components/schemas/ElementFilter' }],
                  },
                },
              },
            },
          }),
          bodyProps,
          context,
        ),
      ).toStrictEqual({});
    });

    it('rejects a body that is not JSON', () => {
      expect(
        getInfiniteQueryBody(
          filterBody({ contentType: 'multipart/form-data', formData: 'x' }),
          bodyProps,
          context,
        ),
      ).toBeUndefined();
    });

    it('rejects an operation without a body prop', () => {
      expect(getInfiniteQueryBody(filterBody(), [], context)).toBeUndefined();
    });
  });

  describe('resolveInfiniteQueryParam with location body', () => {
    it('resolves a candidate the body declares', () => {
      expect(
        resolveInfiniteQueryParam(undefined, ['cursor', 'offset'], {
          location: 'body',
          body: { propertyNames: ['name', 'offset'] },
        }),
      ).toStrictEqual({ queryParam: 'offset', infiniteHookAllowed: true });
    });

    it('suppresses the infinite hook when the body declares no candidate', () => {
      expect(
        resolveInfiniteQueryParam(undefined, 'offset', {
          location: 'body',
          body: { propertyNames: ['format'] },
        }),
      ).toStrictEqual({ queryParam: undefined, infiniteHookAllowed: false });
    });

    it('trusts the first candidate when the body properties are unknown', () => {
      expect(
        resolveInfiniteQueryParam(undefined, ['offset', 'cursor'], {
          location: 'body',
          body: {},
        }),
      ).toStrictEqual({ queryParam: 'offset', infiniteHookAllowed: true });
    });

    it('suppresses the infinite hook when there is no JSON body', () => {
      expect(
        resolveInfiniteQueryParam(undefined, 'offset', { location: 'body' }),
      ).toStrictEqual({ queryParam: undefined, infiniteHookAllowed: false });
    });

    it('ignores query params of the same name', () => {
      expect(
        resolveInfiniteQueryParam(
          {
            schema: { name: 'ListParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            paramNames: ['offset'],
          },
          'offset',
          { location: 'body', body: { propertyNames: ['name'] } },
        ),
      ).toStrictEqual({ queryParam: undefined, infiniteHookAllowed: false });
    });
  });

  describe('getInfinitePageParamType', () => {
    it('indexes a named body type', () => {
      expect(
        getInfinitePageParamType({
          queryParam: 'offset',
          location: 'body',
          queryParams: undefined,
          body: filterBody(),
        }),
      ).toBe("ElementFilter['offset']");
    });

    it('wraps a body type that is not a plain name', () => {
      expect(
        getInfinitePageParamType({
          queryParam: 'offset',
          location: 'body',
          queryParams: undefined,
          body: filterBody({ definition: 'ElementFilter | null' }),
        }),
      ).toBe("NonNullable<ElementFilter | null>['offset']");
    });

    it('indexes the query params type for a query location', () => {
      expect(
        getInfinitePageParamType({
          queryParam: 'page',
          location: 'query',
          queryParams: {
            schema: { name: 'ListPetsParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            paramNames: ['page'],
          },
          body: filterBody(),
        }),
      ).toBe("ListPetsParams['page']");
    });

    it('returns undefined without a page param', () => {
      expect(
        getInfinitePageParamType({
          queryParam: undefined,
          location: 'body',
          queryParams: undefined,
          body: filterBody(),
        }),
      ).toBeUndefined();
    });
  });

  describe('getSuppressedInfiniteQueryWarning with location body', () => {
    const base = {
      operationName: 'exportElements',
      infiniteHookAllowed: false,
      operationUseInfinite: true,
      configuredInfiniteQueryParam: 'offset',
      queryParams: undefined,
      location: 'body' as const,
    };

    it('lists the properties the body does declare', () => {
      const warning = getSuppressedInfiniteQueryWarning({
        ...base,
        body: { propertyNames: ['format'] },
      });

      expect(warning).toContain('not a property of its request body');
      expect(warning).toContain("only declares 'format'");
    });

    it('says when the operation has no JSON body', () => {
      expect(getSuppressedInfiniteQueryWarning(base)).toContain(
        'has no JSON request body',
      );
    });
  });

  it('points a query-located miss at the body location option', () => {
    expect(
      getSuppressedInfiniteQueryWarning({
        operationName: 'searchElements',
        infiniteHookAllowed: false,
        operationUseInfinite: true,
        configuredInfiniteQueryParam: 'offset',
        queryParams: undefined,
      }),
    ).toContain("useInfiniteQueryParamLocation: 'body'");
  });

  it('injects pageParam into the body prop', () => {
    const adapter = createFrameworkAdapter({
      outputClient: 'react-query',
      queryVersion: 5,
    });

    expect(
      adapter.getInfiniteQueryHttpProps(
        bodyProps,
        'offset',
        OutputHttpClient.FETCH,
        false,
        'body',
      ),
    ).toBe(
      "{...elementFilter, 'offset': pageParam ?? elementFilter?.['offset']}",
    );
  });

  describe('under exactOptionalPropertyTypes (#4223)', () => {
    const queryProps = [
      {
        name: 'params',
        definition: 'params?: ListChatsParams',
        implementation: 'params?: ListChatsParams',
        default: false,
        required: false,
        type: GetterPropType.QUERY_PARAM,
      },
    ] satisfies GetterProps;

    it('only sets the page param when pageParam is non-nullish', () => {
      const adapter = createFrameworkAdapter({
        outputClient: 'react-query',
        queryVersion: 5,
      });

      expect(
        adapter.getInfiniteQueryHttpProps(
          queryProps,
          'before',
          OutputHttpClient.FETCH,
          false,
          'query',
          true,
        ),
      ).toBe(
        "{...params, ...(pageParam != null ? { 'before': pageParam } : {})}",
      );
    });

    it('guards the body-located page param too', () => {
      const adapter = createFrameworkAdapter({
        outputClient: 'react-query',
        queryVersion: 5,
      });

      expect(
        adapter.getInfiniteQueryHttpProps(
          bodyProps,
          'offset',
          OutputHttpClient.FETCH,
          false,
          'body',
          true,
        ),
      ).toBe(
        "{...elementFilter, ...(pageParam != null ? { 'offset': pageParam } : {})}",
      );
    });

    it('guards the vue merge around the resolved params', () => {
      const adapter = createFrameworkAdapter({
        outputClient: 'vue-query',
        queryVersion: 5,
      });

      expect(
        adapter.getInfiniteQueryHttpProps(
          queryProps,
          'before',
          OutputHttpClient.AXIOS,
          false,
          'query',
          true,
        ),
      ).toBe(
        "{...toValue(params), ...(pageParam != null ? { 'before': pageParam } : {})}",
      );
    });

    it('guards the angular merge', () => {
      const adapter = createFrameworkAdapter({
        outputClient: 'angular-query',
        queryVersion: 5,
      });

      expect(
        adapter.getInfiniteQueryHttpProps(
          queryProps,
          'before',
          OutputHttpClient.ANGULAR,
          false,
          'query',
          true,
        ),
      ).toBe(
        "http, {...params, ...(pageParam != null ? { 'before': pageParam } : {})}",
      );
    });
  });
});

describe('getHookDoc', () => {
  it('returns an empty string when the operation has no docs', () => {
    expect(getHookDoc({})).toBe('');
  });

  it('renders a single-line comment when there is only the route', () => {
    expect(getHookDoc({ route: 'GET /pets' })).toBe(
      '/** @route GET /pets */\n',
    );
  });

  it('renders a single-line comment when there is only a summary', () => {
    expect(getHookDoc({ summary: 'List pets' })).toBe(
      '/** @summary List pets */\n',
    );
  });

  it('keeps a multi-line description in a block comment', () => {
    expect(getHookDoc({ description: 'Line one.\nLine two.' })).toBe(
      '/**\n * Line one.\n * Line two.\n */\n',
    );
  });

  it('appends the route after description, deprecated and summary', () => {
    expect(
      getHookDoc({
        description: 'Lists pets.',
        summary: 'List pets',
        deprecated: true,
        route: 'GET /pets/{petId}',
      }),
    ).toBe(
      '/**\n * Lists pets.\n * @deprecated\n * @summary List pets\n * @route GET /pets/{petId}\n */\n',
    );
  });

  it('inserts the route literally, without replacement patterns', () => {
    expect(getHookDoc({ summary: 'Odd', route: 'GET /foo/$&' })).toBe(
      '/**\n * @summary Odd\n * @route GET /foo/$&\n */\n',
    );
  });

  it('escapes a comment terminator in the route', () => {
    expect(getHookDoc({ route: 'GET /a*/b' })).toContain(
      String.raw`@route GET /a*\/b`,
    );
  });
});
