import { camel } from '@orval/core';

import { getItemContext } from '../json-input';
import { joinPath } from '../unsupported';
import type { CaseInput, CaseOutput } from './state';

export const generateArrayCase = (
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
  functions.push([
    'array',
    generate(
      // An omitted `items` allows any item, like `items: true`.
      schema.items ?? true,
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
  return {};
};
