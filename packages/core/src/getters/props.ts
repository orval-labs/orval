import {
  type ContextSpec,
  type GetterBody,
  type GetterParams,
  type GetterProps,
  GetterPropType,
  type GetterQueryParam,
} from '../types';
import { isNullish, jsDoc, pascal, sortByPriority, stringify } from '../utils';
import { callFormatTypeFunction } from './scalar';

interface GetPropsOptions {
  body: GetterBody;
  queryParams?: GetterQueryParam;
  params: GetterParams;
  operationName: string;
  headers?: GetterQueryParam;
  context: ContextSpec;
}

export function getProps({
  body,
  queryParams,
  params,
  operationName,
  headers,
  context,
}: GetPropsOptions): GetterProps {
  const bodyProp = {
    name: body.implementation,
    definition: `${body.implementation}${body.isOptional && !context.output.optionsParamRequired ? '?' : ''}: ${body.definition}`,
    implementation: `${body.implementation}${body.isOptional && !context.output.optionsParamRequired ? '?' : ''}: ${body.definition}`,
    default: undefined,
    required: !body.isOptional || context.output.optionsParamRequired,
    type: GetterPropType.BODY,
  };

  const queryParamsProp = {
    name: 'params',
    definition: getQueryParamDefinition(queryParams, context),
    implementation: getQueryParamDefinition(queryParams, context),
    default: undefined,
    required: isNullish(queryParams?.isOptional)
      ? !context.output.allParamsOptional || context.output.optionsParamRequired
      : (!queryParams.isOptional && !context.output.allParamsOptional) ||
        context.output.optionsParamRequired,
    type: GetterPropType.QUERY_PARAM,
  };

  const headersProp = {
    name: 'headers',
    definition: `headers${headers?.isOptional && !context.output.optionsParamRequired ? '?' : ''}: ${
      headers?.schema.name
    }`,
    implementation: `headers${headers?.isOptional && !context.output.optionsParamRequired ? '?' : ''}: ${
      headers?.schema.name
    }`,
    default: undefined,
    required: isNullish(headers?.isOptional)
      ? false
      : !headers.isOptional || context.output.optionsParamRequired,
    type: GetterPropType.HEADER,
  };

  let paramGetterProps: GetterProps;
  if (context.output.override.useNamedParameters && params.length > 0) {
    const parameterTypeName = `${pascal(operationName)}PathParameters`;

    const name = 'pathParams';

    // needs a special model
    const readonly = context.output.override.useReadonly ? 'readonly ' : '';
    const namedParametersTypeDefinition = `export type ${parameterTypeName} = {\n ${params
      .map(({ definition, description }) => {
        const doc = description ? jsDoc({ description }, true, context) : '';
        return `${doc}${readonly}${definition}`;
      })
      .join(',\n    ')},\n }`;

    const isOptional =
      context.output.optionsParamRequired ||
      params.every((param) => param.default !== undefined);

    const implementation = `{ ${params
      .map(({ name, localName, default: value, defaultDecode }) => {
        const binding = localName ? `${name}: ${localName}` : name;
        if (value === undefined) return binding;
        const defaultValue = defaultDecode
          ? callFormatTypeFunction(defaultDecode, `${stringify(value)}`)
          : stringify(value);
        return `${binding} = ${defaultValue}`;
      })
      .join(', ')} }: ${parameterTypeName}${isOptional ? ' = {}' : ''}`;

    const destructured = `{ ${params
      .map((property) => property.name)
      .join(', ')} }`;

    paramGetterProps = [
      {
        type: GetterPropType.NAMED_PATH_PARAMS,
        name,
        definition: `${name}: ${parameterTypeName}`,
        implementation,
        default: undefined,
        destructured,
        required: true,
        schema: {
          name: parameterTypeName,
          model: namedParametersTypeDefinition,
          imports: params.flatMap((property) => property.imports),
        },
      },
    ];
  } else {
    paramGetterProps = params.map((param) => ({
      ...param,
      type: GetterPropType.PARAM,
    }));
  }

  const props = [
    ...paramGetterProps,
    ...(body.definition ? [bodyProp] : []),
    ...(queryParams ? [queryParamsProp] : []),
    ...(headers ? [headersProp] : []),
  ];

  const sortedProps = sortByPriority(props);

  return sortedProps;
}

function getQueryParamDefinition(
  queryParams: GetterQueryParam | undefined,
  context: ContextSpec,
): string {
  const paramType = queryParams?.schema.name;
  return `params${(queryParams?.isOptional || context.output.allParamsOptional) && !context.output.optionsParamRequired ? '?' : ''}: ${paramType}`;
}
