import {
  callFormatTypeFunction,
  type ContextSpec,
  getCustomFormatType,
  getFormatTypeConfig,
  getEnumMembers,
  getFormatTypeError,
  getUnionMemberContext,
  isBoolean,
  isDateFormatType,
  isObject,
  isSchemaNullable,
  isString,
  jsStringLiteralEscape,
  type OpenApiNonBooleanSchemaObject,
  type OpenApiSchemaObject,
  toJsLiteral,
  getRef,
  getCompositionKeys,
  getMultiTypes,
  hasProperties,
  isNonBoolean,
  type ResolvedType,
  resolveType,
  toCanonicalNullable,
  tryResolveRefSchema,
  withoutOuterAnnotations,
} from '@orval/core';

import { generateComposition, type RefResolver } from './composition';
import {
  INT32_MAX,
  INT32_MIN,
  numberActions,
  patternActions,
  sizeActions,
  stringBase,
  supportsValibotCodePoints,
} from './constraints';
import {
  noticeOnce,
  unsupportedOnly,
  useUnsupportedModeOf,
  warnOnce,
} from './logger';
import {
  type BaseSchema,
  type ChildGenerator,
  plainBase,
  plainNode,
  type ValibotAction,
  type ValibotEntry,
  type ValibotNode,
  type ValibotSchema,
} from './nodes';
import { joinPath } from './path';
import { isReusableSchemasEnabled, resolveComponentName } from './refs';
import {
  reportIgnoredKeywords,
  reportUncheckedConstraints,
  reportUncheckedEncoding,
  reportUncheckedFormat,
} from './unsupported';

export interface SchemaRules {
  required?: boolean;
  // Form bodies are serialized as strings, so a binary field stays a string.
  urlEncoded?: boolean;
  // Where the schema sits, named in what is reported about it.
  path?: string;
  // A member of a `type` array: the parent checked its fixed values.
  typeListMember?: boolean;
}

// A required key without a property gets the additional properties type.
const undeclaredEntries = (
  keys: string[],
  additional: OpenApiNonBooleanSchemaObject | undefined,
  child: ChildGenerator,
): ValibotEntry[] => {
  if (keys.length === 0) return [];
  const { default: _default, ...withoutDefault } = additional ?? {};
  const value = child(
    additional ? withoutDefault : undefined,
    true,
    'additionalProperties',
  );
  return keys.map((key) => ({ key, value }));
};

const generateObject = (
  schema: OpenApiNonBooleanSchemaObject,
  child: ChildGenerator,
  strict: boolean,
): ValibotSchema => {
  const properties = isObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const additional = schema.additionalProperties;
  const typedAdditional =
    isNonBoolean(additional) && Object.keys(additional).length > 0
      ? additional
      : undefined;
  const isOpen =
    additional === true ||
    (isNonBoolean(additional) && Object.keys(additional).length === 0);

  const requiredKeys = new Set(required);
  const declared = Object.keys(properties).map((key): ValibotEntry => ({
    key,
    value: child(properties[key], requiredKeys.has(key), key),
  }));
  const undeclared = undeclaredEntries(
    [...requiredKeys].filter(
      (key) => isString(key) && !Object.hasOwn(properties, key),
    ),
    typedAdditional,
    child,
  );
  const entries = [...declared, ...undeclared];

  if (entries.length > 0) {
    if (typedAdditional) {
      return {
        kind: 'objectWithRest',
        entries,
        rest: child(typedAdditional, true, 'additionalProperties'),
      };
    }
    const isDictionary = declared.length === 0 && additional !== false;
    return {
      kind: 'object',
      mode:
        isOpen || isDictionary
          ? 'looseObject'
          : strict
            ? 'strictObject'
            : 'object',
      entries,
    };
  }
  if (typedAdditional) {
    return {
      kind: 'record',
      value: child(typedAdditional, true, 'additionalProperties'),
    };
  }
  if (additional === false) {
    return {
      kind: 'object',
      mode: strict ? 'strictObject' : 'object',
      entries: [],
    };
  }
  return { kind: 'record', value: plainNode({ kind: 'unknown' }) };
};

const generateConst = (value: unknown): BaseSchema | undefined => {
  if (value === null) return plainBase({ kind: 'null' });
  return isString(value) || typeof value === 'number' || isBoolean(value)
    ? plainBase({ kind: 'literal', value: toJsLiteral(value) })
    : undefined;
};

const hasStructuredMember = (values: unknown): boolean =>
  Array.isArray(values) &&
  values.some((value) => isObject(value) || Array.isArray(value));

const generateEnum = (
  schema: OpenApiNonBooleanSchemaObject,
  nullable: boolean,
): BaseSchema => {
  // `getEnumMembers` dedupes and drops non-primitive members: the document
  // is untrusted and an array or object member must never reach the output.
  const values = getEnumMembers(schema)
    .map((member) => member.value)
    .filter((value) => value !== null);
  if (values.length === 0) {
    return plainBase({ kind: nullable ? 'null' : 'never' });
  }
  if (values.length === 1) {
    return plainBase({ kind: 'literal', value: toJsLiteral(values[0]) });
  }
  if (values.every((value) => isString(value) || typeof value === 'number')) {
    return plainBase({
      kind: 'picklist',
      values: values.map((value) => toJsLiteral(value)),
    });
  }
  return plainBase({
    kind: 'union',
    members: values.map((value) =>
      plainNode({ kind: 'literal', value: toJsLiteral(value) }),
    ),
  });
};

const generateArray = (
  schema: OpenApiNonBooleanSchemaObject,
  child: ChildGenerator,
  path: string | undefined,
): BaseSchema => {
  if ('prefixItems' in schema) {
    warnOnce(
      '`prefixItems` is not supported yet, the tuple is validated as an array of unknown.',
      path,
    );
    return plainBase({ kind: 'array', item: child(undefined) });
  }
  return plainBase({ kind: 'array', item: child(schema.items, true, 'items') });
};

const generateByType = (
  schema: OpenApiNonBooleanSchemaObject,
  type: ResolvedType,
  child: ChildGenerator,
  strict: boolean,
  urlEncoded: boolean,
  path: string | undefined,
): BaseSchema => {
  switch (type) {
    case 'array': {
      return generateArray(schema, child, path);
    }
    case 'null': {
      return plainBase({ kind: 'null' });
    }
    case 'string': {
      return stringBase(schema, urlEncoded);
    }
    case 'number':
    case 'integer': {
      return {
        schema: { kind: 'number' },
        actions: type === 'integer' ? [{ kind: 'integer' }] : [],
      };
    }
    case 'boolean': {
      return plainBase({ kind: 'boolean' });
    }
    case 'object': {
      return plainBase(generateObject(schema, child, strict));
    }
    default: {
      if (hasProperties(schema)) {
        return plainBase(generateObject(schema, child, strict));
      }
      reportUncheckedConstraints(schema, path);
      return plainBase({ kind: 'unknown' });
    }
  }
};

const generateBase = (
  schema: OpenApiNonBooleanSchemaObject,
  child: ChildGenerator,
  strict: boolean,
  nullable: boolean,
  urlEncoded: boolean,
  path: string | undefined,
  resolveRef?: RefResolver,
): BaseSchema => {
  const constant = generateConst(schema.const);
  if (constant) return constant;
  if (schema.const !== undefined) {
    warnOnce(
      '`const` with an object or array value is not supported, it is not validated.',
      path,
    );
  }

  const composition = generateComposition(schema, child, path, resolveRef);
  if (composition) return composition;

  const type = resolveType(schema);
  const types = getMultiTypes(schema);
  if (types.length > 1) {
    const bare = withoutOuterAnnotations(schema);
    return plainBase({
      kind: 'union',
      members: types.map((t) =>
        child({ ...bare, type: t }, true, undefined, true),
      ),
    });
  }

  if (hasStructuredMember(schema.enum)) {
    warnOnce('`enum` with object or array members is not validated.', path);
  } else if (schema.enum && type !== 'array' && type !== 'null') {
    return generateEnum(schema, nullable);
  }
  return generateByType(schema, type, child, strict, urlEncoded, path);
};

// The model types an array readonly only when it has `items`.
const hasReadonlyModel = (
  schema: OpenApiNonBooleanSchemaObject,
  override: ContextSpec['output']['override'],
): boolean =>
  schema.readOnly === true &&
  schema.items !== undefined &&
  schema.items !== false &&
  !('prefixItems' in schema) &&
  !override.suppressReadonlyModifier;

// What a `decode` function returns, which TypeScript can only name for a
// function referenced by name. The configured type may need an import that
// the module doesn't have.
const decodedType = (decode: string): string =>
  /^[\w$.]+$/.test(decode) ? `ReturnType<typeof ${decode}>` : 'unknown';

const generateActions = (
  schema: OpenApiNonBooleanSchemaObject,
  base: BaseSchema,
  context: ContextSpec,
  path: string | undefined,
): ValibotAction[] => {
  const { kind } = base.schema;
  const { override } = context.output;
  const formatType =
    kind === 'string' ? getCustomFormatType(schema, override) : undefined;
  if (formatType && !formatType.decode) {
    throw getFormatTypeError(
      schema.format,
      formatType,
      'Valibot schemas need `decode`',
    );
  }
  return [
    ...base.actions,
    ...(kind === 'number'
      ? numberActions(
          schema,
          path,
          override.valibot.unsupported === 'error' &&
            schema.format === 'int32' &&
            base.actions.some((action) => action.kind === 'integer'),
        )
      : []),
    // A transformation such as `v.readonly()` stops the pipe once the value
    // has an issue. Placed before the size checks, it keeps the value typed
    // when only a size check fails, so an enclosing union reports that issue.
    ...(kind === 'array' && hasReadonlyModel(schema, override)
      ? [{ kind: 'readonly' } as const]
      : []),
    ...(kind === 'string' || kind === 'array'
      ? sizeActions(kind, schema, supportsValibotCodePoints(context))
      : []),
    ...(kind === 'string' && isString(schema.pattern)
      ? patternActions(schema.pattern, path)
      : []),
    // The transform runs after every check, which expect the string.
    ...(kind === 'string' && isDateFormatType(schema.format, override)
      ? [{ kind: 'toDate' } as const]
      : []),
    ...(formatType?.decode
      ? [
          {
            kind: 'decode',
            call: callFormatTypeFunction(formatType.decode, 'value'),
            output: decodedType(formatType.decode),
            // A transformed member would not merge with its siblings.
            intersectionError: getFormatTypeError(
              schema.format,
              formatType,
              "Valibot schemas can't convert it inside allOf",
            ).message,
          } as const,
        ]
      : []),
    ...(isString(schema.description) && schema.description
      ? [
          {
            kind: 'describe',
            text: `'${jsStringLiteralEscape(schema.description)}'`,
          } as const,
        ]
      : []),
  ];
};

const isNullable = (schema: OpenApiNonBooleanSchemaObject): boolean => {
  const hasNullMember = [
    ...(Array.isArray(schema.oneOf) ? schema.oneOf : []),
    ...(Array.isArray(schema.anyOf) ? schema.anyOf : []),
  ].some((member) => isNonBoolean(member) && member.type === 'null');
  return (
    isSchemaNullable(schema) && resolveType(schema) !== 'null' && !hasNullMember
  );
};

// `v.null()` and a union holding it already accept null.
const acceptsNull = (schema: ValibotSchema): boolean =>
  schema.kind === 'null' ||
  (schema.kind === 'union' &&
    schema.members.some((member) => member.schema.kind === 'null'));

// `false` is `{ not: {} }`, which nothing satisfies.
const isNever = (schema: OpenApiSchemaObject | undefined): boolean =>
  schema === false ||
  (isNonBoolean(schema) &&
    isObject(schema.not) &&
    Object.keys(schema.not).length === 0);

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

// The only type, besides `null`, when it is a number.
const numberType = (
  schema: OpenApiNonBooleanSchemaObject,
): 'number' | 'integer' | undefined => {
  const types = Array.isArray(schema.type)
    ? getMultiTypes(schema)
    : [schema.type];
  const [type] = types;
  return types.length === 1 && (type === 'number' || type === 'integer')
    ? type
    : undefined;
};

const matchesType = (value: unknown, type: unknown): boolean => {
  switch (type) {
    case 'string': {
      return isString(value);
    }
    case 'number': {
      return typeof value === 'number';
    }
    case 'integer': {
      return Number.isInteger(value);
    }
    case 'boolean': {
      return isBoolean(value);
    }
    case 'null': {
      return value === null;
    }
    case 'array': {
      return Array.isArray(value);
    }
    case 'object': {
      return isObject(value) && !Array.isArray(value);
    }
    default: {
      return true;
    }
  }
};

// Checks the enum or const, else the type; other keywords are trusted. An enum
// is generated as its values whatever the type says.
const fitsSchema = (
  value: unknown,
  schema: OpenApiNonBooleanSchemaObject,
): boolean => {
  if (value === null && isSchemaNullable(schema)) return true;
  const same = (other: unknown) =>
    JSON.stringify(other) === JSON.stringify(value);
  if (schema.const !== undefined) return same(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.some(same);
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const declared = types.filter((type) => type !== undefined);
  return (
    declared.length === 0 || declared.some((type) => matchesType(value, type))
  );
};

// valibot parses the default with the schema it wraps, so a default the schema
// rejects is left out, or every value without the key fails. .NET writes a
// `double` default as a string such as `"NaN"`, which is read as a number.
const generateDefault = (
  schema: OpenApiNonBooleanSchemaObject,
  hasInt32Range: boolean,
): string | undefined => {
  const value = schema.default;
  const type = numberType(schema);
  const isPlainNumber =
    type !== undefined &&
    schema.enum === undefined &&
    schema.const === undefined;
  if (!isPlainNumber || !(isString(value) || typeof value === 'number')) {
    if (fitsSchema(value, schema)) return toJsLiteral(value);
    noticeOnce(
      `The default ${JSON.stringify(value)} does not fit its schema, it is left out.`,
    );
    return undefined;
  }
  const parsed =
    isString(value) && !JSON_NUMBER.test(value.trim())
      ? Number.NaN
      : Number(value);
  const fits =
    Number.isFinite(parsed) &&
    (type === 'number' || Number.isInteger(parsed)) &&
    (!hasInt32Range || (parsed >= INT32_MIN && parsed <= INT32_MAX));
  if (fits) return String(parsed);
  noticeOnce(
    Number.isFinite(parsed) && hasInt32Range && Number.isInteger(parsed)
      ? `The default "${String(value)}" is outside the int32 range, it is left out.`
      : `The default "${String(value)}" does not fit a ${type}, it is left out.`,
  );
  return undefined;
};

// The schema a `$ref` member stands for, so `oneOf` can tell referenced
// alternatives apart.
const refResolver =
  (context: ContextSpec): RefResolver =>
  (member) => {
    const ref = getRef(member);
    const target =
      ref === undefined ? undefined : tryResolveRefSchema(ref, context);
    return isNonBoolean(target) ? target : undefined;
  };

// Siblings of a `$ref` apply next to it, so they are generated as an `allOf`
// with the reference as a member.
const generateReference = (
  schema: OpenApiNonBooleanSchemaObject,
  ref: string,
  context: ContextSpec,
  strict: boolean,
  rules: SchemaRules | undefined,
): ValibotNode => {
  const { $ref: _ref, ...siblings } = schema;
  if (Object.values(siblings).every((value) => value === undefined)) {
    return {
      ...plainNode({ kind: 'ref', name: resolveComponentName(ref, context) }),
      optional: !(rules?.required ?? false),
    };
  }
  const members = siblings.allOf ?? [];
  return generateValibotValidationSchemaDefinition(
    { ...siblings, allOf: [{ $ref: ref }, ...members] },
    context,
    strict,
    rules,
  );
};

export const generateValibotValidationSchemaDefinition = (
  schemaInput: OpenApiSchemaObject | undefined,
  context: ContextSpec,
  strict: boolean,
  rules?: SchemaRules,
): ValibotNode => {
  useUnsupportedModeOf(context);
  const required = rules?.required ?? false;
  const urlEncoded = rules?.urlEncoded ?? false;

  const never = isNever(schemaInput);
  if (!isNonBoolean(schemaInput) || never) {
    return {
      ...plainNode({ kind: never ? 'never' : 'unknown' }),
      optional: !required,
    };
  }

  const ref = getRef(schemaInput);
  if (ref !== undefined && isReusableSchemasEnabled(context)) {
    return generateReference(schemaInput, ref, context, strict, rules);
  }

  const schema = toCanonicalNullable(schemaInput);
  const nullable = isNullable(schema);
  const defaultValue =
    schema.default === undefined
      ? undefined
      : generateDefault(
          schema,
          context.output.override.valibot.unsupported === 'error' &&
            schema.format === 'int32' &&
            numberType(schema) === 'integer',
        );
  const hasDefault = defaultValue !== undefined;
  // The string member of a `type: [...]` union keeps the format unmapped.
  const isUnion = getMultiTypes(schema).length > 1;
  const path = rules?.path;
  const child: ChildGenerator = (
    member,
    isRequired = true,
    segment,
    typeListMember,
  ) => {
    const memberPath = joinPath(path, segment);
    if (!isUnion || !isNonBoolean(member) || member.type !== 'string') {
      return generateValibotValidationSchemaDefinition(
        member,
        context,
        strict,
        {
          required: isRequired,
          urlEncoded,
          path: memberPath,
          typeListMember,
        },
      );
    }
    const memberContext = getUnionMemberContext(context, schema.format);
    // An unmapped `binary` format would check a `File`, not the string the
    // member is typed as.
    const isUnmappedBinary =
      memberContext !== context && member.format === 'binary';
    return generateValibotValidationSchemaDefinition(
      isUnmappedBinary ? { ...member, format: undefined } : member,
      memberContext,
      strict,
      { required: isRequired, urlEncoded, path: memberPath, typeListMember },
    );
  };

  const composedFormatType =
    getCompositionKeys(schema).length > 0
      ? getCustomFormatType(schema, context.output.override)
      : undefined;
  if (composedFormatType) {
    throw getFormatTypeError(
      schema.format,
      composedFormatType,
      "Valibot schemas can't convert it next to allOf/oneOf/anyOf",
    );
  }

  // A fixed value renders as a literal without the range, so one outside it
  // is reported rather than accepted. A `type` array is checked here, not in
  // its members, and not when it lists `number`, which takes the value.
  const declaredTypes: unknown[] = Array.isArray(schema.type)
    ? schema.type
    : [schema.type];
  if (
    schema.format === 'int32' &&
    !rules?.typeListMember &&
    declaredTypes.includes('integer') &&
    !declaredTypes.includes('number')
  ) {
    const fixed: unknown[] = [
      ...(Array.isArray(schema.enum) ? (schema.enum as unknown[]) : []),
      ...(schema.const === undefined ? [] : [schema.const]),
    ];
    for (const value of fixed) {
      if (
        typeof value === 'number' &&
        (value < INT32_MIN || value > INT32_MAX)
      ) {
        unsupportedOnly(
          `\`${schema.const === value ? 'const' : 'enum'}\` value ${String(value)} is outside the int32 range.`,
          path,
        );
      }
    }
  }

  reportIgnoredKeywords(schema, path);
  reportUncheckedFormat(
    schema,
    path,
    getFormatTypeConfig(schema.format, context.output.override) !== undefined,
  );
  reportUncheckedEncoding(schema, path);
  const base = generateBase(
    schema,
    child,
    strict,
    nullable,
    urlEncoded,
    path,
    refResolver(context),
  );

  return {
    schema: base.schema,
    actions: generateActions(schema, base, context, path),
    nullable: nullable && !acceptsNull(base.schema),
    optional: !hasDefault && !required,
    defaultValue,
  };
};
