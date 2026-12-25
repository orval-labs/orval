import {
  type GetterBody,
  type GetterParams,
  type GetterProps,
  GetterPropType,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { renameFetchLocals } from './local-names';

const makeBody = (overrides: Partial<GetterBody> = {}): GetterBody => ({
  originalSchema: { content: {} },
  definition: '',
  implementation: '',
  imports: [],
  schemas: [],
  contentType: '',
  isOptional: false,
  isBlob: false,
  ...overrides,
});

const makeParam = (name: string, defaultValue?: string) => ({
  name,
  definition: `${name}${defaultValue ? '?' : ''}: string`,
  implementation: `${name}: string${defaultValue ? ` = '${defaultValue}'` : ''}`,
  default: defaultValue,
  required: true,
  imports: [],
});

describe('renameFetchLocals', () => {
  it('returns the input when no name collides', () => {
    const names = {
      body: makeBody({ implementation: 'pet' }),
      params: [makeParam('petId')] as GetterParams,
      props: [
        { ...makeParam('petId'), type: GetterPropType.PARAM },
      ] as GetterProps,
    };

    expect(renameFetchLocals(names, '/pets/${petId}')).toEqual({
      ...names,
      route: '/pets/${petId}',
    });
  });

  it('renames a path parameter in the signature and the route only', () => {
    const { params, props, route } = renameFetchLocals(
      {
        body: makeBody(),
        params: [makeParam('data', 'data')] as GetterParams,
        props: [
          { ...makeParam('data', 'data'), type: GetterPropType.PARAM },
        ] as GetterProps,
      },
      '/data/${data}',
    );

    expect(params[0].name).toBe('_data');
    expect(props[0].implementation).toBe("_data: string = 'data'");
    expect(route).toBe('/data/${_data}');
  });

  it('renames the body and renders its form code for the new name', () => {
    const render = (name: string) => ({
      formData: `formData.append('body', ${name}.body);`,
    });
    const { body, props } = renameFetchLocals(
      {
        body: makeBody({
          definition: 'Body',
          implementation: 'body',
          formData: render('body').formData,
          renderForm: render,
        }),
        params: [],
        props: [
          {
            name: 'body',
            definition: 'body?: Body',
            implementation: 'body?: Body',
            default: undefined,
            required: false,
            type: GetterPropType.BODY,
          },
        ],
      },
      '/body',
    );

    expect(body.formData).toBe("formData.append('body', _body.body);");
    expect(props[0].implementation).toBe('_body?: Body');
  });

  it('gives a path parameter and a body of the same name different names', () => {
    const { body, params } = renameFetchLocals(
      {
        body: makeBody({ definition: 'Data', implementation: 'data' }),
        params: [makeParam('data')] as GetterParams,
        props: [],
      },
      '/data/${data}',
    );

    expect(params[0].name).toBe('_data');
    expect(body.implementation).toBe('__data');
  });

  it('keeps the keys of named path parameters', () => {
    const { props } = renameFetchLocals(
      {
        body: makeBody(),
        params: [makeParam('id'), makeParam('res', 'x')] as GetterParams,
        props: [
          {
            type: GetterPropType.NAMED_PATH_PARAMS,
            name: 'pathParams',
            definition: 'pathParams: GetPathParameters',
            implementation: "{ id, res = 'x' }: GetPathParameters = {}",
            destructured: '{ id, res }',
            default: undefined,
            required: true,
            schema: { name: 'GetPathParameters', model: '', imports: [] },
          },
        ],
      },
      '/${id}/${res}',
    );

    expect(props[0]).toMatchObject({
      implementation: "{ id, res: _res = 'x' }: GetPathParameters = {}",
      destructured: '{ id, res: _res }',
    });
  });
});
