import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';
import { keyword } from 'esutils';

import type { NamingConvention } from '../types';
import { EnumGeneration, type OpenApiSchemaObject } from '../types';
import {
  conventionName,
  isNumeric,
  jsStringEscape,
  jsStringLiteralEscape,
  sanitize,
  toJsLiteral,
} from '../utils';

type EnumConstBranch = {
  const?: SchemaEnumValue;
  enum?: SchemaEnumValue[];
  title?: string;
  type?: string | string[];
  description?: string;
  deprecated?: boolean;
};

/** Bridge type for enum values from AnyOtherAttribute-infected schema extensions */
type SchemaEnumValue = string | number | boolean | null;

/** Represents x-enumnames,... and x-enumdescriptions,... values */
type EnumMetadata = string[] | Record<string, string>;

/**
 * Normalized representation of an enum member, independent of how it was
 * authored in the OpenAPI schema (vendor extensions or `oneOf` + `const`).
 *
 * Used as the shared model for TypeScript and Zod code generation.
 */
export type EnumMember = {
  value: SchemaEnumValue;
  name?: string;
  description?: string;
  deprecated?: boolean;
};

/** An enum member whose value has not yet been checked to be a primitive. */
type RawEnumMember = Omit<EnumMember, 'value'> & { value: unknown };

/**
 * Metadata describing the type and logical structure of an enum.
 */
export interface EnumValueInfo {
  isHomogeneous: boolean;
  isBoolean: boolean;
}

interface CombinedEnumInput {
  value: string;
  isRef: boolean;
  schema: OpenApiSchemaObject | undefined;
  enumMembers?: EnumMember[];
}

interface CombinedEnumValue {
  value: string;
  valueImports: string[];
  hasNull: boolean;
}

/**
 * Map of special characters to semantic word replacements.
 *
 * Applied before naming convention transforms (PascalCase, camelCase, …) so
 * that characters which would otherwise be stripped still contribute a unique
 * segment to the generated key.  Without this, values like "created_at" and
 * "-created_at" both PascalCase to "CreatedAt", silently overwriting one
 * another in the generated const/enum object.
 *
 * Only characters that appear as leading/trailing modifiers in real-world
 * OpenAPI enums are mapped — the list is intentionally conservative to avoid
 * changing output for schemas that don't hit collisions.
 */
const ENUM_SPECIAL_CHARACTER_MAP: Record<string, string> = {
  '-': 'minus',
  '+': 'plus',
};

/**
 * Vendor extension keys used by various OpenAPI tools
 * to define custom names for enum members.
 */
const ENUM_NAME_EXTENSIONS = [
  'x-enumNames',
  'x-enumnames',
  'x-enum-varnames',
] as const;

/**
 * Vendor extension keys used to provide explicit documentation or descriptions
 * for individual enum members in OpenAPI schemas.
 */
const ENUM_DESC_EXTENSIONS = [
  'x-enumDescriptions',
  'x-enumdescriptions',
  'x-enum-descriptions',
] as const;

function getEnumNameMetadata(
  schemaObject: OpenApiSchemaObject | undefined,
): EnumMetadata | undefined {
  if (!schemaObject || isBooleanJsonSchema(schemaObject)) return undefined;

  // Find the first matching extension key present in the object
  const key = ENUM_NAME_EXTENSIONS.find((ext) => ext in schemaObject);
  return key ? (schemaObject[key] as EnumMetadata) : undefined;
}

function getEnumDescriptionMetadata(
  schemaObject: OpenApiSchemaObject | undefined,
): EnumMetadata | undefined {
  if (!schemaObject || isBooleanJsonSchema(schemaObject)) return undefined;

  const key = ENUM_DESC_EXTENSIONS.find((ext) => ext in schemaObject);
  return key ? (schemaObject[key] as EnumMetadata) : undefined;
}

function applyEnumMetadata(
  members: RawEnumMember[],
  metadata: EnumMetadata | undefined,
  key: 'name' | 'description',
) {
  if (!metadata) return;

  if (Array.isArray(metadata)) {
    metadata.forEach((value, index) => {
      if (value && members[index]) {
        members[index][key] =
          key === 'description' ? jsStringEscape(value) : value;
      }
    });

    return;
  }

  members.forEach((member) => {
    const value = metadata[String(member.value)];

    if (value) {
      member[key] = key === 'description' ? jsStringEscape(value) : value;
    }
  });
}

export function getEnumMembers(
  schemaObject: OpenApiSchemaObject | undefined,
  metadataObject: OpenApiSchemaObject | undefined = schemaObject,
): EnumMember[] {
  if (!schemaObject || isBooleanJsonSchema(schemaObject)) {
    return [];
  }

  const members = dedupeEnumMembersByValue(getRawEnumMembers(schemaObject));

  // Apply metadata from the schema first as the fallback.
  applyEnumMetadata(members, getEnumNameMetadata(schemaObject), 'name');

  applyEnumMetadata(
    members,
    getEnumDescriptionMetadata(schemaObject),
    'description',
  );

  // Metadata from the outer object (e.g. a query parameter) takes precedence.
  if (metadataObject !== schemaObject) {
    applyEnumMetadata(members, getEnumNameMetadata(metadataObject), 'name');

    applyEnumMetadata(
      members,
      getEnumDescriptionMetadata(metadataObject),
      'description',
    );
  }

  return members.filter((member): member is EnumMember =>
    isSchemaEnumValue(member.value),
  );
}

/**
 * Generates the implementation of an enum from normalized enum members.
 */
export function getEnumImplementation(
  members: EnumMember[],
  options: {
    enumGenerationType: EnumGeneration;
    enumNamingConvention?: NamingConvention | undefined;
  },
): string {
  if (options.enumGenerationType === EnumGeneration.UNION) {
    return getEnumUnion(members);
  }
  const assignmentOperator =
    options.enumGenerationType === EnumGeneration.CONST ? ':' : '=';
  const membersWithoutNull = getEnumMembersWithoutNull(members);
  // A native enum rejects a numeric name such as '15', the key 1.5 gets once
  // its decimal point is dropped. Object keys accept it, so the const form
  // keeps the keys it always had.
  const keepDecimalPoint = options.enumGenerationType === EnumGeneration.ENUM;

  const disambiguate =
    !!options.enumNamingConvention &&
    new Set(
      membersWithoutNull.map((member) =>
        deriveEnumKey(
          member.value,
          options.enumNamingConvention,
          false,
          keepDecimalPoint,
        ),
      ),
    ).size < membersWithoutNull.length;

  let result = '';

  // Detect keys that collide across different value types (e.g. string '1'
  // vs number 1, or string 'true' vs boolean true — both stringify to the
  // same key).  For collided keys, prefix with the value type (#4028).
  const derivedKeys = membersWithoutNull.map((member) =>
    member.name
      ? member.name
      : deriveEnumKey(
          member.value,
          options.enumNamingConvention,
          disambiguate,
          keepDecimalPoint,
        ),
  );
  const keyCounts = new Map<string, number>();
  for (const k of derivedKeys) {
    keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
  }

  const usedKeys = new Set<string>();
  // Reserve every explicit name up front: a generated key must also avoid the
  // names of members that come after it.
  const explicitNames = new Set<string>(
    membersWithoutNull.flatMap((member) => (member.name ? [member.name] : [])),
  );

  for (let i = 0; i < membersWithoutNull.length; i++) {
    const member = membersWithoutNull[i];
    const value = stringifyEnumValue(member.value);

    const comment = getEnumMemberComment(member);

    let rawKey = member.name ? member.name : derivedKeys[i];

    // Disambiguate type collisions by prefixing the runtime type name.
    // Only apply when the key does NOT already carry a type prefix
    // (e.g. NUMBER_ from toNumberKey).  For those, compute a fresh key
    // from the raw string representation instead of stacking prefixes.
    if (!member.name && (keyCounts.get(rawKey) ?? 0) > 1) {
      const typePrefix =
        typeof member.value === 'string'
          ? 'STRING_'
          : typeof member.value === 'boolean'
            ? 'BOOLEAN_'
            : '';
      if (typePrefix) {
        const fresh = deriveEnumKey(
          member.value,
          options.enumNamingConvention,
          disambiguate,
          keepDecimalPoint,
        );
        // Strip any existing NUMBER_/STRING_ prefix before re-prefixing,
        // but preserve PLUS_/MINUS_ sign modifiers to keep keys unique.
        const stripped = fresh.replace(/^(NUMBER|BOOLEAN)_/, '');
        rawKey = `${typePrefix}${stripped}`;
      }
    }

    // A type-prefixed key can still collide with an explicit member name
    // (e.g. values ['STRING_1', '1', 1]).  Append a numeric suffix until
    // the key is unique.  An explicit name is kept as it is the first time;
    // a repeat of it belongs to a different value, so it needs a suffix too.
    if (!member.name || usedKeys.has(rawKey)) {
      let candidate = rawKey;
      let suffix = 2;
      while (usedKeys.has(candidate) || explicitNames.has(candidate)) {
        candidate = `${rawKey}_${suffix++}`;
      }
      rawKey = candidate;
    }
    usedKeys.add(rawKey);

    // Native enums do not allow quoted string literals as keys in standard TS syntax,
    // but object literals do. Choose key representation safely.
    const formattedKey = keyword.isIdentifierNameES5(rawKey)
      ? rawKey
      : `'${jsStringLiteralEscape(rawKey)}'`;

    result += `${comment}  ${formattedKey}${assignmentOperator} ${value},\n`;
  }

  return result;
}

export function getEnum(
  enumMembers: EnumMember[],
  enumName: string,
  nullable: boolean,
  enumGenerationType: EnumGeneration,
  enumNamingConvention?: NamingConvention,
) {
  if (enumGenerationType === EnumGeneration.CONST) {
    return getTypeConstEnum(
      enumMembers,
      enumName,
      nullable,
      enumNamingConvention,
    );
  }

  if (enumGenerationType === EnumGeneration.ENUM) {
    return getNativeEnum(enumMembers, enumName, enumNamingConvention);
  }

  return getUnion(enumMembers, enumName);
}

/**
 * Whether a reference to the enum generated by `getEnum` has to add `| null`
 * itself. The const type alias already carries it, and a union carries it when
 * `null` is one of its members, but a native `enum` cannot hold `null` (#4203).
 */
export function isEnumReferenceMissingNull(
  enumMembers: EnumMember[],
  nullable: boolean,
  enumGenerationType: EnumGeneration,
): boolean {
  if (!nullable || enumGenerationType === EnumGeneration.CONST) {
    return false;
  }

  if (enumGenerationType === EnumGeneration.ENUM) {
    return true;
  }

  return !enumMembers.some((member) => member.value === null);
}

/**
 * Checks whether any enum member has a name, description, or deprecation metadata.
 */
export function hasEnumMetadata(members: EnumMember[]): boolean {
  return members.some(
    (member) => member.name !== undefined || member.description !== undefined,
  );
}

export function getEnumValueInfo(members: EnumMember[]): EnumValueInfo {
  const firstValue = members[0]?.value;
  const firstType = typeof firstValue;

  return {
    isHomogeneous: members.every((member) => typeof member.value === firstType),
    isBoolean:
      members.length > 0 &&
      members.every((member) => typeof member.value === 'boolean'),
  };
}

export function getEnumUnion(enumMembers: EnumMember[]) {
  return enumMembers.map(({ value }) => stringifyEnumValue(value)).join(' | ');
}

/**
 * Builds the runtime value for a combined enum.
 *
 * Each input represents an individually resolved enum branch. Inline branches
 * are normalized into enum members so their names, descriptions, and
 * deprecation metadata can be preserved in the generated enum object.
 *
 * Referenced enum branches keep the existing spread and import behavior.
 */
export function getCombinedEnumValue(
  inputs: CombinedEnumInput[],
): CombinedEnumValue {
  const membersByInput = inputs.map((input) => ({
    input,
    members: getEnumMembers(input.schema),
  }));

  const members = membersByInput.flatMap(({ input, members }) =>
    input.isRef ? [] : members,
  );

  const hasNull = membersByInput.some(({ input, members }) => {
    if (input.value === 'null' || input.value.includes('| null')) {
      return true;
    }

    return members.some((member) => member.value === null);
  });

  const hasAnnotatedInlineEnum =
    inputs.every((input) => !input.isRef) && hasEnumMetadata(members);

  if (hasAnnotatedInlineEnum) {
    return {
      value: `{
${getEnumImplementation(dedupeEnumMembersByValueAndName(members), {
  enumGenerationType: EnumGeneration.CONST,
})}} as const`,
      valueImports: [],
      hasNull,
    };
  }

  const valueImports: string[] = [];

  const addValueImport = (name: string) => {
    if (!valueImports.includes(name)) {
      valueImports.push(name);
    }
  };

  if (inputs.length === 1) {
    const input = inputs[0];

    if (input.isRef) {
      const refName = stripNullUnion(input.value);

      if (isSpreadableEnumRef(input.schema, refName)) {
        addValueImport(refName);

        return {
          value: refName,
          valueImports,
          hasNull,
        };
      }

      return {
        value: `{${buildInlineEnum(input.schema)}} as const`,
        valueImports,
        hasNull,
      };
    }

    return {
      value: `{${buildInlineEnum(input.schema)}} as const`,
      valueImports,
      hasNull,
    };
  }

  // Inline branches can repeat a value (`type: ['string', 'integer']` gives
  // each type the whole enum) or derive the same key (`'1'` and `1`), so key
  // their members together, once per value, instead of branch by branch.
  if (inputs.every((input) => !input.isRef)) {
    return {
      value: `{${getEnumImplementation(dedupeEnumMembersByValue(members), {
        enumGenerationType: EnumGeneration.CONST,
      })}} as const`,
      valueImports,
      hasNull,
    };
  }

  const enums = inputs
    .map((input) => {
      if (input.isRef) {
        const refName = stripNullUnion(input.value);

        if (isSpreadableEnumRef(input.schema, refName)) {
          addValueImport(refName);
          return `...${refName},`;
        }

        return buildInlineEnum(input.schema);
      }

      return buildInlineEnum(input.schema);
    })
    .join('');

  return {
    value: `{${enums}} as const`,
    valueImports,
    hasNull,
  };
}

function getEnumMembersFromBranches(
  schemaObject: OpenApiSchemaObject | undefined,
  seen = new Set<object>(),
): EnumMember[] {
  // A spec cannot express a branch that contains itself, but a spec object
  // built or mutated in memory can. Stop on a real cycle rather than at an
  // arbitrary depth, so deeply nested acyclic compositions stay complete.
  if (
    !schemaObject ||
    isBooleanJsonSchema(schemaObject) ||
    seen.has(schemaObject)
  ) {
    return [];
  }
  seen.add(schemaObject);

  const branches = [
    ...(schemaObject.oneOf ?? []),
    ...(schemaObject.anyOf ?? []),
  ] as EnumConstBranch[];

  const members: EnumMember[] = [];

  for (const branch of branches) {
    if (hasConst(branch)) {
      members.push({
        value: branch.const,
        name: branch.title || undefined,
        description: branch.description
          ? jsStringEscape(branch.description)
          : undefined,
        deprecated: branch.deprecated === true ? true : undefined,
      });
      continue;
    }

    const enumValues = getSchemaEnumValues(branch.enum);

    members.push(
      ...enumValues.map((value) => ({
        value,
      })),
    );

    const isNullBranch =
      branch.type === 'null' ||
      (Array.isArray(branch.type) && branch.type.includes('null'));

    if (isNullBranch) {
      members.push({
        value: null,
      });
    }

    // `type: 'null'` (or `type: ['null']`) admits no value but `null`, so a
    // nested composition under it cannot contribute anything else. A branch
    // that allows other types still can, so keep walking multi-type arrays.
    const isNullOnlyBranch =
      branch.type === 'null' ||
      (Array.isArray(branch.type) &&
        branch.type.length > 0 &&
        branch.type.every((type) => type === 'null'));

    // A branch can itself be a composition, e.g. the redundant but valid
    // `anyOf: [{anyOf: [{enum}, {null}]}, {null}]` emitted by some generators.
    // Without descending, only the outer `{type: 'null'}` is collected and the
    // generated const ends up empty. Only walk branches that contributed no
    // members of their own: an annotated `const`/`enum` branch keeps its own
    // metadata. See #3951.
    if (enumValues.length === 0 && !isNullOnlyBranch) {
      const nestedBranch = branch as OpenApiSchemaObject;
      if (
        !isBooleanJsonSchema(nestedBranch) &&
        (nestedBranch.oneOf || nestedBranch.anyOf)
      ) {
        members.push(...getEnumMembersFromBranches(nestedBranch, seen));
      }
    }
  }

  return dedupeEnumMembersByValue(members);
}

/**
 * `enum` and `const` accept any JSON value, but only primitives can become enum
 * members. The document is untrusted, so check the runtime type rather than
 * trusting the `SchemaEnumValue` cast: an array or object member would
 * otherwise be spliced raw into the generated module.
 */
function isSchemaEnumValue(value: unknown): value is SchemaEnumValue {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  );
}

function getSchemaEnumValues(value: unknown): SchemaEnumValue[] {
  return Array.isArray(value) ? value.filter(isSchemaEnumValue) : [];
}

function getRawEnumMembers(schemaObject: OpenApiSchemaObject): RawEnumMember[] {
  if (isBooleanJsonSchema(schemaObject)) {
    return [];
  }
  if ('const' in schemaObject) {
    if (!isSchemaEnumValue(schemaObject.const)) {
      return [];
    }

    return [
      {
        value: schemaObject.const as SchemaEnumValue,
        name: schemaObject.title || undefined,
        description: schemaObject.description
          ? jsStringEscape(schemaObject.description)
          : undefined,
        deprecated: schemaObject.deprecated === true ? true : undefined,
      },
    ];
  }

  if (Array.isArray(schemaObject.enum)) {
    // Non-primitive values are dropped by `getEnumMembers` only after
    // positional `x-enumNames`/`x-enumDescriptions` are applied, so the
    // metadata stays aligned with the values that survive.
    return (schemaObject.enum as unknown[]).map((value) => ({
      value,
    }));
  }

  return getEnumMembersFromBranches(schemaObject);
}

function getEnumMembersWithoutNull(members: EnumMember[]): EnumMember[] {
  return members.filter((member) => member.value !== null);
}

const getEnumMemberComment = (member: EnumMember): string => {
  if (member.description && member.deprecated) {
    return `  /**\n   * ${member.description}\n   * @deprecated\n   */\n`;
  }

  if (member.description) {
    return `  /** ${member.description} */\n`;
  }

  if (member.deprecated) {
    return `  /** @deprecated */\n`;
  }

  return '';
};

const getTypeConstEnum = (
  enumMembers: EnumMember[],
  enumName: string,
  nullable: boolean,
  enumNamingConvention?: NamingConvention,
) => {
  let enumValue = `export type ${enumName} = typeof ${enumName}[keyof typeof ${enumName}]`;

  if (nullable) {
    enumValue += ' | null';
  }

  enumValue += ';\n';

  const implementation = getEnumImplementation(enumMembers, {
    enumGenerationType: EnumGeneration.CONST,
    enumNamingConvention: enumNamingConvention,
  });

  enumValue += '\n\n';
  enumValue += `export const ${enumName} = {\n${implementation}} as const;\n`;

  return enumValue;
};

const getNativeEnum = (
  enumMembers: EnumMember[],
  enumName: string,
  enumNamingConvention?: NamingConvention,
) => {
  const membersWithoutNull = getEnumMembersWithoutNull(enumMembers);

  const enumItems = getEnumImplementation(membersWithoutNull, {
    enumNamingConvention: enumNamingConvention,
    enumGenerationType: EnumGeneration.ENUM,
  });

  return `export enum ${enumName} {\n${enumItems}\n}`;
};

function getUnion(enumMembers: EnumMember[], enumName: string) {
  return `export type ${enumName} = ${getEnumUnion(enumMembers)};`;
}

function getEnumUnionFromSchema(schema: OpenApiSchemaObject | undefined) {
  if (!schema || isBooleanJsonSchema(schema) || !schema.enum) return '';
  const schemaEnum = schema.enum as SchemaEnumValue[];
  return schemaEnum
    .filter((val): val is Exclude<SchemaEnumValue, null> => val !== null)
    .map((val) => toJsLiteral(val))
    .join(' | ');
}

const stripNullUnion = (value: string) =>
  value.replaceAll(/\s*\|\s*null/g, '').trim();

const isSpreadableEnumRef = (
  schema: OpenApiSchemaObject | undefined,
  refName: string,
) => {
  if (!schema || isBooleanJsonSchema(schema) || !schema.enum || !refName)
    return false;
  if (!getEnumUnionFromSchema(schema)) return false;
  const type = schema.type as string | string[] | undefined;
  if (type === 'boolean' || (Array.isArray(type) && type.includes('boolean'))) {
    return false;
  }
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(refName);
};

const buildInlineEnum = (schema: OpenApiSchemaObject | undefined) => {
  return getEnumImplementation(getEnumMembers(schema), {
    enumGenerationType: EnumGeneration.CONST,
  });
};

/**
 * Replace special characters with semantic words (plus an underscore separator)
 * so that naming convention transforms (PascalCase, etc.) produce unique keys.
 *
 * The trailing underscore acts as a word boundary so that PascalCase treats the
 * replacement as a separate word: "-created_at" → "minus_created_at" → "MinusCreatedAt".
 */
function replaceSpecialCharacters(key: string): string {
  let result = '';
  for (const char of key) {
    const replacement = ENUM_SPECIAL_CHARACTER_MAP[char];
    result += replacement ? replacement + '_' : char;
  }
  return result;
}

function stringifyEnumValue(value: SchemaEnumValue): string {
  return toJsLiteral(value);
}

const toNumberKey = (value: string) => {
  if (value.startsWith('-')) {
    return `NUMBER_MINUS_${value.slice(1)}`;
  }
  if (value.startsWith('+')) {
    return `NUMBER_PLUS_${value.slice(1)}`;
  }
  return `NUMBER_${value}`;
};

/**
 * Derive the object/enum key for a single enum value.
 *
 * Handles numeric prefixes, sanitization, and optional naming convention
 * transforms.  When `disambiguate` is true, special characters (-/+) are
 * replaced with semantic words before the convention transform to prevent
 * key collisions.
 */
function deriveEnumKey(
  val: string | number | boolean | null,
  enumNamingConvention?: NamingConvention,
  disambiguate = false,
  keepDecimalPoint = false,
): string {
  let key = String(val);

  if (isNumeric(key)) {
    key = toNumberKey(key);
  } else if (keepDecimalPoint && /^[-+]?\d+\.\d+$/.test(key)) {
    key = toNumberKey(key.replace('.', '_'));
  }

  if (key.length > 1) {
    key = sanitize(key, {
      whitespace: '_',
      underscore: true,
      dash: true,
      special: true,
    });
  }

  if (enumNamingConvention) {
    if (disambiguate) {
      key = replaceSpecialCharacters(key);
    }

    key = conventionName(key, enumNamingConvention);
  }

  return key;
}

function hasConst(
  branch: EnumConstBranch,
): branch is EnumConstBranch & { const: SchemaEnumValue } {
  return 'const' in branch && isSchemaEnumValue(branch.const);
}

function dedupeEnumMembersByValue<T extends RawEnumMember>(members: T[]): T[] {
  const seen = new Set<unknown>();
  return members.filter((member) => {
    if (Number.isNaN(member.value) || seen.has(member.value)) {
      return false;
    }
    seen.add(member.value);
    return true;
  });
}

/**
 * Drops members that repeat an earlier member's value and name, as an enum
 * repeated across branches does. Two names for one value are two keys, so
 * both are kept.
 */
function dedupeEnumMembersByValueAndName(members: EnumMember[]): EnumMember[] {
  const namesByValue = new Map<unknown, Set<string | undefined>>();
  return members.filter((member) => {
    const names = namesByValue.get(member.value);
    if (names?.has(member.name)) {
      return false;
    }
    if (names) {
      names.add(member.name);
    } else {
      namesByValue.set(member.value, new Set([member.name]));
    }
    return true;
  });
}
