import { GetterPropType, OutputHttpClient, Verbs } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import {
  generateSwrRequestFunction,
  getHttpRequestSecondArg,
  getSwrErrorType,
  getSwrMutationFetcherOptionType,
  getSwrMutationFetcherType,
  getSwrRequestOptions,
  getSwrRequestSecondArg,
} from './client';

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

describe('swr axios QUERY method', () => {
  it('sends a QUERY operation through request()', () => {
    const implementation = generateSwrRequestFunction(
      {
        ...createVerbOptions('PetFilter'),
        verb: Verbs.QUERY,
        mutator: undefined,
      },
      generatorOptions,
    );

    expect(implementation).toContain('return axios.request({');
    expect(implementation).toContain("method: 'QUERY'");
    expect(implementation).toContain('data: pet');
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

describe('swr ky http client', () => {
  const response = {
    definition: { success: 'Pets', errors: 'Error' },
    types: { success: [{}], errors: [{}] },
  } as Parameters<typeof getSwrErrorType>[0];

  it('types and passes the hook option as the options of ky', () => {
    expect(getSwrRequestOptions(OutputHttpClient.KY)).toBe(
      'ky?: KyRequestOptions',
    );
    expect(getSwrRequestSecondArg(OutputHttpClient.KY)).toBe('ky: kyOptions');
    expect(getHttpRequestSecondArg(OutputHttpClient.KY)).toBe('kyOptions');
    expect(getSwrMutationFetcherOptionType(OutputHttpClient.KY)).toBe(
      'KyRequestOptions',
    );
  });

  it('wraps the error type in the errors of ky', () => {
    expect(getSwrErrorType(response, OutputHttpClient.KY)).toBe(
      'KyRequestError<Error>',
    );
  });

  it('types a mutation fetcher with the success response, as ky throws the others', () => {
    expect(
      getSwrMutationFetcherType(
        response,
        OutputHttpClient.KY,
        true,
        'createPets',
      ),
    ).toBe('Promise<createPetsResponseSuccess>');
    expect(
      getSwrMutationFetcherType(
        response,
        OutputHttpClient.KY,
        false,
        'createPets',
      ),
    ).toBe('Promise<Pets>');
  });

  it('issues the request with ky instead of axios or fetch', () => {
    const implementation = generateSwrRequestFunction(
      { ...createVerbOptions('Pet'), mutator: undefined },
      createTestGeneratorOptions({
        route: '/pets',
        pathRoute: '/pets',
        context: { output: { httpClient: OutputHttpClient.KY } },
      }),
    );

    expect(implementation).toContain('await ky(');
    expect(implementation).toContain('options?: KyRequestOptions');
    expect(implementation).not.toMatch(/\bfetch\(|axios/);
  });
});

describe('generateSwrRequestFunction with a Date path parameter', () => {
  it('sends a date-only value as YYYY-MM-DD', () => {
    const day = {
      name: 'day',
      definition: 'day: Date',
      implementation: 'day: Date',
      default: undefined,
      required: true,
      imports: [],
      originalSchema: { type: 'string', format: 'date' },
    };
    const implementation = generateSwrRequestFunction(
      createTestGeneratorVerbOptions({ verb: 'get', params: [day] }),
      createTestGeneratorOptions({
        route: '/days/${day}',
        pathRoute: '/days/{day}',
        context: {
          output: { httpClient: 'axios' },
          override: { useDates: true },
        },
      }),
    );

    expect(implementation).toContain('.toISOString().slice(0, 10)');
  });
});
