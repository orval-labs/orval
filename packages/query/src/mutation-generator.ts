import {
  camel,
  escapeRouteForSingleQuotes,
  generateMutator,
  type GeneratorImport,
  type GeneratorMutator,
  type GeneratorOptions,
  type GeneratorVerbOptions,
  getGlobalTypeNames,
  GetterPropType,
  getFullRoute,
  getRoute,
  getRouteAsArray,
  type InvalidateTarget,
  type InvalidateTargetParam,
  isString,
  jsDoc,
  type NormalizedOutputOptions,
  type OpenApiServerObject,
  OPERATION_METHODS,
  type OutputHttpClient,
  pascal,
  type Verbs,
  getMutationInvalidatesRules,
} from '@orval/core';
import { isSharedRuntimeStyle } from '@orval/fetch';

import {
  getHooksOptionImplementation,
  getMutationRequestArgs,
  getQueryErrorType,
} from './client';
import type { FrameworkAdapter } from './framework-adapter';
import { getQueryKeyVerbPrefix } from './query-generator';
import { getQueryOptionsDefinition } from './query-options';
import { getMembers } from './single-argument';
import { getOperationMetaLiteral, shouldUseOptionsHook } from './utils';

interface NormalizedTarget {
  query: string;
  params?: InvalidateTargetParam[] | Record<string, InvalidateTargetParam>;
  invalidateMode: 'invalidate' | 'reset';
  file?: string;
  argumentKeys?: string[];
}

const normalizeInvalidateMode = (
  invalidateMode: string | undefined,
): NormalizedTarget['invalidateMode'] =>
  invalidateMode === 'reset' ? 'reset' : 'invalidate';

const normalizeTarget = (target: InvalidateTarget): NormalizedTarget =>
  isString(target)
    ? { query: target, invalidateMode: 'invalidate' }
    : {
        ...target,
        invalidateMode: normalizeInvalidateMode(target.invalidateMode),
      };

const serializeTarget = (target: NormalizedTarget): string =>
  JSON.stringify({
    query: target.query,
    params: target.params ?? [],
    invalidateMode: target.invalidateMode,
    file: target.file ?? '',
  });

const MUTATION_OPERATION_LOCAL_NAMES = new Set([
  'backupQueryClient',
  'context',
  'customOptions',
  'data',
  'fetchOptions',
  'http',
  'mutationFn',
  'mutationKey',
  'mutationOptions',
  'onMutateResult',
  'onSuccess',
  'options',
  'props',
  'queryClient',
  'variables',
]);

const getMutationOperationReferenceName = (
  operationName: string,
  localNames: ReadonlySet<string>,
): string => {
  if (!localNames.has(operationName)) {
    return operationName;
  }

  let candidate = camel(`${operationName}-request-fn`);
  let index = 2;
  while (localNames.has(candidate)) {
    candidate = camel(`${operationName}-request-fn-${index}`);
    index += 1;
  }

  return candidate;
};

interface OperationRouteInfo {
  route: string;
  /** HTTP method (lowercase) — needed to mirror the verb prefix that
   * `getQueryKeyVerbPrefix` adds to non-GET cache keys. */
  method: string;
  /** true when the route has path params that lack a default value */
  hasRequiredPathParams: boolean;
  /** Operation or path item `servers`, which override the root ones. */
  servers?: OpenApiServerObject[];
}

interface SpecPathItem {
  $ref?: string;
  parameters?: SpecParameter[];
  servers?: OpenApiServerObject[];
  [method: string]: unknown;
}

interface SpecOperation {
  operationId?: string;
  parameters?: SpecParameter[];
  servers?: OpenApiServerObject[];
}

interface SpecParameter {
  $ref?: string;
  name?: string;
  in?: string;
  default?: unknown;
  schema?: { default?: unknown };
}

const decodePointerSegment = (segment: string): string => {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  return decoded.replaceAll('~1', '/').replaceAll('~0', '~');
};

const resolveLocalRef = <T extends object>(
  spec: Record<string, unknown> | undefined,
  value: T | undefined,
): T | undefined => {
  let current: unknown = value;
  const seen = new Set<string>();

  while (
    current &&
    typeof current === 'object' &&
    !Array.isArray(current) &&
    '$ref' in current &&
    typeof current.$ref === 'string' &&
    current.$ref.startsWith('#/')
  ) {
    if (!spec || seen.has(current.$ref)) return undefined;
    seen.add(current.$ref);
    const segments = current.$ref.slice(2).split('/').map(decodePointerSegment);
    let target: unknown = spec;
    for (const segment of segments) {
      if (
        !target ||
        typeof target !== 'object' ||
        !Object.hasOwn(target, segment)
      ) {
        target = undefined;
        break;
      }
      target = (target as Record<string, unknown>)[segment];
    }
    current = target;
  }

  return current && typeof current === 'object' && !Array.isArray(current)
    ? (current as T)
    : undefined;
};

/**
 * Look up an operation's route and path-parameter metadata from the OpenAPI
 * spec. Matches against both the raw `operationId` and its camelCase form
 * so that renamed/overridden operations are still found.
 */
const findOperationInfo = (
  spec: Record<string, unknown> | undefined,
  operationName: string,
): OperationRouteInfo | undefined => {
  const paths = spec?.paths;
  if (!paths || typeof paths !== 'object') return undefined;

  for (const [routePath, rawPathItem] of Object.entries(
    paths as Record<string, unknown>,
  )) {
    if (!rawPathItem || typeof rawPathItem !== 'object') continue;
    const pathItem = resolveLocalRef(spec, rawPathItem as SpecPathItem);
    if (!pathItem) continue;

    for (const method of OPERATION_METHODS) {
      const operation = pathItem[method] as SpecOperation | undefined;
      const opId = operation?.operationId;
      if (!opId) continue;
      // Match both raw operationId and its camelCase generated name
      if (opId !== operationName && camel(opId) !== operationName) continue;

      if (!routePath.includes('{')) {
        return { route: routePath, method, hasRequiredPathParams: false };
      }

      const rawParams = [
        ...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
        ...(Array.isArray(operation.parameters) ? operation.parameters : []),
      ];

      const pathParamsByName = new Map<string, SpecParameter>();
      const unnamedPathParams: SpecParameter[] = [];
      for (const rawParam of rawParams) {
        const param = resolveLocalRef(spec, rawParam);
        if (param?.in !== 'path') continue;
        if (param.name) {
          pathParamsByName.set(param.name, param);
        } else {
          unnamedPathParams.push(param);
        }
      }

      const pathParams = [...pathParamsByName.values(), ...unnamedPathParams];

      const hasRequiredPathParams = pathParams.some(
        (p) => p.schema?.default === undefined && p.default === undefined,
      );

      return {
        route: routePath,
        method,
        hasRequiredPathParams,
        servers: operation.servers ?? pathItem.servers,
      };
    }
  }
  return undefined;
};

/**
 * Extract the static route prefix before the first path parameter.
 * e.g. "/pets/{petId}" → "/pets/", "/pets" → "/pets"
 *
 * Returns `undefined` when the prefix contains no meaningful literal
 * segments (e.g. "/{tenantId}/pets") to avoid overly-broad invalidation.
 */
const getStaticRoutePrefix = (route: string): string | undefined => {
  const idx = route.indexOf('{');
  if (idx === -1) return route;
  const prefix = route.slice(0, idx);
  // Guard: a prefix like "/" has no stable literal segment and would
  // match every route-style query key – fall back to the zero-arg call.
  const hasLiteralSegment = prefix
    .split('/')
    .some((segment) => segment.length > 0);
  return hasLiteralSegment ? prefix : undefined;
};

export const getMutationOptionsUrl = (
  route: string,
  pathParamNames: Iterable<string>,
  pathRoute?: string,
): string => {
  const pathParams = new Set(pathParamNames);
  if (pathParams.size === 0) return route;

  const formatPathRoute = (value: string) =>
    value.replace(/\$\{([^}]+)\}/g, (match, expression: string) =>
      pathParams.has(expression) ? `{${expression}}` : match,
    );

  if (pathRoute) {
    if (route.endsWith(pathRoute)) {
      return `${route.slice(0, -pathRoute.length)}${formatPathRoute(
        pathRoute,
      )}`;
    }

    const routeWithoutLeadingSlash = pathRoute.startsWith('/')
      ? pathRoute.slice(1)
      : undefined;
    if (routeWithoutLeadingSlash && route.endsWith(routeWithoutLeadingSlash)) {
      return `${route.slice(
        0,
        -routeWithoutLeadingSlash.length,
      )}${formatPathRoute(routeWithoutLeadingSlash)}`;
    }
  }

  return pathRoute ? route : formatPathRoute(route);
};

const getMutationOptionsNamedPathParamName = (param: string) => {
  const trimmedParam = param.trim();
  if (!trimmedParam || trimmedParam.startsWith('...')) return undefined;

  const [name] = trimmedParam.split(/[=:]/);
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  return name?.trim() || undefined;
};

export const getMutationOptionsPathParamNames = (
  props: GeneratorVerbOptions['props'],
) =>
  props.flatMap((prop) => {
    if (prop.type === GetterPropType.PARAM) return [prop.name];
    if (prop.type === GetterPropType.NAMED_PATH_PARAMS) {
      return prop.destructured
        .replace(/^\{\s*|\s*\}$/g, '')
        .split(',')
        .flatMap((param) => {
          const name = getMutationOptionsNamedPathParamName(param);
          return name ? [name] : [];
        });
    }
    return [];
  });

/**
 * Check whether the target invalidation needs to call the query key function.
 * Returns false when no params are specified and the route has required path
 * parameters (without defaults), meaning we should use predicate-based broad
 * invalidation instead of calling the function without the required arguments.
 */
const hasNonEmptyParams = (
  params:
    | InvalidateTargetParam[]
    | Record<string, InvalidateTargetParam>
    | undefined,
): params is
  | InvalidateTargetParam[]
  | Record<string, InvalidateTargetParam> => {
  if (!params) return false;
  if (Array.isArray(params)) return params.length > 0;
  return Object.keys(params).length > 0;
};

const needsQueryKeyFnCall = (
  target: NormalizedTarget,
  spec: Record<string, unknown> | undefined,
  useOperationIdAsQueryKey: boolean,
): boolean => {
  if (hasNonEmptyParams(target.params)) return true;
  const info = findOperationInfo(spec, target.query);
  if (!info?.hasRequiredPathParams) return true;
  if (useOperationIdAsQueryKey) return false;
  return getStaticRoutePrefix(info.route) === undefined;
};

const generateParamArg = (param: InvalidateTargetParam): string => {
  if (!isString(param)) {
    return JSON.stringify(param.literal);
  }
  const parts = param.split('.');
  if (parts.length === 1) {
    return `variables.${param}`;
  }
  return `variables.${parts[0]}?.${parts.slice(1).join('?.')}`;
};

/**
 * The arguments of a query key function, as one object when its keys are known.
 * A name in an object of `params` is only a label, unless `usesParamNames`.
 */
const generateParamArgs = (
  params: InvalidateTargetParam[] | Record<string, InvalidateTargetParam>,
  argumentKeys: string[] | undefined,
  usesParamNames: boolean,
): string => {
  const args = Object.values(params).map((v) => generateParamArg(v));
  const keys =
    argumentKeys ??
    (usesParamNames && !Array.isArray(params) ? Object.keys(params) : []);
  const members = keys
    .slice(0, args.length)
    .map(
      (key, index) =>
        `${/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)}: ${args[index]}`,
    );
  return [
    ...(members.length > 0 ? [`{ ${members.join(', ')} }`] : []),
    ...args.slice(members.length),
  ].join(', ');
};

/**
 * Build the code-literal form of a static route prefix for use inside a
 * `.startsWith(...)` predicate. A prefix derived from a runtime `baseUrl`
 * contains a `${...}` interpolation, so it must be emitted as a template
 * literal; otherwise a plain single-quoted string is enough and keeps the
 * output byte-identical to the no-baseUrl case.
 *
 * `prefix` is `getRoute` output, escaped for a backtick context — which leaves
 * `'` untouched. The single-quoted branch therefore has to escape the quote
 * itself, otherwise a spec path such as `/pets'+(globalThis.x=1)+'/{id}` closes
 * the literal and emits the rest of the path as live code in the consumer's
 * generated client (GHSA-5g7p-r63h-5vfw). The backtick branch needs no extra
 * work: jsesc already neutralized backticks and `${` in the static text, and
 * the only unescaped `${...}` is the runtime baseUrl expression we put there.
 */
const toPrefixLiteral = (prefix: string): string =>
  prefix.includes('${')
    ? `\`${prefix}\``
    : `'${escapeRouteForSingleQuotes(prefix)}'`;

/**
 * What one invalidate target resolves to: the `queryClient` method to call and
 * either a query key expression or the body of a predicate. Kept apart from the
 * emitted statement so several targets can be folded into a single call.
 */
interface InvalidateFilter {
  method: 'invalidateQueries' | 'resetQueries';
  key?: string;
  predicate?: string;
}

/**
 * Create a function resolving one invalidate target to its filter, using the
 * OpenAPI spec for intelligent route-based invalidation when params are not
 * specified.
 */
const createGenerateInvalidateFilter = (
  spec: Record<string, unknown> | undefined,
  shouldSplitQueryKey: boolean,
  useOperationIdAsQueryKey: boolean,
  baseUrl: NormalizedOutputOptions['baseUrl'],
  servers: OpenApiServerObject[] | undefined,
  useSingleArgument: boolean,
) => {
  return (target: NormalizedTarget): InvalidateFilter | InvalidateFilter[] => {
    const method =
      target.invalidateMode === 'reset' ? 'resetQueries' : 'invalidateQueries';
    const queryKeyFn = camel(`get-${target.query}-query-key`);

    if (hasNonEmptyParams(target.params)) {
      // The output that `file` belongs to is not known here, so it is expected
      // to have the same setting, with the keys spelled out in `params`.
      const args = generateParamArgs(
        target.params,
        target.argumentKeys,
        useSingleArgument && !!target.file,
      );
      return { method, key: `${queryKeyFn}(${args})` };
    }

    // No params specified – check if the target query has required path params
    const info = findOperationInfo(spec, target.query);

    if (info?.hasRequiredPathParams && useOperationIdAsQueryKey) {
      // Issue #4230: operation-ID query keys are `[operationName, ...params]`,
      // so the operation name alone is a prefix of every cached key for this
      // operation and TanStack Query's partial key matching covers them all.
      // The route is not part of the key, so a URL predicate would never match.
      // Infinite query keys lead with `'infinite'`, so they need their own
      // prefix; whether the target has an infinite variant is not known here.
      const operationName = camel(target.query);
      return [
        { method, key: `['${operationName}']` },
        { method, key: `['infinite', '${operationName}']` },
      ];
    }

    if (info?.hasRequiredPathParams) {
      // Route has required path parameters (no defaults) – use broad
      // invalidation instead of calling the query key function without
      // the required arguments.
      const prefix = getStaticRoutePrefix(info.route);

      // When the prefix has no meaningful literal segments (e.g. route
      // starts with a path param like /{tenantId}/...), fall through to
      // the zero-arg call rather than generating an overly-broad match.
      if (prefix !== undefined) {
        // Issue #3534: the generated query keys are built from the full route
        // (`getFullRoute` prepends `baseUrl`), so the broad-invalidation
        // prefix must carry the same `baseUrl` – otherwise the predicate /
        // partial key never matches a baseUrl-prefixed cache key. `prefix`
        // has no path params, so `getFullRoute` just concatenates the base.
        const prefixWithBase = getFullRoute(
          getRoute(prefix),
          info.servers ?? servers,
          baseUrl,
        );
        // Mirror the verb prefix that `getQueryKeyVerbPrefix` injects into
        // non-GET Query keys; without this, the predicate / partial key
        // would never match a verb-prefixed cache key and the broad
        // invalidation would silently no-op. We share the helper from
        // `query-generator.ts` so both sites stay in sync.
        // `info.method` is narrowed by the spec walker to one of OPERATION_METHODS
        // (a superset of `Verbs` that also includes `options`/`trace`); the
        // helper only branches on `Verbs.GET`, so the cast is safe for any
        // non-GET method.
        const verbPrefix = getQueryKeyVerbPrefix({
          verb: info.method as Verbs,
          useOperationIdAsQueryKey,
        });

        if (shouldSplitQueryKey) {
          // Split-key mode: query keys are arrays like ['pets', petId]
          // (or ['DELETE', 'pets', petId] for non-GET Query keys).
          // Use partial key matching with static route segments. Reuse
          // `getRouteAsArray` so baseUrl-derived segments are produced the
          // same way as the query key (e.g. a runtime baseUrl is emitted as
          // an unquoted expression, a static one as quoted literals).
          const segments = getRouteAsArray(prefixWithBase);
          const keyArr = verbPrefix
            ? `['${verbPrefix}', ${segments}]`
            : `[${segments}]`;
          return { method, key: keyArr };
        }

        // Default mode: query keys are template strings like
        // ['/pets/${petId}'] (or ['DELETE', '/pets/${petId}'] for non-GET
        // Query keys). Use a predicate that knows where the route segment
        // lives in the tuple.
        const prefixLiteral = toPrefixLiteral(prefixWithBase);
        if (verbPrefix) {
          return {
            method,
            predicate: `query.queryKey[0] === '${verbPrefix}' && typeof query.queryKey[1] === 'string' && query.queryKey[1].startsWith(${prefixLiteral})`,
          };
        }
        return {
          method,
          predicate: `typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith(${prefixLiteral})`,
        };
      }
    }

    // No path params or route not found – call query key function without args
    return { method, key: `${queryKeyFn}()` };
  };
};

/**
 * Fold every invalidate target of one mutation into a single `queryClient` call
 * per method.
 *
 * `invalidateQueries` defaults to `cancelRefetch: true`, so one call per target
 * makes the calls fight each other as soon as two targets cover the same query –
 * and they routinely do, because keys are derived from the URL path and `/pets`
 * partially matches `/pets/{petId}`. The later call aborts the refetch the
 * earlier one has just started, which costs a wasted round trip and surfaces as
 * an unhandled `AbortError: signal is aborted without reason`.
 *
 * One predicate covering the same set keeps `cancelRefetch: true` in force for a
 * genuinely stale in-flight fetch, while invalidating and refetching each matched
 * query exactly once. A lone target still emits the plain `queryKey` form, so
 * single-target output is byte-identical to before.
 *
 * `matchQuery` is what `invalidateQueries({ queryKey })` resolves a key filter
 * with internally, and unlike `partialMatchKey` it is exported by every
 * supported adapter package, back to `@tanstack/svelte-query` v4.
 */
export const createGenerateInvalidateCalls = (
  spec: Record<string, unknown> | undefined,
  shouldSplitQueryKey: boolean,
  useOperationIdAsQueryKey: boolean,
  baseUrl: NormalizedOutputOptions['baseUrl'],
  servers: OpenApiServerObject[] | undefined,
  useSingleArgument = false,
) => {
  const generateFilter = createGenerateInvalidateFilter(
    spec,
    shouldSplitQueryKey,
    useOperationIdAsQueryKey,
    baseUrl,
    servers,
    useSingleArgument,
  );

  return (targets: NormalizedTarget[]): string => {
    const filters = targets.flatMap((target) => generateFilter(target));

    return (['invalidateQueries', 'resetQueries'] as const)
      .flatMap((method) => {
        const group = filters.filter((filter) => filter.method === method);
        if (group.length === 0) return [];

        const keys = group.flatMap((filter) => filter.key ?? []);
        const predicates = group.flatMap((filter) => filter.predicate ?? []);

        if (predicates.length === 0 && keys.length === 1) {
          return `    queryClient.${method}({ queryKey: ${keys[0]} }),`;
        }

        const clauses = [
          ...(keys.length > 0
            ? [
                `[${keys.join(', ')}].some((queryKey) => matchQuery({ queryKey }, query))`,
              ]
            : []),
          ...predicates.map((predicate) => `(${predicate})`),
        ];

        return `    queryClient.${method}({ predicate: (query) => ${clauses.join(' || ')} }),`;
      })
      .join('\n');
  };
};

/**
 * The options literal handed to a `mutationOptions` mutator.
 *
 * `mutationInvalidates` emits its invalidation as a generated `onSuccess` that
 * ends by chaining the caller's own handler. The mutator has to receive it —
 * it is the object the whole options function returns — or the configured
 * invalidation is generated and then silently dropped. See #4165, and #1522
 * for the same fix on the query side.
 *
 * `onSuccess` trails the spread because it already calls the caller's handler;
 * letting `...mutationOptions` win would drop the invalidation again.
 */
export const getMutatorMutationOptionsLiteral = (hasInvalidation: boolean) =>
  hasInvalidation
    ? '{...mutationOptions, mutationFn, onSuccess}'
    : '{...mutationOptions, mutationFn}';

export interface MutationHookContext {
  verbOptions: GeneratorVerbOptions;
  options: GeneratorOptions;
  isRequestOptions: boolean;
  httpClient: OutputHttpClient;
  doc: string;
  adapter: FrameworkAdapter;
  resolvedMutationOptionsMutator?: GeneratorMutator;
}

export const generateMutationHook = async ({
  verbOptions,
  options,
  isRequestOptions,
  httpClient,
  doc,
  adapter,
  resolvedMutationOptionsMutator,
}: MutationHookContext): Promise<{
  implementation: string;
  mutators: GeneratorMutator[] | undefined;
  imports: GeneratorImport[];
}> => {
  const {
    operationName,
    typeName,
    body,
    props,
    params,
    mutator,
    response,
    operationId,
    route: pathRoute,
    override,
  } = verbOptions;
  const { route, context, output } = options;
  const query = override.query;

  const mutationOptionsMutator =
    resolvedMutationOptionsMutator ??
    (query.mutationOptions
      ? await generateMutator({
          output,
          mutator: query.mutationOptions,
          name: `${operationName}MutationOptions`,
          workspace: context.workspace,
          tsconfig: context.output.tsconfig,
        })
      : undefined);

  const useSingleArgument = !!override.fetch.useSingleArgument;
  const argumentMembers =
    useSingleArgument && props.length > 0
      ? getMembers(props, params)
      : undefined;
  const bodyOptionalMark = body.isOptional ? '?' : '';
  const variables = props.map((prop, index) => {
    const definition =
      prop.type === GetterPropType.BODY
        ? mutator?.bodyTypeName
          ? `data${bodyOptionalMark}: ${mutator.bodyTypeName}<${body.definition}>`
          : `data${bodyOptionalMark}: ${body.definition}`
        : argumentMembers
          ? // The request function takes the same object.
            prop.definition.replace(prop.name, () => argumentMembers[index].key)
          : prop.definition;
    const comment =
      prop.type === GetterPropType.PARAM && prop.description
        ? jsDoc({ description: prop.description }, true, context)
        : '';
    return { definition, comment };
  });
  const definitions = variables.map(({ definition }) => definition).join(';');
  const documentedDefinitions = variables
    .map(({ definition, comment }) =>
      comment ? `\n${comment}${definition}` : definition,
    )
    .join(';');

  // The variables a mutation takes had no name of its own: the object literal
  // was repeated at every site that mentions it, so a caller wrapping `mutate`
  // had to infer it back out of the hook. `MutationBody` is not a substitute,
  // since it covers the body and not the path or query params beside it. A
  // parameterless mutation still takes `void`, which needs no alias. (#3782)
  const variablesTypeName = definitions
    ? `${pascal(typeName)}MutationVariables`
    : undefined;
  const mutationVariablesType = variablesTypeName ?? 'void';

  const properties = props
    .map(({ name, type }) => (type === GetterPropType.BODY ? 'data' : name))
    .join(',');

  const operationLocalNames = new Set(MUTATION_OPERATION_LOCAL_NAMES);
  for (const { name, type } of props) {
    operationLocalNames.add(type === GetterPropType.BODY ? 'data' : name);
  }

  const errorType = getQueryErrorType(
    typeName,
    response,
    httpClient,
    mutator,
    override.fetch.forceSuccessResponse,
    override.fetch.includeHttpErrorResponse,
  );

  const operationReferenceName = getMutationOperationReferenceName(
    operationName,
    operationLocalNames,
  );
  const dataType = mutator?.isHook
    ? `ReturnType<typeof use${pascal(operationName)}Hook>`
    : `typeof ${operationReferenceName}`;
  const operationTypeReferenceName = mutator?.isHook
    ? operationName
    : operationReferenceName;

  const mutationOptionFnReturnType = getQueryOptionsDefinition({
    operationName: operationTypeReferenceName,
    mutator,
    definitions,
    mutationVariablesType,
    prefix: adapter.getQueryOptionsDefinitionPrefix(),
    hasQueryV5: adapter.hasQueryV5,
    hasQueryV5WithInfiniteQueryOptionsError:
      adapter.hasQueryV5WithInfiniteQueryOptionsError,
    isReturnType: true,
    adapter,
  });

  const invalidatesConfig = getMutationInvalidatesRules(
    query.mutationInvalidates,
  )
    .filter((rule) => rule.onMutations.includes(operationName))
    .flatMap((rule) => rule.invalidates)
    .map((t) => normalizeTarget(t));
  const seenTargets = new Set<string>();
  const uniqueInvalidates = invalidatesConfig.filter((target) => {
    const key = serializeTarget(target);
    if (seenTargets.has(key)) return false;
    seenTargets.add(key);
    return true;
  });

  const hasInvalidation =
    uniqueInvalidates.length > 0 && adapter.supportsMutationInvalidation();

  const accept = isRequestOptions
    ? adapter.getResponseAccept?.(verbOptions, context)
    : undefined;
  const useRuntimeFetcher = override.fetch.useRuntimeFetcher;
  const fetcherInOptions = isSharedRuntimeStyle(context.output);

  const mutationArguments = adapter.generateQueryArguments({
    operationName: operationTypeReferenceName,
    definitions,
    mutationVariablesType,
    mutator,
    isRequestOptions,
    httpClient,
    hasInvalidation,
    useRuntimeFetcher,
    lockedRequestOptions: override.lockedRequestOptions,
    acceptType: accept?.typeName,
    partialTypeName: getGlobalTypeNames(context).partial,
  });

  // Separate arguments for getMutationOptions function (includes http: HttpClient param for Angular)
  const mutationArgumentsForOptions = adapter.generateQueryArguments({
    operationName: operationTypeReferenceName,
    definitions,
    mutationVariablesType,
    mutator,
    isRequestOptions,
    httpClient,
    forQueryOptions: true,
    hasInvalidation,
    useRuntimeFetcher,
    lockedRequestOptions: override.lockedRequestOptions,
    acceptType: accept?.typeName,
    partialTypeName: getGlobalTypeNames(context).partial,
  });

  const mutationOptionsFnName = camel(
    shouldUseOptionsHook({
      optionsMutator: mutationOptionsMutator,
      mutator,
    })
      ? `use-${operationName}-mutationOptions`
      : `get-${operationName}-mutationOptions`,
  );

  const mutationKeyFnName = camel(`get-${operationName}-mutation-key`);

  // Hoisted out of the options factory so the key can be read without running
  // it. Mirrors `getXxxQueryKey`, including its `shouldExportKeys` gate;
  // skipped only when it would be both unexported and unused.
  const mutationKeyFn =
    query.shouldExportKeys || isRequestOptions
      ? `${query.shouldExportKeys ? 'export ' : ''}const ${mutationKeyFnName} = () => ['${camel(operationName)}'] as const;`
      : '';

  const omitsOptions = adapter.omitsMutationRequestOptions(
    verbOptions,
    !!accept,
  );

  const hooksOptionImplementation = getHooksOptionImplementation(
    isRequestOptions,
    httpClient,
    mutationKeyFnName,
    mutator,
    useRuntimeFetcher,
    omitsOptions,
  );

  // For Angular, add http: HttpClient as FIRST param (required, before optional params)
  // This avoids TS1016 "required param cannot follow optional param"
  const httpFirstParam = adapter.getHttpFirstParam(mutator);

  // For Angular/React mutations with invalidation, add queryClient as second required param
  const queryClientParam = hasInvalidation ? 'queryClient: QueryClient, ' : '';

  const mutationOptionsFn = `export const ${mutationOptionsFnName} = <TError = ${errorType},
    TContext = unknown>(${httpFirstParam}${queryClientParam}${mutationArgumentsForOptions}): ${mutationOptionFnReturnType} => {

${hooksOptionImplementation}

      ${
        mutator?.isHook
          ? `const ${operationReferenceName} =  use${pascal(operationName)}Hook()`
          : ''
      }


      const mutationFn: MutationFunction<Awaited<ReturnType<${dataType}>>, ${mutationVariablesType}> = (${properties ? 'props' : ''}) => {
          ${properties && !argumentMembers ? `const {${properties}} = props ?? {};` : ''}

          return  ${operationReferenceName}(${adapter.getMutationHttpPrefix(mutator)}${argumentMembers ? 'props' : properties}${
            properties ? ',' : ''
          }${getMutationRequestArgs(isRequestOptions, httpClient, mutator, useRuntimeFetcher, fetcherInOptions, !!accept, omitsOptions)})
        }

${
  hasInvalidation
    ? adapter.generateMutationOnSuccess({
        operationName,
        definitions,
        mutationVariablesType,
        isRequestOptions,
        promiseTypeName: getGlobalTypeNames(context).promise,
        generateInvalidateCalls: createGenerateInvalidateCalls(
          context.spec,
          !!query.shouldSplitQueryKey,
          !!query.useOperationIdAsQueryKey,
          // `options.output` is the target file path (a string); the
          // normalized output – and thus `baseUrl` – lives on `context.output`.
          context.output.baseUrl,
          context.spec.servers,
          useSingleArgument,
        ),
        uniqueInvalidates,
      })
    : ''
}

        ${
          mutationOptionsMutator
            ? `const customOptions = ${
                mutationOptionsMutator.name
              }(${getMutatorMutationOptionsLiteral(hasInvalidation)}${
                mutationOptionsMutator.hasSecondArg
                  ? `, { url: \`${getMutationOptionsUrl(
                      route,
                      getMutationOptionsPathParamNames(props),
                      pathRoute,
                    )}\` }`
                  : ''
              }${
                mutationOptionsMutator.hasThirdArg
                  ? `, { ${getOperationMetaLiteral(
                      operationId,
                      operationName,
                    )} }`
                  : ''
              });`
            : ''
        }


  return  ${
    mutationOptionsMutator
      ? 'customOptions'
      : hasInvalidation
        ? '{ ...mutationOptions, mutationFn, onSuccess }'
        : '{ mutationFn, ...mutationOptions }'
  }}`;

  const operationPrefix = adapter.hookPrefix;

  const optionalQueryClientArgument =
    adapter.getOptionalQueryClientArgument(hasInvalidation);

  const mutationImplementation = adapter.generateMutationImplementation({
    mutationOptionsFnName,
    hasInvalidation,
    isRequestOptions,
  });

  const mutationOptionsVarName = camel(`${operationName}-mutation-options`);

  const mutationReturnType = adapter.getMutationReturnType({
    dataType,
    variableType: mutationVariablesType,
  });

  const mutationHookBody = adapter.generateMutationHookBody({
    operationPrefix,
    mutationOptionsFnName,
    mutationImplementation,
    mutationOptionsVarName,
    isRequestOptions,
    mutator,
    hasInvalidation,
    optionalQueryClientArgument,
  });

  const operationReferenceDeclaration =
    !mutator?.isHook && operationReferenceName !== operationName
      ? `const ${operationReferenceName} = ${operationName};`
      : '';

  const implementation = `
${operationReferenceDeclaration}
${mutationKeyFn}

${mutationOptionsFn}

    export type ${pascal(
      typeName,
    )}MutationResult = NonNullable<Awaited<ReturnType<${dataType}>>>
    ${
      body.definition
        ? `export type ${pascal(typeName)}MutationBody = ${
            mutator?.bodyTypeName
              ? `${mutator.bodyTypeName}<${body.definition}>`
              : body.definition
          }${body.isOptional ? ' | undefined' : ''}`
        : ''
    }
    export type ${pascal(typeName)}MutationError = ${errorType}
    ${
      variablesTypeName
        ? `export type ${variablesTypeName} = {${documentedDefinitions}}`
        : ''
    }

    ${doc}export const ${camel(
      `${operationPrefix}-${operationName}`,
    )} = <TError = ${errorType},
    TContext = unknown>(${mutationArguments} ${optionalQueryClientArgument})${mutationReturnType} => {
${mutationHookBody}
    }
    `;

  const mutators = mutationOptionsMutator
    ? [mutationOptionsMutator]
    : undefined;

  const imports: GeneratorImport[] = hasInvalidation
    ? uniqueInvalidates
        .filter(
          (i) =>
            !!i.file &&
            needsQueryKeyFnCall(
              i,
              context.spec,
              !!query.useOperationIdAsQueryKey,
            ),
        )
        .map<GeneratorImport>((i) => ({
          name: camel(`get-${i.query}-query-key`),
          importPath: i.file,
          values: true,
        }))
    : [];

  return {
    implementation,
    mutators,
    imports,
  };
};
