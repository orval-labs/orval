import {
  type ContextSpec,
  encodeJsonPointerSegment,
  getCustomFormatType,
  getRefInfo,
  isComponentRef,
  isEmptySchemaObject,
  isObject,
  type OpenApiSchemaObject,
  resolveValue,
  type ZodCoerceType,
} from '@orval/core';

import type { ReusableSchemaEntry } from './reusable-schemas';

type SchemaNode = Record<string, unknown>;

export interface RecursiveInputOptions {
  isZodV4: boolean;
  /** Strict objects of an `allOf` are merged, so one definition of a key wins. */
  strict?: boolean;
  coerce?: boolean | ZodCoerceType[];
  exactOptional?: boolean;
  canonicalNameByAlias?: ReadonlyMap<string, string>;
}

export interface RecursiveInput {
  schema: OpenApiSchemaObject;
  name: string;
  /** The schema itself has a default, so `undefined` is a valid input. */
  isOptional: boolean;
}

export interface RecursiveInputs {
  /** Resolves the input schemas, which are added to its spec. */
  context: ContextSpec;
  /** The input schema and type name of each recursive schema, by its name. */
  byName: ReadonlyMap<string, RecursiveInput>;
  /** The recursive schema each input type is written next to. */
  ownerOf: ReadonlyMap<string, string>;
}

const COMPOSITION_KEYS = ['allOf', 'anyOf', 'oneOf'] as const;
const VALUE_KEYS = ['items', 'additionalProperties'] as const;
const SCHEMAS_PREFIX = '#/components/schemas/';

const isUnknown = (schema: unknown) =>
  schema === true || isEmptySchemaObject(schema);

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/**
 * Derives a schema for the input side of each recursive schema, so that the
 * model generator can write the type a caller passes to `parse`. It differs
 * from the output type: a key with a default is optional, a coerced value is
 * `unknown`, and keys and formats keep their wire form. Where the input cannot
 * be expressed as a schema it becomes `unknown`, which any input satisfies.
 */
export const createRecursiveInputs = (
  entries: readonly ReusableSchemaEntry[],
  baseContext: ContextSpec,
  {
    isZodV4,
    strict = false,
    coerce = false,
    exactOptional = false,
    canonicalNameByAlias,
  }: RecursiveInputOptions,
): RecursiveInputs => {
  // Zod validates every integer as a number (#4390). The resolver caches
  // objects regardless of `useBigInt`, so no call may differ in it.
  const context: ContextSpec = {
    ...baseContext,
    output: {
      ...baseContext.output,
      override: { ...baseContext.output.override, useBigInt: false },
    },
  };
  const { override } = context.output;
  const inputContext: ContextSpec = {
    ...context,
    optionalAcceptsUndefined: !exactOptional,
    output: {
      ...context.output,
      override: {
        ...override,
        namingConvention: {
          ...override.namingConvention,
          properties: undefined,
        },
        // The output type already declares the enum objects.
        enumGenerationType: 'union',
      },
    },
  };
  const schemas = (context.spec.components?.schemas ?? {}) as Record<
    string,
    OpenApiSchemaObject
  >;
  const canonicalName = (name: string) =>
    canonicalNameByAlias?.get(name) ?? name;

  const recursive = entries.flatMap(({ ref, name, isRecursive }) => {
    if (!isRecursive || !isComponentRef(ref)) return [];
    const key = getRefInfo(ref, context).originalName;
    const schema = Object.hasOwn(schemas, key) ? schemas[key] : undefined;
    return schema === undefined ? [] : [{ name, key, schema }];
  });

  // The names of the models that a type declares for inline objects and enums.
  const getModelNames = (
    schema: OpenApiSchemaObject,
    name: string,
    schemaContext: ContextSpec,
  ) =>
    resolveValue({ schema, name, context: schemaContext }).schemas.map(
      (model) => model.name,
    );
  const taken = new Set([
    ...Object.keys(schemas).map(
      (key) =>
        getRefInfo(`${SCHEMAS_PREFIX}${encodeJsonPointerSegment(key)}`, context)
          .name,
    ),
    ...entries.flatMap(({ name }) => [name, `${name}Output`]),
    ...recursive.flatMap(({ name, schema }) =>
      getModelNames(schema, name, context),
    ),
  ]);

  const inputKeys = new Map<string, { key: string; name: string }>();
  for (const { name, key, schema } of recursive) {
    if (canonicalName(name) !== name) continue;
    for (let attempt = 1; ; attempt++) {
      const inputKey = `${key}Input${attempt === 1 ? '' : attempt}`;
      const inputName = getRefInfo(
        `${SCHEMAS_PREFIX}${encodeJsonPointerSegment(inputKey)}`,
        context,
      ).name;
      const names = [
        inputName,
        ...getModelNames(schema, inputName, inputContext),
      ];
      if (names.some((candidate) => taken.has(candidate))) continue;
      for (const candidate of names) taken.add(candidate);
      inputKeys.set(name, { key: inputKey, name: inputName });
      break;
    }
  }

  const { useDates, formatType } = override;
  const coerces = (type: ZodCoerceType) =>
    Array.isArray(coerce) ? coerce.includes(type) : coerce;
  // In Zod 3 only the `preprocess` around a coerced array widens the input.
  const isCoerced = (schema: SchemaNode): boolean => {
    const { type, format } = schema;
    return (Array.isArray(type) ? type : [type]).some((member) => {
      if (member === 'array') {
        return Array.isArray(coerce) && coerces('array');
      }
      // Enums and constants are matched as they are.
      if (!isZodV4 || 'enum' in schema || 'const' in schema) return false;
      if (member === 'integer' || member === 'number') return coerces('number');
      if (member === 'boolean') return coerces('boolean');
      if (member !== 'string') return false;
      return (
        coerces('string') ||
        (coerces('date') &&
          (!!useDates || !!formatType) &&
          (format === 'date' || format === 'date-time'))
      );
    });
  };

  const getTarget = ({ $ref }: SchemaNode): unknown =>
    typeof $ref === 'string' && isComponentRef($ref)
      ? schemas[getRefInfo($ref, context).originalName]
      : undefined;

  const some = (
    node: unknown,
    matches: (node: SchemaNode) => boolean,
    seen = new Set<unknown>(),
  ): boolean => {
    if (!isObject(node) || seen.has(node)) return false;
    seen.add(node);
    const schema = node as SchemaNode;
    return (
      matches(schema) ||
      some(getTarget(schema), matches, seen) ||
      COMPOSITION_KEYS.some((key) =>
        asArray(schema[key]).some((member) => some(member, matches, seen)),
      )
    );
  };
  const hasDefault = (node: unknown) =>
    some(node, (schema) => schema.default !== undefined);

  const hasDefaultFor = (node: unknown, key: string) =>
    some(
      node,
      ({ properties }) =>
        isObject(properties) &&
        Object.hasOwn(properties, key) &&
        hasDefault((properties as SchemaNode)[key]),
    );
  const declares = (node: unknown, key: string) =>
    some(
      node,
      ({ properties }) =>
        isObject(properties) && Object.hasOwn(properties, key),
    );
  // Whether a default makes a key optional although `member` requires it. A
  // member that declares the key without the default still rejects its absence.
  const isRelaxed = (owner: SchemaNode, member: unknown, key: string) =>
    hasDefaultFor(member, key) ||
    (hasDefaultFor(owner, key) && (strict || !declares(member, key)));
  // The type of a referenced member cannot leave out a key it requires.
  const hasRelaxedKey = (owner: SchemaNode, target: unknown) =>
    some(target, ({ required }) =>
      asArray(required).some(
        (key) =>
          typeof key === 'string' &&
          !hasDefaultFor(target, key) &&
          isRelaxed(owner, target, key),
      ),
    );

  // `owner` is the outermost composition: one member can require the key that
  // another one gives a default. `inlined` has the references replaced by their
  // targets on the way to this node.
  const toInput = (
    node: unknown,
    {
      acceptsUndefined = false,
      owner,
      inlined = new Set(),
    }: {
      acceptsUndefined?: boolean;
      owner?: SchemaNode;
      inlined?: ReadonlySet<unknown>;
    } = {},
  ): unknown => {
    if (!isObject(node)) return node;
    const schema = node as SchemaNode;
    if (
      '$dynamicRef' in schema ||
      ('$ref' in schema && '$defs' in schema) ||
      isCoerced(schema) ||
      (schema.default !== undefined && !acceptsUndefined)
    ) {
      return {};
    }

    const root = owner ?? schema;
    const input: SchemaNode = { ...schema };
    // The wire value of a custom format is a plain string.
    if (getCustomFormatType(schema, override)) {
      delete input.format;
    }
    const refTarget = getTarget(schema);
    if (owner && isObject(refTarget) && hasRelaxedKey(owner, refTarget)) {
      // A base schema can list the subtype that extends it.
      if (inlined.has(refTarget)) return {};
      const { $ref: _ref, ...siblings } = schema;
      // As in the validator, the siblings replace the keywords of the target,
      // and the keys of both `required` lists are required.
      const required = [
        ...asArray(refTarget.required),
        ...asArray(siblings.required),
      ];
      return toInput(
        { ...refTarget, ...siblings, required },
        { owner, inlined: new Set([...inlined, refTarget]) },
      );
    }
    if (typeof schema.$ref === 'string' && isComponentRef(schema.$ref)) {
      const target = inputKeys.get(
        canonicalName(getRefInfo(schema.$ref, context).name),
      );
      if (target) {
        input.$ref = `${SCHEMAS_PREFIX}${encodeJsonPointerSegment(target.key)}`;
      }
    }
    for (const key of COMPOSITION_KEYS) {
      if (Array.isArray(schema[key])) {
        input[key] = schema[key].map((member) =>
          toInput(member, { owner: root, inlined }),
        );
      }
    }
    for (const key of VALUE_KEYS) {
      if (key in schema) input[key] = toInput(schema[key], { inlined });
    }
    if (Array.isArray(schema.prefixItems)) {
      input.prefixItems = schema.prefixItems.map((item) =>
        toInput(item, { inlined }),
      );
    }
    if (isObject(schema.properties)) {
      input.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([key, property]) => [
          key,
          // Zod adds `undefined` to the type of a key with a default, which
          // `exactOptionalPropertyTypes` tells apart from an optional key.
          toInput(property, { acceptsUndefined: !exactOptional, inlined }),
        ]),
      );
    }
    if (Array.isArray(schema.required)) {
      const properties = isObject(input.properties) ? input.properties : {};
      input.required = schema.required.filter(
        (key: string) =>
          // Zod 3 makes a key whose type is `unknown` optional.
          (isZodV4 || !isUnknown(properties[key])) &&
          !isRelaxed(root, schema, key),
      );
    }
    return input;
  };

  const byName = new Map<string, RecursiveInput>();
  const ownerOf = new Map<string, string>();
  const inputSchemas: Record<string, OpenApiSchemaObject> = {};
  for (const { name, schema } of recursive) {
    const input = inputKeys.get(name);
    if (!input) continue;
    const inputSchema = toInput(schema, {
      acceptsUndefined: true,
    }) as OpenApiSchemaObject;
    byName.set(name, {
      schema: inputSchema,
      name: input.name,
      isOptional: hasDefault(schema),
    });
    ownerOf.set(input.name, name);
    inputSchemas[input.key] = inputSchema;
  }

  return {
    byName,
    ownerOf,
    context: {
      ...inputContext,
      spec: {
        ...context.spec,
        components: {
          ...context.spec.components,
          schemas: { ...schemas, ...inputSchemas },
        },
      },
    },
  };
};
