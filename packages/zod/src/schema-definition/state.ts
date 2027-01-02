import type {
  ContextSpec,
  OpenApiNonBooleanSchemaObject,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
  SchemaExtension,
} from '@orval/core';

import type {
  DateTimeOptions,
  TimeOptions,
  ZodValidationSchemaDefinition,
} from '../ir';

/** The options of `generateZodValidationSchemaDefinition`. */
export interface ZodSchemaRules {
  required?: boolean;
  /**
   * Set on the members of a `type` array: the parent already checked its
   * `format` and `contentEncoding` against every type.
   */
  formatChecked?: boolean;
  /**
   * Set for the members of a `type` array. The default rarely fits every
   * type, so it goes on the union, but `schemaExtension` still sees it.
   */
  defaultOnUnion?: boolean;
  /**
   * Required keys inherited from sibling `allOf` members. Per JSON Schema /
   * OpenAPI 3.1, a `required` array in one `allOf` member applies to
   * properties contributed by ANY member, so it is collected at the `allOf`
   * level and applied here. Consumed at THIS object level only — never
   * forwarded into nested property schemas, so a deeper object sharing a key
   * name is unaffected. (#3171)
   */
  additionalRequired?: string[];
  /**
   * `$ref`s that this schema is inlined from, to apply `additionalRequired` or
   * to merge with strict siblings. Forwarded to every nested schema, and kept
   * named if met again, as inlining them once more would never end. (#4402)
   */
  inlinedRefs?: string[];
  /**
   * Set in strict mode when sibling schemas apply to the same object. A `$ref`
   * whose strict schema would reject the siblings' keys is inlined there, so
   * the schemas can merge.
   */
  hasStrictSiblings?: boolean;

  schemaExtension?: SchemaExtension;
  /** The schema `schemaExtension` sees, when keywords were dropped from it. */
  extensionSchema?: OpenApiNonBooleanSchemaObject;

  dateTimeOptions?: DateTimeOptions;
  timeOptions?: TimeOptions;
  /**
   * Override schemas for properties at THIS level only.
   * Not passed to nested schemas. Used by form-data for file type handling.
   */
  propertyOverrides?: Record<string, ZodValidationSchemaDefinition>;
  /**
   * Internal registry to keep generated const names unique within a single
   * schema generation tree without leaking suffixes across unrelated top-level
   * schemas.
   */
  constNameRegistry?: Record<string, number>;
  /**
   * When true, plain `$ref`s into `#/components/schemas/*` emit a `namedRef`
   * placeholder instead of being inlined.
   */
  useReusableSchemas?: boolean;
  /**
   * When true, suppress File/Blob coercion for binary string fields anywhere
   * in the tree (`format: binary` / `contentMediaType: application/octet-stream`),
   * keeping them as `string`. Set for `application/x-www-form-urlencoded` bodies,
   * which serialize via URLSearchParams (string-only) — mirrors core's
   * `formDataContext.urlEncoded` handling in getScalar (#1624). Threaded into
   * every recursive call so nested/array/composed fields are covered too.
   */
  urlEncoded?: boolean;
  /**
   * When true (and `isZodV4`), the top-level (named component) schema emits a
   * `.meta({ id, description?, deprecated? })` instead of `.describe(...)`.
   * Set ONLY for top-level component-schema generation — recursive calls omit
   * it, so nested schemas keep `.describe()` and never get a duplicate `id`.
   */
  emitMeta?: boolean;
  /**
   * Where the schema sits, named in `unsupported` errors: the place it is
   * used (defaults to `name`), then the chain of properties down to it.
   */
  path?: string;
}

/** Signature of `generateZodValidationSchemaDefinition` for nested case calls. */
export type GenerateZodSchemaDefinition = (
  schemaInput: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  context: ContextSpec,
  name: string,
  strict: boolean,
  isZodV4: boolean,
  rules?: ZodSchemaRules,
) => ZodValidationSchemaDefinition;

/** What a type case of the generator reads. */
export interface CaseInput {
  schema: OpenApiNonBooleanSchemaObject;
  context: ContextSpec;
  name: string;
  path: string;
  strict: boolean;
  isZodV4: boolean;
  rules: ZodSchemaRules | undefined;
  useReusableSchemas: boolean;
  urlEncoded: boolean;
  inlinedRefs: string[];
  constNameRegistry: Record<string, number>;
  /** The suffix that keeps the constant names of this schema unique. */
  constsCounterValue: string;
  /**
   * The generator, for the schemas nested in this one. Passed in because the
   * case files cannot import it without an import cycle.
   */
  generate: GenerateZodSchemaDefinition;
}

/** What a type case of the generator sets for the post-processing. */
export interface CaseOutput {
  decodesDate?: boolean;
  isEncodedBlob?: boolean;
  isConstLiteral?: boolean;
  formatTypeTransform?: string;
}
