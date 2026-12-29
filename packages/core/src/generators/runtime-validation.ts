import { getRefInfo } from '../getters/ref';
import type {
  AngularRuntimeValidation,
  ContextSpec,
  GeneratorImport,
  NormalizedAngularRuntimeValidation,
  NormalizedEffectOptions,
  NormalizedOutputOptions,
  NormalizedOverrideOutput,
  NormalizedRuntimeValidation,
  OpenApiSchemaObject,
  PackageJson,
  RuntimeValidation,
  RuntimeValidationStrategy,
} from '../types';
import { escapeRegExp, pascal, resolveIsEffectV4 } from '../utils';
import {
  STANDARD_SCHEMA_PARSE_NAME,
  STANDARD_SCHEMA_SAFE_PARSE_NAME,
} from './standard-schema-helper';

/** The validator library `output.schemas` generates schemas for. */
export type SchemaLibrary = 'zod' | 'valibot' | 'effect';

/**
 * The library of the validator schemas written to `output.schemas`, or
 * `undefined` when they are plain TypeScript types.
 */
export const getSchemaLibrary = (
  output: Pick<NormalizedOutputOptions, 'schemas'>,
): SchemaLibrary | undefined => {
  const { schemas } = output;
  if (typeof schemas !== 'object') return undefined;
  return schemas.type === 'zod' ||
    schemas.type === 'valibot' ||
    schemas.type === 'effect'
    ? schemas.type
    : undefined;
};

/** The manifest can reference model types when the output generates TypeScript models. */
export const supportsOperationManifestTypes = (
  output: Pick<
    NormalizedOutputOptions,
    'client' | 'operationManifest' | 'schemas'
  >,
): boolean =>
  output.operationManifest?.types !== false &&
  getSchemaLibrary(output) === undefined &&
  output.client !== 'zod' &&
  output.client !== 'effect' &&
  output.client !== 'valibot';

/**
 * The library of the schemas when they are Valibot or Effect ones. They have no
 * `parse` method and convert dates themselves, unlike Zod ones.
 */
export const getStandardSchemaLibrary = (
  output: Pick<NormalizedOutputOptions, 'schemas'>,
): Exclude<SchemaLibrary, 'zod'> | undefined => {
  const library = getSchemaLibrary(output);
  return library === 'zod' ? undefined : library;
};

/**
 * Whether a client's `runtimeValidation.standardSchema` is on. Valibot and
 * Effect schemas have no `parse` method, so with them the helpers are the only
 * way to validate. Read at emit time, after tag and operation overrides were
 * merged.
 */
export const resolveStandardSchema = (
  output: Pick<NormalizedOutputOptions, 'schemas'>,
  runtimeValidation:
    | Pick<NormalizedRuntimeValidation, 'standardSchema'>
    | undefined,
): boolean | undefined => {
  const library = getStandardSchemaLibrary(output);
  if (!library) return runtimeValidation?.standardSchema;
  if (runtimeValidation?.standardSchema === false) {
    throw new Error(
      `\`runtimeValidation.standardSchema: false\` cannot be used with \`schemas.type: "${library}"\`: ${pascal(library)} schemas are validated through Standard Schema.`,
    );
  }
  return true;
};

/**
 * The syntactic shape a validation snippet has to take at the call site it is
 * spliced into. Each generator emits validation at one of these four shapes:
 *
 * - `rxjs-map`: a trailing `.pipe(map(...))` operator chained onto an observable
 *   (Angular `HttpClient`, `angular-query`). The mapped value is named `data`.
 * - `clone-expression`: a value expression injected into a larger expression
 *   such as `response.clone({ body: <here> })`. Multi-statement `both` bodies
 *   are IIFE-wrapped so they stay expressions.
 * - `fetch-assign`: a value expression assigned to `const data = <here>` inside
 *   the generated `fetch` function. Also IIFE-wrapped for `both`.
 * - `parse-fn`: the value of Angular `httpResource`'s native `parse:` option —
 *   `throw` emits a bare `Schema.parse` reference, `both` an arrow function.
 */
export type RuntimeValidationEmitContext =
  | 'rxjs-map'
  | 'clone-expression'
  | 'fetch-assign'
  | 'parse-fn';

export interface EmitResponseValidationOptions {
  /** Reference to the Zod schema value, e.g. `PetsSchema`. */
  schemaRef: string;
  /** Operation name, surfaced in the `both` strategy's `console.error` message. */
  operationName: string;
  strategy: RuntimeValidationStrategy;
  context: RuntimeValidationEmitContext;
  /**
   * Source expression to validate. Required for `clone-expression` and
   * `fetch-assign`; ignored for `rxjs-map` (always `data`) and `parse-fn`
   * (always the arrow's `raw` parameter).
   */
  inputExpression?: string;
  /** Call the Standard Schema helpers instead of Zod's `parse`/`safeParse`. */
  standardSchema?: boolean;
}

/**
 * Builds the statement body shared by every `both` emission: `safeParse`, log
 * the raw error for production visibility, then re-throw so the failure still
 * propagates through the client's native error channel.
 *
 * The raw error (a `ZodError`, or a `StandardSchemaError` carrying `issues` when
 * `standardSchema` is on) is passed to `console.error` (no
 * `prettifyError`/`flatten`) to stay agnostic across Zod 3 and Zod 4.
 *
 * `operationName` is interpolated into a single-quoted string literal. The
 * default is a sanitized camelCase identifier, but `override.operationName` can
 * return arbitrary strings, so backslashes and single quotes are escaped to
 * keep the generated literal syntactically valid. Sanitized identifiers contain
 * neither character, so common output is unchanged.
 */
const escapeSingleQuoted = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

type ParseKind = 'parse' | 'safeParse';

const STANDARD_SCHEMA_NAMES: Record<ParseKind, string> = {
  parse: STANDARD_SCHEMA_PARSE_NAME,
  safeParse: STANDARD_SCHEMA_SAFE_PARSE_NAME,
};

/**
 * One validation call: the Zod method on the schema, or the matching Standard
 * Schema helper taking the schema as its first argument.
 */
const parseCall = (
  kind: ParseKind,
  schemaRef: string,
  input: string,
  standardSchema: boolean,
): string =>
  standardSchema
    ? `${STANDARD_SCHEMA_NAMES[kind]}(${schemaRef}, ${input})`
    : `${schemaRef}.${kind}(${input})`;

interface GuardBodyOptions {
  schemaRef: string;
  operationName: string;
  input: string;
  subject: 'response' | 'request body';
  standardSchema: boolean;
}

const buildGuardBody = ({
  schemaRef,
  operationName,
  input,
  subject,
  standardSchema,
}: GuardBodyOptions): string =>
  `const result = ${parseCall('safeParse', schemaRef, input, standardSchema)}; ` +
  `if (!result.success) { ` +
  `console.error('[orval] ${escapeSingleQuoted(operationName)} ${subject} validation failed', result.error); ` +
  `throw result.error; ` +
  `} ` +
  `return result.data;`;

/**
 * A `parse:` function over a standard schema. A composed schema such as
 * `zod.array(Item)` is bound once instead of being rebuilt per response.
 */
const bindSchemaOnce = (schemaRef: string): string =>
  /^[\w$.]+$/.test(schemaRef)
    ? `(raw: unknown) => ${parseCall('parse', schemaRef, 'raw', true)}`
    : `((schema) => (raw: unknown) => ${parseCall('parse', 'schema', 'raw', true)})(${schemaRef})`;

/**
 * Emits the response-validation snippet for a single call site.
 *
 * The `throw` strategy is byte-identical to the historical inline
 * `Schema.parse(...)` emission, which keeps existing snapshots unchanged.
 */
export const emitResponseValidation = ({
  schemaRef,
  operationName,
  strategy,
  context,
  inputExpression,
  standardSchema = false,
}: EmitResponseValidationOptions): string => {
  const parse = (input: string) =>
    parseCall('parse', schemaRef, input, standardSchema);
  const guard = (input: string) =>
    buildGuardBody({
      schemaRef,
      operationName,
      input,
      subject: 'response',
      standardSchema,
    });

  switch (context) {
    case 'rxjs-map':
      return strategy === 'both'
        ? `.pipe(map(data => { ${guard('data')} }))`
        : `.pipe(map(data => ${parse('data')}))`;

    case 'clone-expression':
    case 'fetch-assign': {
      if (inputExpression === undefined) {
        throw new Error(
          `emitResponseValidation: "${context}" requires an inputExpression`,
        );
      }
      return strategy === 'both'
        ? `(() => { ${guard(inputExpression)} })()`
        : parse(inputExpression);
    }

    case 'parse-fn':
      return strategy === 'both'
        ? `(${standardSchema ? 'raw: unknown' : 'raw'}) => { ${guard('raw')} }`
        : standardSchema
          ? bindSchemaOnce(schemaRef)
          : `${schemaRef}.parse`;
  }
};

export interface EmitRequestBodyValidationOptions {
  /** Reference to the Zod schema value, e.g. `CreatePetsBody`. */
  schemaRef: string;
  /** Operation name, surfaced in the `both` strategy's `console.error` message. */
  operationName: string;
  strategy: RuntimeValidationStrategy;
  /** The body argument to parse, e.g. `createPetsBody`. */
  inputExpression: string;
  /** An omitted optional body is passed through instead of parsed. */
  isOptional?: boolean;
  /** Call the Standard Schema helpers instead of Zod's `parse`/`safeParse`. */
  standardSchema?: boolean;
  /** Encode the parsed body back through the schema's codecs. */
  encode?: boolean;
}

/**
 * Emits an expression that parses a request body before it is sent. `throw`
 * is a bare `Schema.parse(...)`; `both` logs the raw error and re-throws, like
 * its response counterpart.
 */
export const emitRequestBodyValidation = ({
  schemaRef,
  operationName,
  strategy,
  inputExpression,
  isOptional = false,
  standardSchema = false,
  encode = false,
}: EmitRequestBodyValidationOptions): string => {
  const parse =
    strategy === 'both'
      ? `(() => { ${buildGuardBody({ schemaRef, operationName, input: inputExpression, subject: 'request body', standardSchema })} })()`
      : parseCall('parse', schemaRef, inputExpression, standardSchema);
  const parsed = encode ? `zod.encode(${schemaRef}, ${parse})` : parse;

  return isOptional
    ? `${inputExpression} === undefined ? undefined : ${parsed}`
    : parsed;
};

/**
 * Normalizes the user-facing `runtimeValidation` config surface
 * (`boolean | { strategy }`) into the canonical `{ enabled, strategy }` object
 * consumed by the generators.
 *
 * Idempotent: an already-normalized value is returned unchanged, so it is safe
 * to call on an inherited (already-normalized) value — e.g. when a per-operation
 * `query` override inherits the normalized global default.
 */
export const normalizeRuntimeValidation = (
  value: RuntimeValidation | NormalizedRuntimeValidation | undefined,
): NormalizedRuntimeValidation => {
  if (!value) {
    return { enabled: false, strategy: 'throw' };
  }
  if (value === true) {
    return { enabled: true, strategy: 'throw' };
  }
  // Already-normalized canonical object — return as-is (idempotent).
  if ('enabled' in value) {
    return value;
  }
  return {
    enabled: true,
    strategy: value.strategy ?? 'throw',
    // An explicit `false` is kept so a tag or operation override can switch off
    // a global `true` through the deep merge; absent stays absent.
    ...(value.standardSchema === undefined
      ? {}
      : { standardSchema: value.standardSchema }),
    ...(value.errorResponses === undefined
      ? {}
      : { errorResponses: value.errorResponses }),
    ...(value.streamEvents === undefined
      ? {}
      : { streamEvents: value.streamEvents }),
  };
};

/**
 * Angular variant of {@link normalizeRuntimeValidation}: also resolves the
 * `requestBodies` opt-in, which only the object form can switch on.
 * Idempotent, like the shared normalizer.
 */
export const normalizeAngularRuntimeValidation = (
  value:
    | AngularRuntimeValidation
    | NormalizedAngularRuntimeValidation
    | undefined,
): NormalizedAngularRuntimeValidation => {
  if (typeof value !== 'object') {
    return { ...normalizeRuntimeValidation(value), requestBodies: false };
  }
  if ('enabled' in value) {
    return value;
  }
  return {
    ...normalizeRuntimeValidation({
      strategy: value.strategy ?? 'throw',
      standardSchema: value.standardSchema,
    }),
    requestBodies: value.requestBodies ?? false,
  };
};

/**
 * Bare TypeScript definitions without a schema binding. When enabled, inline
 * scalar responses get named schemas before reaching the client generators;
 * `void`/`unknown` still have no schema to parse against.
 */
const RESPONSE_PRIMITIVE_TYPES = new Set([
  'string',
  'number',
  'boolean',
  'void',
  'unknown',
]);

/**
 * Indicates whether a response definition names a primitive (non-schema) type,
 * which runtime validation skips.
 */
export const isPrimitiveResponseType = (t: string | undefined): boolean =>
  t !== undefined && RESPONSE_PRIMITIVE_TYPES.has(t);

const RESPONSE_SCALAR_SCHEMA_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'null',
]);

/**
 * Whether an inline response describes scalar JSON data. Inspect the source
 * schema rather than its TypeScript definition: `integer` and `number` both
 * become `number`, while nullable scalars and enums need their full schema.
 * Missing/unconstrained schemas and arrays are deliberately left alone.
 */
export const isPrimitiveResponseSchema = (
  schema: OpenApiSchemaObject,
): boolean => {
  if (typeof schema !== 'object' || '$ref' in schema) return false;

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    return (
      types.length > 0 &&
      types.every((type) => RESPONSE_SCALAR_SCHEMA_TYPES.has(type))
    );
  }

  const combined = schema.anyOf ?? schema.oneOf ?? schema.allOf;
  if (combined) {
    return combined.length > 0 && combined.every(isPrimitiveResponseSchema);
  }

  const isScalar = (value: unknown) =>
    value === null || ['string', 'number', 'boolean'].includes(typeof value);
  if (schema.enum) {
    return schema.enum.length > 0 && schema.enum.every(isScalar);
  }
  return 'const' in schema && isScalar(schema.const);
};

/**
 * Indicates whether the response imports carry a schema for the given type
 * name — the precondition for emitting a `Schema.parse`/`safeParse` call.
 */
export const hasSchemaImport = (
  imports: readonly { name: string }[],
  typeName: string | undefined,
): boolean =>
  typeName !== undefined && imports.some((imp) => imp.name === typeName);

/** An error response whose body is validated against its declared schema. */
export interface ErrorResponseSchema {
  status: number;
  /** Schema type name, e.g. `Problem`. */
  name: string;
}

/**
 * Error responses `runtimeValidation.errorResponses` can validate: an exact
 * status whose JSON bodies use one named schema. Ranges and `default` are left out.
 */
export const getErrorResponseSchemas = (
  errors: readonly { key: string; value: string; contentType: string }[],
  imports: readonly { name: string }[],
): ErrorResponseSchema[] => {
  const byStatus = new Map<number, Set<string>>();
  for (const { key, value, contentType } of errors) {
    if (!/^[45]\d\d$/.test(key)) continue;
    // A response without content has no schema to parse with.
    if (!/json/i.test(contentType)) continue;
    const status = Number(key);
    const names = byStatus.get(status) ?? new Set<string>();
    names.add(value);
    byStatus.set(status, names);
  }
  // Different schemas under one status cannot be told apart by status alone.
  return [...byStatus]
    .filter(
      ([, names]) =>
        names.size === 1 && hasSchemaImport(imports, [...names][0]),
    )
    .map(([status, names]) => ({ status, name: [...names][0] }));
};

const getComponentSchemaNames = (
  spec: ContextSpec['spec'],
  output: ContextSpec['output'],
): ReadonlySet<string> => {
  const names = new Set<string>();
  const refContext = { spec, output } as ContextSpec;
  for (const key of Object.keys(spec.components?.schemas ?? {})) {
    const pointer = key.replaceAll('~', '~0').replaceAll('/', '~1');
    names.add(
      getRefInfo(
        `#/components/schemas/${encodeURIComponent(pointer)}`,
        refContext,
      ).name,
    );
  }
  return names;
};

const pickFreeErrorAlias = (
  baseTakenNames?: ReadonlySet<string>,
  extraTakenNames?: ReadonlySet<string>,
): string => {
  const isTaken = (name: string) =>
    (baseTakenNames?.has(name) ?? false) ||
    (extraTakenNames?.has(name) ?? false);
  let candidate = 'ErrorSchema';
  let suffix = 2;
  while (isTaken(candidate)) {
    candidate = `ErrorSchema${suffix++}`;
  }
  return candidate;
};

/**
 * Resolves a collision-free value alias for a schema named `Error` so runtime
 * validation does not shadow `globalThis.Error` or collide with a schema or
 * local identifier named `ErrorSchema`.
 */
export const resolveErrorSchemaAlias = (
  context?: {
    spec?: ContextSpec['spec'];
    output?: ContextSpec['output'];
    reservedSchemaNames?: ReadonlySet<string>;
  },
  extraTakenNames?: Iterable<string>,
): string => {
  // When `reservedSchemaNames` is pre-populated by the pipeline it already
  // includes every component schema, so avoid rescanning `components.schemas`.
  const baseTakenNames =
    context?.reservedSchemaNames ??
    (context?.spec && context.output
      ? getComponentSchemaNames(context.spec, context.output)
      : undefined);

  if (!extraTakenNames) {
    return pickFreeErrorAlias(baseTakenNames);
  }

  const extraSet =
    extraTakenNames instanceof Set
      ? extraTakenNames
      : new Set<string>(extraTakenNames);

  return pickFreeErrorAlias(baseTakenNames, extraSet);
};

/**
 * Maps a response type name to the identifier its Zod schema value is bound to
 * at the call site. `Error` collides with the global constructor, so validated
 * call sites reference that schema via `errorAlias` (default `'ErrorSchema'`).
 */
export const getSchemaValueRef = (
  typeName: string,
  errorAlias = 'ErrorSchema',
): string => (typeName === 'Error' ? errorAlias : typeName);

/**
 * Maps a schema type name to its Zod output-type alias (`${typeName}Output`),
 * emitted next to every schema in zod-schemas mode. A validated response
 * returns `zod.output` at runtime, so its declared type must reference this
 * alias — the bare schema name aliases `zod.input`, which diverges under
 * `coerce`, `useDates`, defaults and transforms.
 */
export const getSchemaOutputTypeRef = (typeName: string): string =>
  `${typeName}Output`;

/**
 * Rewrites a verb's response imports for a runtime-validated response: the
 * schema import becomes a value import (the generated code calls
 * `parse`/`safeParse` on it), and the schema's `Output` type alias is imported
 * for the declared response type. `zodBaseName` routes the alias import to the
 * base schema's `.zod` file in per-file (`indexFiles: false`) layouts.
 *
 * `includeOutputType: false` keeps the value-import flip but skips the alias —
 * for call sites where validation is delegated (e.g. a custom mutator handed
 * the schema via `includeSchemaInArguments`) and the declared type is
 * intentionally left as the schema (input) name.
 */
export const rewriteImportsForResponseValidation = (
  imports: readonly GeneratorImport[],
  responseType: string | readonly string[],
  { includeOutputType = true }: { includeOutputType?: boolean } = {},
): GeneratorImport[] => {
  // A union array response is validated through each of its member schemas.
  const names: readonly string[] =
    typeof responseType === 'string' ? [responseType] : responseType;
  return [
    ...imports.map((imp) =>
      names.includes(imp.name) ? { ...imp, values: true } : imp,
    ),
    ...(includeOutputType
      ? names.map((name) => ({
          name: getSchemaOutputTypeRef(name),
          zodBaseName: name,
        }))
      : []),
  ];
};

/**
 * How a validated array response is composed from its element schema.
 *
 * An inline `type: array` response resolves to the definition `Item[]`, and
 * every gate into Zod runtime validation compares that definition to the
 * response import names verbatim. `Item[]` never equals `Item`, so the whole
 * validation branch is skipped while a `$ref` to a *named* array component
 * validates normally (#3718, #4106). The element carries the generated schema;
 * the array wrapper is composed at the use site.
 */
export interface ArrayResponseSchema {
  /**
   * Element schema names, e.g. `['Item']` — the imports to promote to values.
   * An array of a `oneOf`/`anyOf` of named schemas has one name per member.
   */
  elementNames: string[];
  /**
   * Expression to call `.parse` on, e.g. `zod.array(Item)` or
   * `zod.array(zod.union([Cat, Dog]))`.
   */
  schemaRef: string;
  /** Declared type of the parsed value, e.g. `ItemOutput[]` or `(CatOutput | DogOutput)[]`. */
  outputTypeRef: string;
}

// What choosing an array constructor reads of the output.
interface SchemaOutput extends Pick<NormalizedOutputOptions, 'schemas'> {
  override?: { effect: Pick<NormalizedEffectOptions, 'version'> };
  packageJson?: PackageJson;
}

// A lowercase alias for Effect's `Schema`: a component's schema is imported by
// its own name, and a component is never named in lowercase.
const EFFECT_NAMESPACE = 'effectSchema';

// How generated code reaches each library's union constructor. Effect 3 takes
// the members as arguments; Effect 4 takes them as an array, like Zod and Valibot.
const composeUnion = (
  members: readonly string[],
  library: SchemaLibrary,
  output?: SchemaOutput,
): string => {
  const list = members.join(', ');
  switch (library) {
    case 'valibot': {
      return `valibot.union([${list}])`;
    }
    case 'effect': {
      return resolveIsEffectV4(
        output?.override?.effect.version,
        output?.packageJson,
      )
        ? `${EFFECT_NAMESPACE}.Union([${list}])`
        : `${EFFECT_NAMESPACE}.Union(${list})`;
    }
    default: {
      return `zod.union([${list}])`;
    }
  }
};

// How generated code reaches each library's array constructor.
const ARRAY_CONSTRUCTORS: Record<SchemaLibrary, string> = {
  zod: 'zod.array',
  // Not `v`: generated functions have parameters of that name, such as `/{v}/pets`.
  valibot: 'valibot.array',
  effect: `${EFFECT_NAMESPACE}.Array`,
};

/**
 * Whether generated code calls the library's composed array schema, which
 * needs its namespace in scope.
 */
export const composesArraySchema = (
  code: string,
  library: SchemaLibrary = 'zod',
): boolean =>
  new RegExp(
    String.raw`(?<![\w$.])${escapeRegExp(ARRAY_CONSTRUCTORS[library])}\(`,
  ).test(code);

// A composed Effect schema is a plain one: it needs the Standard Schema wrapper
// of the installed major.
const wrapEffectSchema = (schema: string, output: SchemaOutput): string => {
  const wrap = resolveIsEffectV4(
    output.override?.effect.version,
    output.packageJson,
  )
    ? 'toStandardSchemaV1'
    : 'standardSchemaV1';
  return `${EFFECT_NAMESPACE}.${wrap}(${schema})`;
};

// An Effect array is mutable to match the declared `Item[]`.
const composeEffectArray = (
  item: string,
  output?: SchemaOutput,
): string | undefined =>
  output && getSchemaLibrary(output) === 'effect'
    ? wrapEffectSchema(
        `${EFFECT_NAMESPACE}.mutable(${ARRAY_CONSTRUCTORS.effect}(${item}))`,
        output,
      )
    : undefined;

/** A definition that is exactly one `[]` level over a bare identifier. */
const ARRAY_DEFINITION_PATTERN = /^([A-Za-z_$][\w$]*)\[]$/;

/** One `[]` level over a parenthesized union of bare identifiers (`(Cat | Dog)[]`). */
const UNION_ARRAY_DEFINITION_PATTERN =
  /^\(([A-Za-z_$][\w$]*(?: \| [A-Za-z_$][\w$]*)+)\)\[]$/;

/** A union of bare identifiers (`Cat | Dog`). */
const UNION_DEFINITION_PATTERN = /^[A-Za-z_$][\w$]*(?: \| [A-Za-z_$][\w$]*)+$/;

/** Whether each name has a generated schema, which a primitive has not. */
const areSchemaNames = (
  names: readonly string[],
  imports: readonly { name: string }[],
): boolean =>
  names.every(
    (name) =>
      !isPrimitiveResponseType(name) &&
      imports.some((imp) => imp.name === name),
  );

/** The element names of an array definition, or `undefined` when it has none. */
const getArrayElementNames = (definition: string): string[] | undefined => {
  const elementName = ARRAY_DEFINITION_PATTERN.exec(definition)?.[1];
  if (elementName !== undefined) return [elementName];
  return UNION_ARRAY_DEFINITION_PATTERN.exec(definition)?.[1].split(' | ');
};

/**
 * Resolves the array-response shape described by {@link ArrayResponseSchema},
 * or `undefined` when the definition is not a validatable array.
 *
 * Deliberately narrow. A primitive element (`string[]`) has no generated schema
 * to compose from, and a nested array (`Item[][]`) is left alone rather than
 * guessed at — both keep their current unvalidated output.
 *
 * @param toValueRef Maps the element name to the identifier its schema value is
 *   bound to at the call site (`Error` is emitted as `ErrorSchema`).
 * @param output The schemas output, which picks the library the array is
 *   composed with, and for Effect the wrapper of the installed major. Zod when
 *   left out.
 */
export const getArrayResponseSchema = (
  imports: readonly { name: string }[],
  definition: string | undefined,
  toValueRef: (typeName: string) => string = (typeName) => typeName,
  output?: SchemaOutput,
): ArrayResponseSchema | undefined => {
  if (definition === undefined) return undefined;

  const elementNames = getArrayElementNames(definition);
  // Every element needs a generated schema: a primitive member (`Item | string`)
  // has none, so the whole array keeps its current unvalidated output.
  if (elementNames === undefined || !areSchemaNames(elementNames, imports)) {
    return undefined;
  }

  const library = (output && getSchemaLibrary(output)) ?? 'zod';
  const members = elementNames.map((name) => toValueRef(name));
  const item =
    members.length === 1 ? members[0] : composeUnion(members, library, output);
  const outputTypes = elementNames.map((name) => getSchemaOutputTypeRef(name));
  return {
    elementNames,
    schemaRef:
      composeEffectArray(item, output) ??
      `${ARRAY_CONSTRUCTORS[library]}(${item})`,
    outputTypeRef:
      outputTypes.length === 1
        ? `${outputTypes[0]}[]`
        : `(${outputTypes.join(' | ')})[]`,
  };
};

/** A `oneOf`/`anyOf` of named schemas, with the parse expression to emit. */
export interface UnionSchema {
  /** Member schema names, e.g. `['Cat', 'Dog']`, to promote to value imports. */
  memberNames: string[];
  /** Expression to call `.parse` on, e.g. `zod.union([Cat, Dog])`. */
  schemaRef: string;
  /** Declared type of the parsed value, e.g. `CatOutput | DogOutput`. */
  outputTypeRef: string;
}

/**
 * Resolves a union of named schemas (`Cat | Dog`) as {@link UnionSchema}, or
 * `undefined` when the definition is anything else. As in an array, a member
 * without a generated schema (`Cat | null`) leaves the union unvalidated.
 *
 * The parameters are those of {@link getArrayResponseSchema}.
 */
export const getUnionSchema = (
  imports: readonly { name: string }[],
  definition: string,
  toValueRef: (typeName: string) => string,
  output: SchemaOutput,
): UnionSchema | undefined => {
  if (!UNION_DEFINITION_PATTERN.test(definition)) return undefined;
  const memberNames = definition.split(' | ');
  const library = getSchemaLibrary(output);
  if (!library || !areSchemaNames(memberNames, imports)) return undefined;

  const union = composeUnion(
    memberNames.map((name) => toValueRef(name)),
    library,
    output,
  );
  return {
    memberNames,
    schemaRef: library === 'effect' ? wrapEffectSchema(union, output) : union,
    outputTypeRef: memberNames
      .map((name) => getSchemaOutputTypeRef(name))
      .join(' | '),
  };
};

/**
 * Module specifier for the `zod` namespace import that composed array
 * expressions reference. Mini ships its constructors from a separate entry
 * point, and only the functional `zod.array(...)` form exists there — which is
 * why the composed expression is built that way rather than as `Item.array()`.
 */
export const getZodNamespaceImportSource = (
  override?: NormalizedOverrideOutput,
): string => (override?.zod.variant === 'mini' ? 'zod/mini' : 'zod');

/** The namespace import a composed `zod.array(...)` expression requires. */
export const getZodNamespaceImport = (override?: NormalizedOverrideOutput) => ({
  name: 'zod',
  values: true,
  namespaceImport: true,
  importPath: getZodNamespaceImportSource(override),
});

/** The namespace import a composed array expression requires. */
export const getSchemaNamespaceImport = (
  output: Pick<NormalizedOutputOptions, 'schemas'> & {
    override?: NormalizedOverrideOutput;
  },
) => {
  switch (getSchemaLibrary(output)) {
    case 'valibot': {
      return {
        name: 'valibot',
        values: true,
        namespaceImport: true,
        importPath: 'valibot',
      };
    }
    case 'effect': {
      return {
        name: 'Schema',
        alias: EFFECT_NAMESPACE,
        values: true,
        importPath: 'effect',
      };
    }
    default: {
      return getZodNamespaceImport(output.override);
    }
  }
};
