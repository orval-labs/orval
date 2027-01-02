import {
  type BoundRefinement,
  camel,
  type OpenApiSchemaObject,
  safeNumericConstraint,
} from '@orval/core';

import { dereference } from '../dereference';
import type { ZodValidationSchemaDefinition } from '../ir';
import { getItemContext } from '../json-input';
import { joinPath } from '../unsupported';
import type { CaseInput, CaseOutput } from './state';

export const generateTupleCase = (
  {
    schema,
    context,
    name,
    path,
    strict,
    isZodV4,
    rules,
    useReusableSchemas,
    urlEncoded,
    inlinedRefs,
    constNameRegistry,
    generate,
  }: CaseInput,
  functions: [string, unknown][],
): CaseOutput => {
  /**
   *
   * > 10.3.1.1. prefixItems
   * > The value of "prefixItems" MUST be a non-empty array of valid JSON Schemas.
   * >
   * > Validation succeeds if each element of the instance validates against the schema at the same position, if any.
   * > This keyword does not constrain the length of the array. If the array is longer than this keyword's value,
   * > this keyword validates only the prefix of matching length.
   * >
   * > This keyword produces an annotation value which is the largest index to which this keyword applied a subschema.
   * > The value MAY be a boolean true if a subschema was applied to every index of the instance, such as is produced by the "items" keyword.
   * > This annotation affects the behavior of "items" and "unevaluatedItems".
   * >
   * > Omitting this keyword has the same assertion behavior as an empty array.
   */
  if (schema.prefixItems) {
    const prefixItems = Array.isArray(schema.prefixItems)
      ? schema.prefixItems
      : [];

    if (prefixItems.length > 0) {
      const minItems =
        safeNumericConstraint(schema.minItems, 'minItems') ?? null;
      const maxItems =
        safeNumericConstraint(schema.maxItems, 'maxItems') ?? null;
      const items = prefixItems
        .slice(0, Math.max(0, maxItems ?? prefixItems.length))
        .map((item, idx) => {
          const itemPath = joinPath(path, `prefixItems[${idx}]`);
          return generate(
            dereference(item, context, itemPath),
            getItemContext(context, schema.items, item),
            camel(`${name}-${idx}-item`),
            strict,
            isZodV4,
            {
              required: true,
              path: itemPath,
              inlinedRefs,
              constNameRegistry,
              useReusableSchemas,
              schemaExtension: rules?.schemaExtension,
              urlEncoded,
            },
          );
        });
      const tupleFunctions: ZodValidationSchemaDefinition['functions'] = [
        ['tuple', items],
      ];

      const hasRest =
        !!schema.items && (maxItems === null || maxItems > prefixItems.length);
      if (hasRest) {
        // only add zod.rest() if number of tuple elements can exceed provided prefixItems:
        tupleFunctions.push([
          'rest',
          generate(
            schema.items as OpenApiSchemaObject | undefined,
            getItemContext(context, schema.items),
            camel(`${name}-item`),
            strict,
            isZodV4,
            {
              required: true,
              path: joinPath(path, 'items'),
              inlinedRefs,
              constNameRegistry,
              useReusableSchemas,
              schemaExtension: rules?.schemaExtension,
              urlEncoded,
            },
          ),
        ]);
      }

      // Each shorter tuple ends before the rest schema applies.
      const shortest = Math.max(
        0,
        Math.ceil(
          minItems ?? (items.length < prefixItems.length ? 0 : items.length),
        ),
      );
      if (shortest < items.length) {
        const shorterTuples = Array.from<
          unknown,
          ZodValidationSchemaDefinition
        >({ length: items.length - shortest }, (_, index) => ({
          functions: [['tuple', items.slice(0, shortest + index)]],
          consts: [],
        }));
        functions.push([
          'anyOf',
          [...shorterTuples, { functions: tupleFunctions, consts: [] }],
        ]);
      } else {
        functions.push(...tupleFunctions);
      }

      // The tuple variants already enforce bounds within the prefix.
      const minLength = (minItems ?? 0) > items.length ? minItems : null;
      const maxLength = hasRest ? maxItems : null;
      if (minLength !== null || maxLength !== null) {
        const lengthRefinement: BoundRefinement = {
          callable: (values: readonly unknown[]) =>
            (minLength === null || values.length >= minLength) &&
            (maxLength === null || values.length <= maxLength),
          options: 'Tuple length is outside the allowed bounds',
          bindings: { minLength, maxLength },
        };
        functions.push(['refine', lengthRefinement]);
      }
    }
  }
  return {};
};
