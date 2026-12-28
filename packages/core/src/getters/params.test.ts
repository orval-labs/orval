import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../test-utils';
import type {
  GetterParameters,
  OpenApiPrimitiveSchemaType,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
} from '../types';
import { getParams, getParamsInPath } from './params';

const context = createTestContextSpec();

const pathParam = (name: string): GetterParameters['path'][number] => ({
  parameter: { name, in: 'path', required: true, schema: { type: 'string' } },
  imports: [],
});

const pathParamWithDefault = (
  name: string,
  type: OpenApiPrimitiveSchemaType,
  defaultValue: unknown,
): GetterParameters['path'][number] => ({
  parameter: {
    name,
    in: 'path',
    required: true,
    schema: { type, default: defaultValue },
  },
  imports: [],
});

// #3703: params are recognized by the same tokenizer that builds the route, so
// the generated arguments and the route interpolations cannot disagree.
describe('getParamsInPath', () => {
  it('returns the spec spelling of each placeholder', () => {
    expect(getParamsInPath('/pet/{category}/{name}/')).toEqual([
      'category',
      'name',
    ]);
    expect(getParamsInPath('/pet/{scope.id}/{path*}/{pet_id}')).toEqual([
      'scope.id',
      'path*',
      'pet_id',
    ]);
  });

  it('ignores braces that are not a valid parameter name', () => {
    // These stay literal in the generated route, so reporting them as params
    // used to make orval throw on a spec it can generate perfectly well.
    expect(getParamsInPath('/calc/{a+b}/x')).toEqual([]);
    expect(getParamsInPath('/set/{a,b}')).toEqual([]);
    expect(getParamsInPath('/a/{}/x')).toEqual([]);
  });

  it('ignores a `${...}` block written in the spec path', () => {
    expect(getParamsInPath('/foo${petId}')).toEqual([]);
    expect(getParamsInPath('/foo${lit}/{petId}')).toEqual(['petId']);
  });
});

describe('getParams getter', () => {
  it('matches a dotted spec name to its generated identifier in the route', () => {
    const params = getParams({
      pathRoute: '/api/{scope.id}/items',
      pathParams: [pathParam('scope.id')],
      operationId: 'getItems',
      context,
      output: context.output,
    });

    expect(params).toHaveLength(1);
    expect(params[0].name).toBe('scopeId');
    expect(params[0].implementation).toBe('scopeId: string');
  });

  it('throws when a route param has no matching spec parameter', () => {
    expect(() =>
      getParams({
        pathRoute: '/api/{scopeId}',
        pathParams: [pathParam('other')],
        operationId: 'getItems',
        context,
        output: context.output,
      }),
    ).toThrow(
      "The path params scopeId can't be found in parameters (getItems)",
    );
  });

  it('throws when two spec names collide on the same generated identifier', () => {
    expect(() =>
      getParams({
        pathRoute: '/api/{scopeId}',
        pathParams: [pathParam('scope.id'), pathParam('scope_id')],
        operationId: 'getItems',
        context,
        output: context.output,
      }),
    ).toThrow(
      "Path parameters 'scope.id', 'scope_id' all map to the same generated identifier 'scopeId' (getItems). Rename them so they don't collide.",
    );
  });

  it.each<[OpenApiPrimitiveSchemaType, unknown, string]>([
    ['number', 1, '1'],
    ['number', 0, '0'],
    ['boolean', true, 'true'],
    ['boolean', false, 'false'],
    ['string', 'v1', "'v1'"],
    ['string', '', "''"],
  ])(
    'carries a %s default of %o into the signature',
    (type, defaultValue, rendered) => {
      const params = getParams({
        pathRoute: '/api/{version}/items',
        pathParams: [pathParamWithDefault('version', type, defaultValue)],
        operationId: 'getItems',
        context,
        output: context.output,
      });

      expect(params).toHaveLength(1);
      expect(params[0].default).toBe(defaultValue);
      expect(params[0].definition).toBe(`version?: ${type}`);
      expect(params[0].implementation).toBe(`version: ${type} = ${rendered}`);
    },
  );
});

describe('getParams formatType values', () => {
  const formatTypeContext = (encode?: string) =>
    createTestContextSpec({
      spec: {
        components: {
          schemas: { StartsAt: { type: 'string', format: 'date-time' } },
        },
      },
      override: {
        formatType: { 'date-time': { type: 'Dayjs', encode } },
      },
    });
  const getEncoding = (
    schema: OpenApiSchemaObject | OpenApiReferenceObject,
    paramsContext = formatTypeContext('toIso'),
  ) =>
    getParams({
      pathRoute: '/events/{startsAt}',
      pathParams: [
        {
          parameter: { name: 'startsAt', in: 'path', required: true, schema },
          imports: [],
        },
      ],
      operationId: 'getEvent',
      context: paramsContext,
      output: paramsContext.output,
    })[0].formatTypeEncoding;
  const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };

  it('encodes a mapped value with encode', () => {
    expect(getEncoding(dateTime)).toEqual({ encode: 'toIso' });
    expect(getEncoding({ $ref: '#/components/schemas/StartsAt' })).toEqual({
      encode: 'toIso',
    });
    expect(getEncoding({ type: 'string' })).toBeUndefined();
    expect(getEncoding({ ...dateTime, type: ['string', 'null'] })).toEqual({
      encode: 'toIso',
      nullable: true,
    });
  });

  it('records a warning for a mapped value without encode', () => {
    expect(getEncoding(dateTime, formatTypeContext())).toEqual({
      warning:
        'override.formatType.date-time (Dayjs): operation `getEvent`, path parameter `startsAt` has no `encode` and is sent through `String()`',
    });
  });

  it('records the error for mapped array items', () => {
    expect(getEncoding({ type: 'array', items: dateTime })).toEqual({
      error:
        "override.formatType.date-time (Dayjs): operation `getEvent`, path parameter `startsAt` can't encode it",
    });
  });

  it('leaves a component typed with its Zod schema input alone', () => {
    const zodContext = formatTypeContext();
    zodContext.output.schemas = {
      path: './model',
      type: 'zod',
      splitByTags: false,
    };

    expect(
      getEncoding({ $ref: '#/components/schemas/StartsAt' }, zodContext),
    ).toBeUndefined();
    expect(getEncoding(dateTime, zodContext)).toEqual({
      warning:
        'override.formatType.date-time (Dayjs): operation `getEvent`, path parameter `startsAt` has no `encode` and is sent through `String()`',
    });
  });

  it('decodes the default of a mapped value', () => {
    const getParam = (decode?: string) => {
      const paramsContext = createTestContextSpec({
        override: {
          formatType: {
            'date-time': { type: 'Dayjs', encode: 'toIso', decode },
          },
        },
      });
      return getParams({
        pathRoute: '/events/{startsAt}',
        pathParams: [
          {
            parameter: {
              name: 'startsAt',
              in: 'path',
              required: true,
              schema: { ...dateTime, default: '2025-01-01T00:00:00Z' },
            },
            imports: [],
          },
        ],
        operationId: 'getEvent',
        context: paramsContext,
        output: paramsContext.output,
      })[0];
    };

    expect(getParam('dayjs')).toMatchObject({
      implementation: "startsAt: Dayjs = dayjs('2025-01-01T00:00:00Z')",
      defaultDecode: 'dayjs',
    });
    expect(() => getParam()).toThrow(
      'override.formatType.date-time (Dayjs): operation `getEvent`, path parameter `startsAt` needs `decode` for its default',
    );
  });
});
