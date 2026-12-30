import { resolveRef } from '../resolvers/ref';
import type {
  ContextSpec,
  GetterParameters,
  OpenApiParameterObject,
  OpenApiReferenceObject,
} from '../types';
import { isInlineSchema, warnOncePerOutput } from '../utils';
import { getRefInfo, isComponentRef } from './ref';

const UNSUPPORTED_PARAMETER_LOCATIONS = new Set(['cookie', 'querystring']);

export interface GetParametersOperationContext {
  route?: string;
  verb?: string;
  operationId?: string;
}

interface GetParametersOptions {
  parameters: (OpenApiReferenceObject | OpenApiParameterObject)[];
  context: ContextSpec;
  operationContext?: GetParametersOperationContext;
}

function warnUnsupportedParameter(
  parameter: OpenApiParameterObject,
  context: ContextSpec,
  operationContext?: GetParametersOperationContext,
): void {
  const namePart = parameter.name ? ` "${parameter.name}"` : '';
  const locationParts: string[] = [];
  if (operationContext?.verb && operationContext.route) {
    locationParts.push(
      `${operationContext.verb.toUpperCase()} ${operationContext.route}`,
    );
  } else if (operationContext?.route) {
    locationParts.push(operationContext.route);
  }
  if (operationContext?.operationId) {
    locationParts.push(`(${operationContext.operationId})`);
  }
  const target =
    locationParts.length > 0 ? ` in ${locationParts.join(' ')}` : '';
  warnOncePerOutput(
    context.output,
    `Unsupported OpenAPI parameter "in: ${parameter.in}" for parameter${namePart}${target} — skipped.`,
  );
}

export function getParameters({
  parameters,
  context,
  operationContext,
}: GetParametersOptions): GetterParameters {
  const result: GetterParameters = { path: [], query: [], header: [] };
  for (const p of parameters) {
    if (!isInlineSchema(p)) {
      const { schema } = resolveRef(p, context);
      const parameter = schema as OpenApiParameterObject;

      const location = parameter.in;
      if (
        location === 'path' ||
        location === 'query' ||
        location === 'header'
      ) {
        // Refs that don't target a named component slot (e.g. bundler-emitted
        // `#/paths/.../parameters/0`) have no corresponding `export type` from
        // `generateParameterDefinition`, so emitting a named import would
        // dangle. Inline the resolved parameter's schema instead. Mirrors the
        // #398 fix in `resolvers/value.ts`. See issue #1879.
        // Operation params reference the reusable parameter alias itself. Any
        // schema refs nested inside that parameter are imported by the generated
        // `components.parameters` alias, so they must not be forwarded here.
        const componentRefInfo =
          p.$ref && isComponentRef(p.$ref)
            ? getRefInfo(p.$ref, context)
            : undefined;
        const safeImports = componentRefInfo
          ? [
              {
                name: componentRefInfo.name,
                schemaName: componentRefInfo.originalName,
              },
            ]
          : [];
        result[location].push({ parameter, imports: safeImports });
      } else if (UNSUPPORTED_PARAMETER_LOCATIONS.has(location)) {
        warnUnsupportedParameter(parameter, context, operationContext);
      }
    } else if (p.in === 'query' || p.in === 'path' || p.in === 'header') {
      result[p.in].push({ parameter: p, imports: [] });
    } else if (UNSUPPORTED_PARAMETER_LOCATIONS.has(p.in)) {
      warnUnsupportedParameter(p, context, operationContext);
    }
  }

  // Parameters are unique by their name and location. Callers provide
  // path-level parameters first and operation-level parameters last, so
  // replacing an existing entry applies the operation-level override. HTTP
  // header names are case-insensitive, unlike names in the other locations.
  for (const location of ['path', 'query', 'header'] as const) {
    result[location] = [
      ...new Map(
        result[location].map((entry) => [
          location === 'header'
            ? // oxlint-disable-next-line typescript/no-unnecessary-condition
              entry.parameter.name?.toLowerCase()
            : entry.parameter.name,
          entry,
        ]),
      ).values(),
    ];
  }

  return result;
}
