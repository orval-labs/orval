import { builder } from './route';

export type {
  ZodMetaArgs,
  ZodParamsContext,
  ZodParamsInjection,
  ZodValidationSchemaDefinition,
} from './ir';
export { dereference } from './dereference';
export {
  predefinedZodFormats,
  type RequestSchemaNames,
} from './schema-helpers';
export {
  mergeRefinementImports,
  parseZodValidationSchemaDefinition,
} from './render';
export { generateZodValidationSchemaDefinition } from './schema-definition';
export { loosensRequiredKeys } from './zod3-input';
export {
  builder,
  generateFormDataZodSchema,
  generateZod,
  generateZodSections,
  getFormatTypeZodImports,
  getMixedResponseMediaType,
  getZodDependencies,
  hasResponseSchema,
  isObjectResponseSchema,
  parseParameters,
} from './route';

export {
  assertZodTarget,
  getZodImportSource,
  getZodTypeName,
  isZodVersionV4,
  lacksZodExactOptional,
  resolveIsZodV4,
  supportsZodXor,
} from './compatible-v4';

export { getRefCycle } from './circular-refs';

export { getDecodeAllOfHelper } from './zod-intersection-workaround';

export {
  renderZodBrand,
  renderZodExport,
  type ZodExportBlock,
} from './export-emitter';

export default builder;
