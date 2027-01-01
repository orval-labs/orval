import type {
  ContextSpec,
  GeneratorOptions,
  GeneratorVerbOptions,
  NormalizedOutputOptions,
  OpenApiResponseObject,
  OpenApiResponsesObject,
  OpenApiReferenceObject,
  OpenApiSchemaObject,
  ResReqTypesValue,
} from '@orval/core';
import {
  generateDependencyImports,
  type GeneratorImport,
  getResponse,
  GetterPropType,
  logger as coreLogger,
  Verbs,
} from '@orval/core';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { ANGULAR_HTTP_CLIENT_DEPENDENCIES } from './constants';
import {
  generateAngular,
  generateAngularFooter,
  generateAngularHeader,
  generateHttpClientImplementation,
  getAngularDependencies,
  narrowsResponseEvents,
} from './http-client';
import { logger } from './logger';
import {
  type AngularOverride,
  angularOverride,
  createAngularOutput,
  createQueryParams,
} from './test-helpers';
import { HTTP_CLIENT_OPTIONS_TEMPLATE } from './types';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const createSuccessType = (
  value: string,
  contentType: string,
): ResReqTypesValue => ({
  value,
  contentType,
  key: '200',
  type: value === 'string' ? 'string' : 'object',
  isEnum: false,
  hasReadonlyProps: false,
  imports: [],
  schemas: [],
  isRef: false,
  dependencies: [],
});

const baseResponse = (
  overrides: Partial<GeneratorVerbOptions['response']> = {},
): GeneratorVerbOptions['response'] =>
  ({
    imports: [],
    definition: { success: 'Pet', errors: 'Error' },
    types: {
      success: [createSuccessType('Pet', 'application/json')],
      errors: [],
    },
    contentTypes: ['application/json'],
    isBlob: false,
    schemas: [],
    ...overrides,
  }) as GeneratorVerbOptions['response'];

const createOutput = (overrides: Partial<NormalizedOutputOptions> = {}) =>
  createAngularOutput(overrides, angularOverride('httpClient', false));

const createVerbOption = (
  overrides: Partial<GeneratorVerbOptions> = {},
): GeneratorVerbOptions =>
  ({
    operationId: 'getPetById',
    operationName: 'getPetById',
    typeName: 'getPetById',
    verb: 'get',
    route: '/pets/${petId}',
    pathRoute: '/pets/{petId}',
    tags: [],
    summary: '',
    doc: '',
    response: baseResponse(),
    body: {
      implementation: '',
      definition: '',
      imports: [],
      schemas: [],
      originalSchema: { type: 'object' },
      contentType: '',
      formData: '',
      formUrlEncoded: '',
      isBlob: false,
      isOptional: true,
    },
    headers: undefined,
    queryParams: undefined,
    params: [
      {
        name: 'petId',
        definition: 'petId: string',
        implementation: 'petId: string',
        default: undefined,
        required: true,
        imports: [],
      },
    ],
    props: [
      {
        name: 'petId',
        definition: 'petId: string',
        implementation: 'petId: string',
        default: undefined,
        required: true,
        type: GetterPropType.PARAM,
      },
    ],
    mutator: undefined,
    formData: undefined,
    formUrlEncoded: undefined,
    paramsSerializer: undefined,
    fetchReviver: undefined,
    override: {
      requestOptions: true,
      formData: { disabled: true, arrayHandling: 'serialize' },
      formUrlEncoded: true,
      paramsSerializerOptions: undefined,
      angular: angularOverride('httpClient', false),
    } as GeneratorVerbOptions['override'],
    deprecated: false,
    originalOperation: {} as GeneratorVerbOptions['originalOperation'],
    ...overrides,
  }) as GeneratorVerbOptions;

const createHeaderParams = (
  overrides: Partial<Parameters<typeof generateAngularHeader>[0]> = {},
): Parameters<typeof generateAngularHeader>[0] => ({
  title: 'PetService',
  isRequestOptions: true,
  isMutator: false,
  isGlobalMutator: false,
  provideIn: 'root',
  hasAwaitedType: false,
  output: createOutput(),
  verbOptions: { getPetById: createVerbOption() },
  clientImplementation: '',
  ...overrides,
});

const createContextSpec = (output: NormalizedOutputOptions): ContextSpec => {
  const spec = {
    openapi: '3.1.0',
    info: { title: 'Pets', version: '1.0.0' },
    paths: {},
  } satisfies ContextSpec['spec'];

  return {
    output,
    projectName: 'pets',
    target: output.target,
    workspace: output.workspace ?? '/tmp',
    spec,
  } satisfies ContextSpec;
};

const createGeneratorOptions = (
  overrides: Partial<GeneratorOptions> = {},
): GeneratorOptions => {
  const output = createOutput();
  const options = {
    route: '/api/pets/${petId}',
    pathRoute: '/pets/{petId}',
    override: output.override,
    context: createContextSpec(output),
    output: output.target,
    ...overrides,
  } satisfies GeneratorOptions;

  return options;
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('angular HttpClient generator', () => {
  // ── Dependencies ──────────────────────────────────────────────────────

  describe('observeMode', () => {
    it('keeps default output for an explicit overload mode even with the legacy option disabled', () => {
      const operation = createVerbOption();
      const options = createGeneratorOptions();
      const baseline = generateHttpClientImplementation(operation, options);
      operation.override.angular.observeOverloads = false;
      const bodyOnly = generateHttpClientImplementation(operation, options);
      expect(bodyOnly).not.toContain('options?: HttpClientEventOptions');

      operation.override.angular.observeMode = 'overloads';
      expect(generateHttpClientImplementation(operation, options)).toBe(
        baseline,
      );
    });

    it('rejects a collision against the final class-local operation names', () => {
      const primary = createVerbOption({ methodName: 'find' });
      primary.override.angular.observeMode = 'separate';
      const collision = createVerbOption({ methodName: 'findEvent' });

      expect(() =>
        generateAngularHeader(
          createHeaderParams({
            verbOptions: { primary, collision },
          }),
        ),
      ).toThrow('conflicts with the service method "findEvent"');
    });

    it('leaves the custom mutator in control of its return type', () => {
      const operation = createVerbOption({
        mutator: {
          name: 'customClient',
          path: './mutator',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: true,
          hasThirdArg: true,
          isHook: false,
        },
      });
      const options = createGeneratorOptions();
      const baseline = generateHttpClientImplementation(operation, options);
      operation.override.angular.observeMode = 'separate';
      expect(generateHttpClientImplementation(operation, options)).toBe(
        baseline,
      );
    });

    it('pins observe for every branch of a content-negotiated response', () => {
      const operation = createVerbOption({
        response: baseResponse({
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
        }),
      });
      operation.override.angular.observeMode = 'separate';
      const source = generateHttpClientImplementation(
        operation,
        createGeneratorOptions(),
      );
      expect(source).toContain('getPetByIdResponse(');
      expect(source).toContain('Observable<AngularHttpResponse<Pet | string>>');
      expect(source.match(/observe: 'response'/g)).toHaveLength(3);
      expect(source.match(/observe: 'events'/g)).toHaveLength(3);
    });
  });

  // `HttpClient.query()` does not exist before Angular 22.3.
  it('sends a QUERY operation through HttpClient.request()', () => {
    const operation = createVerbOption({ verb: 'query' });

    const source = generateHttpClientImplementation(
      operation,
      createGeneratorOptions(),
    );

    expect(source).toMatch(/this\.http\.request<TData>\('QUERY',\s*`/);
    expect(source).not.toContain('this.http.query');
  });

  describe('getAngularDependencies', () => {
    it('returns the HttpClient dependency array', () => {
      const deps = getAngularDependencies(false, false);
      expect(deps).toEqual(ANGULAR_HTTP_CLIENT_DEPENDENCIES);
    });

    it('includes HttpClient, Injectable, inject, Observable', () => {
      const deps = getAngularDependencies(false, false);
      const allExports = deps.flatMap((d) => d.exports.map((e) => e.name));
      expect(allExports).toContain('HttpClient');
      expect(allExports).toContain('Injectable');
      expect(allExports).toContain('inject');
      expect(allExports).toContain('Observable');
    });

    it('imports Observable as a type: generated code never constructs one', () => {
      const observable = getAngularDependencies(false, false)
        .flatMap((d) => d.exports)
        .find((e) => e.name === 'Observable');
      expect(observable?.values).toBeUndefined();
    });

    it('lists HttpHeaders and HttpResponse as types', () => {
      // An operation that needs one as a value adds the value import.
      const exports = getAngularDependencies(false, false).flatMap(
        (d): readonly GeneratorImport[] => d.exports,
      );
      expect(exports).toContainEqual({ name: 'HttpHeaders' });
      expect(exports).toContainEqual({
        name: 'HttpResponse',
        alias: 'AngularHttpResponse',
      });
    });
  });

  // ── Header ────────────────────────────────────────────────────────────

  describe('generateAngularHeader', () => {
    it('generates @Injectable class with provideIn root', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).toContain("@Injectable({ providedIn: 'root' })");
      expect(header).toContain('export class PetService');
      expect(header).toContain('private readonly http = inject(HttpClient)');
    });

    it('generates @Injectable without provideIn when set to false', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: false,
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).toContain('@Injectable()');
      expect(header).not.toContain('providedIn');
    });

    it('generates @Injectable with custom provideIn value', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'any',
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).toContain("@Injectable({ providedIn: 'any' })");
    });

    it('includes HttpClientOptions interface when isRequestOptions is true', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).toContain('interface HttpClientOptions');
      expect(header).toContain('readonly headers?: HttpHeaders');
      expect(header).toContain('readonly referrerPolicy?: ReferrerPolicy');
      expect(header).toContain('type HttpClientObserveOptions');
    });

    describe('HttpClientOptions per Angular version (#4898)', () => {
      const alias =
        "type HttpClientOptions = Omit<HttpClientCommonOptions, 'observe' | 'responseType'>;";

      const generate = (
        packageJson: NormalizedOutputOptions['packageJson'],
        overrides: Parameters<typeof createHeaderParams>[0] = {},
      ) => {
        const output = createOutput({ packageJson });
        const header = generateAngularHeader(
          createHeaderParams({ output, ...overrides }),
        );
        const imports = generateDependencyImports(
          header as string,
          getAngularDependencies(false, false, packageJson) as Parameters<
            typeof generateDependencyImports
          >[1],
          undefined,
          false,
          false,
        );
        return { header, imports };
      };

      it.each([
        { dependencies: { '@angular/core': '^22.0.0' } },
        {
          dependencies: { '@angular/core': 'catalog:angular' },
          resolvedVersions: { '@angular/core': '22.3.4' },
        },
      ])("uses Angular's type from version 22: %j", (packageJson) => {
        const { header, imports } = generate(packageJson);

        expect(header).toContain(alias);
        expect(header).not.toContain('interface HttpClientOptions');
        expect(header).toContain(
          'type HttpClientBodyOptions = HttpClientOptions & {',
        );
        expect(imports).toMatch(
          /import type \{\s*HttpClientCommonOptions\s*\} from '@angular\/common\/http';/,
        );
        expect(imports).not.toMatch(/\bHttp(Headers|Context|Params)\b/);
      });

      it.each([
        undefined,
        {},
        { dependencies: { '@angular/core': 'catalog:angular' } },
        { dependencies: { '@angular/core': '^21.2.0' } },
        {
          dependencies: { '@angular/core': '>=21.0.0' },
          resolvedVersions: { '@angular/core': '21.2.28' },
        },
      ])(
        'keeps the interface when Angular may be older than 22: %j',
        (packageJson) => {
          const { header, imports } = generate(packageJson);

          expect(header).toContain(HTTP_CLIENT_OPTIONS_TEMPLATE);
          expect(header).not.toContain('HttpClientCommonOptions');
          expect(imports).toContain('HttpContext');
          expect(imports).toContain('HttpParams');
          expect(imports).not.toContain('HttpClientCommonOptions');
        },
      );

      it.each([{ isRequestOptions: false }, { isGlobalMutator: true }])(
        'does not import the type when no options type is emitted: %j',
        (overrides) => {
          const verb = createVerbOption();
          verb.override.requestOptions = overrides.isRequestOptions ?? true;
          const { header, imports } = generate(
            { dependencies: { '@angular/core': '22.0.0' } },
            { ...overrides, verbOptions: { getPetById: verb } },
          );

          expect(header).not.toContain('HttpClientCommonOptions');
          expect(imports).not.toContain('HttpClientCommonOptions');
        },
      );
    });

    it('omits event and response option types when observeOverloads is false (#4458)', () => {
      const verbOption = createVerbOption();
      verbOption.override.angular.observeOverloads = false;

      const header = generateAngularHeader(
        createHeaderParams({ verbOptions: { getPetById: verbOption } }),
      );

      expect(header).toContain('type HttpClientBodyOptions');
      expect(header).toContain('type HttpClientObserveOptions');
      expect(header).not.toContain('HttpClientEventOptions');
      expect(header).not.toContain('HttpClientResponseOptions');
    });

    it('omits the observe option types when every operation has several response content types', () => {
      const multiContent = createVerbOption({
        response: {
          ...baseResponse(),
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        },
      });

      const header = generateAngularHeader(
        createHeaderParams({ verbOptions: { getPetById: multiContent } }),
      );
      expect(header).toContain('interface HttpClientOptions');
      expect(header).not.toMatch(
        /HttpClient(Body|Event|Response|Observe)Options/,
      );

      const mixedHeader = generateAngularHeader(
        createHeaderParams({
          verbOptions: {
            getPetById: multiContent,
            listPets: createVerbOption({
              operationId: 'listPets',
              operationName: 'listPets',
            }),
          },
        }),
      );
      expect(mixedHeader).toContain('type HttpClientEventOptions');
      expect(mixedHeader).toContain('type HttpClientObserveOptions');
    });

    it('keeps event and response option types when observeOverloads is enabled', () => {
      const header = generateAngularHeader(createHeaderParams());

      expect(header).toContain('type HttpClientEventOptions');
      expect(header).toContain('type HttpClientResponseOptions');
    });

    it.each([
      ['disabled first', [false, true]],
      ['enabled first', [true, false]],
    ])(
      'keeps event and response option types when only some operations disable observeOverloads (%s)',
      (_, settings) => {
        const verbOptions = Object.fromEntries(
          settings.map((observeOverloads, index) => {
            const operationName = `operation${index}`;
            const verbOption = createVerbOption({
              operationId: operationName,
              operationName,
            });
            verbOption.override.angular.observeOverloads = observeOverloads;
            return [operationName, verbOption];
          }),
        );

        const header = generateAngularHeader(
          createHeaderParams({ verbOptions }),
        );

        expect(header).toContain('type HttpClientEventOptions');
        expect(header).toContain('type HttpClientResponseOptions');
      },
    );

    it('omits HttpClientOptions when isRequestOptions is false', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: false,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).not.toContain('interface HttpClientOptions');
    });

    it('omits HttpClientOptions when isGlobalMutator is true', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: true,
          provideIn: 'root',
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).not.toContain('interface HttpClientOptions');
    });

    it('includes ThirdParameter when isMutator is true', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: true,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).toContain('type ThirdParameter');
    });

    it('omits ThirdParameter when isMutator is false', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          verbOptions: {},
        }),
      );

      expect(header).not.toContain('type ThirdParameter');
    });

    it.each([true, false])(
      'emits only the option types used by each method (mutator options: %s)',
      (enabled) => {
        const custom = createVerbOption({
          mutator: {
            name: 'send',
            path: './send',
            default: false,
            hasErrorType: false,
            errorTypeName: '',
            hasSecondArg: true,
            hasThirdArg: true,
            isHook: false,
          },
        });
        const regular = createVerbOption({ operationName: 'listPets' });
        custom.override.requestOptions = enabled;
        regular.override.requestOptions = !enabled;
        const header = generateAngularHeader(
          createHeaderParams({
            isMutator: true,
            isRequestOptions: !enabled,
            verbOptions: { custom, regular },
          }),
        );
        expect(header).toContain(
          enabled ? 'type ThirdParameter' : 'HttpClientOptions',
        );
        expect(header).not.toContain(
          enabled ? 'HttpClientOptions' : 'type ThirdParameter',
        );
      },
    );

    it('emits filterParams helper for untagged operations in tags-split default file (#3103)', () => {
      const verbOptionWithQueryParams = createVerbOption({
        tags: [],
        queryParams: createQueryParams({
          schema: { name: 'GetApiProductParams', model: '', imports: [] },
        }),
      });

      const header = generateAngularHeader(
        createHeaderParams({
          title: 'DefaultService',
          verbOptions: { getApiProduct: verbOptionWithQueryParams },
          tag: 'default',
        }),
      );

      expect(header).toContain('function filterParams(');
    });

    it('serializes Date query params to ISO instead of dropping them (#3856)', () => {
      const verbOptionWithQueryParams = createVerbOption({
        tags: [],
        queryParams: createQueryParams({
          schema: { name: 'GetApiProductParams', model: '', imports: [] },
        }),
      });

      const header = generateAngularHeader(
        createHeaderParams({
          title: 'DefaultService',
          verbOptions: { getApiProduct: verbOptionWithQueryParams },
          tag: 'default',
        }),
      );

      expect(header).toContain('value instanceof Date');
      expect(header).toContain('value.toISOString()');
    });

    it('reads the values of an HttpParams in options.params before merging them', () => {
      const header = generateAngularHeader(
        createHeaderParams({
          verbOptions: {
            getApiProduct: createVerbOption({
              queryParams: createQueryParams({
                schema: { name: 'GetApiProductParams', model: '', imports: [] },
              }),
            }),
          },
        }),
      );

      // Spreading an `HttpParams` copies `map`, `encoder`, `updates` and
      // `cloneFrom` instead of the params, which `filterParams` then drops.
      expect(header).toContain(
        'function paramsToObject(params: object | undefined): object {',
      );
      expect(header).toContain(
        'httpParams.keys().map((key) => [key, httpParams.getAll(key) ?? []])',
      );
    });

    it('omits paramsToObject when no operation merges options.params', () => {
      const withoutQueryParams = generateAngularHeader(createHeaderParams());
      const withMutator = generateAngularHeader(
        createHeaderParams({
          verbOptions: {
            getApiProduct: createVerbOption({
              queryParams: createQueryParams({
                schema: { name: 'GetApiProductParams', model: '', imports: [] },
              }),
              mutator: {
                name: 'customHttpRequest',
                path: './custom-instance.ts',
                default: false,
                hasSecondArg: true,
                hasThirdArg: false,
                isHook: false,
              } as GeneratorVerbOptions['mutator'],
            }),
          },
        }),
      );

      expect(withoutQueryParams).not.toContain('function paramsToObject');
      expect(withMutator).not.toContain('function paramsToObject');
    });

    it('renames filterParams and paramsToObject when overridden imports use those names (#4966)', () => {
      const paramsFilter = {
        name: 'filterParams',
        path: './helpers.ts',
        default: false,
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      } as GeneratorVerbOptions['paramsFilter'];
      const output = createOutput({
        override: {
          ...createOutput().override,
          operations: {
            readX: {
              paramsFilter: {
                path: './helpers.ts',
                name: 'filterParams',
                default: false,
              },
            },
            readZ: {
              paramsFilter: {
                path: './helpers.ts',
                name: 'paramsToObject',
                default: false,
              },
            },
          },
        },
      });
      const readX = createVerbOption({
        operationId: 'readX',
        operationName: 'readX',
        queryParams: createQueryParams({
          schema: { name: 'ReadXParams', model: '', imports: [] },
        }),
        paramsFilter,
      });
      const readY = createVerbOption({
        operationId: 'readY',
        operationName: 'readY',
        queryParams: createQueryParams({
          schema: { name: 'ReadYParams', model: '', imports: [] },
        }),
      });

      const header = generateAngularHeader(
        createHeaderParams({
          output,
          verbOptions: { readX, readY },
        }),
      );
      const spec = {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
      };
      const readXImpl = generateHttpClientImplementation(readX, {
        route: '/api/x',
        context: { spec, output },
      });
      const readYImpl = generateHttpClientImplementation(readY, {
        route: '/api/y',
        context: { spec, output },
      });

      expect(header).toContain('function filterParams2(');
      expect(header).not.toContain('function filterParams(');
      expect(header).toContain('function paramsToObject2(');
      expect(header).not.toContain('function paramsToObject(');
      expect(readXImpl).toContain('filterParams(');
      expect(readXImpl).not.toContain('filterParams2(');
      expect(readYImpl).toContain('filterParams2(');
      expect(readYImpl).toContain('paramsToObject2(options?.params)');
    });

    it('reserves nested formData.mutator.name when selecting helper names (#5105)', () => {
      const output = createOutput({
        override: {
          ...createOutput().override,
          formData: {
            disabled: false,
            arrayHandling: 'serialize' as never,
            mutator: {
              path: './form-data.ts',
              name: 'filterParams2',
              default: false,
            },
          },
          operations: {
            tagAOp: {
              paramsFilter: {
                path: './helpers.ts',
                name: 'filterParams',
                default: false,
              },
            },
          },
        },
      });
      const spec = {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
      };
      const readY = createVerbOption({
        operationId: 'readY',
        operationName: 'readY',
        queryParams: createQueryParams({
          schema: { name: 'ReadYParams', model: '', imports: [] },
        }),
      });

      const header = generateAngularHeader(
        createHeaderParams({
          output,
          spec,
          verbOptions: { readY },
        }),
      );
      const readYImpl = generateHttpClientImplementation(readY, {
        route: '/api/y',
        context: { spec, output },
      });

      expect(header).toContain('function filterParams3(');
      expect(readYImpl).toContain('filterParams3(');
    });

    it('includes both explicit default-tagged and untagged operations in the default bucket', () => {
      const untaggedVerb = createVerbOption({
        operationId: 'getUntaggedProduct',
        tags: [],
        queryParams: createQueryParams({
          schema: { name: 'GetApiProductParams', model: '', imports: [] },
        }),
      });
      const explicitDefaultVerb = createVerbOption({
        operationId: 'getTaggedDefaultProduct',
        tags: ['default'],
      });

      const header = generateAngularHeader(
        createHeaderParams({
          title: 'DefaultService',
          verbOptions: {
            getUntaggedProduct: untaggedVerb,
            getTaggedDefaultProduct: explicitDefaultVerb,
          },
          tag: 'default',
        }),
      );

      expect(header).toContain('function filterParams(');
    });

    it('does not enable the implicit default bucket when only explicit default tags exist', () => {
      const explicitDefaultVerb = createVerbOption({
        operationId: 'getTaggedDefaultProduct',
        tags: ['default'],
      });

      const header = generateAngularHeader(
        createHeaderParams({
          title: 'DefaultService',
          verbOptions: { getTaggedDefaultProduct: explicitDefaultVerb },
          tag: 'default',
        }),
      );

      expect(header).not.toContain('function filterParams(');
    });

    // Issue #3326: a user-supplied `paramsFilter` mutator owns the filter
    // logic entirely, so the shared built-in helper would be dead code if
    // every operation overrides it.
    it('suppresses the shared filterParams helper when every operation has paramsFilter', () => {
      const verbOptionWithCustomFilter = createVerbOption({
        queryParams: createQueryParams({
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
        }),
        paramsFilter: {
          name: 'myFilter',
          path: './my-filter',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      });

      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          verbOptions: { getPetById: verbOptionWithCustomFilter },
        }),
      );

      expect(header).not.toContain('function filterParams(');
    });

    it('still emits the shared helper when at least one operation lacks paramsFilter', () => {
      const verbWithFilter = createVerbOption({
        operationName: 'a',
        typeName: 'a',
        queryParams: createQueryParams({
          schema: { name: 'AParams', model: '', imports: [] },
        }),
        paramsFilter: {
          name: 'myFilter',
          path: './my-filter',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      });
      const verbWithoutFilter = createVerbOption({
        operationName: 'b',
        typeName: 'b',
        queryParams: createQueryParams({
          schema: { name: 'BParams', model: '', imports: [] },
        }),
      });

      const header = generateAngularHeader(
        createHeaderParams({
          title: 'PetService',
          verbOptions: { a: verbWithFilter, b: verbWithoutFilter },
        }),
      );

      expect(header).toContain('function filterParams(');
    });
  });

  // ── Footer ────────────────────────────────────────────────────────────

  describe('generateAngularFooter', () => {
    it('closes the class with };', () => {
      const footer = generateAngularFooter({
        operationNames: [],
        title: 'PetService',
        hasMutator: false,
        hasAwaitedType: false,
      } as never);

      expect(footer).toContain('};');
    });

    it('emits the aliases carried on the given operations', async () => {
      const verbOption = createVerbOption();
      const options = createGeneratorOptions();
      const { returnType } = await generateAngular(
        verbOption,
        options,
        'angular',
        createOutput(),
      );

      const footer = generateAngularFooter({
        operations: [
          { operationName: 'getPetById', types: { result: returnType } },
        ],
        title: 'PetService',
        hasMutator: false,
        hasAwaitedType: false,
      } as never);

      expect(footer).toContain(
        'export type GetPetByIdClientResult = NonNullable<Pet>',
      );
    });

    it('omits aliases for operations without a returnType', () => {
      const footer = generateAngularFooter({
        operations: [{ operationName: 'someOtherOperation' }],
        title: 'PetService',
        hasMutator: false,
        hasAwaitedType: false,
      } as never);

      expect(footer).not.toContain('ClientResult');
    });

    it('emits one alias per operation, including variants sharing an operationId', async () => {
      // splitByContentType variants share one operationId; each operation
      // carries its own alias, so both are emitted.
      const options = createGeneratorOptions();
      const withJson = (
        await generateAngular(
          createVerbOption({
            operationId: 'updatePet',
            operationName: 'updatePetWithJson',
            typeName: 'updatePetWithJson',
          }),
          options,
          'angular',
          createOutput(),
        )
      ).returnType;
      const withFormData = (
        await generateAngular(
          createVerbOption({
            operationId: 'updatePet',
            operationName: 'updatePetWithFormData',
            typeName: 'updatePetWithFormData',
          }),
          options,
          'angular',
          createOutput(),
        )
      ).returnType;

      const footer = generateAngularFooter({
        operations: [
          { operationName: 'updatePetWithJson', types: { result: withJson } },
          {
            operationName: 'updatePetWithFormData',
            types: { result: withFormData },
          },
        ],
        title: 'PetService',
        hasMutator: false,
        hasAwaitedType: false,
      } as never);

      expect(footer).toContain('UpdatePetWithJsonClientResult');
      expect(footer).toContain('UpdatePetWithFormDataClientResult');
    });

    it('gives each operation its own alias when method names collide', async () => {
      // A custom `operationName` override can return the same method name
      // for different routes (global reservation renames them at a higher
      // layer); the alias travels with each operation, so a collision can
      // never swap or drop one.
      const options = createGeneratorOptions();
      const project = await generateAngular(
        createVerbOption({
          operationName: 'getStatus',
          typeName: 'getProjectStatus',
          response: baseResponse({
            definition: { success: 'ProjectStatus', errors: 'Error' },
          }),
        }),
        options,
        'angular',
        createOutput(),
      );
      const search = await generateAngular(
        createVerbOption({
          operationName: 'getStatus',
          typeName: 'getSearchStatus',
          response: baseResponse({
            definition: { success: 'SearchStatus', errors: 'Error' },
          }),
        }),
        options,
        'angular',
        createOutput(),
      );

      const footer = generateAngularFooter({
        operations: [
          { operationName: 'getStatus', types: { result: project.returnType } },
          { operationName: 'getStatus', types: { result: search.returnType } },
        ],
        title: 'PetService',
        hasMutator: false,
        hasAwaitedType: false,
      } as never);

      expect(footer).toContain(
        'export type GetProjectStatusClientResult = NonNullable<ProjectStatus>',
      );
      expect(footer).toContain(
        'export type GetSearchStatusClientResult = NonNullable<SearchStatus>',
      );
    });
  });

  // ── Implementation — GET ──────────────────────────────────────────────

  // ── paramsFilter + nonPrimitiveKeys (issue #3326) ─────────────────────

  describe('query parameter filtering (#3326)', () => {
    const customFilter = {
      name: 'myFilter',
      path: './my-filter',
      default: false,
      hasErrorType: false,
      errorTypeName: '',
      hasSecondArg: false,
      hasThirdArg: false,
      isHook: false,
    };

    it('does not emit a passthrough set without a paramsSerializer', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          originalSchema: {} as never,
          requiredNullableKeys: [],
          nonPrimitiveKeys: ['filters'],
        },
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      // Without a consumer that can handle a raw object, the passthrough set
      // would make `filterParams` return `unknown` (uncompilable against
      // HttpClient). `filters` is dropped instead. See #3326.
      expect(impl).not.toContain('new Set<string>(["filters"])');
    });

    it.each([false, true])(
      'passes object params to a paramsSerializer as they are, useBigInt: %s',
      (useBigInt) => {
        const verbOption = createVerbOption({
          override: { ...createVerbOption().override, useBigInt },
          queryParams: {
            schema: { name: 'GetPetByIdParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            originalSchema: {} as never,
            requiredNullableKeys: [],
            nonPrimitiveKeys: ['filters'],
          },
          paramsSerializer: {
            name: 'mySerializer',
            path: './my-serializer',
            default: false,
            hasErrorType: false,
            errorTypeName: '',
            hasSecondArg: false,
            hasThirdArg: false,
            isHook: false,
          },
        });
        const options = createGeneratorOptions();

        const impl = generateHttpClientImplementation(verbOption, options);

        // `filterParams` would drop the object in `filters`.
        expect(impl).toContain(
          'mySerializer(Object.fromEntries(Object.entries({...params, ...paramsToObject(options?.params)}).filter(([, value]) => value != null)) as any)',
        );
      },
    );

    it('filters an encoded copy of formatType query values', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          formatTypeEncoding: {
            statements: ['encodedParams.after = toIso(encodedParams.after);'],
          },
        },
      });

      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(impl).toContain(
        'const encodedParams = { ...params };\nencodedParams.after = toIso(encodedParams.after);',
      );
      expect(impl).toContain(
        'filterParams({...encodedParams, ...paramsToObject(options?.params)}',
      );
    });

    it('uses the same bigint filter without a caller options argument', () => {
      const output = createOutput();
      output.override.useBigInt = true;
      const verb = createVerbOption({ queryParams: createQueryParams() });
      verb.override.requestOptions = false;
      verb.override.useBigInt = true;
      const impl = generateHttpClientImplementation(
        verb,
        createGeneratorOptions(),
      );

      expect(impl).toContain(
        'const filteredParams = filterParams(params ?? {}',
      );
      expect(impl).toContain('params: filteredParams');
      expect(impl).not.toContain('options?.params');
      const header = generateAngularHeader(
        createHeaderParams({ output, verbOptions: { getPetById: verb } }),
      );
      expect(header).toContain('function filterParams(');
      expect(header).toContain("typeof value === 'bigint'");
      expect(header).not.toContain('function paramsToObject(');
      expect(header).not.toContain('HttpClientOptions');
    });

    it('emits the query helpers when an operation enables request options', () => {
      const verb = createVerbOption({ queryParams: createQueryParams() });
      const header = generateAngularHeader(
        createHeaderParams({
          isRequestOptions: false,
          verbOptions: { getPetById: verb },
        }),
      );
      expect(header).toContain('function paramsToObject(');
      expect(header).toContain('HttpClientOptions');
    });

    describe('useBigInt', () => {
      const jsonVerbOption = (
        overrides: Partial<GeneratorVerbOptions> = {},
        overrideOptions: object = {},
        isOptional = false,
      ) => {
        const verbOption = createVerbOption();
        return createVerbOption({
          verb: 'post',
          body: {
            ...verbOption.body,
            definition: 'Pet',
            implementation: 'pet',
            contentType: 'application/json',
            isOptional,
          },
          override: {
            ...verbOption.override,
            useBigInt: true,
            ...overrideOptions,
          },
          ...overrides,
        });
      };
      const generate = (...args: Parameters<typeof jsonVerbOption>) =>
        generateHttpClientImplementation(
          jsonVerbOption(...args),
          createGeneratorOptions(),
        );

      it.each(['post', 'put', 'patch', 'delete', 'query'] as const)(
        'serializes the JSON body of a %s request and sets its Content-Type',
        (verb) => {
          const impl = generate({ verb });

          expect(impl).toContain(
            'globalThis.JSON.stringify(pet, (_key, v: unknown)',
          );
          expect(impl).toContain(
            "headers: Object.entries<string>({ 'Content-Type': 'application/json' }).reduce((merged, [key, value]) => (merged.has(key) ? merged : merged.set(key, value)), options?.headers instanceof HttpHeaders ? options.headers : new HttpHeaders(options?.headers))",
          );
        },
      );

      it('sets the Content-Type without request options', () => {
        expect(generate({}, { requestOptions: false })).toContain(
          "headers: {'Content-Type': 'application/json'}",
        );
      });

      it('sets no Content-Type when an optional body is left out', () => {
        const impl = generate({}, {}, true);

        expect(impl).toContain('...(pet === undefined ? {} :');
      });

      it('keeps static headers once, replaced by those of the caller', () => {
        const impl = generate(
          {},
          {
            requestOptions: { headers: { 'X-Static': 'yes' } },
            angular: {
              ...createVerbOption().override.angular,
              observeMode: 'body',
            },
          },
        );

        expect(impl.match(/X-Static/g)).toHaveLength(1);
        expect(impl).toContain('new HttpHeaders(options?.headers ?? {');
      });

      it('passes the body to a mutator as it is', () => {
        const impl = generate({
          mutator: {
            name: 'customInstance',
            path: './custom-instance.ts',
            default: false,
            hasErrorType: false,
            errorTypeName: '',
            hasSecondArg: true,
            hasThirdArg: false,
            isHook: false,
          },
        });

        expect(impl).toContain('data: pet');
        expect(impl).not.toContain('JSON.stringify');
      });

      it('leaves the request as it is when the option is off', () => {
        const impl = generate({}, { useBigInt: false });

        expect(impl).not.toContain('JSON.stringify');
        expect(impl).not.toContain('Content-Type');
      });
    });

    it('encodes `content` query values as JSON before merging options.params', () => {
      const impl = generateHttpClientImplementation(
        createVerbOption({
          queryParams: {
            schema: { name: 'GetPetByIdParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            jsonKeys: ['filter'],
          },
        }),
        createGeneratorOptions(),
      );

      expect(impl).toContain("['filter'].includes(key)");
      expect(impl).toMatch(
        /filterParams\(\{\.\.\.Object\.fromEntries\(.*JSON\.stringify\(value\).*, \.\.\.paramsToObject\(options\?\.params\)\}/,
      );
    });

    it('filters an encoded copy of formatType query values for a mutator', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          formatTypeEncoding: {
            statements: ['encodedParams.after = toIso(encodedParams.after);'],
          },
        },
        mutator: {
          name: 'customHttpRequest',
          path: './custom-instance.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        } as GeneratorVerbOptions['mutator'],
      });

      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(impl).toContain(
        'const encodedParams = { ...params };\nencodedParams.after = toIso(encodedParams.after);',
      );
      expect(impl).toContain('params: filterParams(encodedParams');
    });

    it('replaces the built-in filter with the user-supplied paramsFilter', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          originalSchema: {} as never,
          requiredNullableKeys: [],
        },
        paramsFilter: customFilter,
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      // Filtered params come from `myFilter(...)`; the built-in helper is
      // not called for this operation.
      expect(impl).toContain(
        'const filteredParams = myFilter({...params, ...paramsToObject(options?.params)})',
      );
      expect(impl).not.toContain('filterParams({...params');
    });

    it('wraps a configured paramsSerializer around the custom paramsFilter', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          originalSchema: {} as never,
          requiredNullableKeys: [],
        },
        paramsFilter: customFilter,
        paramsSerializer: {
          name: 'mySerializer',
          path: './my-serializer',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        'const filteredParams = params ? mySerializer(myFilter({...params, ...paramsToObject(options?.params)}) as any) : undefined',
      );
    });

    it('skips a configured paramsSerializer when params is missing', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          originalSchema: {} as never,
          requiredNullableKeys: [],
        },
        paramsSerializer: {
          name: 'mySerializer',
          path: './my-serializer',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        'const filteredParams = params ? mySerializer(Object.fromEntries(Object.entries({...params, ...paramsToObject(options?.params)}).filter(([, value]) => value != null)) as any) : undefined;',
      );
    });

    it('preserves required nullable params in request-options mode when a paramsSerializer is configured', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          originalSchema: {} as never,
          requiredNullableKeys: ['filters'],
        },
        paramsSerializer: {
          name: 'mySerializer',
          path: './my-serializer',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        'const filteredParams = params ? mySerializer(Object.fromEntries(Object.entries({...params, ...paramsToObject(options?.params)}).filter(([key, value]) => value != null || (value === null && ["filters"].includes(key)))) as any) : undefined',
      );
    });
  });

  // ── object query param serialization (issue #3705) ────────────────────

  describe('query parameter object serialization (#3705)', () => {
    const objectQueryParams: GeneratorVerbOptions['queryParams'] = {
      schema: { name: 'SearchCatalogParams', model: '', imports: [] },
      deps: [],
      isOptional: true,
      originalSchema: {} as never,
      requiredNullableKeys: [],
      objectQueryParams: [{ key: 'arg0', strategy: 'flatten' }],
    };

    it('emits the object-serialization strategies by default (no serializer/filter)', () => {
      const verbOption = createVerbOption({ queryParams: objectQueryParams });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('{"arg0":"flatten"} as const');
    });

    it('passes object params to a paramsSerializer without the strategies', () => {
      const verbOption = createVerbOption({
        queryParams: {
          ...objectQueryParams,
          nonPrimitiveKeys: ['arg0'],
        },
        paramsSerializer: {
          name: 'mySerializer',
          path: './my-serializer',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).not.toContain('as const');
      expect(impl).toContain(
        'mySerializer(Object.fromEntries(Object.entries({...params, ...paramsToObject(options?.params)}).filter(([, value]) => value != null)) as any)',
      );
    });

    it('suppresses the strategies when a paramsFilter is configured', () => {
      const verbOption = createVerbOption({
        queryParams: objectQueryParams,
        paramsFilter: {
          name: 'myFilter',
          path: './my-filter',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: false,
          hasThirdArg: false,
          isHook: false,
        },
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).not.toContain('as const');
      expect(impl).not.toContain('filterParams(');
    });

    it('restores the pre-#3705 (dropping) behavior with queryObjectSerialization: legacy', () => {
      const legacyVerbOption = createVerbOption({
        queryParams: objectQueryParams,
        override: {
          ...createVerbOption().override,
          angular: {
            ...angularOverride('httpClient', false),
            queryObjectSerialization: 'legacy',
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = createGeneratorOptions();

      const legacyImpl = generateHttpClientImplementation(
        legacyVerbOption,
        options,
      );

      const specVerbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          originalSchema: {} as never,
          requiredNullableKeys: [],
        },
      });
      const specImpl = generateHttpClientImplementation(
        specVerbOption,
        options,
      );

      expect(legacyImpl).not.toContain('as const');
      expect(legacyImpl).not.toContain('objectParamStrategies');
      // Byte-identical (modulo the operation name/type) to a plain query
      // param operation with no object-serialization metadata at all.
      expect(
        legacyImpl.replaceAll('SearchCatalogParams', 'GetPetByIdParams'),
      ).toBe(specImpl);
    });

    it('includes the object-serialization overload in the header only when an operation needs it', () => {
      const headerWithObjectParams = generateAngularHeader(
        createHeaderParams({
          verbOptions: {
            searchCatalog: createVerbOption({
              operationName: 'searchCatalog',
              queryParams: objectQueryParams,
            }),
          },
        }),
      );
      const headerWithoutObjectParams =
        generateAngularHeader(createHeaderParams());

      expect(headerWithObjectParams).toContain('objectParamStrategies');
      expect(headerWithoutObjectParams).not.toContain('objectParamStrategies');
    });
  });

  describe('generateHttpClientImplementation', () => {
    it('generates a GET method with typed return', () => {
      const verbOption = createVerbOption();
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('getPetById<TData = Pet>');
      expect(impl).toContain('this.http.get<TData>');
      expect(impl).toContain('Observable<TData>');
    });

    it('includes petId parameter in the method signature', () => {
      const verbOption = createVerbOption();
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('petId: string');
    });

    it('includes HttpClientOptions parameter when requestOptions is true', () => {
      const verbOption = createVerbOption();
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('options?: HttpClientObserveOptions');
    });

    it('omits HttpClientOptions when requestOptions is false', () => {
      const verbOption = createVerbOption({
        override: {
          requestOptions: false,
          formData: { disabled: true, arrayHandling: 'serialize' },
          formUrlEncoded: true,
          paramsSerializerOptions: undefined,
          angular: angularOverride('httpClient', false),
        } as GeneratorVerbOptions['override'],
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).not.toContain('options?: HttpClientOptions');
    });

    // ── Observe overloads ─────────────────────────────────────────────

    it('generates observe overloads for body, events, and response', () => {
      const verbOption = createVerbOption();
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('HttpClientBodyOptions');
      expect(impl).toContain('HttpClientEventOptions');
      expect(impl).toContain('HttpClientResponseOptions');
      expect(impl).toContain('Observable<TData>');
      expect(impl).toContain('Observable<HttpEvent<TData>>');
      expect(impl).toContain('Observable<AngularHttpResponse<TData>>');
    });

    it('emits only the body overload when observeOverloads is false', () => {
      const verbOption = createVerbOption({
        override: {
          requestOptions: true,
          formData: { disabled: true, arrayHandling: 'serialize' },
          formUrlEncoded: true,
          paramsSerializerOptions: undefined,
          angular: {
            ...angularOverride('httpClient', false),
            observeOverloads: false,
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        'options?: HttpClientBodyOptions): Observable<TData>;',
      );
      expect(impl).not.toContain('HttpClientEventOptions');
      expect(impl).not.toContain('HttpClientResponseOptions');
    });

    it('keeps observe overloads when observeOverloads is unset', () => {
      const { observeOverloads: _, ...angular } = angularOverride(
        'httpClient',
        false,
      );
      const verbOption = createVerbOption({
        override: {
          requestOptions: true,
          formData: { disabled: true, arrayHandling: 'serialize' },
          formUrlEncoded: true,
          paramsSerializerOptions: undefined,
          angular,
        } as GeneratorVerbOptions['override'],
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('HttpClientEventOptions');
      expect(impl).toContain('HttpClientResponseOptions');
    });

    it('skips observe overloads when requestOptions is false', () => {
      const verbOption = createVerbOption({
        override: {
          requestOptions: false,
          formData: { disabled: true, arrayHandling: 'serialize' },
          formUrlEncoded: true,
          paramsSerializerOptions: undefined,
          angular: angularOverride('httpClient', false),
        } as GeneratorVerbOptions['override'],
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).not.toContain("observe?: 'body'");
      expect(impl).not.toContain("observe: 'events'");
    });

    // ── POST (mutation) ───────────────────────────────────────────────

    it('generates a POST method with body parameter', () => {
      const verbOption = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        typeName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        body: {
          implementation: 'createPetBody',
          definition: 'CreatePetBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        props: [
          {
            name: 'createPetBody',
            definition: 'createPetBody: CreatePetBody',
            implementation: 'createPetBody: CreatePetBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
      });
      const options = createGeneratorOptions({ route: '/api/pets' });

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('createPet<TData = Pet>');
      expect(impl).toContain('this.http.post<TData>');
      expect(impl).toContain('createPetBody: CreatePetBody');
    });

    // ── PUT ───────────────────────────────────────────────────────────

    it('generates a PUT method', () => {
      const verbOption = createVerbOption({
        operationId: 'updatePet',
        operationName: 'updatePet',
        typeName: 'updatePet',
        verb: 'put',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        body: {
          implementation: 'updatePetBody',
          definition: 'UpdatePetBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        props: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'updatePetBody',
            definition: 'updatePetBody: UpdatePetBody',
            implementation: 'updatePetBody: UpdatePetBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
      });
      const options = createGeneratorOptions({
        route: '/api/pets/${petId}',
      });

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('updatePet<TData = Pet>');
      expect(impl).toContain('this.http.put<TData>');
    });

    // ── DELETE ────────────────────────────────────────────────────────

    it('generates a DELETE method', () => {
      const verbOption = createVerbOption({
        operationId: 'deletePet',
        operationName: 'deletePet',
        typeName: 'deletePet',
        verb: 'delete',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        body: {
          implementation: '',
          definition: '',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: '',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: true,
        },
        response: baseResponse({
          definition: { success: 'void', errors: 'Error' },
          types: {
            success: [createSuccessType('void', 'application/json')],
            errors: [],
          },
        }),
        props: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
        ],
      });
      const options = createGeneratorOptions({
        route: '/api/pets/${petId}',
      });

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('deletePet<TData = void>');
      expect(impl).toContain('this.http.delete<TData>');
    });

    // ── Non-model types (string, Blob) ────────────────────────────────

    it('skips generic TData for string response types', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string', errors: 'Error' },
          types: {
            success: [createSuccessType('string', 'text/plain')],
            errors: [],
          },
          contentTypes: ['text/plain'],
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      // string is not a model type — no <TData> generic
      expect(impl).not.toContain('getPetById<TData');
      expect(impl).toContain('getPetById(');
      expect(impl).toContain('this.http.get(');
      expect(impl).toContain("responseType: 'text'");
      expect(impl).toContain('as Observable<string>');
    });

    it('emits HttpClient generic for JSON primitive string responses', () => {
      const verbOption = createVerbOption({
        operationId: 'authenticate',
        operationName: 'authenticate',
        typeName: 'authenticate',
        verb: 'post',
        route: '/api/auth',
        pathRoute: '/api/auth',
        params: [],
        body: {
          implementation: 'authenticateBody',
          definition: 'AuthenticateBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: true,
        },
        props: [
          {
            name: 'authenticateBody',
            definition: 'authenticateBody?: AuthenticateBody',
            implementation: 'authenticateBody?: AuthenticateBody',
            default: false,
            required: false,
            type: GetterPropType.BODY,
          },
        ],
        response: baseResponse({
          definition: { success: 'string', errors: 'Error' },
          types: {
            success: [createSuccessType('string', 'application/json')],
            errors: [],
          },
          contentTypes: ['application/json'],
        }),
      });
      const options = createGeneratorOptions({ route: '/api/auth' });

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).not.toContain('authenticate<TData');
      expect(impl).toContain('this.http.post<string>');
      expect(impl).toContain("if (options?.observe === 'events')");
      expect(impl).toContain("if (options?.observe === 'response')");
      expect(impl).not.toContain("responseType: 'text'");
    });

    it('casts Blob responses when responseType is injected', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Blob', errors: 'Error' },
          types: {
            success: [createSuccessType('Blob', 'application/octet-stream')],
            errors: [],
          },
          contentTypes: ['application/octet-stream'],
          isBlob: true,
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).not.toContain('getPetById<TData');
      expect(impl).toContain("responseType: 'blob'");
      expect(impl).toContain('this.http.get(');
      expect(impl).not.toContain('this.http.get<Blob>');
      expect(impl).toContain('as Observable<Blob>');
    });

    it('skips generic TData for Blob response types', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Blob', errors: 'Error' },
          types: {
            success: [createSuccessType('Blob', 'application/octet-stream')],
            errors: [],
          },
          contentTypes: ['application/octet-stream'],
          isBlob: true,
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).not.toContain('getPetById<TData');
      expect(impl).toContain('this.http.get(');
    });

    // ── Multiple content types ────────────────────────────────────────

    it('generates accept-aware signatures for multiple response types', () => {
      const verbOption = createVerbOption({
        operationId: 'getPetFile',
        operationName: 'getPetFile',
        typeName: 'getPetFile',
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('accept?: GetPetFileAccept');
      expect(impl).toContain('Observable<Pet | string>');
      expect(impl).toContain('this.http.get<Pet>');
      expect(impl).toContain('as Observable<string>');
      // Content-type dispatch logic
      expect(impl).toContain("responseType: 'json'");
      expect(impl).toContain("responseType: 'text'");
      expect(impl).toContain("accept: 'application/json'");
      expect(impl).toContain("accept: 'text/plain'");
      // Default accept prefers JSON when available
      expect(impl).toContain("accept: GetPetFileAccept = 'application/json'");
      // Lowercase specs keep the original check, so their output is unchanged.
      expect(impl).toContain(
        "if (accept.includes('json') || accept.includes('+json'))",
      );
    });

    // A `$ref` response lists its further media types on the first one, so
    // it gets the same `accept` overloads as the inline response (#5053).
    it('generates accept-aware signatures for a referenced response', () => {
      const context = createContextSpec(createOutput());
      context.spec.components = {
        responses: {
          Report: {
            description: 'ok',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
              },
              'text/plain': { schema: { type: 'string' } },
            },
          },
        },
      };
      const verbOption = createVerbOption({
        operationId: 'readRef',
        operationName: 'readRef',
        typeName: 'readRef',
        params: [],
        props: [],
        response: getResponse({
          responses: { '200': { $ref: '#/components/responses/Report' } },
          operationName: 'readRef',
          context,
          resolveRepresentations: true,
        }),
      });

      const header = generateAngularHeader(
        createHeaderParams({ verbOptions: { readRef: verbOption } }),
      );
      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(header).toContain('export type ReadRefAccept');
      expect(impl).toContain(
        "readRef(accept: 'application/json', options?: HttpClientOptions): Observable<ReportResponseOne>;",
      );
      expect(impl).toContain(
        "readRef(accept: 'text/plain', options?: HttpClientOptions): Observable<string>;",
      );
      expect(impl).toContain('accept?: ReadRefAccept');
      expect(impl).toContain('Observable<ReportResponseOne | string>');
      expect(impl).toContain(".set('Accept', accept)");
      expect(impl).toContain("responseType: 'text'");
    });

    // Without resolved representations (Valibot/Effect output) a
    // referenced `text/json` branch keeps the alias type: it is read as
    // JSON, not as the string its `text/` prefix suggests.
    it('types a referenced text/json branch with the alias', () => {
      const context = createContextSpec(createOutput());
      context.spec.components = {
        responses: {
          Report: {
            description: 'ok',
            content: {
              'text/json': {
                schema: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
              },
              'text/plain': { schema: { type: 'string' } },
            },
          },
        },
      };
      const verbOption = createVerbOption({
        operationId: 'readRef',
        operationName: 'readRef',
        typeName: 'readRef',
        params: [],
        props: [],
        response: getResponse({
          responses: { '200': { $ref: '#/components/responses/Report' } },
          operationName: 'readRef',
          context,
        }),
      });

      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(impl).toContain(
        "readRef(accept: 'text/json', options?: HttpClientOptions): Observable<ReportResponse>;",
      );
      expect(impl).toContain(
        "readRef(accept: 'text/plain', options?: HttpClientOptions): Observable<string>;",
      );
    });

    // Media type names are case-insensitive (RFC 9110 §8.3.1). A spec that
    // declares `application/JSON` has to get a method that is typed and
    // requested as JSON, not as a Blob (#4365).
    it('routes uppercase JSON media types to the JSON branch', () => {
      const verbOption = createVerbOption({
        operationId: 'getPetFile',
        operationName: 'getPetFile',
        typeName: 'getPetFile',
        response: baseResponse({
          definition: { success: 'Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/JSON'),
              createSuccessType('Pet', 'application/VND.API+JSON'),
            ],
            errors: [],
          },
          contentTypes: ['application/JSON', 'application/VND.API+JSON'],
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain("if (accept.toLowerCase().includes('json'))");
      expect(impl).toContain('this.http.get<Pet>');
      expect(impl).toContain("responseType: 'json'");
      expect(impl).not.toContain('Blob');
    });

    // The same holds for the text and Blob branches: `APPLICATION/XML` is read
    // as text, and the emitted check has to send it there at runtime too, or
    // the method would be typed `string` while returning parsed JSON (#4369).
    it('routes uppercase text and binary media types to their branches', () => {
      const verbOption = createVerbOption({
        operationId: 'getPetFile',
        operationName: 'getPetFile',
        typeName: 'getPetFile',
        response: baseResponse({
          definition: { success: 'Pet | Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('Pet', 'APPLICATION/XML'),
              createSuccessType('Blob', 'IMAGE/PNG'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'APPLICATION/XML', 'IMAGE/PNG'],
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        "accept: 'APPLICATION/XML', options?: HttpClientOptions): Observable<string>;",
      );
      expect(impl).toContain(
        "accept: 'IMAGE/PNG', options?: HttpClientOptions): Observable<Blob>;",
      );
      expect(impl).toContain('Observable<Pet | string | Blob>');
      expect(impl).toContain("if (accept.toLowerCase().includes('json'))");
      expect(impl).toContain(
        "else if (accept.toLowerCase().startsWith('text/') || accept.toLowerCase().includes('xml'))",
      );
    });

    // Without a JSON success type there is no JSON branch: it would return
    // `Observable<unknown>` against the declared `string | Blob` (#5053).
    it('emits no JSON branch for text and Blob media types', () => {
      const verbOption = createVerbOption({
        operationId: 'getPetFile',
        operationName: 'getPetFile',
        typeName: 'getPetFile',
        response: baseResponse({
          definition: { success: 'string | Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Blob', 'image/png'),
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'image/png'],
        }),
      });

      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(impl).toContain('Observable<string | Blob>');
      expect(impl).not.toContain('unknown');
      expect(impl).not.toContain("responseType: 'json'");
      expect(impl).toContain("responseType: 'text'");
      expect(impl).toContain("responseType: 'blob'");
    });

    it('escapes single quotes in accept media type keys', () => {
      const verbOption = createVerbOption({
        operationId: 'getPetFile',
        operationName: 'getPetFile',
        typeName: 'getPetFile',
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType(
                'Pet',
                "application/json', 'X-Evil': 'injected",
              ),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: [
            "application/json', 'X-Evil': 'injected",
            'text/plain',
          ],
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        "accept: 'application/json\\', \\'X-Evil\\': \\'injected'",
      );
      expect(impl).not.toContain("'X-Evil': 'injected'");
    });

    it('omits text dispatch for JSON and Blob response types', () => {
      const verbOption = createVerbOption({
        operationId: 'getPetImage',
        operationName: 'getPetImage',
        typeName: 'getPetImage',
        response: baseResponse({
          definition: { success: 'Pet | Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('Blob', 'image/png'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'image/png'],
        }),
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('Observable<Pet | Blob>');
      expect(impl).toContain("responseType: 'json'");
      expect(impl).toContain("responseType: 'blob'");
      expect(impl).not.toContain("responseType: 'text'");
      expect(impl).not.toContain('as Observable<string>');
    });

    it('passes request bodies for PUT operations with multiple response types', () => {
      const verbOption = createVerbOption({
        operationId: 'updatePet',
        operationName: 'updatePet',
        typeName: 'updatePet',
        verb: 'put',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        body: {
          implementation: 'updatePetBody',
          definition: 'UpdatePetBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        props: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'updatePetBody',
            definition: 'updatePetBody: UpdatePetBody',
            implementation: 'updatePetBody: UpdatePetBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
      });
      const options = createGeneratorOptions({ route: '/api/pets/${petId}' });

      const impl = generateHttpClientImplementation(verbOption, options);

      const call = impl.replaceAll(/\s+/g, ' ');
      expect(call).toContain(
        'this.http.put<Pet>( `/api/pets/${petId}`, updatePetBody,{',
      );
      expect(call).toContain(
        'this.http.put( `/api/pets/${petId}`, updatePetBody,{',
      );
    });

    // Regression test for https://github.com/orval-labs/orval/issues/3349
    it('places optional body before accept in overloads for multi-content responses', () => {
      const verbOption = createVerbOption({
        operationId: 'confirmReservation',
        operationName: 'confirmReservation',
        typeName: 'confirmReservation',
        verb: 'post',
        route: '/reservations/${token}/confirm',
        pathRoute: '/reservations/{token}/confirm',
        body: {
          implementation: 'confirmReservationBody',
          definition: 'ConfirmReservationBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: true,
        },
        props: [
          {
            name: 'token',
            definition: 'token: string',
            implementation: 'token: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'confirmReservationBody',
            definition:
              'confirmReservationBody?: ConfirmReservationBody | null',
            implementation:
              'confirmReservationBody?: ConfirmReservationBody | null',
            default: false,
            required: false,
            type: GetterPropType.BODY,
          },
        ],
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
      });
      const options = createGeneratorOptions({
        route: '/api/reservations/${token}/confirm',
      });

      const impl = generateHttpClientImplementation(verbOption, options);

      // Body must come before accept in all overload and implementation signatures.
      // Check the first occurrence of each — body must appear first.
      const bodyIdx = impl.indexOf('confirmReservationBody');
      const acceptIdx = impl.indexOf("accept: 'application/json'");
      expect(bodyIdx).toBeGreaterThanOrEqual(0);
      expect(acceptIdx).toBeGreaterThanOrEqual(0);
      expect(bodyIdx).toBeLessThan(acceptIdx);

      // TS1016 regression guard: per-content-type overloads must render the
      // optional body as a positionally required parameter — the `?` is
      // dropped and the type is widened with `| undefined` so a required
      // `accept` literal can follow it. The catch-all fallback overload
      // legitimately keeps `confirmReservationBody?:` because no required
      // parameter follows it there, so we only forbid the optional body
      // form when it's directly followed by a required `accept` literal.
      expect(impl).toMatch(
        /confirmReservationBody:\s*ConfirmReservationBody\s*\|\s*null\s*\|\s*undefined,\s*\n\s*accept:\s*'/,
      );
      expect(impl).not.toMatch(
        /confirmReservationBody\?:[^\n]*\n\s*accept:\s*'/,
      );

      // The HTTP call itself must still pass the body as the positional argument
      expect(impl.replaceAll(/\s+/g, ' ')).toContain(
        'this.http.post<Pet>( `/api/reservations/${token}/confirm`, confirmReservationBody,{',
      );
    });

    // A path param with a schema default is declared optional by core, so it
    // has to follow the body and the required `accept` literal. `0`, `false`
    // and `''` are defaults like any other (#3889).
    it.each([
      ['number', 1, '1'],
      ['number', 0, '0'],
      ['boolean', false, 'false'],
      ['string', '', "''"],
    ] as const)(
      'places a %s path param with default %j after the body and accept in multi-content overloads',
      (type, defaultValue, literal) => {
        const versionParam = {
          name: 'version',
          definition: `version?: ${type}`,
          implementation: `version: ${type} = ${literal}`,
          default: defaultValue,
          required: true,
        };
        const verbOption = createVerbOption({
          operationId: 'updatePet',
          operationName: 'updatePet',
          typeName: 'updatePet',
          verb: 'put',
          route: '/v${version}/pets',
          pathRoute: '/v{version}/pets',
          body: {
            implementation: 'pet',
            definition: 'Pet',
            imports: [],
            schemas: [],
            originalSchema: {} as never,
            contentType: 'application/json',
            formData: '',
            formUrlEncoded: '',
            isBlob: false,
            isOptional: false,
          },
          params: [{ ...versionParam, imports: [] }],
          props: [
            {
              name: 'pet',
              definition: 'pet: Pet',
              implementation: 'pet: Pet',
              default: undefined,
              required: true,
              type: GetterPropType.BODY,
            },
            { ...versionParam, type: GetterPropType.PARAM },
          ],
          response: baseResponse({
            definition: { success: 'Pet | string', errors: 'Error' },
            types: {
              success: [
                createSuccessType('Pet', 'application/json'),
                createSuccessType('string', 'text/plain'),
              ],
              errors: [],
            },
            contentTypes: ['application/json', 'text/plain'],
          }),
        });
        const options = createGeneratorOptions({
          route: '/api/v${version}/pets',
        });

        const impl = generateHttpClientImplementation(verbOption, options);

        for (const accept of [
          "accept: 'application/json'",
          "accept: 'text/plain'",
          'accept?: UpdatePetAccept',
        ]) {
          expect(impl).toContain(
            `updatePet(pet: Pet,\n    ${accept},\n    version?: ${type}, options?: HttpClientOptions)`,
          );
        }
        // TS1016: an optional parameter must not precede a required one.
        expect(impl).not.toMatch(/version\?: [a-z]+,\s*\n\s*pet: Pet/);
      },
    );

    it('places required body before accept in overloads for multi-content responses', () => {
      const verbOption = createVerbOption({
        operationId: 'updatePet',
        operationName: 'updatePet',
        typeName: 'updatePet',
        verb: 'put',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        body: {
          implementation: 'pet',
          definition: 'Pet',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        props: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'pet',
            definition: 'pet: Pet',
            implementation: 'pet: Pet',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
      });
      const options = createGeneratorOptions({
        route: '/api/pets/${petId}',
      });

      const impl = generateHttpClientImplementation(verbOption, options);

      // Body must come before accept in all overload and implementation signatures.
      const bodyIdx = impl.indexOf('pet: Pet');
      const acceptIdx = impl.indexOf("accept: 'application/json'");
      expect(bodyIdx).toBeGreaterThanOrEqual(0);
      expect(acceptIdx).toBeGreaterThanOrEqual(0);
      expect(bodyIdx).toBeLessThan(acceptIdx);

      // Required body must NOT be widened to `Pet | undefined`.
      expect(impl).not.toContain('Pet | undefined');

      // The HTTP call must pass the body as the positional argument.
      expect(impl.replaceAll(/\s+/g, ' ')).toContain(
        'this.http.put<Pet>( `/api/pets/${petId}`, pet,{',
      );
    });

    it('preserves query params for multi-content responses', () => {
      const verbOption = createVerbOption({
        operationId: 'listPets',
        operationName: 'listPets',
        typeName: 'listPets',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        queryParams: {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          name: 'params',
          definition: 'params?: ListPetsParams',
          implementation: 'params?: ListPetsParams',
          default: false,
          required: false,
          type: GetterPropType.QUERY_PARAM,
          requiredNullableKeys: [],
        } as never,
        props: [
          {
            name: 'params',
            definition: 'params?: ListPetsParams',
            implementation: 'params?: ListPetsParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'application/xml'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/xml'],
        }),
      });
      const options = createGeneratorOptions({ route: '/api/pets' });

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('const filteredParams =');
      expect(impl).toContain('params: filteredParams');
    });

    it('places body in options (not positional arg) for DELETE with multiple response types', () => {
      const verbOption = createVerbOption({
        operationId: 'deletePet',
        operationName: 'deletePet',
        typeName: 'deletePet',
        verb: 'delete',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        body: {
          implementation: 'deletePetBody',
          definition: 'DeletePetBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        props: [
          {
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'deletePetBody',
            definition: 'deletePetBody: DeletePetBody',
            implementation: 'deletePetBody: DeletePetBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
      });
      const options = createGeneratorOptions({ route: '/api/pets/${petId}' });

      const impl = generateHttpClientImplementation(verbOption, options);

      // Body must be in options, not a positional argument
      expect(impl).toContain('body: deletePetBody');
      // DELETE must NOT get a positional body argument
      expect(impl).not.toContain(
        'this.http.delete(`/api/pets/${petId}`, deletePetBody,',
      );
    });

    it('preserves query params for multi-content responses when requestOptions is false', () => {
      const verbOption = createVerbOption({
        operationId: 'listPets',
        operationName: 'listPets',
        typeName: 'listPets',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        queryParams: {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          name: 'params',
          definition: 'params?: ListPetsParams',
          implementation: 'params?: ListPetsParams',
          default: false,
          required: false,
          type: GetterPropType.QUERY_PARAM,
          requiredNullableKeys: [],
        } as never,
        props: [
          {
            name: 'params',
            definition: 'params?: ListPetsParams',
            implementation: 'params?: ListPetsParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'application/xml'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/xml'],
        }),
        override: {
          requestOptions: false,
          formData: { disabled: true, arrayHandling: 'serialize' },
          formUrlEncoded: true,
          paramsSerializerOptions: undefined,
          angular: angularOverride('httpClient', false),
        } as GeneratorVerbOptions['override'],
      });
      const options = createGeneratorOptions({ route: '/api/pets' });

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        'const filteredParams = filterParams(params ?? {}',
      );
      expect(impl).toContain('params: filteredParams');
    });

    it('validates Zod responses for response and event observe modes', () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
        override: {
          ...createVerbOption().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = {
        route: '/api/pets/${petId}',
        pathRoute: '/pets/{petId}',
        override: output.override,
        context: createContextSpec(output),
        output: output.target,
      } satisfies GeneratorOptions;

      const impl = generateHttpClientImplementation(verbOption, options);

      // The Zod validation path parses with `Pet.parse(...)` whose output type
      // is `PetOutput`. Casting that to a caller-overridable `TData` would be
      // unsound, so the generator no longer emits `as TData` on this path.
      expect(impl).toContain(
        'response.clone({ body: Pet.parse(response.body) })',
      );
      expect(impl).not.toContain('Pet.parse(response.body) as TData');
      expect(impl).toContain(
        'event instanceof AngularHttpResponse ? event.clone({ body: Pet.parse(event.body) }) : event',
      );
      expect(impl).not.toContain('Pet.parse(event.body) as TData');
    });

    it('uses Zod output types directly and drops the TData generic on validated methods', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
        override: {
          ...createVerbOption().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = {
        route: '/api/pets/${petId}',
        pathRoute: '/pets/{petId}',
        override: output.override,
        context: createContextSpec(output),
        output: output.target,
      } satisfies GeneratorOptions;

      const impl = generateHttpClientImplementation(verbOption, options);
      const alias = (
        await generateAngular(verbOption, options, 'angular', createOutput())
      ).returnType?.();

      // The validated method no longer exposes a `<TData>` generic because the
      // runtime value is fixed to `PetOutput` (the zod output type).
      expect(impl).not.toContain('getPetById<TData');
      expect(impl).toContain('getPetById(');
      expect(impl).toContain('Observable<PetOutput>');
      // The underlying HttpClient call is typed as `<PetOutput>` so the pipe
      // flows naturally without an `as TData` cast.
      expect(impl).toContain('this.http.get<PetOutput>');
      expect(impl).toContain('.pipe(map(data => Pet.parse(data)))');
      expect(impl).not.toContain('Pet.parse(data) as TData');
      expect(alias).toContain(
        'export type GetPetByIdClientResult = NonNullable<PetOutput>',
      );
    });

    it('uses Zod output types inside multi-content client result aliases', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
          imports: [{ name: 'Pet' }],
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Pet', 'application/json'),
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'application/json'],
        }),
        override: {
          ...createVerbOption().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = {
        route: '/api/pets/${petId}',
        pathRoute: '/pets/{petId}',
        override: output.override,
        context: createContextSpec(output),
        output: output.target,
      } satisfies GeneratorOptions;

      const impl = generateHttpClientImplementation(verbOption, options);
      const alias = (
        await generateAngular(verbOption, options, 'angular', createOutput())
      ).returnType?.();

      expect(alias).toContain(
        'export type GetPetByIdClientResult = NonNullable<string | PetOutput>',
      );
      // Multi-content signatures use per-branch accept overloads and never
      // expose a shared `<TData>` generic, regardless of validation.
      expect(impl).not.toContain('getPetById<TData');
    });

    it('declares raw types for a multi-status result no parser can tell apart', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const verb = createVerbOption({
        override: {
          ...createVerbOption().override,
          angular: angularOverride('httpClient', true),
        },
        response: baseResponse({
          definition: { success: 'Pet | Cat[] | void', errors: 'unknown' },
          imports: [{ name: 'Pet' }, { name: 'Cat' }],
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              { ...createSuccessType('Cat[]', 'application/json'), key: '201' },
              { ...createSuccessType('void', 'application/json'), key: '204' },
            ],
            errors: [],
          },
        }),
      });
      const result = await generateAngular(
        verb,
        createGeneratorOptions({ context: createContextSpec(output) }),
        'angular',
        output,
      );
      // No single schema parses the union, so the alias cannot promise
      // schema outputs whose defaults and transforms never ran.
      expect(result.returnType?.()).toContain(
        'NonNullable<Pet | Cat[] | void>',
      );
      for (const name of ['Pet', 'Cat']) {
        expect(result.imports).toContainEqual({ name });
        expect(result.imports).not.toContainEqual({
          name: `${name}Output`,
          zodBaseName: name,
        });
      }
    });

    // A schema named `ErrorSchema` takes the alias an `Error` schema would
    // otherwise parse through, so the branch parser has to number past it
    // instead of parsing with that other schema (#5053).
    it('parses an Error JSON branch through its collision-free alias (#5053)', () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const context = createContextSpec(output);
      context.spec.components = {
        schemas: {
          Error: { type: 'object' },
          Pet: { type: 'object' },
          ErrorSchema: { type: 'object' },
        },
      };
      const verb = createVerbOption({
        override: {
          ...createVerbOption().override,
          angular: angularOverride('httpClient', true),
        },
        response: baseResponse({
          definition: { success: 'Error | Pet', errors: 'unknown' },
          imports: [{ name: 'Error' }, { name: 'Pet' }],
          types: {
            success: [
              createSuccessType('Error', 'application/json'),
              createSuccessType('Pet', 'application/vnd.pet+json'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/vnd.pet+json'],
        }),
      });

      const impl = generateHttpClientImplementation(
        verb,
        createGeneratorOptions({ context }),
      );

      expect(impl).toContain('ErrorSchema2.parse');
      expect(impl).toContain('Pet.parse');
      expect(impl).not.toContain('ErrorSchema.parse');
      expect(impl).not.toContain('Error.parse');
    });

    // A bodyless referenced 204 leaves one media type but a union data
    // type no schema parses, so the alias declares the raw JSON type, not
    // the schema output whose defaults and transforms never ran (#5053).
    it('declares the raw JSON type beside a bodyless referenced 204 (#5053)', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const verb = createVerbOption({
        override: {
          ...createVerbOption().override,
          angular: angularOverride('httpClient', true),
        },
        response: baseResponse({
          definition: { success: 'Pet | EmptyResponse', errors: 'unknown' },
          imports: [{ name: 'Pet' }, { name: 'EmptyResponse' }],
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              {
                ...createSuccessType('EmptyResponse', ''),
                key: '204',
                isRef: true,
              },
            ],
            errors: [],
          },
          contentTypes: ['application/json', ''],
        }),
      });

      const result = await generateAngular(
        verb,
        createGeneratorOptions({ context: createContextSpec(output) }),
        'angular',
        output,
      );

      expect(result.returnType?.()).toContain(
        'export type GetPetByIdClientResult = NonNullable<Pet | EmptyResponse>',
      );
      expect(result.returnType?.()).not.toContain('PetOutput');
    });

    it('drops the TData generic on validated mutation (POST) methods', () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });
      const verbOption = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        typeName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        body: {
          implementation: 'createPetBody',
          definition: 'Pet',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        props: [
          {
            name: 'createPetBody',
            definition: 'createPetBody: Pet',
            implementation: 'createPetBody: Pet',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
        override: {
          ...createVerbOption().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = {
        route: '/api/pets',
        pathRoute: '/pets',
        override: output.override,
        context: createContextSpec(output),
        output: output.target,
      } satisfies GeneratorOptions;

      const impl = generateHttpClientImplementation(verbOption, options);

      // Mutations with response validation share the same sound-typing path
      // as GETs: no `<TData>` generic, zod output in the signature, and no
      // `as TData` cast inside the pipe.
      expect(impl).not.toContain('createPet<TData');
      expect(impl).toContain('createPet(');
      expect(impl).toContain('Observable<PetOutput>');
      expect(impl).toContain('this.http.post<PetOutput>');
      expect(impl).toContain('.pipe(map(data => Pet.parse(data)))');
      expect(impl).not.toContain('Pet.parse(data) as TData');
    });

    it('validates Zod responses without TData when requestOptions is false', () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
        override: {
          requestOptions: false,
          formData: { disabled: true, arrayHandling: 'serialize' },
          formUrlEncoded: true,
          paramsSerializerOptions: undefined,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = {
        route: '/api/pets/${petId}',
        pathRoute: '/pets/{petId}',
        override: output.override,
        context: createContextSpec(output),
        output: output.target,
      } satisfies GeneratorOptions;

      const impl = generateHttpClientImplementation(verbOption, options);

      // Covers the non-overload (`!isRequestOptions`) single-expression return
      // form at http-client.ts where validation must still flip the typing.
      expect(impl).not.toContain('getPetById<TData');
      expect(impl).toContain('Observable<PetOutput>');
      expect(impl).toContain('this.http.get<PetOutput>');
      expect(impl).toContain('.pipe(map(data => Pet.parse(data)))');
      expect(impl).not.toContain('Pet.parse(data) as TData');
      // Sanity-check we actually hit the non-overload branch.
      expect(impl).not.toContain('HttpClientObserveOptions');
    });

    // #3718: an inline `type: array` response resolves to the definition
    // `Pet[]`, which never equals the import name `Pet`, so every exact-name
    // gate to runtime validation missed it and the array was returned
    // unchecked. It now validates through the element schema.
    describe('inline array responses (#3718)', () => {
      const zodArrayOutput = () =>
        createOutput({
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
          override: {
            ...createOutput().override,
            angular: {
              ...angularOverride('httpClient', false),
              runtimeValidation: { enabled: true, strategy: 'throw' },
            },
          },
        });

      const implFor = (
        successDefinition: string,
        imports: { name: string }[],
        output = zodArrayOutput(),
      ) => {
        const verbOption = createVerbOption({
          operationId: 'listPets',
          operationName: 'listPets',
          typeName: 'listPets',
          response: baseResponse({
            imports,
            definition: { success: successDefinition, errors: 'Error' },
          }),
          override: {
            ...createVerbOption().override,
            angular: {
              ...angularOverride('httpClient', false),
              runtimeValidation: { enabled: true, strategy: 'throw' },
            },
          } as GeneratorVerbOptions['override'],
        });

        const options = {
          route: '/api/pets',
          pathRoute: '/pets',
          override: output.override,
          context: createContextSpec(output),
          output: output.target,
        } satisfies GeneratorOptions;

        return generateHttpClientImplementation(verbOption, options);
      };

      it('validates the body branch with a composed zod.array expression', () => {
        const impl = implFor('Pet[]', [{ name: 'Pet' }]);

        expect(impl).toContain(
          '.pipe(map(data => zod.array(Pet).parse(data)))',
        );
      });

      it('validates the response and events branches', () => {
        const impl = implFor('Pet[]', [{ name: 'Pet' }]);

        expect(impl).toContain(
          'response.clone({ body: zod.array(Pet).parse(response.body) })',
        );
        expect(impl).toContain(
          'event instanceof AngularHttpResponse ? event.clone({ body: zod.array(Pet).parse(event.body) }) : event',
        );
      });

      it('declares the element output type and drops the TData generic', () => {
        const impl = implFor('Pet[]', [{ name: 'Pet' }]);

        expect(impl).toContain('Observable<PetOutput[]>');
        expect(impl).toContain('this.http.get<PetOutput[]>');
        expect(impl).not.toContain('listPets<TData');
        expect(impl).not.toContain('as TData');
      });

      it('leaves a primitive-element array unvalidated', () => {
        const impl = implFor('string[]', []);

        expect(impl).not.toContain('zod.array(');
        expect(impl).toContain('listPets<TData = string[]>');
      });

      it('leaves an array whose element has no schema import unvalidated', () => {
        const impl = implFor('Pet[]', [{ name: 'Other' }]);

        expect(impl).not.toContain('zod.array(');
      });

      it('leaves a nested array unvalidated', () => {
        const impl = implFor('Pet[][]', [{ name: 'Pet' }]);

        expect(impl).not.toContain('zod.array(');
      });

      it('routes the Output alias of each union element to its schema file', async () => {
        const output = zodArrayOutput();
        const verbOption = createVerbOption({
          operationId: 'listPets',
          operationName: 'listPets',
          typeName: 'listPets',
          response: baseResponse({
            imports: [{ name: 'Cat' }, { name: 'Dog' }],
            definition: { success: '(Cat | Dog)[]', errors: 'Error' },
          }),
          override: {
            ...createVerbOption().override,
            angular: {
              ...angularOverride('httpClient', false),
              runtimeValidation: { enabled: true, strategy: 'throw' },
            },
          } as GeneratorVerbOptions['override'],
        });

        const { imports } = await generateAngular(
          verbOption,
          {
            route: '/api/pets',
            pathRoute: '/pets',
            override: output.override,
            context: createContextSpec(output),
            output: output.target,
          },
          'angular',
          output,
        );

        expect(imports).toContainEqual({
          name: 'CatOutput',
          zodBaseName: 'Cat',
        });
        expect(imports).toContainEqual({
          name: 'DogOutput',
          zodBaseName: 'Dog',
        });
      });

      // Review follow-up: with a second success content type the aggregate
      // definition is `Pet[] | string`, which matches neither schema check, so
      // `shouldValidateResponse` is false and the multi-content JSON fallback
      // owns validation. It has to resolve the inline array too, or the JSON
      // overload declares `PetOutput[]` while nothing parses it.
      it('validates the JSON branch when a second content type is present', () => {
        const output = zodArrayOutput();
        const verbOption = createVerbOption({
          operationId: 'listPets',
          operationName: 'listPets',
          typeName: 'listPets',
          response: baseResponse({
            imports: [{ name: 'Pet' }],
            definition: { success: 'Pet[] | string', errors: 'Error' },
            types: {
              success: [
                createSuccessType('Pet[]', 'application/json'),
                createSuccessType('string', 'text/plain'),
              ],
              errors: [],
            },
            contentTypes: ['application/json', 'text/plain'],
          }),
          override: {
            ...createVerbOption().override,
            angular: {
              ...angularOverride('httpClient', false),
              runtimeValidation: { enabled: true, strategy: 'throw' },
            },
          } as GeneratorVerbOptions['override'],
        });
        const options = {
          route: '/api/pets',
          pathRoute: '/pets',
          override: output.override,
          context: createContextSpec(output),
          output: output.target,
        } satisfies GeneratorOptions;

        const impl = generateHttpClientImplementation(verbOption, options);

        // The declared JSON type and the emitted pipe must agree.
        expect(impl).toContain(
          "accept: 'application/json', options?: HttpClientOptions): Observable<PetOutput[]>",
        );
        expect(impl).toContain(
          '.pipe(map(data => zod.array(Pet).parse(data)))',
        );
        // The text branch keeps its raw type and stays unvalidated.
        expect(impl).toContain(
          "accept: 'text/plain', options?: HttpClientOptions): Observable<string>",
        );
      });

      it('leaves a multi-content JSON branch alone when its element has no schema', () => {
        const output = zodArrayOutput();
        const verbOption = createVerbOption({
          operationId: 'listPets',
          operationName: 'listPets',
          typeName: 'listPets',
          response: baseResponse({
            imports: [{ name: 'Other' }],
            definition: { success: 'Pet[] | string', errors: 'Error' },
            types: {
              success: [
                createSuccessType('Pet[]', 'application/json'),
                createSuccessType('string', 'text/plain'),
              ],
              errors: [],
            },
            contentTypes: ['application/json', 'text/plain'],
          }),
        });
        const options = {
          route: '/api/pets',
          pathRoute: '/pets',
          override: output.override,
          context: createContextSpec(output),
          output: output.target,
        } satisfies GeneratorOptions;

        const impl = generateHttpClientImplementation(verbOption, options);

        expect(impl).not.toContain('zod.array(');
        expect(impl).not.toContain('PetOutput');
      });

      it('emits nothing new when runtime validation is off', () => {
        const output = createOutput({
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        });
        const verbOption = createVerbOption({
          operationId: 'listPets',
          operationName: 'listPets',
          typeName: 'listPets',
          response: baseResponse({
            imports: [{ name: 'Pet' }],
            definition: { success: 'Pet[]', errors: 'Error' },
          }),
        });

        const options = {
          route: '/api/pets',
          pathRoute: '/pets',
          override: output.override,
          context: createContextSpec(output),
          output: output.target,
        } satisfies GeneratorOptions;

        const impl = generateHttpClientImplementation(verbOption, options);

        expect(impl).not.toContain('zod.array(');
        expect(impl).toContain('listPets<TData = Pet[]>');
      });
    });

    it('generates reusable Accept helper declarations in the header', () => {
      const header = generateAngularHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: {
          getPetFile: createVerbOption({
            operationId: 'getPetFile',
            operationName: 'getPetFile',
            typeName: 'getPetFile',
            response: baseResponse({
              definition: { success: 'Pet | string', errors: 'Error' },
              types: {
                success: [
                  createSuccessType('Pet', 'application/json'),
                  createSuccessType('string', 'text/plain'),
                ],
                errors: [],
              },
              contentTypes: ['application/json', 'text/plain'],
            }),
          }),
        },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export type GetPetFileAccept');
      expect(header).toContain('export const GetPetFileAccept = {');
      expect(header).toContain("application_json: 'application/json'");
      expect(header).toContain("text_plain: 'text/plain'");
    });

    // ── Mutator support ───────────────────────────────────────────────

    it('generates mutator-based implementation', () => {
      const verbOption = createVerbOption({
        mutator: {
          name: 'customHttpRequest',
          path: './custom-instance.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: true,
          isHook: false,
        } as GeneratorVerbOptions['mutator'],
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('customHttpRequest<TData>');
      expect(impl).toContain('this.http');
      expect(impl).toContain(
        'options?: ThirdParameter<typeof customHttpRequest>',
      );
    });

    it('omits ThirdParameter when mutator has no third arg', () => {
      const verbOption = createVerbOption({
        mutator: {
          name: 'customHttpRequest',
          path: './custom-instance.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        } as GeneratorVerbOptions['mutator'],
      });
      const options = createGeneratorOptions();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('customHttpRequest<TData>');
      expect(impl).not.toContain('ThirdParameter');
    });

    it('passes the selected Accept header to mutators for multi-content responses', () => {
      const verbOption = createVerbOption({
        operationId: 'getPetFile',
        operationName: 'getPetFile',
        typeName: 'getPetFile',
        headers: createQueryParams({
          schema: { name: 'GetPetFileHeaders', model: '', imports: [] },
        }),
        props: [
          ...createVerbOption().props,
          {
            name: 'headers',
            definition: 'headers?: GetPetFileHeaders',
            implementation: 'headers?: GetPetFileHeaders',
            default: false,
            required: false,
            type: GetterPropType.HEADER,
          },
        ],
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
        mutator: {
          name: 'customHttpRequest',
          path: './custom-instance.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        } as GeneratorVerbOptions['mutator'],
      });

      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(impl).toContain("accept: GetPetFileAccept = 'application/json'");
      expect(impl).toMatch(
        /headers: \{\.\.\.Object\.fromEntries\(.*\) as NonNullable<typeof headers>, Accept: accept\}/,
      );
      expect(impl).toMatch(
        /responseType: .*'text'.*'json'|responseType: .*'json'.*'text'/,
      );
    });

    it.each<[string, string[], string]>([
      [
        'JSON, text and blob',
        ['application/json', 'text/plain', 'application/pdf'],
        "responseType: accept2.includes('json') || accept2.includes('+json') ? 'json' : accept2.startsWith('text/') || accept2.includes('xml') ? 'text' : 'blob'",
      ],
      [
        'a JSON media type parameter',
        ['application/foo;profile=json', 'text/plain'],
        "responseType: accept2.split(';')[0].trim().toLowerCase().includes('json') ? 'json' : accept2.startsWith('text/') || accept2.includes('xml') ? 'text' : 'blob'",
      ],
    ])(
      'tests the renamed accept argument in the responseType for %s',
      (_, contentTypes, expected) => {
        const valueFor = (contentType: string) => {
          if (contentType === 'text/plain') return 'string';
          if (contentType === 'application/pdf') return 'Blob';
          return 'Report';
        };
        const success = contentTypes.map((contentType) =>
          createSuccessType(valueFor(contentType), contentType),
        );
        const verbOption = createVerbOption({
          operationId: 'getReport',
          operationName: 'getReport',
          typeName: 'getReport',
          props: [
            {
              name: 'accept',
              definition: 'accept: string',
              implementation: 'accept: string',
              default: false,
              required: true,
              type: GetterPropType.PARAM,
            },
          ],
          response: baseResponse({
            definition: {
              success: success.map(({ value }) => value).join(' | '),
              errors: 'Error',
            },
            types: { success, errors: [] },
            contentTypes,
          }),
          mutator: {
            name: 'customHttpRequest',
            path: './custom-instance.ts',
            default: false,
            hasSecondArg: true,
            hasThirdArg: false,
            isHook: false,
          } as GeneratorVerbOptions['mutator'],
        });

        const implementation = generateHttpClientImplementation(
          verbOption,
          createGeneratorOptions({ route: '/reports/${accept}' }),
        );

        expect(implementation).toContain(expected);
      },
    );

    it('passes responseType text to custom mutators for text/plain operations with JSON errors', () => {
      const verbOption = createVerbOption({
        operationId: 'health',
        operationName: 'health',
        typeName: 'health',
        response: baseResponse({
          definition: { success: 'string', errors: 'ErrorResponse' },
          types: {
            success: [createSuccessType('string', 'text/plain')],
            errors: [
              {
                ...createSuccessType('ErrorResponse', 'application/json'),
                key: '400',
                type: 'object' as const,
              },
            ],
          },
          contentTypes: ['text/plain', 'application/json'],
        }),
        mutator: {
          name: 'customHttpRequest',
          path: './custom-instance.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        } as GeneratorVerbOptions['mutator'],
      });

      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(impl).toContain("responseType: 'text'");
    });

    it('passes responseType blob when a binary success content type has a json parameter', () => {
      const verbOption = createVerbOption({
        operationId: 'downloadMixed',
        operationName: 'downloadMixed',
        typeName: 'downloadMixed',
        response: baseResponse({
          definition: { success: 'Pet | string | Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
              createSuccessType(
                'Blob',
                'application/octet-stream; profile="json"',
              ),
            ],
            errors: [],
          },
          contentTypes: [
            'application/json',
            'text/plain',
            'application/octet-stream; profile="json"',
          ],
        }),
        mutator: {
          name: 'customHttpRequest',
          path: './custom-instance.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        } as GeneratorVerbOptions['mutator'],
      });

      const impl = generateHttpClientImplementation(
        verbOption,
        createGeneratorOptions(),
      );

      expect(impl).toContain(
        "accept.split(';')[0].trim().toLowerCase().includes('json') ? 'json'",
      );
      expect(impl).toContain(": 'blob'");
      expect(impl).toContain('downloadMixed<TData = Pet | string | Blob>');
    });

    it('uses the shared query filter helper for mutator configs', () => {
      const verbOption = createVerbOption({
        queryParams: createQueryParams({
          schema: { name: 'GetPetParams', model: '', imports: [] },
        }),
        props: [
          {
            name: 'params',
            definition: 'params?: GetPetParams',
            implementation: 'params?: GetPetParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
        mutator: {
          name: 'customHttpRequest',
          path: './custom-http.ts',
          default: false,
          hasErrorType: false,
          errorTypeName: '',
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        },
      });

      const impl = generateHttpClientImplementation(verbOption, {
        route: '/api/pets',
        context: { output: createOutput() },
      });

      expect(impl).toContain(
        'params: filterParams(params ?? {}, new Set<string>([]))',
      );
      expect(impl).not.toContain(
        'Object.fromEntries(Object.entries(params ?? {})',
      );
    });

    const generateCreatePet = (definition: string, petIdType = 'PetStatus') =>
      generateHttpClientImplementation(
        createVerbOption({
          verb: Verbs.POST,
          operationName: 'createPet',
          mutator: {
            name: 'customHttpRequest',
            path: './custom-instance.ts',
            default: false,
            hasSecondArg: true,
            hasThirdArg: false,
            isHook: false,
            bodyTypeName: 'BodyType',
          } as GeneratorVerbOptions['mutator'],
          body: {
            ...createVerbOption().body,
            definition,
            implementation: 'pet',
            isOptional: false,
          },
          props: [
            {
              name: 'petId',
              definition: `petId: ${petIdType}`,
              implementation: `petId: ${petIdType}`,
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
        }),
        createGeneratorOptions(),
      );

    it.each([['Pet'], ['Pet[]'], ['Pet | Cat'], ["'$1' | 'b'"], ["'$&'"]])(
      'wraps a %s body in the mutator BodyType envelope',
      (definition) => {
        const impl = generateCreatePet(definition);

        expect(impl).toContain('petId: PetStatus,');
        expect(impl).toContain(`pet: BodyType<${definition}>,`);
      },
    );

    it('wraps the body rather than a path param of the same type', () => {
      expect(generateCreatePet('PetStatus', 'PetStatus')).toContain(
        'petId: PetStatus,\n    pet: BodyType<PetStatus>,',
      );
    });

    // ── Return type aliases ───────────────────────────────────────────

    it('returns the ClientResult alias as returnType', async () => {
      const verbOption = createVerbOption();
      const options = createGeneratorOptions();

      const alias = (
        await generateAngular(verbOption, options, 'angular', createOutput())
      ).returnType?.();
      expect(alias).toContain(
        'export type GetPetByIdClientResult = NonNullable<Pet>',
      );
    });

    it('uses pascal-cased operation name for the result type', async () => {
      const verbOption = createVerbOption({
        operationId: 'listPets',
        operationName: 'listPets',
        typeName: 'listPets',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        props: [],
        response: baseResponse({
          definition: { success: 'Pet[]', errors: 'Error' },
        }),
      });
      const options = createGeneratorOptions({ route: '/api/pets' });

      const alias = (
        await generateAngular(verbOption, options, 'angular', createOutput())
      ).returnType?.();
      expect(alias).toContain(
        'export type ListPetsClientResult = NonNullable<Pet[]>',
      );
    });
  });

  // ── generateAngular (full builder) ──────────────────────────────────

  describe('generateAngular', () => {
    it('returns implementation and imports', async () => {
      const verbOption = createVerbOption();
      const options = createGeneratorOptions();

      const result = await generateAngular(
        verbOption,
        options,
        'angular',
        createOutput(),
      );

      expect(result.implementation).toContain('this.http.get');
      expect(result.imports).toBeDefined();
    });
  });

  // ── @angular/common/http value-vs-type imports (#3932) ───────────────

  describe('generateAngular http import flags', () => {
    it('adds no HttpHeaders or HttpResponse import when the body never narrows on them', async () => {
      const { imports } = await generateAngular(
        createVerbOption(),
        createGeneratorOptions(),
        'angular',
        createOutput(),
      );

      const names = imports.map(({ name }) => name);
      expect(names).not.toContain('HttpHeaders');
      expect(names).not.toContain('HttpResponse');
    });

    it('imports HttpHeaders as a value when Accept dispatch narrows with instanceof', async () => {
      const verbOption = createVerbOption({
        operationId: 'getPetFile',
        operationName: 'getPetFile',
        typeName: 'getPetFile',
        response: baseResponse({
          definition: { success: 'Pet | string', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
      });

      const { implementation, imports } = await generateAngular(
        verbOption,
        createGeneratorOptions(),
        'angular',
        createOutput(),
      );

      expect(implementation).toContain('instanceof HttpHeaders');
      expect(imports).toContainEqual(
        expect.objectContaining({
          name: 'HttpHeaders',
          values: true,
          importPath: '@angular/common/http',
        }),
      );
    });

    it('imports HttpResponse as a value when runtime validation narrows events', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });
      const verbOption = createVerbOption({
        response: baseResponse({ imports: [{ name: 'Pet' }] }),
        override: {
          ...createVerbOption().override,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        } as GeneratorVerbOptions['override'],
      });
      const options = {
        route: '/api/pets/${petId}',
        pathRoute: '/pets/{petId}',
        override: output.override,
        context: createContextSpec(output),
        output: output.target,
      } satisfies GeneratorOptions;

      const { implementation, imports } = await generateAngular(
        verbOption,
        options,
        'angular',
        output,
      );

      expect(implementation).toContain('instanceof AngularHttpResponse');
      expect(imports).toContainEqual(
        expect.objectContaining({
          name: 'HttpResponse',
          alias: 'AngularHttpResponse',
          values: true,
          importPath: '@angular/common/http',
        }),
      );
    });
  });

  // ── narrowsResponseEvents ──────────────────────────────────────────────

  describe('narrowsResponseEvents', () => {
    const zodOutput = (requestOptions = true) =>
      createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          requestOptions,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });
    const validatedVerb = (requestOptions = true) =>
      createVerbOption({
        response: baseResponse({ imports: [{ name: 'Pet' }] }),
        override: {
          ...createVerbOption().override,
          requestOptions,
          angular: {
            ...angularOverride('httpClient', false),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        } as GeneratorVerbOptions['override'],
      });
    const optionsFor = (output: NormalizedOutputOptions) =>
      ({
        route: '/api/pets/${petId}',
        pathRoute: '/pets/{petId}',
        override: output.override,
        context: createContextSpec(output),
        output: output.target,
      }) satisfies GeneratorOptions;

    const fixtures: {
      name: string;
      verb: GeneratorVerbOptions;
      output: NormalizedOutputOptions;
    }[] = [
      {
        name: 'plain',
        verb: createVerbOption(),
        output: createOutput(),
      },
      {
        name: 'multi-content',
        verb: createVerbOption({
          response: baseResponse({
            definition: { success: 'Pet | string', errors: 'Error' },
            types: {
              success: [
                createSuccessType('Pet', 'application/json'),
                createSuccessType('string', 'text/plain'),
              ],
              errors: [],
            },
            contentTypes: ['application/json', 'text/plain'],
          }),
        }),
        output: createOutput(),
      },
      { name: 'validated', verb: validatedVerb(), output: zodOutput() },
      {
        name: 'validated, requestOptions: false',
        verb: validatedVerb(false),
        output: zodOutput(false),
      },
    ];

    it.each(fixtures)(
      'matches whether the rendered body narrows with instanceof ($name)',
      ({ verb, output }) => {
        const rendered = generateHttpClientImplementation(
          verb,
          optionsFor(output),
        );
        expect(narrowsResponseEvents(verb, output)).toBe(
          rendered.includes('instanceof AngularHttpResponse'),
        );
      },
    );

    it('is true for a validated single-content operation with request options', () => {
      expect(narrowsResponseEvents(validatedVerb(), zodOutput())).toBe(true);
    });
  });

  it('sends a date-only path parameter as YYYY-MM-DD', () => {
    const output = createOutput();
    output.override.useDates = true;
    const [param] = createVerbOption().params;
    const dateParam = {
      ...param,
      originalSchema: { type: 'string', format: 'date' },
    };

    const implementation = generateHttpClientImplementation(
      createVerbOption({
        params: [dateParam],
      }),
      createGeneratorOptions({ context: createContextSpec(output) }),
    );

    expect(implementation).toMatch(
      /`\/api\/pets\/\$\{.*\.toISOString\(\)\.slice\(0, 10\).*\(petId\)\}`/,
    );
  });

  // ── urlEncodeParameters ─────────────────────────────────────────────

  describe('urlEncodeParameters', () => {
    const createOptionsWithUrlEncode = (urlEncodeParameters: boolean) => {
      const output = createOutput({ urlEncodeParameters });
      return createGeneratorOptions({
        route: '/api/pets/${petId}',
        context: createContextSpec(output),
      });
    };

    it('encodes path parameters when urlEncodeParameters is true', () => {
      const verbOption = createVerbOption();
      const options = createOptionsWithUrlEncode(true);

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        '`/api/pets/${encodeURIComponent(String(petId))}`',
      );
      expect(impl).not.toContain('`/api/pets/${petId}`');
    });

    it('leaves the route unchanged when urlEncodeParameters is false', () => {
      const verbOption = createVerbOption();
      const options = createOptionsWithUrlEncode(false);

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('`/api/pets/${petId}`');
      expect(impl).not.toContain('encodeURIComponent');
    });

    it('encodes the route passed to the mutator config', () => {
      const verbOption = createVerbOption({
        mutator: {
          name: 'customInstance',
          path: './mutator',
          default: true,
          hasThirdArg: false,
          hasSecondArg: false,
        } as GeneratorVerbOptions['mutator'],
      });
      const options = createOptionsWithUrlEncode(true);

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('/api/pets/${encodeURIComponent(String(petId))}');
      expect(impl).not.toContain('url: `/api/pets/${petId}`');
    });
  });

  // ── override.angular.baseUrl (DI base-url token) ─────────────────────

  describe('override.angular.baseUrl', () => {
    const outputWithBaseUrl = () =>
      createOutput({
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            baseUrl: { apiId: 'example-api' },
          },
        },
      });

    it('injects a `baseUrl` field in the header when configured', () => {
      const header = generateAngularHeader(
        createHeaderParams({ output: outputWithBaseUrl() }),
      );

      expect(header).toContain(
        'private readonly baseUrl = inject(EXAMPLE_API_BASE_URL);',
      );
    });

    it('omits the `baseUrl` field when the option is unset (byte-identical to today)', () => {
      const withOption = generateAngularHeader(
        createHeaderParams({ output: outputWithBaseUrl() }),
      );
      const withoutOption = generateAngularHeader(createHeaderParams());

      expect(withoutOption).not.toContain('EXAMPLE_API_BASE_URL');
      expect(withoutOption).not.toContain('baseUrl');
      expect(withOption).not.toBe(withoutOption);
    });

    it('prefixes the route template with `${this.baseUrl}`', () => {
      const output = outputWithBaseUrl();
      const options = createGeneratorOptions({
        route: '/api/pets/${petId}',
        context: createContextSpec(output),
        override: output.override,
      });
      const verbOption = createVerbOption();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('`${this.baseUrl}/api/pets/${petId}`');
    });

    it('does not wrap the `this.baseUrl` prefix in encodeURIComponent when urlEncodeParameters is also set', () => {
      const output = createOutput({
        urlEncodeParameters: true,
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpClient', false),
            baseUrl: { apiId: 'example-api' },
          },
        },
      });
      const options = createGeneratorOptions({
        route: '/api/pets/${petId}',
        context: createContextSpec(output),
        override: output.override,
      });
      const verbOption = createVerbOption();

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain(
        '`${this.baseUrl}/api/pets/${encodeURIComponent(String(petId))}`',
      );
      expect(impl).not.toContain('encodeURIComponent(String(this.baseUrl))');
    });

    it('composes the prefixed route into the mutator config', () => {
      const output = outputWithBaseUrl();
      const verbOption = createVerbOption({
        mutator: {
          name: 'customInstance',
          path: './mutator',
          default: true,
          hasThirdArg: false,
          hasSecondArg: false,
        } as GeneratorVerbOptions['mutator'],
      });
      const options = createGeneratorOptions({
        route: '/api/pets/${petId}',
        context: createContextSpec(output),
        override: output.override,
      });

      const impl = generateHttpClientImplementation(verbOption, options);

      expect(impl).toContain('${this.baseUrl}/api/pets/${petId}');
    });

    it('adds the base-url token import in generateAngular', async () => {
      const output = outputWithBaseUrl();
      const verbOption = createVerbOption();
      const options = createGeneratorOptions({
        route: '/api/pets/${petId}',
        context: createContextSpec(output),
        override: output.override,
      });

      const { imports } = await generateAngular(
        verbOption,
        options,
        'angular',
        output,
      );

      expect(imports).toContainEqual(
        expect.objectContaining({
          name: 'EXAMPLE_API_BASE_URL',
          values: true,
          importPath: './pet.base-url',
        }),
      );
    });
  });
});

describe('runtimeValidation.requestBodies (#4145)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const requestBodyValidation = {
    enabled: true,
    strategy: 'throw',
    requestBodies: true,
  } as const;

  const zodOutput = (
    runtimeValidation: AngularOverride['runtimeValidation'] = requestBodyValidation,
  ) =>
    createOutput({
      schemas: {
        type: 'zod',
        path: '/tmp/schemas',
      } as NormalizedOutputOptions['schemas'],
      override: {
        ...createOutput().override,
        angular: { ...angularOverride('httpClient', false), runtimeValidation },
      },
    });

  const jsonBody = (
    overrides: Partial<GeneratorVerbOptions['body']> = {},
  ): GeneratorVerbOptions['body'] => ({
    implementation: 'createPetsBody',
    definition: 'CreatePetsBody',
    imports: [{ name: 'CreatePetsBody' }],
    schemas: [],
    originalSchema: { content: {} },
    contentType: 'application/json',
    formData: '',
    formUrlEncoded: '',
    isBlob: false,
    isOptional: false,
    ...overrides,
  });

  const createPetsVerb = ({
    body = jsonBody(),
    runtimeValidation = requestBodyValidation,
    ...overrides
  }: Partial<GeneratorVerbOptions> & {
    runtimeValidation?: AngularOverride['runtimeValidation'];
  } = {}) => {
    const optionalMarker = body.isOptional ? '?' : '';
    const bodyProp = `${body.implementation}${optionalMarker}: ${body.definition}`;
    return createVerbOption({
      operationId: 'createPets',
      operationName: 'createPets',
      typeName: 'createPets',
      verb: Verbs.POST,
      route: '/pets',
      pathRoute: '/pets',
      body,
      params: [],
      props: [
        {
          name: body.implementation,
          definition: bodyProp,
          implementation: bodyProp,
          default: false,
          required: !body.isOptional,
          type: GetterPropType.BODY,
        },
      ],
      override: {
        ...createVerbOption().override,
        angular: { ...angularOverride('httpClient', false), runtimeValidation },
      } as GeneratorVerbOptions['override'],
      ...overrides,
    });
  };

  const generatorOptions = (output: NormalizedOutputOptions) =>
    createGeneratorOptions({
      route: '/api/pets',
      context: createContextSpec(output),
      override: output.override,
    });

  const generate = (
    verbOption: GeneratorVerbOptions,
    output: NormalizedOutputOptions = zodOutput(),
  ) => generateHttpClientImplementation(verbOption, generatorOptions(output));

  it('parses the body inside defer and sends the parsed value in every observe branch', () => {
    const impl = generate(createPetsVerb());

    expect(impl).toContain('return defer(() => {');
    expect(impl).toContain(
      'const parsedCreatePetsBody = CreatePetsBody.parse(createPetsBody);',
    );
    expect(
      impl.match(
        /this\.http\.post<TData>\(\s*`\/api\/pets`,\s*parsedCreatePetsBody,/g,
      ),
    ).toHaveLength(3);
    expect(impl).not.toMatch(/`\/api\/pets`,\s*createPetsBody,/);
    // The caller still passes the schema's input type.
    expect(impl).toContain('createPetsBody: CreatePetsBody');
  });

  it('serializes the parsed body once with useBigInt', () => {
    const verbOption = createPetsVerb();
    const impl = generate({
      ...verbOption,
      override: { ...verbOption.override, useBigInt: true },
    });

    expect(
      impl.match(
        /`\/api\/pets`,\s*globalThis\.JSON\.stringify\(parsedCreatePetsBody, /g,
      ),
    ).toHaveLength(3);
    expect(impl.match(/JSON\.stringify\(/g)).toHaveLength(3);
  });

  it('leaves the method unchanged when requestBodies is off', () => {
    const off = { enabled: true, strategy: 'throw' } as const;
    const impl = generate(
      createPetsVerb({ runtimeValidation: off }),
      zodOutput(off),
    );

    expect(impl).not.toContain('defer(');
    expect(impl).not.toContain('CreatePetsBody.parse');
    expect(impl).toMatch(/`\/api\/pets`,\s*createPetsBody,/);
  });

  it('validates request bodies through the Standard Schema helper when opted in', () => {
    const standard = {
      ...requestBodyValidation,
      standardSchema: true,
    } as const;
    const impl = generate(
      createPetsVerb({ runtimeValidation: standard }),
      zodOutput(standard),
    );

    expect(impl).toContain(
      'const parsedCreatePetsBody = orvalParseStandardSchema(CreatePetsBody, createPetsBody);',
    );
    expect(impl).not.toContain('CreatePetsBody.parse');
  });

  it('logs and re-throws under the both strategy', () => {
    const both = { ...requestBodyValidation, strategy: 'both' } as const;
    const impl = generate(
      createPetsVerb({ runtimeValidation: both }),
      zodOutput(both),
    );

    expect(impl).toContain(
      "const parsedCreatePetsBody = (() => { const result = CreatePetsBody.safeParse(createPetsBody); if (!result.success) { console.error('[orval] createPets request body validation failed', result.error); throw result.error; } return result.data; })();",
    );
  });

  it('passes an omitted optional body through', () => {
    const impl = generate(
      createPetsVerb({ body: jsonBody({ isOptional: true }) }),
    );

    expect(impl).toContain(
      'const parsedCreatePetsBody = createPetsBody === undefined ? undefined : CreatePetsBody.parse(createPetsBody);',
    );
  });

  it('parses an inline array body through its element schema', () => {
    const impl = generate(
      createPetsVerb({
        body: jsonBody({
          implementation: 'petBody',
          definition: 'Pet[]',
          imports: [{ name: 'Pet' }],
        }),
      }),
    );

    expect(impl).toContain(
      'const parsedPetBody = zod.array(Pet).parse(petBody);',
    );
  });

  it('does not shadow a parameter that already has the parsed-body name', () => {
    const verb = createPetsVerb();
    const impl = generate({
      ...verb,
      route: '/pets/${parsedCreatePetsBody}',
      props: [
        {
          name: 'parsedCreatePetsBody',
          definition: 'parsedCreatePetsBody: string',
          implementation: 'parsedCreatePetsBody: string',
          default: false,
          required: true,
          type: GetterPropType.PARAM,
        },
        ...verb.props,
      ],
    });

    expect(impl).toContain(
      'const parsedCreatePetsBody1 = CreatePetsBody.parse(createPetsBody);',
    );
    expect(impl).not.toContain('const parsedCreatePetsBody =');
    expect(impl).toMatch(/,\s*parsedCreatePetsBody1,/);
  });

  it('parses a body typed NonReadonly<Schema> with the wrapped schema', () => {
    const impl = generate(
      createPetsVerb({
        body: jsonBody({ definition: 'NonReadonly<CreatePetsBody>' }),
      }),
    );

    expect(impl).toContain(
      'const parsedCreatePetsBody = CreatePetsBody.parse(createPetsBody);',
    );
  });

  it('parses before the multi-content Accept dispatch', () => {
    const impl = generate(
      createPetsVerb({
        response: baseResponse({
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
        }),
      }),
    );

    expect(impl).toContain('return defer(() => {');
    expect(impl).toContain(
      'const parsedCreatePetsBody = CreatePetsBody.parse(createPetsBody);',
    );
    expect(impl).not.toMatch(/`\/api\/pets`,\s*createPetsBody,/);
    expect(impl).toMatch(/`\/api\/pets`,\s*parsedCreatePetsBody,/);
  });

  it('parses without request options', () => {
    const verb = createPetsVerb();
    const impl = generate({
      ...verb,
      override: { ...verb.override, requestOptions: false },
    });

    expect(impl).toContain('return defer(() => {');
    expect(impl).toMatch(/`\/api\/pets`,\s*parsedCreatePetsBody/);
  });

  it.each([
    [
      'multipart form data',
      jsonBody({
        contentType: 'multipart/form-data',
        formData: 'const formData = new FormData();',
      }),
    ],
    [
      'url-encoded form data',
      jsonBody({
        contentType: 'application/x-www-form-urlencoded',
        formUrlEncoded: 'const formUrlEncoded = new URLSearchParams();',
      }),
    ],
    [
      'a binary body',
      jsonBody({
        definition: 'Blob',
        imports: [],
        contentType: 'application/octet-stream',
        isBlob: true,
      }),
    ],
    [
      'a text body',
      jsonBody({
        definition: 'string',
        imports: [],
        contentType: 'text/plain',
      }),
    ],
  ])('skips %s', (_, body) => {
    const impl = generate(createPetsVerb({ body }));

    expect(impl).not.toContain('defer(');
    expect(impl).not.toContain('.parse(');
  });

  it('skips operations with a custom mutator', () => {
    const impl = generate(
      createPetsVerb({
        mutator: {
          name: 'customHttpRequest',
          path: './custom-instance.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: false,
          isHook: false,
        } as GeneratorVerbOptions['mutator'],
      }),
    );

    expect(impl).not.toContain('defer(');
    expect(impl).not.toContain('.parse(');
  });

  it('skips and warns about a body whose keys namingConvention.properties renames', () => {
    // A renamed schema's parsed output carries the converted keys, which the
    // server does not know: `{ pet_name }` would go out as `{ petName }`.
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const impl = generate(
      createPetsVerb({ body: jsonBody({ renamesKeys: true }) }),
    );

    expect(impl).not.toContain('defer(');
    expect(impl).not.toContain('.parse(');
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^createPets: the request body is sent unparsed/),
    );
  });

  it('still parses a body whose keys the convention leaves alone', () => {
    const output = zodOutput();
    output.override.namingConvention = { properties: 'camelCase' };
    const impl = generate(createPetsVerb(), output);

    expect(impl).toContain('CreatePetsBody.parse(createPetsBody)');
  });

  it('skips non-Zod schema output', () => {
    const output = createOutput({
      override: {
        ...createOutput().override,
        angular: {
          ...angularOverride('httpClient', false),
          runtimeValidation: requestBodyValidation,
        },
      },
    });
    const impl = generate(createPetsVerb(), output);

    expect(impl).not.toContain('defer(');
  });

  it('imports the body schema as a value and defer from rxjs', async () => {
    const output = zodOutput();
    const { imports } = await generateAngular(
      createPetsVerb(),
      generatorOptions(output),
      'angular',
      output,
    );

    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'CreatePetsBody', values: true }),
    );
    expect(imports).toContainEqual({
      name: 'defer',
      values: true,
      importPath: 'rxjs',
    });
  });

  it('keeps the body a type-only import when requestBodies is off', async () => {
    const off = { enabled: true, strategy: 'throw' } as const;
    const output = zodOutput(off);
    const { imports } = await generateAngular(
      createPetsVerb({ runtimeValidation: off }),
      generatorOptions(output),
      'angular',
      output,
    );

    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'CreatePetsBody', values: true }),
    );
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'defer' }),
    );
  });

  it('encodes the parsed body back through its formatType codecs', async () => {
    const output = zodOutput();
    const { implementation, imports } = await generateAngular(
      createPetsVerb({ body: jsonBody({ formatTypeCodecs: true }) }),
      generatorOptions(output),
      'angular',
      output,
    );

    expect(implementation).toContain(
      'const parsedCreatePetsBody = zod.encode(CreatePetsBody, CreatePetsBody.parse(createPetsBody));',
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'zod', namespaceImport: true }),
    );
  });
});

describe('useDatesTransform', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const schemas = {
    Pet: {
      type: 'object',
      required: ['bornAt'],
      properties: {
        bornAt: { type: 'string', format: 'date-time' },
        visits: {
          type: 'array' as const,
          items: { $ref: '#/components/schemas/Visit' },
        },
      },
    },
    Visit: {
      type: 'object',
      properties: { day: { type: 'string', format: 'date' } },
    },
    Tag: { type: 'object', properties: { name: { type: 'string' } } },
  } satisfies Record<string, OpenApiSchemaObject>;

  const datesOutput = (
    override: Partial<NormalizedOutputOptions['override']> = {},
    outputOverrides: Partial<NormalizedOutputOptions> = {},
  ): NormalizedOutputOptions => {
    const output = createOutput(outputOverrides);
    return {
      ...output,
      override: {
        ...output.override,
        useDates: true,
        useDatesTransform: true,
        ...override,
      },
    };
  };

  const refResponse = (name: string) =>
    baseResponse({
      imports: [{ name }],
      definition: { success: name, errors: 'Error' },
      types: {
        success: [
          {
            ...createSuccessType(name, 'application/json'),
            originalSchema: { $ref: `#/components/schemas/${name}` },
            isRef: true,
          },
        ],
        errors: [],
      },
    });

  const datedVerb = ({
    output = datesOutput(),
    ...overrides
  }: Partial<GeneratorVerbOptions> & {
    output?: NormalizedOutputOptions;
  } = {}) =>
    createVerbOption({
      response: refResponse('Pet'),
      override: {
        ...createVerbOption().override,
        useDatesTransform: output.override.useDatesTransform,
        angular: output.override.angular,
      } as GeneratorVerbOptions['override'],
      ...overrides,
    });

  const createPetVerb = (output = datesOutput()) =>
    datedVerb({
      output,
      operationId: 'createPet',
      operationName: 'createPet',
      typeName: 'createPet',
      verb: Verbs.POST,
      route: '/pets',
      pathRoute: '/pets',
      body: {
        implementation: 'petBody',
        definition: 'Pet',
        imports: [{ name: 'Pet' }],
        schemas: [],
        originalSchema: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
        contentType: 'application/json',
        formData: '',
        formUrlEncoded: '',
        isBlob: false,
        isOptional: false,
      },
      params: [],
      props: [
        {
          name: 'petBody',
          definition: 'petBody: Pet',
          implementation: 'petBody: Pet',
          default: false,
          required: true,
          type: GetterPropType.BODY,
        },
      ],
    });

  const generate = (
    verbOption: GeneratorVerbOptions,
    output = datesOutput(),
  ) => {
    const context = createContextSpec(output);
    return generateAngular(
      verbOption,
      createGeneratorOptions({
        route: '/api/pets',
        context: {
          ...context,
          spec: { ...context.spec, components: { schemas } },
        },
        override: output.override,
      }),
      'angular',
      output,
    );
  };

  it('converts the response body in every observe branch', async () => {
    const { implementation } = await generate(datedVerb());

    expect(implementation).toContain(
      '.pipe(map(data => deserializeGetPetByIdResponse(data as Pet) as TData))',
    );
    expect(implementation).toContain(
      '.pipe(map(response => response.clone({ body: deserializeGetPetByIdResponse(response.body as Pet) as TData })))',
    );
    expect(implementation).toContain(
      '.pipe(map(event => event instanceof AngularHttpResponse ? event.clone({ body: deserializeGetPetByIdResponse(event.body as Pet) as TData }) : event))',
    );
  });

  // A referenced multi-media response converts its JSON branch (#5053).
  it('converts the JSON branch of a referenced multi-media response', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain("accept: 'text/plain'");
    expect(implementation).toContain(
      '.pipe(map(data => deserializeReadRefResponse(data as ReportResponse) as PetSchema))',
    );
  });

  // The order of the media types does not decide whether the JSON branch
  // converts its dates (#5053).
  it('converts the JSON branch of a text-first referenced response', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'text/plain': { schema: { type: 'string' } },
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain("accept: 'text/plain'");
    expect(implementation).toContain(
      '.pipe(map(data => deserializeReadRefResponse(data as ReportResponse) as PetSchema))',
    );
  });

  // Binary first makes the response `isBlob`, but the JSON branch of a
  // referenced response is still parsed and converted (#5053).
  it('converts the JSON branch of a binary-first referenced response', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'image/png': { schema: { type: 'string', format: 'binary' } },
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain(
      '.pipe(map(data => deserializeReadRefResponse(data as ReportResponse) as PetSchema))',
    );
  });

  // A `default`-only response is read through its first media type, so a
  // binary-first one stays a Blob and gets no deserializer (#5053).
  it('does not convert a binary-first default-only referenced response', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'image/png': { schema: { type: 'string', format: 'binary' } },
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { default: { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation, returnType } = await generate(verb, output);

    expect(implementation).not.toContain('deserializeReadRefResponse');
    expect(returnType?.()).not.toContain('deserializeReadRefResponse');
  });

  // The event method narrows with `instanceof`, so `HttpResponse` has to
  // be a value import even without Zod validation (#5053).
  it('imports HttpResponse as a value for a dated referenced response with separate observe', async () => {
    const output = datesOutput({
      angular: { ...angularOverride('httpClient'), observeMode: 'separate' },
    });
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation, imports } = await generate(verb, output);

    expect(implementation).toContain('event instanceof AngularHttpResponse');
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'HttpResponse', values: true }),
    );
  });

  // A `default`-only response is read through its first media type, so a
  // text-first one gets no JSON deserializer (#5053).
  it('does not convert a text-first default-only referenced response', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'text/plain': { schema: { type: 'string' } },
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { default: { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation, returnType } = await generate(verb, output);

    expect(implementation).not.toContain('deserializeReadRefResponse');
    expect(returnType?.()).not.toContain('deserializeReadRefResponse');
  });

  it('passes accept to the deserializer in a mutator method', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Tag' },
            },
            'application/vnd.full+json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      mutator: {
        name: 'customHttpRequest',
        path: './custom-instance.ts',
        default: false,
        hasSecondArg: true,
        hasThirdArg: true,
        isHook: false,
      } as GeneratorVerbOptions['mutator'],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });
    const { implementation } = await generate(verb, output);
    expect(implementation).toContain(
      'deserializeReadRefResponse(data as ReportResponse, accept)',
    );
  });

  // Without a Content-Type header the requested representation decides
  // which JSON conversion runs, in response and event observation alike.
  it('falls back to accept without a Content-Type header', async () => {
    const output = datesOutput({
      angular: { ...angularOverride('httpClient'), observeMode: 'separate' },
    });
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Tag' },
            },
            'application/vnd.full+json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain(
      "(response.headers.get('content-type')?.trim() || accept)",
    );
    expect(implementation).toContain(
      "(event.headers.get('content-type')?.trim() || accept)",
    );
  });

  // A branch parses the schema its accept selected, so its dates convert
  // for that media type even if the server labels the body differently.
  it('converts branch dates for the parsed media type', async () => {
    const output = datesOutput(
      {
        angular: {
          ...angularOverride('httpClient'),
          observeMode: 'separate',
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
      {
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      },
    );
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Tag' },
            },
            'application/vnd.full+json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain(
      "deserializeReadRefResponse(response.body as unknown as ReportResponse, 'application/vnd.full+json')",
    );
    expect(implementation).not.toContain("headers.get('content-type')");
  });

  // A bodyless 204 beside the referenced response does not stop its JSON
  // branch converting dates.
  it('converts a referenced response beside a bodyless 204', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: {
          '200': { $ref: '#/components/responses/Report' },
          '204': { description: 'empty' },
        },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain('deserializeReadRefResponse');
  });

  // Two statuses sharing one dated JSON schema still convert before the
  // schema parses, or `zod.date()` rejects the wire string (#5053).
  it('converts dates when two statuses share a dated schema', async () => {
    const output = datesOutput(
      {
        angular: {
          ...angularOverride('httpClient'),
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
      {
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      },
    );
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: {
          '200': { $ref: '#/components/responses/Report' },
          '201': {
            description: 'created',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Pet' },
              },
            },
          },
        },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain('deserializeReadRefResponse(data as');
    expect(implementation).toContain('PetSchema.parse');
  });

  // Two statuses sharing one dated JSON schema still convert before the
  // schema parses, or `zod.date()` rejects the wire string (#5053).
  it('converts dates when two statuses reference the same response', async () => {
    const output = datesOutput(
      {
        angular: {
          ...angularOverride('httpClient'),
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
      {
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      },
    );
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: {
          '200': { $ref: '#/components/responses/Report' },
          '201': { $ref: '#/components/responses/Report' },
        },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { implementation } = await generate(verb, output);

    expect(implementation).toContain('deserializeReadRefResponse(data as');
    expect(implementation).toContain('PetSchema.parse');
  });

  // No JSON branch means nothing to parse, and no value import (#5053).
  it('does not parse a JSON-less referenced response with separate observe', async () => {
    const output = datesOutput(
      {
        angular: {
          ...angularOverride('httpClient'),
          observeMode: 'separate',
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
      {
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      },
    );
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'text/csv': { schema: { type: 'string' } },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });
    const { implementation, imports } = await generate(verb, output);
    expect(implementation).not.toContain('ReportResponse.parse');
    expect(implementation).not.toContain(
      'event instanceof AngularHttpResponse',
    );
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'HttpResponse', values: true }),
    );
  });

  it('casts the JSON branch in separate observe beside an XML schema', async () => {
    const output = datesOutput({
      angular: { ...angularOverride('httpClient'), observeMode: 'separate' },
    });
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
            'application/xml': {
              schema: {
                type: 'object',
                properties: { label: { type: 'string' } },
              },
            },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });
    const { implementation } = await generate(verb, output);
    expect(implementation).toContain(
      'deserializeReadRefResponse(event.body as ReportResponse) as Pet',
    );
    expect(implementation).not.toContain(
      'deserializeReadRefResponse(event.body as ReportResponse) as ReportResponse',
    );
  });

  it('does not parse an inline JSON branch beside an XML schema', async () => {
    const output = datesOutput(
      {
        angular: {
          ...angularOverride('httpClient'),
          runtimeValidation: { enabled: true, strategy: 'throw' },
        },
      },
      {
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      },
    );
    const context = createContextSpec(output);
    context.spec.components = {
      schemas,
      responses: {
        Report: {
          description: 'ok',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['label'],
                properties: { label: { type: 'string' } },
              },
            },
            'application/xml': {
              schema: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      },
    };
    const verb = datedVerb({
      output,
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });
    const { implementation } = await generate(verb, output);
    expect(implementation).not.toContain('ReportResponse.parse');
  });

  it('declares the deserializer after the ClientResult alias, outside the class', async () => {
    const { implementation, returnType } = await generate(datedVerb());
    const footer = returnType?.() ?? '';

    expect(implementation).not.toContain('const deserializeGetPetByIdResponse');
    expect(footer).toMatch(
      /^export type GetPetByIdClientResult = NonNullable<Pet>\n\nconst deserializeGetPetByIdResponse = \(data: Pet\): Pet => \{/,
    );
    // A nested array of a referenced schema is converted too.
    expect(footer).toContain(
      "data.bornAt = typeof data.bornAt === 'string' ? new Date(data.bornAt) : data.bornAt;",
    );
    expect(footer).toContain(
      "item0.day = typeof item0.day === 'string' ? new Date(item0.day) : item0.day;",
    );
  });

  it('imports HttpResponse as a value for the event narrowing', async () => {
    const { imports } = await generate(datedVerb());

    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'HttpResponse', values: true }),
    );
    expect(imports).toContainEqual(
      expect.objectContaining({ name: 'map', importPath: 'rxjs' }),
    );
  });

  it('pipes a call asserted for an explicit responseType', async () => {
    // The options carry `requestOptions` once there are query params.
    const verb = datedVerb({ queryParams: createQueryParams() });
    const { implementation } = await generate({
      ...verb,
      override: { ...verb.override, requestOptions: { responseType: 'json' } },
    });

    expect(implementation).toMatch(
      /\(this\.http\.get\([^;]*\) as Observable<TData>\)\.pipe\(map\(data => deserializeGetPetByIdResponse/,
    );
    expect(implementation).toMatch(
      /\) as Observable<HttpEvent<TData>>\)\.pipe\(map\(event =>/,
    );
    expect(implementation).not.toMatch(/as Observable<[^;]*>\.pipe/);
  });

  it('pipes the body alone without request options', async () => {
    const verb = datedVerb();
    const { implementation } = await generate({
      ...verb,
      override: { ...verb.override, requestOptions: false },
    });

    expect(implementation).toContain(
      '.pipe(map(data => deserializeGetPetByIdResponse(data as Pet) as TData));',
    );
    expect(implementation).not.toContain('instanceof AngularHttpResponse');
  });

  it('generates nothing for a response without dates', async () => {
    const { implementation, imports, returnType } = await generate(
      datedVerb({ response: refResponse('Tag') }),
    );

    expect(implementation).not.toContain('deserialize');
    expect(returnType?.()).toBe(
      'export type GetPetByIdClientResult = NonNullable<Tag>',
    );
    expect(imports).not.toContainEqual(
      expect.objectContaining({ name: 'HttpResponse', values: true }),
    );
  });

  it('generates nothing without useDatesTransform', async () => {
    const output = datesOutput({ useDatesTransform: false });
    const { implementation, returnType } = await generate(
      datedVerb({ output }),
      output,
    );

    expect(implementation).not.toContain('deserialize');
    expect(returnType?.()).not.toContain('deserialize');
  });

  it('serializes a JSON request body', async () => {
    const { implementation, returnType } = await generate(createPetVerb());

    expect(
      implementation.match(
        /`\/api\/pets`,\s*serializeCreatePetRequest\(petBody\),/g,
      ),
    ).toHaveLength(3);
    expect(returnType?.()).toContain(
      'const serializeCreatePetRequest = (data: Pet): Pet => {',
    );
  });

  it('sends a body that is itself a date as a JSON string', async () => {
    const verb = createPetVerb();
    const { implementation, returnType } = await generate({
      ...verb,
      body: {
        ...verb.body,
        definition: 'Date',
        imports: [],
        originalSchema: {
          content: {
            'application/json': { schema: { type: 'string', format: 'date' } },
          },
        },
      },
    });

    expect(implementation).toMatch(
      /`\/api\/pets`,\s*serializeCreatePetRequest\(petBody\),/,
    );
    // `HttpClient` JSON-encodes an object, but sends a string as it is.
    expect(returnType?.()).toContain(
      'return { toJSON: () => copy } as unknown as Date;',
    );
  });

  it('numbers a helper past a parameter of the same name', async () => {
    const verb = createPetVerb();
    const param = 'serializeCreatePetRequest';
    const { implementation, returnType } = await generate({
      ...verb,
      route: `/pets/\${${param}}`,
      props: [
        {
          name: param,
          definition: `${param}: string`,
          implementation: `${param}: string`,
          default: false,
          required: true,
          type: GetterPropType.PARAM,
        },
        ...verb.props,
      ],
    });

    expect(implementation).toContain(`${param}: string`);
    expect(implementation).toContain('serializeCreatePetRequest2(petBody)');
    expect(returnType?.()).toContain(
      'const serializeCreatePetRequest2 = (data: Pet): Pet => {',
    );
  });

  describe('with a formatType value', () => {
    const formatTypeOutput = (encode = true) =>
      datesOutput({
        formatType: {
          'date-time': {
            type: 'Dayjs',
            decode: 'dayjs',
            decodeImport: { name: 'dayjs', importPath: 'dayjs', default: true },
            ...(encode
              ? {
                  encode: 'toIsoString',
                  encodeImport: { name: 'toIsoString', importPath: './dates' },
                }
              : {}),
          },
          date: { type: 'Dayjs', decode: 'dayjs' },
        },
      });

    it('decodes the response and encodes the request body', async () => {
      const output = formatTypeOutput();
      const { returnType, imports } = await generate(
        createPetVerb(output),
        output,
      );
      const footer = returnType?.() ?? '';

      expect(footer).toContain(
        "data.bornAt = typeof data.bornAt === 'string' ? dayjs(data.bornAt as unknown as string) : data.bornAt;",
      );
      expect(footer).toContain(
        "copy.bornAt = typeof copy.bornAt === 'string' || copy.bornAt == null ? copy.bornAt : (toIsoString(copy.bornAt) as unknown as typeof copy.bornAt);",
      );
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'dayjs', importPath: 'dayjs' }),
      );
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'toIsoString', importPath: './dates' }),
      );
    });

    it('encodes a body that is itself a mapped value and sends it as JSON', async () => {
      const output = formatTypeOutput();
      const verb = createPetVerb(output);
      const { returnType } = await generate(
        {
          ...verb,
          body: {
            ...verb.body,
            definition: 'Dayjs',
            imports: [],
            originalSchema: {
              content: {
                'application/json': {
                  schema: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        output,
      );

      expect(returnType?.()).toContain(
        "copy = typeof copy === 'string' ? copy : (toIsoString(copy) as unknown as typeof copy);",
      );
      expect(returnType?.()).toContain(
        'return { toJSON: () => copy } as unknown as Dayjs;',
      );
    });

    it('warns when a mapped date in the request body has no encode', async () => {
      const warn = vi
        .spyOn(coreLogger, 'warn')
        .mockImplementation(() => undefined);
      const output = formatTypeOutput(false);
      await generate(createPetVerb(output), output);

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "operation `createPet`: `useDatesTransform` sends a request body's value through its `toJSON` for lack of `encode`",
        ),
      );
    });
  });

  describe('with Zod runtime validation', () => {
    const zodOutput = (
      runtimeValidation: AngularOverride['runtimeValidation'] = {
        enabled: true,
        strategy: 'throw',
      },
    ) =>
      datesOutput(
        { angular: { ...angularOverride('httpClient'), runtimeValidation } },
        {
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        },
      );

    it('converts the dates before the schema parses the response', async () => {
      const output = zodOutput();
      const { implementation } = await generate(datedVerb({ output }), output);

      expect(implementation).toContain(
        '.pipe(map(data => deserializeGetPetByIdResponse(data as unknown as Pet))).pipe(map(data => Pet.parse(data)))',
      );
      expect(implementation).toContain(
        '.pipe(map(response => response.clone({ body: deserializeGetPetByIdResponse(response.body as unknown as Pet) }))).pipe(map(response => response.clone({ body: Pet.parse(response.body) })))',
      );
    });

    it('pipes a call asserted for an explicit responseType', async () => {
      const output = zodOutput();
      const verb = datedVerb({ output, queryParams: createQueryParams() });
      const { implementation } = await generate(
        {
          ...verb,
          override: {
            ...verb.override,
            requestOptions: { responseType: 'json' },
          },
        },
        output,
      );

      expect(implementation).toMatch(
        /\) as Observable<PetOutput>\)\.pipe\(map\(data => deserializeGetPetByIdResponse\(data as unknown as Pet\)\)\)\.pipe\(map\(data => Pet\.parse\(data\)\)\)/,
      );
      expect(implementation).not.toMatch(/as Observable<[^;]*>\.pipe/);
    });

    // The schema is named only by the referenced response, so its value
    // and output imports have to come from the JSON branch (#5053).
    it('imports the branch schema of a referenced multi-media response', async () => {
      const output = zodOutput();
      const context = createContextSpec(output);
      context.spec.components = {
        schemas,
        responses: {
          Report: {
            description: 'ok',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Pet' },
              },
              'text/plain': { schema: { type: 'string' } },
            },
          },
        },
      };
      const verb = datedVerb({
        output,
        operationId: 'readRef',
        operationName: 'readRef',
        typeName: 'readRef',
        params: [],
        props: [],
        response: getResponse({
          responses: { '200': { $ref: '#/components/responses/Report' } },
          operationName: 'readRef',
          context,
          resolveRepresentations: true,
        }),
      });

      const { implementation, imports } = await generate(verb, output);

      expect(implementation).toContain('PetSchema.parse');
      expect(implementation).toContain('PetSchemaOutput');
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'PetSchema', values: true }),
      );
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'PetSchemaOutput' }),
      );
    });

    // Each JSON branch is typed with its own schema output, so each is
    // parsed with that schema; the alias union would strip the other
    // branch's fields and skip its defaults (#5053).
    it('parses each JSON branch of a referenced response with two JSON schemas', async () => {
      const output = zodOutput();
      const context = createContextSpec(output);
      context.spec.components = {
        schemas,
        responses: {
          Report: {
            description: 'ok',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Pet' },
              },
              'application/vnd.full+json': {
                schema: { $ref: '#/components/schemas/Tag' },
              },
              'text/plain': { schema: { type: 'string' } },
            },
          },
        },
      };
      const verb = datedVerb({
        output,
        operationId: 'readRef',
        operationName: 'readRef',
        typeName: 'readRef',
        params: [],
        props: [],
        response: getResponse({
          responses: { '200': { $ref: '#/components/responses/Report' } },
          operationName: 'readRef',
          context,
          resolveRepresentations: true,
        }),
      });

      const { implementation, imports } = await generate(verb, output);

      expect(implementation).toContain("=== 'application/json'");
      expect(implementation).toContain('PetSchema.parse(data)');
      expect(implementation).toContain("=== 'application/vnd.full+json'");
      expect(implementation).toContain('TagSchema.parse(data)');
      expect(implementation).not.toContain('ReportResponse.parse');
      expect(implementation).toContain(
        'Observable<PetSchemaOutput | TagSchemaOutput | string>',
      );
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'PetSchema', values: true }),
      );
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'TagSchema', values: true }),
      );
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'PetSchemaOutput' }),
      );
      expect(imports).toContainEqual(
        expect.objectContaining({ name: 'TagSchemaOutput' }),
      );
      expect(imports).not.toContainEqual(
        expect.objectContaining({ name: 'ReportResponse', values: true }),
      );

      const separateOutput = datesOutput(
        {
          angular: {
            ...angularOverride('httpClient'),
            observeMode: 'separate',
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
        {
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        },
      );
      const separate = await generate(
        datedVerb({
          output: separateOutput,
          operationId: 'readRef',
          operationName: 'readRef',
          typeName: 'readRef',
          params: [],
          props: [],
          response: verb.response,
        }),
        separateOutput,
      );

      expect(separate.implementation).toContain(
        'PetSchema.parse(response.body)',
      );
      expect(separate.implementation).toContain('TagSchema.parse(event.body)');
      expect(separate.imports).toContainEqual(
        expect.objectContaining({ name: 'HttpResponse', values: true }),
      );

      // A bodyless 204 sibling answers with an empty body, which the
      // branch schema would reject, so it passes through unparsed.
      const with204 = await generate(
        datedVerb({
          output,
          operationId: 'readRef',
          operationName: 'readRef',
          typeName: 'readRef',
          params: [],
          props: [],
          response: getResponse({
            responses: {
              '200': { $ref: '#/components/responses/Report' },
              '204': { description: 'none' },
            },
            operationName: 'readRef',
            context,
            resolveRepresentations: true,
          }),
        }),
        output,
      );

      expect(with204.implementation).toContain(
        'data == null ? data : PetSchema.parse(data)',
      );
      expect(with204.implementation).toContain(
        'data == null ? data : TagSchema.parse(data)',
      );
      expect(with204.implementation).toContain(
        'Observable<PetSchemaOutput | TagSchemaOutput | void | string>',
      );

      // Inline JSON media types get no per-media-type deserializer, so
      // their date strings would fail the schema; they stay unparsed
      // under `useDatesTransform` as they were.
      const inline = await generate(
        datedVerb({
          output,
          operationId: 'readInline',
          operationName: 'readInline',
          typeName: 'readInline',
          params: [],
          props: [],
          response: getResponse({
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Pet' },
                  },
                  'application/vnd.full+json': {
                    schema: { $ref: '#/components/schemas/Tag' },
                  },
                },
              },
            },
            operationName: 'readInline',
            context,
            resolveRepresentations: true,
          }),
        }),
        output,
      );

      expect(inline.implementation).not.toContain('.parse(');
      // Unparsed branches declare the raw types, not schema outputs
      // whose defaults and transforms never ran.
      expect(inline.implementation).toContain(
        'Observable<PetSchema | TagSchema>',
      );
      expect(inline.implementation).not.toContain('SchemaOutput');
      expect(inline.returnType?.()).toContain(
        'NonNullable<PetSchema | TagSchema>',
      );
    });

    it('deduplicates whole union members, not nested fragments', async () => {
      const output = zodOutput();
      const context = createContextSpec(output);
      context.spec.components = { schemas };
      const arrayOf = (...names: string[]) => ({
        type: 'array' as const,
        items: {
          oneOf: names.map((name) => ({
            $ref: `#/components/schemas/${name}`,
          })),
        },
      });
      const { implementation } = await generate(
        datedVerb({
          output,
          operationId: 'readInline',
          operationName: 'readInline',
          typeName: 'readInline',
          params: [],
          props: [],
          response: getResponse({
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': { schema: arrayOf('Pet', 'Tag') },
                  'application/vnd.full+json': {
                    schema: arrayOf('Visit', 'Tag'),
                  },
                  'text/plain': { schema: { type: 'string' } },
                },
              },
            },
            operationName: 'readInline',
            context,
            resolveRepresentations: true,
          }),
        }),
        output,
      );

      expect(implementation).toContain(
        'Observable<(PetSchema | TagSchema)[] | (VisitSchema | TagSchema)[] | string>',
      );
    });

    it('parses an explicit status covered by a bodyless range', async () => {
      const output = datesOutput(
        {
          angular: {
            ...angularOverride('httpClient'),
            observeMode: 'separate',
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
        {
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        },
      );
      const context = createContextSpec(output);
      context.spec.components = {
        schemas,
        responses: { Empty: { description: 'empty' } },
      };
      const { implementation } = await generate(
        datedVerb({
          output,
          operationId: 'readRef',
          operationName: 'readRef',
          typeName: 'readRef',
          params: [],
          props: [],
          response: getResponse({
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Pet' },
                  },
                  'text/plain': { schema: { type: 'string' } },
                },
              },
              '2XX': { $ref: '#/components/responses/Empty' },
            },
            operationName: 'readRef',
            context,
            resolveRepresentations: true,
          }),
        }),
        output,
      );

      expect(implementation).toContain(
        'response.status >= 200 && response.status < 300 && response.status !== 200)',
      );
      expect(implementation).toContain('event.status !== 200');
    });

    it('sends a parsed request body as the schema returns it', async () => {
      const requestBodies = {
        enabled: true,
        strategy: 'throw',
        requestBodies: true,
      } as const;
      const output = zodOutput(requestBodies);
      const { implementation, returnType } = await generate(
        createPetVerb(output),
        output,
      );

      expect(implementation).toContain('Pet.parse(petBody)');
      expect(implementation).not.toContain('serializeCreatePetRequest');
      expect(returnType?.()).not.toContain('serializeCreatePetRequest');
    });
  });

  it('skips Valibot schemas, which convert the date strings themselves', async () => {
    const output = datesOutput(
      {},
      {
        schemas: {
          type: 'valibot',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      },
    );
    const { implementation } = await generate(datedVerb({ output }), output);

    expect(implementation).not.toContain('deserialize');
  });

  it('pipes the result of a mutator and serializes the body it sends', async () => {
    const { implementation } = await generate({
      ...createPetVerb(),
      mutator: {
        name: 'customInstance',
        path: './custom-instance.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: 'Error',
        hasSecondArg: true,
        hasThirdArg: false,
        isHook: false,
      },
    });

    expect(implementation).toContain(
      'data: serializeCreatePetRequest(petBody)',
    );
    expect(implementation).toContain(
      '.pipe(map((data) => deserializeCreatePetResponse(data as Pet) as TData));',
    );
  });

  it("leaves a body typed through the mutator's BodyType to the mutator", async () => {
    const { implementation, returnType } = await generate({
      ...createPetVerb(),
      mutator: {
        name: 'customInstance',
        path: './custom-instance.ts',
        default: false,
        hasErrorType: false,
        errorTypeName: 'Error',
        hasSecondArg: true,
        hasThirdArg: false,
        isHook: false,
        bodyTypeName: 'BodyType',
      },
    });

    expect(implementation).toContain('petBody: BodyType<Pet>');
    expect(implementation).toContain('data: petBody');
    expect(returnType?.()).not.toContain('serializeCreatePetRequest');
  });
});

describe('text responses without parameters (#5099)', () => {
  type Schema = OpenApiSchemaObject | OpenApiReferenceObject;
  const generate = (
    content: NonNullable<OpenApiResponseObject['content']>,
    {
      isRef = false,
      extraResponses = {},
      output = createOutput(),
    }: {
      isRef?: boolean;
      extraResponses?: OpenApiResponsesObject;
      output?: NormalizedOutputOptions;
    } = {},
  ) => {
    output.override.formatType = { count: { type: 'number' } };
    const context = createContextSpec(output);
    const response = { description: 'ok', content };
    context.spec.components = {
      schemas: {
        Name: { type: 'string' },
        Status: { type: 'string', enum: ['open', 'closed'] },
        Count: { type: 'integer' },
        Pet: { type: 'object', properties: { id: { type: 'integer' } } },
      },
      responses: { Report: response },
    };
    return generateHttpClientImplementation(
      createVerbOption({
        operationName: 'readX',
        typeName: 'readX',
        override: output.override,
        response: getResponse({
          responses: {
            '200': isRef ? { $ref: '#/components/responses/Report' } : response,
            ...extraResponses,
          },
          operationName: 'readX',
          context,
        }),
      }),
      { ...createGeneratorOptions(), context },
    );
  };
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const places = [
    ['inline', false],
    ['as a $ref', true],
  ] as const;

  describe.each(places)('%s', (_, isRef) => {
    it.each<[string, string, Schema | undefined]>([
      ['a string', 'text/plain', { type: 'string' }],
      ['a named string', 'text/plain', ref('Name')],
      ['a named enum', 'text/plain', ref('Status')],
      ['an inline enum', 'text/plain', { type: 'string', enum: ['a', 'b'] }],
      ['an enum without a type', 'text/plain', { enum: ['a', null] }],
      ['a constant', 'text/plain', { const: 'a' }],
      ['a nullable string', 'text/plain', { type: ['string', 'null'] }],
      [
        'a nullable union',
        'text/plain',
        { oneOf: [ref('Status'), { type: 'null' }] },
      ],
      ['a wrapped $ref', 'text/plain', { allOf: [ref('Status')] }],
      ['an HTML string', 'text/html', { type: 'string' }],
      ['an XML object', 'application/xml', { type: 'object' }],
      ['a vendor XML object', 'application/atom+xml', { type: 'object' }],
      ['an event stream', 'text/event-stream', { type: 'object' }],
      ['an event stream without a schema', 'text/event-stream', undefined],
    ])('requests text for %s', (_name, mediaType, schema) => {
      expect(generate({ [mediaType]: { schema } }, { isRef })).toContain(
        "responseType: 'text'",
      );
    });

    // `HttpClient` gives these their type by parsing the text as JSON.
    it.each<[string, string, Schema]>([
      ['an integer', 'text/plain', { type: 'integer' }],
      ['a named integer', 'text/plain', ref('Count')],
      ['an integer in CSV', 'text/csv', { type: 'integer' }],
      ['an object', 'text/plain', { type: 'object', properties: {} }],
      ['an object in HTML', 'text/html', { type: 'object', properties: {} }],
      [
        'a string or an integer',
        'text/plain',
        { oneOf: [ref('Name'), ref('Count')] },
      ],
      [
        'a format that maps to a number',
        'text/plain',
        { type: 'string', format: 'count' },
      ],
      [
        'a nullable string that is always null',
        'text/plain',
        { type: ['string', 'null'], const: null },
      ],
      [
        'a nullable enum that holds only null',
        'text/plain',
        { type: ['string', 'null'], enum: [null] },
      ],
    ])('still parses %s', (_name, mediaType, schema) => {
      expect(generate({ [mediaType]: { schema } }, { isRef })).not.toContain(
        'responseType',
      );
    });
  });

  it('dispatches a $ref response that can also be JSON by accept', () => {
    const content = {
      'text/plain': { schema: { type: 'string' } },
      'application/json': { schema: { type: 'object' } },
    } as const;
    const generated = generate(content, { isRef: true });
    expect(generated).toContain("responseType: 'json'");
    expect(generated).toContain("responseType: 'text'");
  });

  it('still parses text next to JSON without a schema', () => {
    const extraResponses = {
      '201': { description: 'ok', content: { 'application/json': {} } },
    };
    expect(
      generate({ 'text/plain': { schema: ref('Status') } }, { extraResponses }),
    ).not.toContain('responseType');
  });

  it('requests text for a $ref response that can also be ndjson', () => {
    const content = {
      'text/plain': { schema: { type: 'string' } },
      'application/x-ndjson': {},
    } as const;
    const generated = generate(content, { isRef: true });
    expect(generated).toContain("ReadXAccept = 'text/plain'");
    expect(generated).toContain("responseType: 'text'");
    expect(generated).not.toContain("responseType: 'json'");
  });

  it('dispatches a $ref response whose other text is an integer by accept', () => {
    const content = {
      'application/xml': { schema: { type: 'object' } },
      'text/plain': { schema: { type: 'integer' } },
    } as const;
    const generated = generate(content, { isRef: true });
    expect(generated).toContain("responseType: 'text'");
    // Neither media type is JSON, so no JSON branch is emitted (#5053).
    expect(generated).not.toContain("responseType: 'json'");
  });

  it.each(['*/*', 'application/*'])(
    'still parses text next to %s without a schema',
    (range) => {
      const content = { 'text/plain': { schema: ref('Status') }, [range]: {} };
      expect(generate(content)).not.toContain('responseType');
    },
  );

  it('sets no responseType for a $ref response with binary XML', () => {
    const content = {
      'application/xml': { schema: { type: 'string', format: 'binary' } },
    } as const;
    expect(generate(content, { isRef: true })).not.toContain(
      "responseType: 'text'",
    );
  });

  it('dispatches a $ref response that can also be binary by accept', () => {
    const content = {
      'text/plain': { schema: { type: 'string' } },
      'application/pdf': {},
    } as const;
    const generated = generate(content, { isRef: true });
    expect(generated).toContain("responseType: 'text'");
    expect(generated).toContain("responseType: 'blob'");
  });

  it('casts validated XML through unknown', () => {
    const output = createOutput({
      schemas: {
        type: 'zod',
        path: '/tmp/schemas',
      } as NormalizedOutputOptions['schemas'],
    });
    output.override.angular = {
      ...angularOverride('httpClient', false),
      runtimeValidation: { enabled: true, strategy: 'throw' },
    };
    const xml = { 'application/xml': { schema: ref('Pet') } };
    expect(generate(xml, { output })).toContain(
      'as unknown as Observable<PetSchemaOutput>).pipe(map(data => PetSchema.parse(data)))',
    );
    const text = { 'text/plain': { schema: { type: 'string' } } } as const;
    expect(generate(text, { output })).not.toContain('unknown as');
  });
});

describe('responses without content (#4974)', () => {
  const string = { schema: { type: 'string' } } as const;
  const image = {};
  const vendorJson = { schema: { type: 'integer' } } as const;
  const empty = { description: 'empty' };
  const output = createOutput();
  output.override.formatType = {
    blob: { type: 'Blob' },
    nothing: { type: 'void' },
    raw: { type: 'string' },
  };
  const readX = (responses: OpenApiResponsesObject) =>
    createVerbOption({
      operationName: 'readX',
      typeName: 'readX',
      response: getResponse({
        responses,
        operationName: 'readX',
        context: createContextSpec(output),
      }),
    });
  const ok = (content: NonNullable<OpenApiResponseObject['content']>) => ({
    description: 'ok',
    content,
  });

  it.each([
    ['text/plain', string, 'text', 'string | void'],
    ['image/png', image, 'blob', 'Blob | void'],
  ])(
    'generates no accept for %s and a 204',
    (mediaType, content, responseType, dataType) => {
      const verb = readX({ '200': ok({ [mediaType]: content }), '204': empty });
      const header = generateAngularHeader(
        createHeaderParams({ verbOptions: { readX: verb } }),
      );
      const implementation = generateHttpClientImplementation(
        verb,
        createGeneratorOptions(),
      );

      expect(header).not.toContain('ReadXAccept');
      expect(implementation).not.toContain('accept');
      expect(implementation).toContain(`responseType: '${responseType}'`);
      expect(implementation).toContain(`readX<TData = ${dataType}>(`);
    },
  );

  // A parameter or a newline-delimited type does not make a response JSON.
  it.each<[string, NonNullable<OpenApiResponseObject['content']>, string]>([
    [
      'text with a JSON profile',
      { 'text/plain; profile=json': string },
      'text',
    ],
    [
      'ndjson without a schema and text',
      { 'application/x-ndjson': {}, 'text/plain': string },
      'text',
    ],
    [
      'ndjson without a schema and an image',
      { 'application/x-ndjson': {}, 'image/png': image },
      'blob',
    ],
    [
      'text with a JSON profile without a schema and text',
      { 'text/plain; profile=json': {}, 'text/plain': string },
      'text',
    ],
    [
      'an image with a JSON profile',
      { 'image/png; profile=json': image },
      'blob',
    ],
    [
      'another type with a JSON profile without a schema and text',
      { 'application/foo; profile=json': {}, 'text/plain': string },
      'text',
    ],
  ])('generates no accept for %s and a 204', (_, content, responseType) => {
    const verb = readX({ '200': ok(content), '204': empty });
    const header = generateAngularHeader(
      createHeaderParams({ verbOptions: { readX: verb } }),
    );
    const implementation = generateHttpClientImplementation(
      verb,
      createGeneratorOptions(),
    );

    expect(header).not.toContain('ReadXAccept');
    expect(implementation).not.toContain('accept');
    expect(implementation).toContain(`responseType: '${responseType}'`);
  });

  // Only the first media type of a `$ref` response reaches the request.
  it('requests text for a $ref response with text before NDJSON', () => {
    const context = createContextSpec(output);
    context.spec.components = {
      responses: {
        Report: ok({ 'text/plain': string, 'application/x-ndjson': {} }),
      },
    };
    const verb = createVerbOption({
      operationName: 'readX',
      typeName: 'readX',
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readX',
        context,
      }),
      // Without options to merge, the call gets no `responseType` at all.
      headers: {
        schema: { name: 'ReadXHeaders', model: '', imports: [] },
        deps: [],
        isOptional: true,
      },
    });

    expect(
      generateHttpClientImplementation(verb, createGeneratorOptions()),
    ).toContain("responseType: 'text'");
  });

  // Removing `accept` breaks callers, so only the shapes above lose it.
  it.each<[string, OpenApiResponsesObject]>([
    [
      'vendor JSON and a 204',
      { '200': ok({ 'application/vnd.test+json': vendorJson }), '204': empty },
    ],
    [
      'two media types and a 204',
      {
        '200': ok({ 'text/plain': string, 'image/png': image }),
        '204': empty,
      },
    ],
    [
      'text and a bodyless 201',
      { '200': ok({ 'text/plain': string }), '201': empty },
    ],
    [
      'text that is not a string and a 204',
      { '200': ok({ 'text/plain': vendorJson }), '204': empty },
    ],
    [
      'text, JSON without a schema and a 204',
      {
        '200': ok({ 'text/plain': string, 'application/json': {} }),
        '204': empty,
      },
    ],
    [
      'an image, JSON without a schema and a 204',
      {
        '200': ok({ 'image/png': image, 'application/json': {} }),
        '204': empty,
      },
    ],
    [
      'text/json and a 204',
      { '200': ok({ 'text/json': string }), '204': empty },
    ],
    [
      'text with a format mapped to Blob and a 204',
      {
        '200': ok({
          'text/plain': { schema: { type: 'string', format: 'blob' } },
        }),
        '204': empty,
      },
    ],
    [
      'binary text with a format mapped to string and a 204',
      {
        '200': ok({
          'text/plain': {
            schema: {
              type: 'string',
              format: 'raw',
              contentMediaType: 'application/octet-stream',
            },
          },
        }),
        '204': empty,
      },
    ],
  ])('keeps the application/json accept for %s', (_, responses) => {
    const implementation = generateHttpClientImplementation(
      readX(responses),
      createGeneratorOptions(),
    );

    expect(implementation).toContain(
      "accept: 'application/json', options?: HttpClientOptions): Observable<void>;",
    );
  });

  // `HttpClient` returns a string, which is not assignable to a branded type.
  it.each([
    [false, 'NameSchema | void'],
    [true, 'string | void'],
  ])(
    'types a named string with useBrandedTypes %s as %s',
    (useBrandedTypes, dataType) => {
      const brandedOutput = createOutput();
      brandedOutput.override.useBrandedTypes = useBrandedTypes;
      const context = createContextSpec(brandedOutput);
      context.spec.components = { schemas: { Name: { type: 'string' } } };
      const verb = createVerbOption({
        operationName: 'readX',
        typeName: 'readX',
        response: getResponse({
          responses: {
            '200': ok({
              'text/plain': { schema: { $ref: '#/components/schemas/Name' } },
            }),
            '204': empty,
          },
          operationName: 'readX',
          context,
        }),
      });

      expect(
        generateHttpClientImplementation(verb, {
          ...createGeneratorOptions(),
          context,
        }),
      ).toContain(`readX<TData = ${dataType}>(`);
    },
  );

  // The import would be unused, which `noUnusedLocals` reports.
  it.each<[string, OpenApiSchemaObject, boolean, string[]]>([
    ['with a branded type', { type: 'string' }, true, []],
    [
      'for a binary body',
      {
        type: 'string',
        format: 'raw',
        contentMediaType: 'application/octet-stream',
      },
      false,
      [],
    ],
    ['that the type names', { type: 'string' }, false, ['NameSchema']],
  ])(
    'imports a named string %s only when the file uses it',
    async (name, Name, useBrandedTypes, expected) => {
      const context = createContextSpec(
        createOutput({
          override: { ...output.override, useBrandedTypes },
        }),
      );
      context.spec.components = { schemas: { Name } };
      // Core caches a resolved `$ref` by project name.
      context.projectName = name;
      const { imports } = await generateAngular(
        createVerbOption({
          operationName: 'readX',
          typeName: 'readX',
          response: getResponse({
            responses: {
              '200': ok({
                'text/plain': { schema: { $ref: '#/components/schemas/Name' } },
              }),
              '204': empty,
            },
            operationName: 'readX',
            context,
          }),
        }),
        { ...createGeneratorOptions(), context },
        'angular',
      );

      expect(
        imports.flatMap(({ name }) => (name === 'NameSchema' ? [name] : [])),
      ).toEqual(expected);
    },
  );

  it('keeps the accept of a 204 body whose format maps to void', () => {
    const implementation = generateHttpClientImplementation(
      readX({
        '200': ok({ 'text/plain': string }),
        '204': ok({
          'application/vnd.test+json': {
            schema: { type: 'string', format: 'nothing' },
          },
        }),
      }),
      createGeneratorOptions(),
    );

    expect(implementation).toContain(
      "accept: 'application/vnd.test+json', options?: HttpClientOptions): Observable<void>;",
    );
  });
});

describe('request options with one or several response media types', () => {
  const headers = {
    schema: { name: 'ReadXHeaders', model: '', imports: [] },
    deps: [],
    isOptional: false,
    originalSchema: {},
  } satisfies NonNullable<GeneratorVerbOptions['headers']>;
  const prop = (name: string) => ({
    name,
    definition: `${name}: string`,
    implementation: `${name}: string`,
    default: undefined,
    required: true,
  });
  const generate = ({
    observeMode,
    requestOptions = true,
    pathParam = 'id',
    useBigInt = false,
    ...overrides
  }: Partial<GeneratorVerbOptions> & {
    observeMode?: 'body' | 'separate' | 'overloads';
    requestOptions?: Record<string, unknown> | boolean;
    pathParam?: string;
    useBigInt?: boolean;
  }) => {
    const { override } = createVerbOption();
    return generateHttpClientImplementation(
      createVerbOption({
        operationName: 'readX',
        typeName: 'readX',
        params: [],
        response: baseResponse({
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
        }),
        ...overrides,
        props: [
          { ...prop(pathParam), type: GetterPropType.PARAM },
          ...(overrides.headers
            ? [{ ...prop('headers'), type: GetterPropType.HEADER }]
            : []),
        ],
        override: {
          ...override,
          requestOptions,
          useBigInt,
          angular: { ...override.angular, observeMode },
        },
      }),
      createGeneratorOptions({ route: `/x/\${${pathParam}}` }),
    );
  };
  /** The names that the methods declare with `const`, once per method. */
  const constants = (implementation: string) => [
    ...new Set(
      [...implementation.matchAll(/^ *const (\w+) = /gm)]
        .map(([, name]) => name)
        // A callback in the header expression declares it.
        .filter((name) => name !== 'values'),
    ),
  ];

  describe.each([undefined, 'overloads', 'body', 'separate'] as const)(
    'observeMode %s',
    (observeMode) => {
      it('does not redeclare the headers parameter', () => {
        const implementation = generate({ observeMode, headers });

        expect(constants(implementation)).toEqual(['requestHeaders']);
        expect(implementation).toContain('Object.entries(headers ?? {})');
      });

      it.each([
        'requestHeaders',
        'declaredHeaders',
        'filteredParams',
        'accept',
      ])('declares no variable with the name of the parameter %s', (name) => {
        const implementation = generate({
          observeMode,
          headers,
          pathParam: name,
          queryParams: createQueryParams(),
        });

        expect(constants(implementation)).toHaveLength(2);
        expect(constants(implementation)).not.toContain(name);
        expect(implementation).toContain(`\`/x/\${${name}}\``);
      });

      it('applies the static options before the ones of the caller', () => {
        const implementation = generate({
          observeMode,
          requestOptions: {
            withCredentials: true,
            headers: { 'X-Static': 'yes' },
            observe: 'response',
            responseType: 'blob',
          },
        });

        expect(implementation).toMatch(
          /withCredentials: true,\s*\.\.\.\(options as/,
        );
        expect(implementation).toContain(
          "Object.entries<string | string[]>({ ...(options?.headers ? {} : { 'X-Static': 'yes', }) })",
        );
        expect(implementation).not.toContain("responseType: 'blob'");
        for (const [call] of implementation.matchAll(/this\.http\.get[^;]+/g)) {
          expect(call.match(/headers:|observe:|responseType:/g)).toEqual([
            'observe:',
            'responseType:',
            'headers:',
          ]);
        }
      });

      it.each([undefined, headers])(
        'reads no options with requestOptions off (header parameters: %o)',
        (declared) => {
          const implementation = generate({
            observeMode,
            requestOptions: false,
            headers: declared,
          });

          expect(implementation).not.toMatch(/\boptions\b/);
          expect(implementation).toContain('new HttpHeaders()');
          expect(implementation.includes('headers ?? {}')).toBe(!!declared);
        },
      );

      // `HttpHeaders` ignores the case of a name, a plain object does not.
      it.each([undefined, headers])(
        'sets Accept on an HttpHeaders (header parameters: %o)',
        (declared) => {
          const implementation = generate({ observeMode, headers: declared });

          expect(implementation).toContain(
            'options?.headers instanceof HttpHeaders ? options.headers : new HttpHeaders(options?.headers)',
          );
          expect(implementation).toContain(".set('Accept', accept);");
          expect(implementation).not.toContain('Accept: accept');
        },
      );
    },
  );

  const jsonBody = {
    ...createVerbOption().body,
    implementation: 'item',
    definition: 'Item',
    contentType: 'application/json',
  };

  it.each([
    ['header parameters', { headers }],
    ['a generated Content-Type', { useBigInt: true, body: jsonBody }],
    ['both', { headers, useBigInt: true, body: jsonBody }],
  ] as const)(
    'has the compiler check the static headers next to %s',
    (_, overrides) => {
      const implementation = generate({
        verb: 'put',
        requestOptions: { headers: { 'X-Null': null } },
        ...overrides,
      });

      expect(implementation).toMatch(
        /Array\.of<Record<string, string \| string\[\]>>\([\s\S]+'X-Null': null[\s\S]+\)\.flatMap\(Object\.entries\)/,
      );
      expect(implementation).not.toContain('as Record<string,');
    },
  );

  it.each([false, true])(
    'merges static options once for a single response media type (bigint body: %s)',
    (useBigInt) => {
      const implementation = generate({
        response: baseResponse(),
        headers,
        queryParams: createQueryParams(),
        ...(useBigInt && { verb: 'put', body: jsonBody, useBigInt }),
        requestOptions: {
          headers: { 'X-App': 'web' },
          params: { lang: 'en' },
          context: {},
          body: 'unused',
        },
      });

      expect(implementation).toMatch(
        /lang: 'en'.*\.\.\.params, \.\.\.paramsToObject/,
      );
      expect(implementation).not.toMatch(/context:|body: 'unused'/);
      expect(implementation.match(/'X-App': 'web'/g)).toHaveLength(3);
      expect(implementation).toMatch(/headers \?\? \{\}[\s\S]*'X-App': 'web'/);
    },
  );

  it('keeps the generated Content-Type below declared and static headers', () => {
    const implementation = generate({
      useBigInt: true,
      verb: 'put',
      headers,
      requestOptions: { headers: { 'content-type': 'application/x-static' } },
      body: jsonBody,
    });

    expect(implementation).toMatch(
      /headers \?\? \{\}[\s\S]+'content-type': 'application\/x-static'[\s\S]+'Content-Type': 'application\/json'/,
    );
  });

  it('writes params once, and keeps static params without query parameters', () => {
    const requestOptions = { params: { staticParam: '1' } };
    const calls = (implementation: string) =>
      [...implementation.matchAll(/this\.http\.get[^;]+/g)].map(([call]) =>
        call.match(/params: \S+/g),
      );

    expect(
      calls(generate({ requestOptions, queryParams: createQueryParams() })),
    ).toEqual(Array.from({ length: 3 }, () => ['params: filteredParams,']));
    expect(calls(generate({ requestOptions }))).toEqual(
      Array.from({ length: 3 }, () => ['params: {']),
    );
  });

  it.each([
    ['get', false],
    ['post', false],
    ['delete', true],
    ['query', true],
  ] as const)(
    'leaves static options out of a %s that cannot take them',
    (verb, takesBody) => {
      const implementation = generate({
        verb,
        requestOptions: { context: {}, body: 'static', timeout: 1 },
      });

      expect(implementation).toContain('timeout: 1');
      expect(implementation).not.toContain('context:');
      expect(implementation.includes("body: 'static'")).toBe(takesBody);
    },
  );

  it('imports HttpHeaders as a value with requestOptions off', async () => {
    const { override } = createVerbOption();
    const { imports } = await generateAngular(
      createVerbOption({
        response: baseResponse({
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
            ],
            errors: [],
          },
        }),
        override: {
          ...override,
          requestOptions: false,
          angular: { ...override.angular, observeMode: 'body' },
        },
      }),
      createGeneratorOptions(),
      'angular',
    );

    expect(imports.find(({ name }) => name === 'HttpHeaders')?.values).toBe(
      true,
    );
  });
});
