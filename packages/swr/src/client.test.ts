import type { GetterProp } from '@orval/core';
import { GetterPropType, OutputHttpClient, Verbs } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { generateSwrRequestFunction, getSwrErrorType } from './client';

describe('query parameter type extraction', () => {
  it('extracts type name from query param GetterProp', () => {
    const queryParamProp: GetterProp = {
      name: 'params',
      definition: 'params: ListPetsParams',
      implementation: 'params: ListPetsParams',
      default: false,
      required: true,
      type: GetterPropType.QUERY_PARAM,
    };

    const props: GetterProp[] = [queryParamProp];
    const queryParam = props.find(
      (prop) => prop.type === GetterPropType.QUERY_PARAM,
    );
    const extractedType = queryParam?.definition.split(': ')[1] ?? 'never';

    expect(extractedType).toBe('ListPetsParams');
  });

  it('extracts type name from optional query param', () => {
    const queryParamProp: GetterProp = {
      name: 'params',
      definition: 'params?: GetUsersParams',
      implementation: 'params?: GetUsersParams',
      default: false,
      required: false,
      type: GetterPropType.QUERY_PARAM,
    };

    const props: GetterProp[] = [queryParamProp];
    const queryParam = props.find(
      (prop) => prop.type === GetterPropType.QUERY_PARAM,
    );
    const extractedType = queryParam?.definition.split(': ')[1] ?? 'never';

    expect(extractedType).toBe('GetUsersParams');
  });

  it('returns never when no query param exists', () => {
    const pathParamProp: GetterProp = {
      name: 'id',
      definition: 'id: string',
      implementation: 'id: string',
      default: false,
      required: true,
      type: GetterPropType.PARAM,
    };

    const props: GetterProp[] = [pathParamProp];
    const queryParam = props.find(
      (prop) => prop.type === GetterPropType.QUERY_PARAM,
    );
    const extractedType = queryParam?.definition.split(': ')[1] ?? 'never';

    expect(extractedType).toBe('never');
  });
});

const createVerbOptions = (definition: string) =>
  createTestGeneratorVerbOptions({
    operationId: 'createPet',
    operationName: 'createPet',
    typeName: 'createPet',
    verb: Verbs.POST,
    route: '/pets',
    pathRoute: '/pets',
    response: {
      definition: { success: 'Pet', errors: 'unknown' },
      contentTypes: ['application/json'],
    },
    body: {
      implementation: 'pet',
      definition,
      contentType: 'application/json',
      isOptional: false,
    },
    props: [
      {
        name: 'petId',
        definition: 'petId: PetStatus',
        implementation: 'petId: PetStatus',
        default: false,
        required: true,
        type: GetterPropType.PARAM,
      },
      {
        name: 'pet',
        definition: `pet: ${definition}`,
        implementation: `pet: ${definition}`,
        default: false,
        required: true,
        type: GetterPropType.BODY,
      },
    ],
    mutator: {
      name: 'customInstance',
      path: './custom-instance',
      default: false,
      hasErrorType: false,
      errorTypeName: '',
      hasSecondArg: false,
      hasThirdArg: false,
      isHook: false,
      bodyTypeName: 'BodyType',
    },
    override: {
      requestOptions: true,
      formData: { disabled: true, arrayHandling: 'serialize' },
      formUrlEncoded: true,
    },
  });

const generatorOptions = createTestGeneratorOptions({
  route: '/pets',
  pathRoute: '/pets',
  context: {
    output: {
      httpClient: OutputHttpClient.AXIOS,
      tsconfig: { compilerOptions: { allowSyntheticDefaultImports: true } },
    },
  },
});

describe('swr axios urlEncodeParameters', () => {
  it('encodes path parameters when urlEncodeParameters is true', () => {
    const verbOptions = {
      ...createVerbOptions('Pet'),
      route: '`/pets/${petId}`',
      pathRoute: '/pets/{petId}',
      params: [
        {
          name: 'petId',
          definition: 'petId: string',
          implementation: 'petId: string',
          default: false,
          required: true,
          imports: [],
        },
      ],
    };

    const options = {
      ...generatorOptions,
      route: '`/pets/${petId}`',
      context: {
        ...generatorOptions.context,
        output: {
          ...generatorOptions.context.output,
          urlEncodeParameters: true,
        },
      },
    };

    const implementation = generateSwrRequestFunction(verbOptions, options);

    expect(implementation).toContain('encodeURIComponent(String(petId))');
  });

  it('does not encode path parameters when urlEncodeParameters is false', () => {
    const verbOptions = {
      ...createVerbOptions('Pet'),
      route: '`/pets/${petId}`',
      pathRoute: '/pets/{petId}',
      params: [
        {
          name: 'petId',
          definition: 'petId: string',
          implementation: 'petId: string',
          default: false,
          required: true,
          imports: [],
        },
      ],
    };

    const options = {
      ...generatorOptions,
      route: '`/pets/${petId}`',
    };

    const implementation = generateSwrRequestFunction(verbOptions, options);

    expect(implementation).not.toContain('encodeURIComponent');
  });
});

describe('swr mutator body type', () => {
  it.each([['Pet'], ['Pet[]'], ['Pet | Cat'], ["'$1' | 'b'"], ["'$&'"]])(
    'wraps a %s body in the mutator BodyType envelope',
    (definition) => {
      const implementation = generateSwrRequestFunction(
        createVerbOptions(definition),
        generatorOptions,
      );

      expect(implementation).toContain(
        `petId: PetStatus,\n    pet: BodyType<${definition}>,\n`,
      );
    },
  );

  it('wraps the body rather than a path param of the same type', () => {
    const implementation = generateSwrRequestFunction(
      createVerbOptions('PetStatus'),
      generatorOptions,
    );

    expect(implementation).toContain(
      `petId: PetStatus,\n    pet: BodyType<PetStatus>,\n`,
    );
  });
});

describe('getSwrErrorType', () => {
  const response = {
    definition: { success: 'Pets', errors: 'Error' },
  } as Parameters<typeof getSwrErrorType>[0];

  it('uses the error type itself with the fetch client', () => {
    // SWR's `error` is what the fetcher throws, never a promise.
    expect(getSwrErrorType(response, OutputHttpClient.FETCH)).toBe('Error');
  });

  it('wraps the error type in AxiosError with axios', () => {
    expect(getSwrErrorType(response, OutputHttpClient.AXIOS)).toBe(
      'AxiosError<Error>',
    );
  });
});
