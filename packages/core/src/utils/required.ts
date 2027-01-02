import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { stringList } from '../schema-graph/schema-keys';
import type { OpenApiReferenceObject, OpenApiSchemaObject } from '../types';
import { isObject } from './assertion';

/**
 * Read a schema object's `required` keyword.
 *
 * Some generators emit `required: true` on a schema that carries a `$ref`,
 * borrowing the boolean that belongs on the request body object. Spreading that
 * boolean fails with `required ?? [] is not iterable`, which says nothing about
 * the document. Report the offending schema and the expected shape instead. The
 * document is not rewritten: a boolean carries no property names, so there is
 * nothing to recover from it. (#3719)
 *
 * @param schema - Schema whose `required` keyword to read.
 * @param name - Label for the offending schema, used in the error message.
 */
export function getRequiredKeys(schema: OpenApiSchemaObject, name: string) {
  if (isBooleanJsonSchema(schema)) return [];

  const required = schema.required as unknown;

  if (required === undefined) return [];
  // oxlint-disable-next-line typescript/no-unsafe-return
  if (Array.isArray(required)) return required;

  throw new Error(
    `Invalid OpenAPI document: schema "${name}" has \`required: ${JSON.stringify(
      required,
    )}\`, but a schema object's \`required\` must be an array of property names. A boolean \`required\` belongs on the request body object or on a parameter, not on the schema it references.`,
  );
}

/** The keys a schema requires that its own `properties` do not declare. */
export function getUndeclaredRequiredKeys(
  schema: Record<string, unknown>,
): string[] {
  const properties = isObject(schema.properties) ? schema.properties : {};
  return stringList(schema.required).filter(
    (key) => !Object.hasOwn(properties, key),
  );
}

/**
 * The keys that a schema, or a member of its `allOf`, `oneOf` or `anyOf` at any
 * depth, declares without requiring them itself. `resolve` follows the `$ref`
 * of a member.
 */
export function getOptionalKeys(
  schema: object,
  resolve: (
    member: OpenApiSchemaObject | OpenApiReferenceObject,
  ) => object | undefined,
): Set<string> {
  const keys = new Set<string>();
  // A set also walks the members that are added to it during the loop.
  const schemas = new Set<object>([schema]);
  for (const current of schemas) {
    const { properties, required, allOf, oneOf, anyOf } = current as Record<
      string,
      unknown
    >;
    if (isObject(properties)) {
      const ownRequired = stringList(required);
      for (const key of Object.keys(properties)) {
        if (!ownRequired.includes(key)) keys.add(key);
      }
    }
    for (const member of [allOf, oneOf, anyOf].flatMap((members) =>
      Array.isArray(members)
        ? (members as (OpenApiSchemaObject | OpenApiReferenceObject)[])
        : [],
    )) {
      const resolved = resolve(member);
      if (resolved) schemas.add(resolved);
    }
  }
  return keys;
}

/** The schema with `keys` required as well. */
export function withRequiredKeys<T extends object>(
  schema: T & { required?: unknown },
  keys: string[],
): T {
  return keys.length === 0
    ? schema
    : {
        ...schema,
        required: [...new Set([...stringList(schema.required), ...keys])],
      };
}
