import {
  type GeneratorVerbOptions,
  getAngularFilteredParamsHelperBody,
  getAngularObjectParamStrategies,
  getDefaultContentType,
  getMediaTypeKind,
  getReferencedIdentifiers,
  getUniqueName,
  type GlobalTypeContext,
  isBoolean,
  getSchemaLibrary,
  hasPackageVersionAtLeast,
  isOperationInTagBucket,
  isTextContentType,
  type NormalizedOutputOptions,
  parseTemplateLiteral,
  pascal,
  qualifyTemplate,
  type ResReqTypesValue,
  sanitize,
  type Verbs,
} from '@orval/core';

import {
  HTTP_CLIENT_BODY_OBSERVE_OPTIONS_TEMPLATE,
  HTTP_CLIENT_COMMON_OPTIONS_TEMPLATE,
  HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE,
  HTTP_CLIENT_OPTIONS_TEMPLATE,
  THIRD_PARAMETER_TEMPLATE,
} from './types';

export type ClientOverride = 'httpClient' | 'httpResource' | 'both';

const PRIMITIVE_TYPE_VALUES = [
  'string',
  'number',
  'boolean',
  'void',
  'unknown',
] as const;

export type PrimitiveType = (typeof PRIMITIVE_TYPE_VALUES)[number];

const PRIMITIVE_TYPE_LOOKUP = {
  string: true,
  number: true,
  boolean: true,
  void: true,
  unknown: true,
} as const satisfies Record<PrimitiveType, true>;

/**
 * Narrows a schema type string to the primitive set supported by the Angular
 * generators' query/header helpers.
 */
export const isPrimitiveType = (t: string | undefined): t is PrimitiveType =>
  t != undefined &&
  Object.prototype.hasOwnProperty.call(PRIMITIVE_TYPE_LOOKUP, t);

/**
 * Whether a content type is JSON, including `+json` suffixes such as
 * `application/problem+json` (`json` is a substring of both). Media type
 * names are case-insensitive (RFC 9110 §8.3.1), so `application/JSON` counts.
 * Parameters do not count: `text/plain; profile=json` is text. Sequential
 * JSON (NDJSON, JSON Lines, JSON sequences) is not one JSON value, so
 * `HttpClient` cannot parse it as `responseType: 'json'`.
 */
export const isJsonContentType = (contentType: string): boolean =>
  contentType.split(';')[0].toLowerCase().includes('json') &&
  getMediaTypeKind(contentType) !== 'ndjson';

/**
 * Whether the emitted `accept` checks lowercase at runtime: only when the
 * operation declares a type or subtype with uppercase letters, so output for
 * lowercase specs stays unchanged. Parameters such as `charset=UTF-8` don't
 * count, because the checks never need them.
 */
const hasUppercaseMediaType = (contentTypes: string[]): boolean =>
  contentTypes.some((contentType) => {
    const baseType = contentType.split(';')[0];
    return baseType !== baseType.toLowerCase();
  });

// A name the generator declares in an operation must not shadow a name its
// request function reads: an input, or a function or value the user's config
// brings into the file.
export const getReservedNames = (
  {
    props,
    params,
    queryParams,
    body,
    mutator,
    formData,
    formUrlEncoded,
    paramsSerializer,
    paramsFilter,
  }: Pick<
    GeneratorVerbOptions,
    | 'props'
    | 'params'
    | 'queryParams'
    | 'body'
    | 'mutator'
    | 'formData'
    | 'formUrlEncoded'
    | 'paramsSerializer'
    | 'paramsFilter'
  >,
  route: string,
): Set<string> => {
  // Scanned one by one: in a joined text, a source that ends in a dot would
  // make the next one look like a member name.
  const expressions = [
    ...parseTemplateLiteral(route).flatMap((part) =>
      part.kind === 'expression' ? [part.source] : [],
    ),
    body.formData ?? '',
    body.formUrlEncoded ?? '',
    ...(queryParams?.formatTypeEncoding?.statements ?? []),
    // An `encode` is a function name or an inline function.
    ...params.map(({ formatTypeEncoding }) =>
      formatTypeEncoding && 'encode' in formatTypeEncoding
        ? formatTypeEncoding.encode
        : '',
    ),
  ];
  const functions = [
    mutator,
    formData,
    formUrlEncoded,
    paramsSerializer,
    paramsFilter,
  ];
  return new Set([
    ...props.map((prop) => prop.name),
    ...functions.flatMap((used) =>
      used
        ? used.localAlias
          ? [used.name, used.localAlias]
          : [used.name]
        : [],
    ),
    ...expressions.flatMap((source) => [...getReferencedIdentifiers(source)]),
  ]);
};

export interface AngularFileHelperNames {
  readonly filterParams: string;
  readonly paramsToObject: string;
}

/**
 * Collects user-configured mutator/helper identifier names across global,
 * per-operation, and per-tag overrides so file-level helpers avoid colliding
 * with their imports (TS2440).
 */
export const getOverrideMutatorNames = (
  override: NormalizedOutputOptions['override'],
): string[] => {
  const names: string[] = [];
  const collect = (entry: {
    mutator?: unknown;
    formData?: unknown;
    formUrlEncoded?: unknown;
    paramsSerializer?: unknown;
    paramsFilter?: unknown;
  }) => {
    for (const value of [
      entry.mutator,
      entry.formData,
      entry.formUrlEncoded,
      entry.paramsSerializer,
      entry.paramsFilter,
    ]) {
      if (
        value &&
        typeof value === 'object' &&
        'name' in value &&
        typeof value.name === 'string'
      ) {
        names.push(value.name);
      }
      if (
        value &&
        typeof value === 'object' &&
        'mutator' in value &&
        value.mutator &&
        typeof value.mutator === 'object' &&
        'name' in value.mutator &&
        typeof value.mutator.name === 'string'
      ) {
        names.push(value.mutator.name);
      }
    }
  };
  collect(override);
  for (const opOverride of Object.values(override.operations)) {
    if (opOverride) collect(opOverride);
  }
  for (const tagOverride of Object.values(override.tags)) {
    if (tagOverride) collect(tagOverride);
  }
  return names;
};

/**
 * Chooses collision-free names for file-level Angular service helpers
 * (`filterParams`, `paramsToObject`).
 */
export const getAngularFileHelperNames = (
  override: NormalizedOutputOptions['override'],
  extraReservedNames: Iterable<string> = [],
): AngularFileHelperNames => {
  const reservedNames = new Set([
    ...getOverrideMutatorNames(override),
    ...extraReservedNames,
  ]);
  return {
    filterParams: getUniqueName('filterParams', reservedNames),
    paramsToObject: getUniqueName('paramsToObject', reservedNames),
  };
};

/**
 * The expression the emitted `accept` checks test. `accept` is the name of the
 * argument, which differs next to a parameter named `accept`.
 */
export const getAcceptExpression = (
  contentTypes: string[],
  accept = 'accept',
): string =>
  hasUppercaseMediaType(contentTypes) ? `${accept}.toLowerCase()` : accept;

/**
 * The emitted `accept` check that routes to the JSON branch.
 */
export const buildAcceptJsonCondition = (
  contentTypes: string[],
  accept = 'accept',
): string => {
  // Only leave out the parameters when a declared type needs it, so output for
  // other specs stays unchanged.
  const misrouted = contentTypes.some(
    (contentType) =>
      contentType.toLowerCase().includes('json') !==
      isJsonContentType(contentType),
  );
  if (misrouted) {
    const baseType = `(${getAcceptExpression(contentTypes, accept)}.split(';')[0] ?? '')`;
    // Sequential JSON contains `json` but is not one JSON value; the
    // pattern mirrors the core classification, `+json` suffix included.
    if (
      contentTypes.some(
        (contentType) => getMediaTypeKind(contentType) === 'ndjson',
      )
    ) {
      // The suffix and sequence checks below must not see the whitespace
      // that can surround a media type.
      const trimmed = `${baseType}.trim()`;
      return (
        `(${trimmed}.includes('json') && (${trimmed}.endsWith('+json') || ` +
        `!(/ndjson|(?:^|[^a-z0-9])nd-json/.test(${trimmed}) || ` +
        `${trimmed} === 'application/jsonl' || ` +
        `${trimmed} === 'application/json-seq' || ` +
        `/^[^/\\s]+\\/[^/\\s]+\\+json-seq$/.test(${trimmed}))))`
      );
    }
    return `${baseType}.includes('json')`;
  }
  return hasUppercaseMediaType(contentTypes)
    ? `${accept}.toLowerCase().includes('json')`
    : `${accept}.includes('json') || ${accept}.includes('+json')`;
};

/**
 * The emitted `accept` check that routes to the text branch. It matches
 * `isTextContentType`, which types that branch.
 */
export const buildAcceptTextCondition = (
  contentTypes: string[],
  acceptName = 'accept',
): string => {
  const accept = getAcceptExpression(contentTypes, acceptName);
  // The substring check agrees with `isTextContentType` for ordinary
  // declared types, and keeping it preserves byte-identical output for
  // existing specs. Only when a declared type would be misrouted by it
  // (e.g. `application/xmlfoo`, or `xml` appearing only in parameters)
  // emit the precise predicate `isTextContentType` applies, so such a
  // type falls through to the Blob branch its overload is typed with.
  // The anchored pattern mirrors the core subtype extraction (portion
  // after the first slash, or the whole string when there is none), so a
  // slash-free `xml` key still routes to text while `foo/bar/xml` does not.
  const lowercases = hasUppercaseMediaType(contentTypes);
  const misrouted = contentTypes.some((contentType) => {
    const checked = lowercases ? contentType.toLowerCase() : contentType;
    return (
      (checked.startsWith('text/') || checked.includes('xml')) !==
      isTextContentType(contentType)
    );
  });
  if (!misrouted) {
    return `${accept}.startsWith('text/') || ${accept}.includes('xml')`;
  }
  const baseType = `(${accept}.split(';')[0] ?? '').trim()`;
  return (
    `${baseType}.startsWith('text/') || ` +
    `/^(?:[^/]*\\/)?(xml|xml-dtd|xml-external-parsed-entity)$/.test(${baseType}) || ` +
    `${baseType}.endsWith('+xml')`
  );
};

/**
 * Indicates whether the configured schema output target writes validation
 * schemas, Zod, Valibot or Effect.
 */
export const isZodSchemaOutput = (output: NormalizedOutputOptions): boolean =>
  getSchemaLibrary(output) !== undefined;

/**
 * Maps a schema type name to its Zod output-type reference (`${typeName}Output`).
 */
export const getSchemaOutputTypeRef = (typeName: string): string =>
  `${typeName}Output`;

/**
 * Converts an operation/tag title into the generated Angular service class name.
 */
export const generateAngularTitle = (title: string) => {
  const sanTitle = sanitize(title);
  return `${pascal(sanTitle)}Service`;
};

/**
 * Whether a single operation has at least one gated object-serialization
 * strategy (issue #3705) to apply. Used to decide whether the shared
 * `filterParams` helper needs its object-serialization overload.
 */
export const hasGatedObjectQueryParamStrategies = (
  verbOption: GeneratorVerbOptions,
): boolean =>
  Object.keys(
    getAngularObjectParamStrategies({
      queryParams: verbOption.queryParams,
      paramsSerializer: verbOption.paramsSerializer,
      paramsFilter: verbOption.paramsFilter,
      queryObjectSerialization:
        verbOption.override.angular.queryObjectSerialization,
    }),
  ).length > 0;

/**
 * Spreading an `HttpParams` copies its internal fields, not its values, so
 * `options.params` goes through this before it is merged into the query params.
 */
export const getParamsToObjectTemplate = (
  name = 'paramsToObject',
) => `function ${name}(params: object | undefined): object {
  if (params === undefined) {
    return {};
  }
  if (!('getAll' in params) || typeof params.getAll !== 'function') {
    return params;
  }
  const httpParams = params as HttpParams;
  return Object.fromEntries(
    httpParams.keys().map((key) => [key, httpParams.getAll(key) ?? []]),
  );
}`;

// Older versions do not export `HttpClientCommonOptions`, so an unknown version
// counts as unsupported.
const supportsCommonOptions = (
  packageJson: NormalizedOutputOptions['packageJson'],
): boolean =>
  hasPackageVersionAtLeast(packageJson, '@angular/core', '22.0.0') ?? false;

/**
 * The `HttpClientOptions` declaration for the installed Angular version.
 *
 * Before version 22, `HttpClient` has no `reportUploadProgress` and
 * `reportDownloadProgress`, and its `params` take readonly arrays. The type of
 * the services differs: they have accepted both options, and they call the
 * overload of `delete` with `observe: 'events'`, which takes no readonly array.
 * `isExact` gives the options of `HttpClient` itself.
 */
export const getHttpClientOptionsTemplate = (
  packageJson: NormalizedOutputOptions['packageJson'],
  context?: GlobalTypeContext,
  { isExact = false }: { isExact?: boolean } = {},
): string => {
  if (supportsCommonOptions(packageJson)) {
    return HTTP_CLIENT_COMMON_OPTIONS_TEMPLATE;
  }
  const template = isExact
    ? HTTP_CLIENT_OPTIONS_TEMPLATE.replace(
        'Array<',
        'ReadonlyArray<',
      ).replaceAll(/^ *readonly report(Upload|Download)Progress.*\n/gm, '')
    : HTTP_CLIENT_OPTIONS_TEMPLATE;
  return context ? qualifyTemplate(template, context) : template;
};

/**
 * Builds the opening of an @Injectable Angular service class.
 * Shared between httpClient-only mode and the mutation section of httpResource mode.
 */
export const buildServiceClassOpen = ({
  title,
  isRequestOptions,
  isMutator,
  hasMutatorOptions = isRequestOptions && isMutator,
  isGlobalMutator,
  provideIn,
  hasQueryParams,
  baseUrlFieldInitializer,
  hasObjectParams = false,
  hasArrayDelimiters = false,
  useBigInt,
  hasObserveOverloads = true,
  observeOptionsTemplate,
  hasRequestOptionsQueryParams = false,
  filterParamsName = 'filterParams',
  paramsToObjectName = 'paramsToObject',
  acceptHelpers,
  packageJson,
  context,
}: {
  title: string;
  isRequestOptions: boolean;
  isMutator: boolean;
  hasMutatorOptions?: boolean;
  isGlobalMutator: boolean;
  provideIn: string | boolean | undefined;
  hasQueryParams: boolean;
  /**
   * When set, injected as an additional `private readonly baseUrl = ...;`
   * class field — used by `httpResource`-mode mutation-service classes to
   * pick up the same base-URL DI token as their sibling `HttpClient` output.
   */
  baseUrlFieldInitializer?: string;
  /**
   * Whether the emitted helper needs the object-serialization overload
   * (issue #3705). Only meaningful when `hasQueryParams` is `true`.
   */
  hasObjectParams?: boolean;
  hasArrayDelimiters?: boolean;
  /** Whether the emitted helper converts `bigint` values. */
  useBigInt?: boolean;
  /**
   * Whether any operation in the file keeps the `events` / `response` observe
   * overloads. When none does, their option helper types would be unused (#4458).
   */
  hasObserveOverloads?: boolean;
  observeOptionsTemplate?: string;
  /**
   * Whether any operation merges `options.params` into its query params,
   * which needs the `paramsToObject` helper.
   */
  hasRequestOptionsQueryParams?: boolean;
  /** Local name of the shared `filterParams` helper. */
  filterParamsName?: string;
  /** Local name of the shared `paramsToObject` helper. */
  paramsToObjectName?: string;
  /** Emitted verbatim before the class; callers add their own trailing blank line. */
  acceptHelpers?: string;
  /** Decides whether `HttpClientOptions` comes from Angular or is written out. */
  packageJson?: NormalizedOutputOptions['packageJson'];
  /** For the names of the built-ins, see `getGlobalTypeNames`. */
  context?: GlobalTypeContext;
}): string => {
  const provideInValue = provideIn
    ? `{ providedIn: '${isBoolean(provideIn) ? 'root' : provideIn}' }`
    : '';
  const qualify = (template: string) =>
    context ? qualifyTemplate(template, context) : template;
  const filterParamsHelper = hasQueryParams
    ? qualify(
        getAngularFilteredParamsHelperBody({
          hasObjectParams,
          hasArrayDelimiters,
          useBigInt,
          name: filterParamsName,
        }),
      )
    : '';

  return `
${
  isRequestOptions && !isGlobalMutator
    ? `${getHttpClientOptionsTemplate(packageJson, context)}

${observeOptionsTemplate ?? (hasObserveOverloads ? HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE : HTTP_CLIENT_BODY_OBSERVE_OPTIONS_TEMPLATE)}

${filterParamsHelper}`
    : filterParamsHelper
}

${isRequestOptions && hasRequestOptionsQueryParams ? getParamsToObjectTemplate(paramsToObjectName) : ''}

${hasMutatorOptions ? THIRD_PARAMETER_TEMPLATE : ''}

${acceptHelpers ?? ''}@Injectable(${provideInValue})
export class ${title} {
  private readonly http = inject(HttpClient);
${baseUrlFieldInitializer ? `  ${baseUrlFieldInitializer}\n` : ''}`;
};

/**
 * Registry that maps operationName → full route (with baseUrl).
 *
 * Populated during client builder calls (which receive the full route via
 * GeneratorOptions.route) and read during header/footer builder calls
 * (which only receive verbOptions without routes).
 *
 * This avoids monkey-patching verbOptions with a non-standard `fullRoute` property.
 */
export const createRouteRegistry = () => {
  const routes = new Map<string, string>();

  return {
    reset() {
      routes.clear();
    },
    set(operationName: string, route: string) {
      routes.set(operationName, route);
    },
    get(operationName: string, fallback: string): string {
      return routes.get(operationName) ?? fallback;
    },
  };
};
/**
 * Returns only the operations that belong to the current tag output.
 *
 * Tag matching is delegated to {@link isOperationInTagBucket}, the single source
 * of truth for tag-bucket identity. Untagged operations resolve to the implicit
 * `default` bucket, matching how the core writer routes them in
 * `tags` / `tags-split` mode.
 */
export const getRelevantVerbOptionsForTag = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  tag?: string,
): GeneratorVerbOptions[] => {
  const allVerbOptions = Object.values(verbOptions);
  // Only an absent tag means "no filter"; an empty/whitespace tag is a real
  // bucket key that `isOperationInTagBucket` normalises to `default`, matching
  // the core writer instead of silently matching every operation.
  if (tag == null) return allVerbOptions;

  return allVerbOptions.filter((verbOption) =>
    isOperationInTagBucket(verbOption, tag),
  );
};

/**
 * Determines whether an operation should be generated as an `httpResource()`
 * (retrieval) or as an `HttpClient` method in a service class (mutation).
 *
 * Resolution order:
 * 1. **Per-operation override** — `override.operations.<operationId>.angular.client`
 *    in the orval config. `httpResource` forces retrieval, `httpClient` forces mutation.
 * 2. **HTTP verb** — absent a per-operation override, `GET` is treated as a retrieval.
 * 3. **Name heuristic** — For `POST`, if the operationName starts with a
 *    retrieval-like word (search, list, find, query, get, fetch, lookup,
 *    filter) it is treated as a retrieval. The prefix must be a whole word, so
 *    `listPets` matches but `listenForEvents` does not. This handles common
 *    patterns like `POST /search` or `POST /graphql` with query-style operation
 *    names.
 *
 * If the heuristic misclassifies an operation, users can override it
 * per-operation in their orval config:
 *
 * ```ts
 * override: {
 *   operations: {
 *     myPostSearch: { angular: { retrievalClient: 'httpResource' } },
 *     getOrCreateUser: { angular: { retrievalClient: 'httpClient' } },
 *   }
 * }
 * ```
 */
export function isRetrievalVerb(
  verb: Verbs,
  operationName?: string,
  clientOverride?: ClientOverride,
): boolean {
  // Per-operation override takes precedence
  if (clientOverride === 'httpResource') return true;
  if (clientOverride === 'httpClient') return false;

  // Absent a per-operation override, safe retrieval verbs stay in httpResource.
  if (verb === 'get' || verb === 'query') return true;

  // POST with a retrieval-like operation name
  if (verb === 'post' && operationName) {
    const prefix = /^(?:search|list|find|query|get|fetch|lookup|filter)/i.exec(
      operationName,
    )?.[0];
    // A lowercase letter after the prefix means it is part of a longer word.
    return !!prefix && !/^[a-z]/.test(operationName.slice(prefix.length));
  }
  return false;
}

export function isMutationVerb(
  verb: Verbs,
  operationName?: string,
  clientOverride?: ClientOverride,
): boolean {
  return !isRetrievalVerb(verb, operationName, clientOverride);
}

/**
 * Selects the preferred success payload type for Angular `httpResource`
 * generation, favouring JSON responses and otherwise falling back to the
 * generator's default content-type rules.
 */
export function getDefaultSuccessType(
  successTypes: ResReqTypesValue[],
  fallback: string,
) {
  const uniqueContentTypes = [
    ...new Set(successTypes.map((t) => t.contentType).filter(Boolean)),
  ];
  const jsonContentType = uniqueContentTypes.find((contentType) =>
    isJsonContentType(contentType),
  );
  const defaultContentType =
    jsonContentType ??
    (uniqueContentTypes.length > 1
      ? getDefaultContentType(uniqueContentTypes)
      : (uniqueContentTypes[0] ?? 'application/json'));
  const defaultType = successTypes.find(
    (t) => t.contentType === defaultContentType,
  );

  return {
    contentType: defaultContentType,
    value: defaultType?.value ?? fallback,
  };
}
