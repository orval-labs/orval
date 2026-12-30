import { resolveObject } from '../resolvers/object';
import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  OpenApiSchemaObject,
  ResReqTypesValue,
} from '../types';
import { isInlineSchema, isStringLikeSchema } from '../utils';
import { isBinaryResponseType } from './response';

type OpenApiSchema = NonNullable<ResReqTypesValue['originalSchema']>;

export type SchemaKind = 'string' | 'binary' | 'other';

const isBinarySchema = (schema: OpenApiSchemaObject) =>
  isBinaryResponseType({ contentType: '', originalSchema: schema });

export interface SchemaVisits {
  /** The schemas that contain the current one. */
  open: Set<OpenApiSchemaObject>;
  /**
   * The results so far. A result that left out an open schema holds only while
   * that schema is open.
   */
  known: Map<
    OpenApiSchemaObject,
    { kind: SchemaKind | undefined; leftOut: ReadonlySet<OpenApiSchemaObject> }
  >;
}

/**
 * Whether orval types the schema as a string (or a union of strings) or as a
 * `Blob`. `undefined` when the schema does not name a type, such as
 * `{ maxLength: 10 }`. As in the generated types, a `type` settles it alone,
 * then a `const`, then an `enum`, then the composed schemas.
 */
export const getSchemaKind = (
  schemaOrRef: ResReqTypesValue['originalSchema'],
  context: ContextSpec,
  /** Pass one for several calls, so that each schema is read once. */
  visits: SchemaVisits = { open: new Set(), known: new Map() },
  /** Collects the open schemas that the result leaves out. */
  leftOutByParent = new Set<OpenApiSchemaObject>(),
): SchemaKind | undefined => {
  if (schemaOrRef === undefined) return;
  const resolved = isInlineSchema(schemaOrRef)
    ? undefined
    : resolveRef<OpenApiSchemaObject>(schemaOrRef, context);
  const schema = resolved ? resolved.schema : schemaOrRef;
  if (typeof schema !== 'object') return;
  const targetName = resolved?.imports.at(-1)?.schemaName;
  const targetSchema = targetName
    ? context.spec.components?.schemas?.[targetName]
    : undefined;
  const visitKey =
    typeof targetSchema === 'object'
      ? targetSchema
      : resolved && typeof schemaOrRef === 'object'
        ? (schemaOrRef as OpenApiSchemaObject)
        : schema;
  // A schema that contains itself adds nothing on the second visit.
  if (visits.open.has(visitKey)) {
    leftOutByParent.add(visitKey);
    return;
  }
  if (isBinarySchema(schema)) return 'binary';

  if (schema.type !== undefined) {
    if (!isStringLikeSchema(schema)) return 'other';
    // A nullable string that allows `null` alone is typed as `null`.
    if (
      schema.const === null ||
      (Array.isArray(schema.enum) &&
        schema.enum.length > 0 &&
        schema.enum.every((value) => value === null))
    ) {
      return 'other';
    }
    // `useDates` and `formatType` give some formats another type.
    const { value } = resolveObject({
      schema: { type: 'string', format: schema.format },
      context,
    });
    return value === 'string' ? 'string' : 'other';
  }
  if (schema.const !== undefined) {
    return typeof schema.const === 'string' ? 'string' : 'other';
  }
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.filter((value) => value !== null);
    return values.length > 0 &&
      values.every((value) => typeof value === 'string')
      ? 'string'
      : 'other';
  }
  if (schema.properties || schema.additionalProperties || schema.items) {
    return 'other';
  }

  const known = visits.known.get(visitKey);
  if (known && [...known.leftOut].every((other) => visits.open.has(other))) {
    for (const other of known.leftOut) leftOutByParent.add(other);
    return known.kind;
  }

  const leftOut = new Set<OpenApiSchemaObject>();
  const getKinds = (schemas: OpenApiSchema[] = []) =>
    schemas.map((member) => getSchemaKind(member, context, visits, leftOut));
  // Every branch must have the type. `null` keeps a string a string.
  const getUnionKind = (schemas: OpenApiSchema[] = []) => {
    const kinds = new Set(
      getKinds(
        schemas.filter(
          (member) => typeof member !== 'object' || member.type !== 'null',
        ),
      ),
    );
    return kinds.size > 1 ? 'other' : [...kinds][0];
  };
  visits.open.add(visitKey);
  const kinds = new Set(
    [
      ...getKinds(schema.allOf),
      getUnionKind(schema.oneOf),
      getUnionKind(schema.anyOf),
    ].filter((kind) => kind !== undefined),
  );
  visits.open.delete(visitKey);

  const kind = kinds.size > 1 ? 'other' : [...kinds][0];
  // A schema that left itself out keeps that in `leftOut`: its result holds
  // for this visit only, not inside another schema of the same cycle.
  visits.known.set(visitKey, { kind, leftOut });
  for (const other of leftOut) leftOutByParent.add(other);
  return kind;
};
