import type { ContextSpec, OpenApiNonBooleanSchemaObject } from '@orval/core';

import type {
  generateZodValidationSchemaDefinition,
  ZodSchemaRules,
} from '../schema-definition';

/** What a type case of the generator reads. */
export interface CaseInput {
  schema: OpenApiNonBooleanSchemaObject;
  context: ContextSpec;
  name: string;
  path: string;
  strict: boolean;
  isZodV4: boolean;
  rules: ZodSchemaRules | undefined;
  useReusableSchemas: boolean;
  urlEncoded: boolean;
  inlinedRefs: string[];
  constNameRegistry: Record<string, number>;
  /** The suffix that keeps the constant names of this schema unique. */
  constsCounterValue: string;
  /**
   * The generator, for the schemas nested in this one. Passed in because the
   * case files cannot import it without an import cycle.
   */
  generate: typeof generateZodValidationSchemaDefinition;
}

/** What a type case of the generator sets for the post-processing. */
export interface CaseOutput {
  decodesDate?: boolean;
  isEncodedBlob?: boolean;
  isConstLiteral?: boolean;
  formatTypeTransform?: string;
}
