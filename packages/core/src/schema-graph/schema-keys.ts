import { isObject, isString } from '../utils/assertion';

/** The strings of a list, or none when the value is not a list. */
export const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => isString(item)) : [];

/** Keywords whose arrays hold the member schemas of a composition. */
export const COMPOSITION_KEYS = ['allOf', 'oneOf', 'anyOf'] as const;

/** Composition keywords whose members are alternatives. */
export const ALTERNATIVE_KEYS = ['oneOf', 'anyOf'] as const;

/** The members of a composition keyword, none when it is not a list. */
export const membersOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** Whether minProperties can only be satisfied by one of the declared keys. */
export function requiresDeclaredProperty(
  schema: Record<string, unknown>,
): boolean {
  return (
    schema.minProperties === 1 &&
    schema.additionalProperties === false &&
    schema.$ref === undefined &&
    (schema.type === undefined ||
      schema.type === 'object' ||
      (Array.isArray(schema.type) && schema.type.includes('object'))) &&
    isObject(schema.properties) &&
    Object.keys(schema.properties).length > 0 &&
    !(
      isObject(schema.patternProperties) &&
      Object.keys(schema.patternProperties).length > 0
    ) &&
    stringList(schema.required).length === 0 &&
    schema.enum === undefined &&
    schema.const === undefined &&
    (schema.anyOf === undefined || !getRequiredOnlyAnyOf(schema))
  );
}

/** The required keys of each alternative when the parent defines their shape. */
export function getRequiredOnlyAnyOf(
  schema: Record<string, unknown>,
): string[][] | undefined {
  const { type, properties } = schema;
  const members = membersOf(schema.anyOf);
  if (
    (type !== undefined && type !== 'object') ||
    !isObject(properties) ||
    members.length === 0 ||
    schema.allOf !== undefined ||
    schema.oneOf !== undefined ||
    schema.discriminator !== undefined ||
    schema.$ref !== undefined ||
    schema.enum !== undefined ||
    schema.const !== undefined
  ) {
    return undefined;
  }

  const alternatives: string[][] = [];
  for (const member of members) {
    if (
      !isObject(member) ||
      Object.keys(member).length !== 1 ||
      !Array.isArray(member.required) ||
      member.required.length === 0 ||
      !member.required.every(isString) ||
      !member.required.every((key) => Object.hasOwn(properties, key))
    ) {
      return undefined;
    }
    alternatives.push(member.required);
  }
  return alternatives;
}

/** The members of every composition keyword of a schema. */
export const compositionMembers = (
  schema: Record<string, unknown>,
): unknown[] => COMPOSITION_KEYS.flatMap((key) => membersOf(schema[key]));

export type CompositionKey = (typeof COMPOSITION_KEYS)[number];

export const isCompositionKey = (key: string): key is CompositionKey =>
  COMPOSITION_KEYS.some((candidate) => candidate === key);

// Keywords whose values are data, not schemas.
const DATA_KEYS: ReadonlySet<string> = new Set([
  'default',
  'example',
  'examples',
  'enum',
  'const',
]);

/** Whether a keyword holds literal data that must not be read as a schema. */
export const isDataKey = (key: string): boolean =>
  DATA_KEYS.has(key) || key.startsWith('x-');

// Siblings of a `$ref` that only describe it. Any other sibling changes what
// the schema accepts, which a shared constant cannot follow.
export const ANNOTATION_KEYS: ReadonlySet<string> = new Set([
  'description',
  'title',
  'summary',
  'example',
  'examples',
  'deprecated',
  'externalDocs',
]);

/** Whether a schema holds a `$ref` and annotations only. */
export const hasOnlyAnnotations = (schema: Record<string, unknown>): boolean =>
  Object.entries(schema).every(
    ([key, value]) =>
      key === '$ref' ||
      value === undefined ||
      ANNOTATION_KEYS.has(key) ||
      key.startsWith('x-'),
  );
