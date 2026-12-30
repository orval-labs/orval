import { isBooleanJsonSchema } from '@scalar/openapi-types/helpers';

import { generalJSTypesWithArray } from '../constants';
import { resolveRef } from '../resolvers';
import {
  getOriginalRequestSchemaName,
  getOriginalRequestSpec,
  getReadonlyRequestBodyView,
} from '../schema-graph/request-projection';
import type {
  ContextSpec,
  GetterBody,
  OpenApiReferenceObject,
  OpenApiRequestBodyObject,
  OpenApiSchemaObject,
  OverrideOutputContentType,
  ResReqTypesValue,
} from '../types';
import {
  camel,
  isBinaryContentType,
  isFormDataContentType,
  isFormUrlEncodedContentType,
  isInlineSchema,
  isJsonValueContentType,
  isOctetStreamContentType,
  sanitize,
} from '../utils';
import { schemaRenamesKeys } from './property-renames';
import { getResReqTypes } from './res-req-types';
import { avoidFormLocalName } from './route';
import {
  findCustomFormatType,
  getGlobalTypeNames,
  isBinaryScalarSchema,
} from './scalar';

interface GetBodyOptions {
  requestBody: OpenApiReferenceObject | OpenApiRequestBodyObject;
  operationName: string;
  context: ContextSpec;
  contentType?: OverrideOutputContentType;
}

/**
 * Renames the body parameter in its name and in the form code that reads it.
 */
export const renameBody = (
  body: GetterBody,
  implementation: string,
): GetterBody => {
  if (implementation === body.implementation) return body;
  const current = body.renderForm?.(body.implementation);
  const renamed = body.renderForm?.(implementation);
  const renameForm = (key: 'formData' | 'formUrlEncoded') => {
    const form = body[key];
    if (!form) return form;
    if (form === current?.[key]) return renamed?.[key];
    // A transformer changed the code, so it can't be rendered again. Pass it
    // the body by the name it reads, rather than search it for that name.
    return `const ${key} = ((${body.implementation}: ${body.definition}) => {\n${form}\nreturn ${key};\n})(${implementation});\n`;
  };
  return {
    ...body,
    implementation,
    formData: renameForm('formData'),
    formUrlEncoded: renameForm('formUrlEncoded'),
  };
};

const getBodyName = (name: string) =>
  avoidFormLocalName(
    sanitize(name, {
      underscore: '_',
      whitespace: '_',
      dash: true,
      es5keyword: true,
      es5IdentifierName: true,
    }),
  );

const isBlobBodyType = (type: ResReqTypesValue) =>
  (!!type.contentType && isBinaryContentType(type.contentType)) ||
  (type.originalSchema !== undefined &&
    !isBooleanJsonSchema(type.originalSchema) &&
    (type.originalSchema.format === 'binary' ||
      (isOctetStreamContentType(type.originalSchema.contentMediaType) &&
        !type.originalSchema.contentEncoding)));

/**
 * The check in generated code for a value that is sent as it is, in a body that
 * is binary for only some of its media types
 */
export const getRawBodyCheck = (
  implementation: string,
  nonBlobBody: NonNullable<GetterBody['nonBlobBody']>,
  context: ContextSpec,
) =>
  `${implementation} instanceof ${getGlobalTypeNames(context).blob}${nonBlobBody.rawString ? ` || typeof ${implementation} === 'string'` : ''}`;

type JsonKind = 'object' | 'scalar';

const getValueKind = (value: unknown): JsonKind =>
  typeof value === 'object' && value !== null ? 'object' : 'scalar';

/** The kinds of JSON value that a schema admits. An array is an `object`. */
const getJsonKinds = (
  root: OpenApiSchemaObject | OpenApiReferenceObject,
  context: ContextSpec,
): JsonKind[] => {
  const known = new Map<object, JsonKind[]>();
  const unfinished = new Set<object>();
  const readUnfinished = new Set<object>();
  const outdated = new Set<object>();
  let visited = new Set<object>();

  const visit = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject,
  ): JsonKind[] => {
    if (schema === true) return ['object', 'scalar'];
    if (schema === false) return [];
    // Also for a reference, which can resolve to a new copy each time.
    const before = known.get(schema) ?? [];
    if (visited.has(schema)) {
      if (unfinished.has(schema)) readUnfinished.add(schema);
      return before;
    }
    visited.add(schema);
    unfinished.add(schema);

    const kinds = isInlineSchema(schema)
      ? getInlineKinds(schema)
      : visit(resolveRef<OpenApiSchemaObject>(schema, context).schema);
    unfinished.delete(schema);
    if (readUnfinished.delete(schema) && kinds.length > before.length) {
      outdated.add(schema);
    }
    known.set(schema, kinds);
    return kinds;
  };

  const getInlineKinds = (
    schema: Exclude<OpenApiSchemaObject, boolean>,
  ): JsonKind[] => {
    const composed = [
      ...(schema.allOf ?? []).map((member) => visit(member)),
      ...[schema.oneOf, schema.anyOf]
        .filter((members) => members !== undefined)
        .map((members) => members.flatMap((member) => visit(member))),
    ];

    let own: JsonKind[] = ['object', 'scalar'];
    if (schema.const !== undefined) {
      own = [getValueKind(schema.const)];
    } else if (isBinaryScalarSchema(schema)) {
      // Typed as a `Blob`, which Axios sends as it is. With an `enum`, only an
      // inline member of a composition is, and any other is a string.
      own = schema.enum ? ['object', 'scalar'] : ['object'];
    } else if (schema.enum) {
      own = schema.enum.map((value) => getValueKind(value));
    } else if (
      schema.type &&
      !(schema.type === 'null' && composed.length > 0)
    ) {
      own = [schema.type]
        .flat()
        .map((type) =>
          type === 'object' || type === 'array' ? 'object' : 'scalar',
        );
    } else if (
      schema.properties ||
      schema.additionalProperties !== undefined ||
      schema.items
    ) {
      own = ['object'];
    }

    const kinds = new Set(
      own.filter((kind) =>
        composed.every((admitted) => admitted.includes(kind)),
      ),
    );
    // `getScalar` adds `null` to the type whatever `const` or a composition says.
    if ([schema.type].flat().includes('null')) kinds.add('scalar');

    return [...kinds];
  };

  // Each pass visits a schema once, however many paths lead to it. A schema in
  // a cycle is read before its kinds are known, so repeat when they differ.
  let kinds: JsonKind[];
  do {
    outdated.clear();
    visited = new Set();
    kinds = visit(root);
  } while (outdated.size > 0);
  return kinds;
};

const getJsonScalar = (
  { contentType, originalSchema }: ResReqTypesValue,
  context: ContextSpec,
): GetterBody['jsonScalar'] => {
  if (!isJsonValueContentType(contentType) || originalSchema === undefined) {
    return undefined;
  }
  const kinds = getJsonKinds(originalSchema, context);
  if (!kinds.includes('scalar')) return undefined;
  return kinds.includes('object') ? 'sometimes' : 'always';
};

function buildBody(
  filteredBodyTypes: ResReqTypesValue[],
  requestBody: OpenApiReferenceObject | OpenApiRequestBodyObject,
  operationName: string,
  context: ContextSpec,
): GetterBody {
  const imports = filteredBodyTypes.flatMap(({ imports }) => imports);
  const schemas = filteredBodyTypes.flatMap(({ schemas }) => schemas);

  const definition = filteredBodyTypes.map(({ value }) => value).join(' | ');
  const nonBlobTypes = filteredBodyTypes.filter((t) => !isBlobBodyType(t));
  const hasReadonlyProps = filteredBodyTypes.some((x) => x.hasReadonlyProps);
  const nonReadonlyDefinition =
    hasReadonlyProps &&
    getOriginalRequestSpec(context.spec) === context.spec &&
    definition &&
    context.output.override.preserveReadonlyRequestBodies !== 'preserve'
      ? `NonReadonly<${definition}>`
      : definition;

  const schemaName =
    generalJSTypesWithArray.includes(
      (context.output.override.useReadonlyArrays
        ? definition.replace(/^readonly /, '')
        : definition
      )
        .replace(/^globalThis\./, '')
        .toLowerCase(),
    ) || filteredBodyTypes.length > 1
      ? camel(operationName) +
        context.output.override.components.requestBodies.suffix
      : camel(getOriginalRequestSchemaName(definition, context.spec));

  const overrideName = getRequestBodyExtensionName(requestBody, context);
  const bodyName = overrideName ? camel(overrideName) : schemaName;
  const implementation = bodyName && getBodyName(bodyName);

  let isOptional = false;
  if (implementation) {
    if (isInlineSchema(requestBody)) {
      isOptional = requestBody.required !== true;
    } else {
      const { schema: bodySchema }: { schema: OpenApiRequestBodyObject } =
        resolveRef(requestBody, context);
      isOptional = bodySchema.required !== true;
    }
  }

  const jsonScalar =
    filteredBodyTypes.length === 1
      ? getJsonScalar(filteredBodyTypes[0], context)
      : undefined;

  return {
    originalSchema: requestBody,
    definition: nonReadonlyDefinition,
    isBlob: nonBlobTypes.length < filteredBodyTypes.length,
    ...(nonBlobTypes.length > 0 &&
      nonBlobTypes.length < filteredBodyTypes.length && {
        nonBlobBody: {
          definition: nonBlobTypes.map(({ value }) => value).join(' | '),
          contentType:
            nonBlobTypes.length === 1 &&
            !isFormDataContentType(nonBlobTypes[0].contentType) &&
            !isFormUrlEncodedContentType(nonBlobTypes[0].contentType)
              ? nonBlobTypes[0].contentType
              : '',
          ...(nonBlobTypes.length > 1 &&
            nonBlobTypes.some(
              ({ contentType }) =>
                !isJsonValueContentType(contentType) &&
                !isFormDataContentType(contentType) &&
                !isFormUrlEncodedContentType(contentType),
            ) && { rawString: true }),
        },
      }),
    implementation,
    imports,
    schemas,
    isOptional,
    ...(jsonScalar && { jsonScalar }),
    ...(filteredBodyTypes.some((t) =>
      schemaRenamesKeys(t.originalSchema, context),
    ) && { renamesKeys: true }),
    ...(filteredBodyTypes.some((t) =>
      findCustomFormatType(t.originalSchema, context),
    ) &&
      !filteredBodyTypes.some((t) =>
        findCustomFormatType(
          t.originalSchema,
          context,
          (config) => !config.zod?.codec,
        ),
      ) && { formatTypeCodecs: true }),
    ...(filteredBodyTypes.length === 1
      ? {
          formData: filteredBodyTypes[0].formData,
          formUrlEncoded: filteredBodyTypes[0].formUrlEncoded,
          ...(filteredBodyTypes[0].renderForm && {
            ...filteredBodyTypes[0].renderForm(implementation),
            renderForm: filteredBodyTypes[0].renderForm,
          }),
          formatTypeError: filteredBodyTypes[0].formatTypeError,
          formatTypeWarnings: filteredBodyTypes[0].formatTypeWarnings,
          contentType: filteredBodyTypes[0].contentType,
        }
      : {
          formData: '',
          formUrlEncoded: '',
          contentType: '',
        }),
  };
}

export function getBody({
  requestBody,
  operationName,
  context,
  contentType,
}: GetBodyOptions): GetterBody {
  const bodyView = getReadonlyRequestBodyView(requestBody, context);
  const filteredBodyTypes = getResReqTypes(
    [
      [
        context.output.override.components.requestBodies.suffix,
        bodyView.requestBody,
      ],
    ],
    operationName,
    bodyView.context,
    undefined,
    undefined,
    false,
    contentType,
  );

  return buildBody(
    filteredBodyTypes,
    requestBody,
    operationName,
    bodyView.context,
  );
}

/**
 * Returns per-content-type bodies when `splitByContentType` is enabled.
 * Each entry includes a `contentTypeSuffix` for generating distinct function names.
 */
export function getBodiesByContentType({
  requestBody,
  operationName,
  context,
  contentType,
}: GetBodyOptions): (GetterBody & { contentTypeSuffix: string })[] {
  const bodyView = getReadonlyRequestBodyView(requestBody, context);
  const filteredBodyTypes = getResReqTypes(
    [
      [
        context.output.override.components.requestBodies.suffix,
        bodyView.requestBody,
      ],
    ],
    operationName,
    bodyView.context,
    undefined,
    (item) => `${item.value}::${item.contentType}`,
    false,
    contentType,
  );

  // If there's only one content type, no need to split
  if (filteredBodyTypes.length <= 1) {
    return [
      {
        ...buildBody(
          filteredBodyTypes,
          requestBody,
          operationName,
          bodyView.context,
        ),
        contentTypeSuffix: '',
      },
    ];
  }

  // Distinct media types can share a suffix: `application/a-b` and
  // `application/a+b` both reduce to `AB`, and any two types made only of
  // stripped characters both reduce to `Content`. Two bodies would then emit
  // the same `${operationName}With${suffix}` declaration and the generated
  // file would not compile, so number the repeats.
  //
  // The number has to be checked against what was actually handed out, not
  // against a per-base counter: `application/a-b`, `application/a+b` and
  // `application/a-b2` reduce to `AB`, `AB` and `AB2`, so a counter would give
  // the second and third the same `AB2`. The first occurrence still keeps the
  // plain suffix, which leaves every non-colliding name unchanged.
  const usedSuffixes = new Set<string>();

  return filteredBodyTypes.map((bodyType) => {
    const baseSuffix = getContentTypeSuffix(bodyType.contentType);
    let suffix = baseSuffix;
    for (let n = 2; usedSuffixes.has(suffix); n++) {
      suffix = `${baseSuffix}${n}`;
    }
    usedSuffixes.add(suffix);

    const body = buildBody(
      [bodyType],
      requestBody,
      operationName,
      bodyView.context,
    );
    return {
      ...body,
      contentTypeSuffix: suffix,
    };
  });
}

function getRequestBodyExtensionName(
  requestBody: OpenApiReferenceObject | OpenApiRequestBodyObject,
  context: ContextSpec,
): string | undefined {
  let value: unknown;
  if (!isInlineSchema(requestBody)) {
    const { schema } = resolveRef(requestBody, context);
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    value = (schema as Record<string, unknown>)?.[
      'x-codegen-request-body-name'
    ];
  } else {
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    value = (requestBody as Record<string, unknown>)?.[
      'x-codegen-request-body-name'
    ];
  }
  return typeof value === 'string' ? value : undefined;
}

const CONTENT_TYPE_SUFFIX_MAP: Record<string, string> = {
  'application/json': 'Json',
  'multipart/form-data': 'FormData',
  'application/x-www-form-urlencoded': 'UrlEncoded',
  'text/plain': 'Text',
  'application/xml': 'Xml',
  'text/xml': 'Xml',
  'application/octet-stream': 'Blob',
};

function getContentTypeSuffix(contentType: string): string {
  // `contentType` is a raw spec key, so a plain index would resolve inherited
  // members: a media type named `toString` would otherwise return the function
  // itself and splice its source into the generated identifier.
  if (Object.hasOwn(CONTENT_TYPE_SUFFIX_MAP, contentType)) {
    return CONTENT_TYPE_SUFFIX_MAP[contentType];
  }
  // For unknown content types, derive a PascalCase suffix from the subtype.
  //
  // The media type is a raw key from the spec's `content` object and is not
  // validated anywhere upstream, while this suffix is concatenated straight
  // into generated identifiers (`${operationName}With${suffix}`). Anything
  // that is not an identifier character has to be dropped, or a crafted media
  // type breaks out of the declaration and injects arbitrary top-level code.
  // `$` is kept: it is legal both in a JS identifier and in an RFC 6838
  // subtype, so dropping it would needlessly merge distinct media types.
  const subtype = contentType.split('/')[1] ?? contentType;
  const suffix = subtype
    .split(/[-+.]/)
    .map((part) => part.replaceAll(/[^A-Za-z0-9_$]/g, ''))
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

  // A media type made up entirely of stripped characters would otherwise
  // collapse to `${operationName}With`. Callers still have to disambiguate
  // repeats — see `getBodiesByContentType`.
  return suffix || 'Content';
}
