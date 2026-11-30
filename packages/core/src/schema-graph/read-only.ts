import type {
  ContextSpec,
  OpenApiNonBooleanSchemaObject,
  OpenApiSchemaObject,
} from '../types';
import { isObject, isSchemaNullable, isString } from '../utils/assertion';
import type { SchemaDirection } from './ref-policy';
import { getLocalRefTarget, getRef } from './refs';
import { ALTERNATIVE_KEYS } from './schema-keys';
import {
  hasProperties,
  isNonBoolean,
  toCanonicalNullable,
} from './schema-type';

type IsHidden = (schema: OpenApiSchemaObject | undefined) => boolean;

interface DirectionalReferences {
  resolve: (ref: string) => OpenApiSchemaObject | undefined;
  project: (ref: string) => string;
  isProjectedEmpty: (ref: string) => boolean;
  markProjectedEmpty: (schema: OpenApiNonBooleanSchemaObject) => void;
}

const hiddenKeys = (
  schema: OpenApiNonBooleanSchemaObject,
  isHidden: IsHidden,
  references?: DirectionalReferences,
  seen?: Set<string>,
): string[] => {
  const properties = isObject(schema.properties) ? schema.properties : {};
  const keys = Object.entries(properties)
    .filter(([, property]) => isHidden(property))
    .map(([key]) => key);
  for (const member of Array.isArray(schema.allOf) ? schema.allOf : []) {
    if (isNonBoolean(member)) {
      keys.push(...hiddenKeys(member, isHidden, references, seen));
    }
  }
  const ref = references && getRef(schema);
  if (references && ref && !seen?.has(ref)) {
    seen ??= new Set<string>();
    seen.add(ref);
    const target = references.resolve(ref);
    if (isNonBoolean(target)) {
      keys.push(...hiddenKeys(target, isHidden, references, seen));
    }
  }
  return keys;
};

const declaresContent = (schema: OpenApiNonBooleanSchemaObject): boolean =>
  hasProperties(schema) ||
  (Array.isArray(schema.allOf) && schema.allOf.length > 0);

const isEmptied = (
  before: OpenApiSchemaObject | undefined,
  after: OpenApiSchemaObject,
): boolean =>
  isNonBoolean(before) &&
  isNonBoolean(after) &&
  declaresContent(before) &&
  !declaresContent(after) &&
  !after.oneOf &&
  !after.anyOf &&
  !after.additionalProperties;

// Null stays accepted when the schema, or an allOf member now dropped, allowed it.
const wasNullable = (
  before: OpenApiNonBooleanSchemaObject,
  after: OpenApiNonBooleanSchemaObject,
): boolean =>
  isSchemaNullable(after) ||
  (Array.isArray(before.allOf) ? before.allOf : []).some(
    (member) => isNonBoolean(member) && isSchemaNullable(member),
  );

// An emptied object would be an open dictionary, so it is closed instead.
const closeIfEmptied = (
  before: OpenApiNonBooleanSchemaObject,
  after: OpenApiNonBooleanSchemaObject,
): OpenApiNonBooleanSchemaObject =>
  isEmptied(before, after)
    ? {
        ...after,
        type: wasNullable(before, after) ? ['object', 'null'] : 'object',
        additionalProperties: false,
      }
    : after;

const strip = (
  input: OpenApiNonBooleanSchemaObject,
  inherited: ReadonlySet<string>,
  isHidden: IsHidden,
  keepProperties = false,
  references?: DirectionalReferences,
): OpenApiNonBooleanSchemaObject => {
  const schema = toCanonicalNullable(input);
  const hidden = new Set([
    ...inherited,
    ...hiddenKeys(schema, isHidden, references),
  ]);
  // Hidden keys are also hidden from the `required` of sibling members.
  const nested = (
    member: OpenApiSchemaObject,
    shared: ReadonlySet<string> = new Set(),
  ): OpenApiSchemaObject =>
    isNonBoolean(member)
      ? closeIfEmptied(
          member,
          strip(member, shared, isHidden, keepProperties, references),
        )
      : member;
  const result: OpenApiNonBooleanSchemaObject = { ...schema };
  const ref = getRef(schema);
  if (references && ref) result.$ref = references.project(ref);

  if (isObject(schema.properties)) {
    result.properties = Object.fromEntries(
      Object.entries(schema.properties)
        .filter(([, property]) => keepProperties || !isHidden(property))
        .map(([key, property]) => [key, nested(property)]),
    );
  }
  if (Array.isArray(schema.required)) {
    result.required = schema.required.filter((key) => !hidden.has(key));
  }
  if (schema.items) result.items = nested(schema.items);
  if (schema.additionalProperties) {
    result.additionalProperties = nested(schema.additionalProperties);
  }
  if (references) {
    if (schema.unevaluatedProperties) {
      result.unevaluatedProperties = nested(schema.unevaluatedProperties);
    }
    if (Array.isArray(schema.prefixItems)) {
      result.prefixItems = schema.prefixItems.map((member) => nested(member));
    }
    if (isObject(schema.$defs)) {
      result.$defs = Object.fromEntries(
        Object.entries(schema.$defs).map(([key, member]) => [
          key,
          nested(member),
        ]),
      );
    }
    if (schema.discriminator?.mapping) {
      const mapping = Object.fromEntries(
        Object.entries(schema.discriminator.mapping).map(([tag, target]) => [
          tag,
          isString(target) ? references.project(target) : target,
        ]),
      );
      result.discriminator = { ...schema.discriminator, mapping };
    }
  }
  for (const key of ALTERNATIVE_KEYS) {
    const members = schema[key];
    if (Array.isArray(members)) {
      result[key] = members.map((member) => nested(member, hidden));
    }
  }
  if (Array.isArray(schema.allOf)) {
    // A member left with nothing is dropped, as it would be an open object.
    const members = schema.allOf.map((member) =>
      isNonBoolean(member)
        ? strip(member, hidden, isHidden, keepProperties, references)
        : member,
    );
    const kept = members.filter((member, index) => {
      if (isEmptied(schema.allOf?.[index], member)) return false;
      const ref = getRef(member);
      return !(
        references &&
        ref &&
        (members.length > 1 || hasProperties(schema)) &&
        isNonBoolean(member) &&
        !declaresContent(member) &&
        references.isProjectedEmpty(ref)
      );
    });
    if (kept.length > 0) result.allOf = kept;
    else delete result.allOf;
  }
  return result;
};

/**
 * A schema without the properties its direction must not carry: read-only ones
 * for a request, write-only ones for a response. They are also removed from
 * `required`, in nested objects and composition members too.
 */
export const omitDirectional = (
  schema: OpenApiNonBooleanSchemaObject,
  direction: SchemaDirection,
  references?: DirectionalReferences,
): OpenApiNonBooleanSchemaObject => {
  const stripped = strip(
    schema,
    new Set(),
    (property) => hasDirectionalFlag(property, direction, references?.resolve),
    false,
    references,
  );
  const closed = closeIfEmptied(schema, stripped);
  if (closed !== stripped) references?.markProjectedEmpty(closed);
  return closed;
};

/**
 * A schema whose `writeOnly` properties are optional, also those that reference
 * a `writeOnly` schema, directly or through a one-member `allOf`. A component constant is shared by requests and
 * responses, and a response leaves those properties out.
 */
export const relaxWriteOnly = (
  schema: OpenApiNonBooleanSchemaObject,
  context: ContextSpec,
): OpenApiNonBooleanSchemaObject => {
  const isWriteOnly: IsHidden = (property) =>
    hasDirectionalFlag(property, 'writeOnly', (ref) => {
      const target = getLocalRefTarget(ref, context);
      return isObject(target)
        ? (target as OpenApiNonBooleanSchemaObject)
        : undefined;
    });
  return strip(schema, new Set(), isWriteOnly, true);
};

const hasDirectionalFlag = (
  property: OpenApiSchemaObject | undefined,
  direction: SchemaDirection,
  resolve: DirectionalReferences['resolve'] | undefined,
): boolean => {
  if (!resolve) return isNonBoolean(property) && property[direction] === true;
  const pending = [property];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!isNonBoolean(current)) continue;
    if (current[direction] === true) return true;
    // A single-member annotation wrapper may also have its own $ref in 3.1.
    if (Array.isArray(current.allOf) && current.allOf.length === 1) {
      pending.push(current.allOf[0]);
    }
    const ref = getRef(current);
    if (ref && !seen.has(ref)) {
      seen.add(ref);
      pending.push(resolve(ref));
    }
  }
  return false;
};
