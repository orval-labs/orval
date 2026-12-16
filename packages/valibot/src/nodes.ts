import type { OpenApiSchemaObject } from '@orval/core';

/**
 * Typed intermediate tree between the schema walk and the renderer. Only kinds
 * the renderer knows are emitted, so nothing in the document picks a `v.*`.
 */

type ObjectMode = 'object' | 'strictObject' | 'looseObject';

// A list rather than a record, so a key such as `__proto__` is just data.
export interface ValibotEntry {
  key: string;
  value: ValibotNode;
}

export interface ObjectSchema {
  kind: 'object';
  mode: ObjectMode;
  entries: ValibotEntry[];
}

interface ObjectWithRestSchema {
  kind: 'objectWithRest';
  entries: ValibotEntry[];
  rest: ValibotNode;
}

interface VariantSchema {
  kind: 'variant';
  key: string;
  options: ValibotNode[];
}

export type ValibotSchema =
  | {
      kind:
        | 'never'
        | 'unknown'
        | 'string'
        | 'number'
        | 'boolean'
        | 'null'
        | 'file';
    }
  // `value` and `values` are JavaScript source of the literals.
  | { kind: 'literal'; value: string }
  | { kind: 'picklist'; values: string[] }
  | { kind: 'array'; item: ValibotNode }
  | { kind: 'record'; value: ValibotNode }
  | ObjectSchema
  | ObjectWithRestSchema
  | { kind: 'union' | 'intersect'; members: ValibotNode[] }
  | VariantSchema
  // A reusable component schema, by the name of its constant.
  | { kind: 'ref'; name: string };

export type FlagActionKind =
  | 'integer'
  | 'isoDate'
  | 'isoTimestamp'
  | 'email'
  | 'url'
  | 'uuid'
  | 'ipv4'
  | 'ipv6'
  | 'base64'
  // Types the output of a readOnly array as readonly, as the models do.
  | 'readonly';

type ValueActionKind =
  | 'minValue'
  | 'gtValue'
  | 'maxValue'
  | 'ltValue'
  | 'multipleOf'
  | 'minLength'
  | 'maxLength';

export type ValibotAction =
  | { kind: FlagActionKind }
  | { kind: ValueActionKind; value: string }
  // `native` emits `v.minCodePoints`/`v.maxCodePoints` (valibot 1.5), else
  // an equivalent `v.check` that every 1.x release runs.
  | { kind: 'minCodePoints' | 'maxCodePoints'; value: string; native: boolean }
  | { kind: 'regex'; pattern: string }
  | { kind: 'describe'; text: string }
  | { kind: 'toDate' }
  // A `formatType` `decode` call on the wire string, the TypeScript type it
  // returns, and the generation error for an intersection member, where it
  // can't run.
  | { kind: 'decode'; call: string; output: string; intersectionError: string };

export interface ValibotNode {
  schema: ValibotSchema;
  actions: ValibotAction[];
  nullable: boolean;
  optional: boolean;
  defaultValue?: string;
}

export interface BaseSchema {
  schema: ValibotSchema;
  actions: ValibotAction[];
}

export type ChildGenerator = (
  member: OpenApiSchemaObject | undefined,
  isRequired?: boolean,
  // Names the member in the path of what is reported about it.
  segment?: string,
  // Set on the members of a `type` array, whose parent checks fixed values.
  typeListMember?: boolean,
) => ValibotNode;

export const plainNode = (schema: ValibotSchema): ValibotNode => ({
  schema,
  actions: [],
  nullable: false,
  optional: false,
});

export const plainBase = (schema: ValibotSchema): BaseSchema => ({
  schema,
  actions: [],
});
