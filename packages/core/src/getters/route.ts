import jsesc from 'jsesc';

import { resolveRef } from '../resolvers/ref';
import type {
  BaseUrlFromConstant,
  BaseUrlFromSpec,
  BaseUrlRuntime,
  ContextSpec,
  GeneratorImport,
  GeneratorVerbOptions,
  GetterParams,
  NormalizedOutputOptions,
  OpenApiPathItemObject,
  OpenApiServerObject,
  VariableRuntimeValue,
} from '../types';
import {
  camel,
  isInlineSchema,
  isObject,
  isString,
  logger,
  mapTemplateExpressions,
  parseTemplateLiteral,
  sanitize,
} from '../utils';
import { callFormatTypeFunction } from './scalar';

function isBaseUrlRuntime(
  baseUrl: string | BaseUrlFromConstant | BaseUrlFromSpec | BaseUrlRuntime,
): baseUrl is BaseUrlRuntime {
  return (
    isObject(baseUrl) &&
    'runtime' in baseUrl &&
    typeof baseUrl.runtime === 'string'
  );
}

function isVariableRuntimeValue(
  value: string | VariableRuntimeValue | undefined,
): value is VariableRuntimeValue {
  return isObject(value) && 'runtime' in value;
}

/**
 * Wraps a runtime expression for generated URL template literals.
 * Pass the expression only (e.g. `process.env.API_BASE_URL`), not a `${...}` fragment.
 */
function runtimeExpressionToUrlPrefix(expression: string): string {
  const t = expression.trim();
  if (!t) return '';
  return '${' + t + '}';
}

/**
 * One piece of an OpenAPI path, in the spec's own vocabulary: either static
 * text (raw and unescaped) or a `{name}` path parameter. Every route emitted
 * by orval is built from these tokens, so the decision "is this a parameter?"
 * is made exactly once, against the spec path, and never re-derived from the
 * generated source afterwards (#3703).
 */
export type RouteToken =
  | { kind: 'literal'; value: string }
  | { kind: 'param'; name: string };

// Matches a `{name}` path-parameter template and captures the name
// (`{petId}`, `{user_id}`, `{scope.id}`, `{kebab-case}`, `{path*}`). Sticky:
// it is only ever applied at a known `{`.
const PATH_PARAM_NAME_REGEX = /\{([\w.*-]+)\}/y;

/**
 * Tokenizes an OpenAPI path into static text and `{name}` parameters.
 *
 * Two lexing rules keep spec content from turning into generated syntax:
 *
 * - A `$` immediately followed by `{` consumes both characters as static text,
 *   so a `${...}` block written in a spec path is never read as a parameter.
 *   This is shared policy for every consumer (template-literal, Hono and MSW
 *   routes) and the reason `/v1/some${petId}/path` cannot smuggle an
 *   interpolation into the generated client.
 * - A `{` that is not followed by a non-empty `[\w.*-]+}` name is static text,
 *   so a malformed `{}` stays literal instead of emitting an invalid `${}`.
 */
export const parseRoutePath = (path: string): RouteToken[] => {
  const tokens: RouteToken[] = [];
  let literal = '';
  let index = 0;

  const flushLiteral = () => {
    if (literal) {
      tokens.push({ kind: 'literal', value: literal });
      literal = '';
    }
  };

  while (index < path.length) {
    const char = path[index];

    // `${` is static text, never a parameter: consume both characters so the
    // `{` cannot start a parameter on the next iteration.
    if (char === '$' && path[index + 1] === '{') {
      literal += '${';
      index += 2;
      continue;
    }

    if (char === '{') {
      PATH_PARAM_NAME_REGEX.lastIndex = index;
      const match = PATH_PARAM_NAME_REGEX.exec(path);
      if (match) {
        flushLiteral();
        tokens.push({ kind: 'param', name: match[1] });
        index += match[0].length;
        continue;
      }
    }

    literal += char;
    index++;
  }

  flushLiteral();
  return tokens;
};

// Spec paths are required to start with `/`, but malformed specs without it
// are tolerated by normalizing here.
const ensureLeadingSlash = (path: string): string =>
  path && !path.startsWith('/') ? `/${path}` : path;

/**
 * Sanitizes an OpenAPI path-parameter name while preserving the spec's
 * spelling: keeps word characters, underscores, dashes and dots, strips
 * everything else, and prefixes ES5 keywords with an underscore. Use this
 * when the emitted name must match the spec (e.g. Hono routes).
 */
export const sanitizePathParamName = (name: string): string =>
  sanitize(name, { es5keyword: true, underscore: true, dash: true, dot: true });

/**
 * Names of the arguments every client declares itself: the query parameters
 * and the request options. A parameter named after the spec must not reuse
 * them, so it gets a `_` prefix, like a keyword does (#4855). The same goes for
 * `globalThis`, which leads to a built-in that a schema of its name hides.
 */
export const RESERVED_PARAM_NAMES: ReadonlySet<string> = new Set([
  'options',
  'params',
  'globalThis',
]);

/** Locals the shared form code declares in the function of any client. */
const FORM_LOCAL_NAMES: ReadonlySet<string> = new Set([
  'formData',
  'formUrlEncoded',
]);

/** Prefixes a name that the shared form code declares itself (#4855). */
export const avoidFormLocalName = (name: string): string =>
  FORM_LOCAL_NAMES.has(name) ? `_${name}` : name;

/**
 * Derives the generated JS identifier for an OpenAPI path-parameter name
 * (`scope.id` → `scopeId`, `_id` → `id`, `class` → `_class`, `options` →
 * `_options`). This is the single source of truth for param variable names:
 * the emitted route interpolations, the generated function arguments and the
 * spec-parameter matching must all agree on it.
 */
export const camelPathParamName = (name: string): string => {
  const identifier = sanitize(camel(name), { es5keyword: true });
  return RESERVED_PARAM_NAMES.has(identifier)
    ? `_${identifier}`
    : avoidFormLocalName(identifier);
};

/**
 * Converts every `{param}` in an OpenAPI path to `:param` (Hono/MSW style
 * routes). `formatParamName` maps the raw OpenAPI parameter name to the
 * emitted one (`sanitizePathParamName` or `camelPathParamName`).
 */
export const toColonRoutePath = (
  path: string,
  formatParamName: (rawName: string) => string,
): string =>
  parseRoutePath(ensureLeadingSlash(path))
    .map((token) =>
      token.kind === 'param' ? `:${formatParamName(token.name)}` : token.value,
    )
    .join('');

const esc = (str: string) => jsesc(str, { quotes: 'backtick', wrap: false });

/**
 * Re-escape a route fragment that {@link getRoute} already escaped for a
 * backtick template literal so it is safe inside a *single-quoted* literal.
 *
 * `jsesc(..., { quotes: 'backtick' })` neutralizes backslashes, line
 * terminators, backticks and `${`, but deliberately leaves `'` alone — it is
 * not special in a backtick context. Any consumer that drops that output into
 * a single-quoted literal has to escape the quote itself, or a `'` in the spec
 * path closes the literal and the remainder of the path is emitted as
 * executable code (GHSA-5g7p-r63h-5vfw).
 *
 * Only `'` is escaped here: the backslashes jsesc already emitted must not be
 * doubled a second time, which is why `jsStringLiteralEscape` is the wrong
 * tool for an already-escaped route — use that one when the input is raw spec
 * text.
 */
export const escapeRouteForSingleQuotes = (route: string): string =>
  route.replaceAll("'", String.raw`\'`);

/**
 * Converts an OpenAPI path (`{param}`) to a template-literal route (`${param}`),
 * escaping static text with jsesc for safe embedding in backtick strings.
 * The `route` arg must be a raw OpenAPI path; a non-empty route always emits
 * with a leading `/`.
 */
export function getRoute(route: string) {
  // Serialize the token stream: static text is escaped for a backtick string,
  // parameters become interpolations. Because the two are produced from
  // separate tokens, escaped static text can never be mistaken for an
  // interpolation (or vice versa) by a later pass.
  return parseRoutePath(ensureLeadingSlash(route))
    .map((token) =>
      token.kind === 'param'
        ? `\${${camelPathParamName(token.name)}}`
        : esc(token.value),
    )
    .join('');
}

/**
 * Resolves a concrete base URL from an OpenAPI specification's `servers`
 * field, applying the same `index`/`variables` selection semantics as
 * `BaseUrlFromSpec`.
 *
 * Unlike `getFullRoute`'s `BaseUrlFromSpec` handling, this returns `''` when
 * `servers` is missing or empty instead of throwing — callers that want a
 * relative-URL fallback (e.g. the Angular DI base-url token) can use this
 * directly, while `getFullRoute` still throws for its own
 * `getBaseUrlFromSpecification` path to preserve existing behavior.
 *
 * The returned value is NOT escaped for embedding in a template literal —
 * callers that splice it into generated backtick source (e.g. `getFullRoute`)
 * must escape it themselves; callers that embed it via `JSON.stringify`
 * (e.g. the Angular DI base-url token file) should use the raw value as-is.
 */
const VARIABLE_MARKER_PREFIX = '__ORVAL_RT_';

/** Deterministic djb2 hash so markers are opaque yet stable across runs. */
function hashString(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

/**
 * Collision-resistant opaque marker for a runtime server variable. The hash
 * of the full server URL plus the variable key makes accidental matches with
 * literal URL text practically impossible, while staying deterministic so
 * generated output (and snapshots) never churn between runs.
 */
function runtimeVariableMarker(serverUrl: string, variableKey: string): string {
  return `${VARIABLE_MARKER_PREFIX}${hashString(serverUrl + variableKey)}__`;
}

export function resolveServerUrl(
  servers: OpenApiServerObject[] | undefined,
  options: {
    index?: number;
    variables?: Record<string, string | VariableRuntimeValue>;
  },
): string {
  if (!servers || servers.length === 0) return '';

  const server = servers.at(Math.min(options.index ?? 0, servers.length - 1));
  if (!server) return '';
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  const serverUrl = server.url ?? '';
  if (!server.variables) return serverUrl;

  let url = serverUrl;
  const variables = options.variables;

  // Phase 1: replace ALL `{key}` placeholders with opaque collision-resistant
  // markers so later variable substitutions cannot interfere with one another,
  // and literal marker-like text in static values cannot collide (#3916).
  const staticMarkers = new Map<string, string>();
  for (const variableKey of Object.keys(server.variables)) {
    const variable = server.variables[variableKey];
    const raw = variables?.[variableKey];
    const marker = runtimeVariableMarker(serverUrl, variableKey);
    if (isVariableRuntimeValue(raw)) {
      url = url.replaceAll(`{${variableKey}}`, marker);
    } else {
      if (
        raw !== undefined &&
        variable.enum &&
        !variable.enum.some((e) => e == raw)
      ) {
        throw new Error(
          `Invalid variable value '${raw}' for variable '${variableKey}' when resolving ${serverUrl}. Valid values are: ${variable.enum.join(', ')}.`,
        );
      }
      const resolved =
        raw !== undefined ? String(raw) : String(variable.default);
      url = url.replaceAll(`{${variableKey}}`, marker);
      staticMarkers.set(marker, resolved);
    }
  }

  // Phase 2: substitute static markers with actual values. Runtime markers
  // remain in the URL; callers restore them as `${expr}` after escaping.
  for (const [marker, value] of staticMarkers) {
    url = url.replaceAll(marker, value);
  }

  return url;
}

/**
 * The `servers` that apply to one operation. The most specific level wins, as
 * the OpenAPI specification requires: operation, then path item, then root.
 */
export function getOperationServers(
  {
    pathRoute,
    originalOperation,
  }: Pick<GeneratorVerbOptions, 'pathRoute' | 'originalOperation'>,
  context: ContextSpec,
): OpenApiServerObject[] | undefined {
  if (originalOperation.servers) return originalOperation.servers;

  const rawPathItem = context.spec.paths?.[pathRoute];
  const pathItem =
    rawPathItem && !isInlineSchema(rawPathItem)
      ? resolveRef<OpenApiPathItemObject>(rawPathItem, context).schema
      : rawPathItem;
  return pathItem?.servers ?? context.spec.servers;
}

/**
 * Prepends a base URL to an already-processed route.
 *
 * `route` must be the output of {@link getRoute} (already escaped for template
 * literals). This function does NOT re-escape it — jsesc is not idempotent, so
 * escaping twice would double the backslashes. Only the server URL from
 * `getBaseUrlFromSpecification` is escaped here, after variable substitution.
 */
export function getFullRoute(
  route: string,
  servers: OpenApiServerObject[] | undefined,
  baseUrl:
    | string
    | BaseUrlFromConstant
    | BaseUrlFromSpec
    | BaseUrlRuntime
    | undefined,
): string {
  const getBaseUrl = (): string => {
    if (!baseUrl) return '';
    if (isString(baseUrl)) return baseUrl;
    if (isBaseUrlRuntime(baseUrl)) {
      return runtimeExpressionToUrlPrefix(baseUrl.runtime);
    }
    if (baseUrl.getBaseUrlFromSpecification) {
      if (!servers) {
        throw new Error(
          "Orval is configured to use baseUrl from the specifications 'servers' field, but there exist no servers in the specification.",
        );
      }
      const selectedServer =
        servers.at(Math.min(baseUrl.index ?? 0, servers.length - 1)) ??
        servers[0];
      // `resolveServerUrl` returns the raw (unescaped) URL; escape it here
      // for safe embedding in the generated backtick template literal.
      let base = esc(
        resolveServerUrl(servers, {
          index: baseUrl.index,
          variables: baseUrl.variables,
        }),
      );
      // `{ runtime: ... }` variables were replaced with opaque markers by
      // `resolveServerUrl`; restore them as `${expr}` interpolations now,
      // after escaping, so the expression itself is never escaped (#3734).
      // Markers are deterministic (hash of server URL + key), so recompute
      // them here to restore only what `resolveServerUrl` actually emitted.
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      if (baseUrl.variables && selectedServer?.url) {
        for (const [key, value] of Object.entries(baseUrl.variables)) {
          if (isVariableRuntimeValue(value)) {
            base = base.replaceAll(
              runtimeVariableMarker(selectedServer.url, key),
              `\${${value.runtime}}`,
            );
          }
        }
      }
      return base;
    }
    return baseUrl.baseUrl;
  };

  let fullRoute = route;
  const base = getBaseUrl();
  if (base) {
    if (base.endsWith('/') && route.startsWith('/')) {
      fullRoute = route.slice(1);
    }
    fullRoute = `${base}${fullRoute}`;
  }
  return fullRoute;
}

/**
 * The base URL as plain text, for metadata such as the operation manifest
 * rather than generated code: nothing is escaped, unlike {@link getFullRoute}.
 *
 * @returns `''` when no base URL is configured, `undefined` when it is only
 * known at runtime (`{ runtime }`, or a runtime server variable).
 */
export function getStaticBaseUrl(
  servers: OpenApiServerObject[] | undefined,
  baseUrl:
    | string
    | BaseUrlFromConstant
    | BaseUrlFromSpec
    | BaseUrlRuntime
    | undefined,
): string | undefined {
  if (!baseUrl) return '';
  if (isString(baseUrl)) return baseUrl;
  if (isBaseUrlRuntime(baseUrl)) return undefined;
  if (baseUrl.getBaseUrlFromSpecification) {
    if (
      baseUrl.variables &&
      Object.values(baseUrl.variables).some(isVariableRuntimeValue)
    ) {
      return undefined;
    }
    return resolveServerUrl(servers, {
      index: baseUrl.index,
      variables: baseUrl.variables,
    });
  }
  return baseUrl.baseUrl;
}

/**
 * Returns `GeneratorImport` entries for {@link BaseUrlRuntime.imports} when `baseUrl` is a runtime config.
 *
 * Defaults `values` to true so symbols in `runtime` emit as value imports in the
 * generated client. Set `values: false` explicitly only for unusual cases (e.g.
 * type-only symbols referenced from the expression).
 */
export function getBaseUrlRuntimeImports(
  baseUrl?: NormalizedOutputOptions['baseUrl'],
): GeneratorImport[] {
  if (!baseUrl) return [];
  if (!isBaseUrlRuntime(baseUrl)) return [];
  return (baseUrl.imports ?? []).map((imp) => ({
    ...imp,
    values: imp.values ?? true,
  }));
}

// Emits a codegen string: wraps each `${param}` segment of a template-literal
// route so the generated client encodes path parameters at request time.
// `skip` lists param names to leave unwrapped (e.g. `allowReserved: true`
// wildcard params that must keep their `/`). `only`, when given, restricts
// wrapping to those names, so an interpolation that is not a path parameter
// (a runtime `baseUrl`, a runtime server variable) is left as it is.
// `encodes` maps param names to the `formatType` `encode` their value goes
// through first, wrapped or not.
export const wrapRouteParameters = (
  route: string,
  prepend: string,
  append: string,
  skip: Set<string> = new Set(),
  only?: Set<string>,
  encodes: ReadonlyMap<string, string> = new Map(),
): string =>
  mapTemplateExpressions(route, (name) => {
    // Angular's httpResource rewrites `${param}` to `${param()}`,
    // `${param?.() ?? default}`, `${pathParams().param}` or
    // `${pathParams()?.param ?? default}` before this runs, with a `!` after
    // the call when an `encode` takes no `undefined`, and with the resource
    // context as the call's argument on Angular 22. That argument is `ctx`, or
    // `ctx2` and up when the name is taken, so no other call matches. Normalize
    // the expression to the bare param name so the skip set (keyed on the bare
    // name) still matches.
    const key = name
      .replace(/^pathParams\((?:ctx\d*)?\)[?!]?\./, '')
      .replace(/\?\.\((?:ctx\d*)?\)\s*\?\?.*$/, '')
      .replace(/\s*\?\?.*$/, '')
      .replace(/\((?:ctx\d*)?\)!?$/, '')
      .replace(/[()?]/g, '')
      .trim();
    const encode = encodes.get(key);
    const value = encode ? callFormatTypeFunction(encode, name) : name;
    return skip.has(key) || (only && !only.has(key))
      ? value
      : `${prepend}${value}${append}`;
  });

export const makeRouteSafe = (
  route: string,
  skip: Set<string> = new Set(),
  only?: Set<string>,
  encodes?: ReadonlyMap<string, string>,
): string =>
  wrapRouteParameters(
    route,
    'encodeURIComponent(String(',
    '))',
    skip,
    only,
    encodes,
  );

/**
 * `route` as a client requests it: a path parameter that takes a `formatType`
 * goes through its `encode`, or with a warning through the template literal's
 * `String()`, and under `urlEncodeParameters` every parameter but an
 * `allowReserved` one through `encodeURIComponent`. A nullable one keeps
 * `null` as it is.
 */
export const encodeRouteParameters = (
  route: string,
  params: GetterParams,
  urlEncodeParameters = false,
): string => {
  const encodes = new Map<string, string>();
  for (const { name, formatTypeEncoding } of params) {
    if (!formatTypeEncoding) continue;
    if ('error' in formatTypeEncoding) {
      throw new Error(formatTypeEncoding.error);
    }
    if ('warning' in formatTypeEncoding) {
      logger.warn(formatTypeEncoding.warning);
      continue;
    }
    const { encode, nullable } = formatTypeEncoding;
    // A function rather than a ternary on the route expression, which can be
    // a signal read that TypeScript does not narrow.
    encodes.set(
      name,
      nullable
        ? `(value) => value == null ? value : ${callFormatTypeFunction(encode, 'value')}`
        : encode,
    );
  }
  if (urlEncodeParameters) {
    return makeRouteSafe(
      route,
      new Set(params.filter((p) => p.allowReserved).map((p) => p.name)),
      new Set(params.map((p) => p.name)),
      encodes,
    );
  }
  return encodes.size > 0
    ? wrapRouteParameters(route, '', '', undefined, undefined, encodes)
    : route;
};

/**
 * Turns a template-literal route into the comma-separated query-key segments
 * used by the Vue/split-query-key generators: `/pets/${petId}/tags` becomes
 * `'pets',petId,'tags'`.
 *
 * The route is tokenized first and split on `/` only inside static text, so a
 * `/` appearing inside an interpolation (a runtime `baseUrl` expression such as
 * `${process.env.API ?? 'http://localhost'}`) does not tear the expression
 * apart, and an escaped `\${...}` stays a literal segment.
 */
export function getRouteAsArray(route: string): string {
  const entries: string[] = [];

  // Static text is kept in its escaped backtick-source form and re-wrapped in
  // single quotes, so it goes through `escapeRouteForSingleQuotes` — the one
  // escape jsesc's backtick mode does not already cover. Empty chunks
  // (leading, trailing or doubled slashes) contribute no segment.
  const pushLiteral = (value: string) => {
    if (value) entries.push(`'${escapeRouteForSingleQuotes(value)}'`);
  };

  for (const part of parseTemplateLiteral(route)) {
    if (part.kind === 'expression') {
      entries.push(part.source);
      continue;
    }

    let chunk = '';
    let index = 0;
    while (index < part.source.length) {
      const char = part.source[index];
      // Consume escapes as a unit so a `\/` (were jsesc ever to emit one)
      // is not mistaken for a segment separator.
      if (char === '\\') {
        chunk += part.source.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (char === '/') {
        pushLiteral(chunk);
        chunk = '';
        index++;
        continue;
      }
      chunk += char;
      index++;
    }
    pushLiteral(chunk);
  }

  return entries.join(',');
}
