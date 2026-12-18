/**
 * The extensions Orval's content mapper maps when a tsconfig `contentMappers`
 * entry sets none. Keep in step with `typescript.contentMapper.extensions` in
 * the package.json.
 */
export const DEFAULT_CONTENT_MAPPER_EXTENSIONS = [
  '.openapi.yaml',
  '.openapi.yml',
] as const;
