import { runInNewContext } from 'node:vm';

import type {
  ContextSpec,
  GeneratorMutator,
  GeneratorOptions,
  GeneratorVerbOptions,
  NormalizedOutputOptions,
  OpenApiResponseObject,
  OpenApiSchemaObject,
  ResReqTypesValue,
} from '@orval/core';
import {
  getAngularHeadersExpression,
  getParams,
  getProps,
  getReferencedIdentifiers,
  getResponse,
  GetterPropType,
  Verbs,
} from '@orval/core';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { createTestContextSpec } from '../../core/src/test-utils';
import { toScript } from '../../core/src/test-utils/typescript';
import {
  generateHttpResourceClient,
  generateHttpResourceExtraFiles,
  generateHttpResourceFooter,
  generateHttpResourceHeader,
  getAngularHttpResourceDependencies,
  getAngularHttpResourceOnlyDependencies,
  routeRegistry,
} from './http-resource';
import { logger } from './logger';
import {
  angularOverride,
  createAngularOutput,
  createQueryParams,
} from './test-helpers';

const createOutput = (overrides: Partial<NormalizedOutputOptions> = {}) =>
  createAngularOutput(overrides, angularOverride('httpResource'));

const createContextSpec = (
  output: NormalizedOutputOptions,
  overrides: Partial<ContextSpec> = {},
): ContextSpec => {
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
    ...overrides,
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
  }) satisfies GeneratorVerbOptions['response'];

const createVerbOption = (
  overrides: Partial<GeneratorVerbOptions> = {},
): GeneratorVerbOptions => {
  return {
    operationId: 'getPetById',
    operationName: 'getPetById',
    typeName: overrides.operationName ?? 'getPetById',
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
      originalSchema: { content: {} },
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
      ...createTestContextSpec().output.override,
      requestOptions: true,
      formData: { disabled: true, arrayHandling: 'serialize' },
      formUrlEncoded: true,
      paramsSerializerOptions: undefined,
      operations: {},
      angular: angularOverride('httpResource'),
    },
    deprecated: false,
    originalOperation: {},
    ...overrides,
  } satisfies GeneratorVerbOptions;
};

/**
 * `generateHttpResourceHeader` is typed as `ClientHeaderBuilder`, whose
 * return type is `string | HeaderResult` — but the Angular resource header
 * builder always returns a plain string. Narrow it once so tests can call
 * string methods (`.indexOf`, `.slice`) directly instead of only going
 * through `expect(header).toContain(...)`.
 */
const asHeaderString = (header: string | { implementation: string }): string =>
  typeof header === 'string' ? header : header.implementation;

const createHeaderParams = (
  overrides: Partial<Parameters<typeof generateHttpResourceHeader>[0]> = {},
): Parameters<typeof generateHttpResourceHeader>[0] => ({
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

describe('angular httpResource generator', () => {
  beforeEach(() => {
    routeRegistry.reset();
  });

  // ─── Dependency builders ──────────────────────────────────────────

  describe('dependencies', () => {
    it('getAngularHttpResourceDependencies merges HttpClient + httpResource deps', () => {
      const deps = getAngularHttpResourceDependencies(false, false);
      const exportNames = deps.flatMap((d) => d.exports.map((e) => e.name));

      // From HttpClient deps
      expect(exportNames).toContain('HttpClient');
      expect(exportNames).toContain('Injectable');
      expect(exportNames).toContain('Observable');
      // From httpResource deps
      expect(exportNames).toContain('httpResource');
      expect(exportNames).toContain('HttpResourceOptions');
      expect(exportNames).toContain('HttpResourceRef');
      expect(exportNames).toContain('Signal');
      expect(exportNames).toContain('ResourceStatus');
    });

    it('getAngularHttpResourceDependencies deduplicates shared exports', () => {
      const deps = getAngularHttpResourceDependencies(false, false);
      const httpPkg = deps.filter(
        (d) => d.dependency === '@angular/common/http',
      );
      // Should be merged into a single entry
      expect(httpPkg.length).toBe(1);
      // HttpHeaders appears in both ANGULAR_HTTP_CLIENT_DEPENDENCIES and ANGULAR_HTTP_RESOURCE_DEPENDENCIES
      const httpHeaders = httpPkg[0].exports.filter(
        (e) => e.name === 'HttpHeaders',
      );
      expect(httpHeaders.length).toBe(1);
      expect(httpHeaders[0]?.values).toBe(true);
    });

    it('getAngularHttpResourceOnlyDependencies returns only resource deps', () => {
      const deps = getAngularHttpResourceOnlyDependencies(false, false);
      const exportNames = deps.flatMap((d) => d.exports.map((e) => e.name));

      expect(exportNames).toContain('httpResource');
      expect(exportNames).toContain('HttpResourceRef');
      expect(exportNames).not.toContain('HttpClient');
      expect(exportNames).not.toContain('Injectable');
      expect(exportNames).not.toContain('Observable');
    });
  });

  // ─── Client builder (route registration) ──────────────────────────

  describe('generateHttpResourceClient', () => {
    it('registers routes in the route registry', async () => {
      const verbOption = createVerbOption();
      await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({ route: '/api/v1/pets/${petId}' }),
        'angular',
        createOutput(),
      );

      expect(routeRegistry.get('getPetById', '/fallback')).toBe(
        '/api/v1/pets/${petId}',
      );
    });

    it('leaves the HttpResponse type of a mutation to the dependencies', async () => {
      const postVerb = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        typeName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        props: [],
      });

      const { imports } = await generateHttpResourceClient(
        postVerb,
        createGeneratorOptions({ route: '/pets' }),
        'angular',
        createOutput(),
      );

      expect(imports.map(({ name }) => name)).not.toContain('HttpResponse');
      expect(
        getAngularHttpResourceDependencies(false, false).flatMap((d) => [
          ...d.exports,
        ]),
      ).toContainEqual(
        expect.objectContaining({
          name: 'HttpResponse',
          alias: 'AngularHttpResponse',
        }),
      );
    });

    describe('formatType function imports', () => {
      const custom = {
        name: 'custom',
        path: './custom',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      };
      const base = createVerbOption();
      const pathParam: Partial<GeneratorVerbOptions> = {
        params: [
          { ...base.params[0], formatTypeEncoding: { encode: 'encodeDate' } },
        ],
      };
      const queryParam: Partial<GeneratorVerbOptions> = {
        queryParams: createQueryParams({
          formatTypeEncoding: {
            statements: [
              'encodedParams.when = encodeDate(encodedParams.when);',
            ],
          },
        }),
      };
      const formField = (
        key: 'formData' | 'formUrlEncoded',
      ): Partial<GeneratorVerbOptions> => ({
        body: {
          ...base.body,
          [key]:
            'const form = new FormData();\nform.append(`when`, encodeDate(when));\nform.append(`createPetResource`, createPetResource);',
        },
        override: {
          ...base.override,
          formData: { disabled: false, arrayHandling: 'serialize' },
        },
      });

      it.each<[string, 'get' | 'post', Partial<GeneratorVerbOptions>, boolean]>(
        [
          ['a path param', 'get', pathParam, true],
          ['a path param', 'post', pathParam, true],
          ['a query param', 'get', queryParam, true],
          ['a query param', 'post', queryParam, true],
          ['a multipart field', 'post', formField('formData'), true],
          ['a url-encoded field', 'post', formField('formUrlEncoded'), true],
          // Custom functions take the values as they are.
          [
            'a serialized query param',
            'get',
            { ...queryParam, paramsSerializer: custom },
            false,
          ],
          [
            'a filtered query param',
            'post',
            { ...queryParam, paramsFilter: custom },
            false,
          ],
          [
            'a custom form',
            'post',
            { ...formField('formData'), formData: custom },
            false,
          ],
          [
            'a serialized query param of a mutator',
            'post',
            { ...queryParam, paramsSerializer: custom, mutator: custom },
            true,
          ],
        ],
      )(
        'handles %s of a %s operation',
        async (_, verb, overrides, expected) => {
          // Named `getPetById`, the POST would be a retrieval.
          const operationName = verb === 'post' ? 'createPet' : 'getPetById';
          const output = createOutput();
          output.override.formatType = {
            'date-time': {
              type: 'Date',
              encode: 'encodeDate',
              encodeImport: { name: 'encodeDate', importPath: '../helpers' },
            },
            // Not called, only named like other code.
            time: {
              type: 'Date',
              encode: 'FormData',
              encodeImport: { name: 'FormData', importPath: '../helpers' },
            },
            date: {
              type: 'Date',
              encode: `${operationName}Resource`,
              encodeImport: {
                name: `${operationName}Resource`,
                importPath: '../helpers',
              },
            },
          };
          const { imports } = await generateHttpResourceClient(
            createVerbOption({ verb, operationName, ...overrides }),
            createGeneratorOptions({ context: createContextSpec(output) }),
            'angular',
            output,
          );

          expect(
            imports.filter(({ importPath }) => importPath === '../helpers'),
          ).toEqual(
            expected
              ? [{ name: 'encodeDate', importPath: '../helpers', values: true }]
              : [],
          );
        },
      );

      it.each<{
        verb: 'get' | 'put';
        useNamedParameters: boolean;
        schema: OpenApiSchemaObject;
        imported: boolean;
      }>([
        {
          verb: 'get',
          useNamedParameters: false,
          schema: { type: 'string', format: 'money', default: '100' },
          imported: true,
        },
        {
          verb: 'put',
          useNamedParameters: false,
          schema: { type: 'string', format: 'money', default: '100' },
          imported: true,
        },
        {
          verb: 'get',
          useNamedParameters: true,
          schema: { type: 'string', format: 'money', default: '100' },
          imported: true,
        },
        {
          verb: 'put',
          useNamedParameters: true,
          schema: { type: 'string', format: 'money', default: '100' },
          imported: true,
        },
        // A plain string that reads like the decoder call.
        {
          verb: 'get',
          useNamedParameters: false,
          schema: { type: 'string', default: 'decodeMoney(100)' },
          imported: false,
        },
        {
          verb: 'put',
          useNamedParameters: false,
          schema: { type: 'string', default: 'decodeMoney(100)' },
          imported: false,
        },
      ])(
        'imports the decoder of a path param default only where it is called: $verb, named: $useNamedParameters, $schema',
        async ({ verb, useNamedParameters, schema, imported }) => {
          const output = createOutput();
          output.override.useNamedParameters = useNamedParameters;
          output.override.formatType = {
            money: {
              type: 'Money',
              decode: 'decodeMoney',
              decodeImport: { name: 'decodeMoney', importPath: '../helpers' },
            },
          };
          const context = createContextSpec(output);
          const params = getParams({
            pathRoute: '/pets/{petId}',
            pathParams: [
              {
                parameter: {
                  name: 'petId',
                  in: 'path',
                  required: true,
                  schema,
                },
                imports: [],
              },
            ],
            operationId: 'getPetById',
            context,
            output,
          });
          const { imports } = await generateHttpResourceClient(
            createVerbOption({
              verb,
              override: { ...base.override, useNamedParameters },
              params,
              props: getProps({
                body: base.body,
                params,
                operationName: 'getPetById',
                context,
              }),
            }),
            createGeneratorOptions({ context }),
            'angular',
            output,
          );

          expect(
            imports.filter(({ importPath }) => importPath === '../helpers'),
          ).toEqual(
            imported
              ? [
                  {
                    name: 'decodeMoney',
                    importPath: '../helpers',
                    values: true,
                  },
                ]
              : [],
          );
        },
      );
    });

    it('returns the mutation ClientResult alias as returnType', async () => {
      const postVerb = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        typeName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        props: [],
      });

      const { returnType } = await generateHttpResourceClient(
        postVerb,
        createGeneratorOptions({ route: '/pets' }),
        'angular',
        createOutput(),
      );

      expect(returnType?.()).toContain(
        'export type CreatePetClientResult = NonNullable<Pet>',
      );
    });

    it('does not import HttpResponse for retrieval verbs: resources never reference it', async () => {
      const { imports, returnType } = await generateHttpResourceClient(
        createVerbOption(),
        createGeneratorOptions(),
        'angular',
        createOutput(),
      );

      expect(imports.some((i) => i.name === 'HttpResponse')).toBe(false);
      // Retrievals get a `*ResourceResult` alias from the resource builder,
      // not a `*ClientResult` alias.
      expect(returnType).toBeUndefined();
    });

    it('returns verb imports', async () => {
      const verbOption = createVerbOption();
      const result = await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({ route: '/api/pets/${petId}' }),
        'angular',
        createOutput(),
      );

      expect(result.imports).toBeDefined();
    });

    it('returns empty implementation (body is built in header)', async () => {
      const verbOption = createVerbOption();
      const result = await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({ route: '/api/pets/${petId}' }),
        'angular',
        createOutput(),
      );

      expect(result.implementation.trim()).toBe('');
    });

    it('filters response imports to success types only', async () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }, { name: 'Error' }],
          definition: { success: 'Pet', errors: 'Error' },
        }),
      });

      const result = await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({ route: '/api/pets/${petId}' }),
        'angular',
        createOutput(),
      );

      const importNames = result.imports.map((imp) => imp.name);
      expect(importNames).toContain('Pet');
      expect(importNames).not.toContain('Error');
    });

    // This case used to assert `Pet` stayed type-only, which pinned #3718: an
    // inline `Pet[]` response was silently left unvalidated. It now parses
    // through the element schema, so `Pet` is a value import and contributes
    // the `PetOutput` alias, exactly like a named array component does.
    it('promotes the element import for a validated zod array response', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet[]', errors: 'Error' },
          types: {
            success: [createSuccessType('Pet[]', 'application/json')],
            errors: [],
          },
        }),
      });

      const result = await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({
          route: '/api/pets',
          context: createContextSpec(output),
          override: output.override,
          output: output.target,
        }),
        'angular',
        output,
      );

      expect(result.imports).toContainEqual({ name: 'Pet', values: true });
      expect(result.imports).toContainEqual(
        expect.objectContaining({ name: 'PetOutput' }),
      );
      expect(result.imports).toContainEqual(
        expect.objectContaining({ name: 'zod', namespaceImport: true }),
      );
    });

    it.each(['200', 'default'])(
      'keeps a %s text resource unparsed',
      async (key) => {
        const output = createOutput({
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        });
        const text = { ...createSuccessType('Message', 'text/plain'), key };
        const verb = createVerbOption({
          response: baseResponse({
            imports: [{ name: 'Message' }],
            definition: { success: 'Message', errors: 'unknown' },
            types:
              key === 'default'
                ? { success: [], errors: [text] }
                : { success: [text], errors: [] },
            contentTypes: ['text/plain'],
          }),
        });
        const { imports } = await generateHttpResourceClient(
          verb,
          createGeneratorOptions({ context: createContextSpec(output) }),
          'angular',
          output,
        );
        const header = asHeaderString(
          generateHttpResourceHeader(
            createHeaderParams({ output, verbOptions: { getPetById: verb } }),
          ),
        );
        expect(header).toContain('httpResource.text<Message>');
        expect(header).not.toContain('MessageOutput');
        expect(header).not.toContain('Message.parse');
        expect(imports).toContainEqual({ name: 'Message' });
      },
    );

    it.each(['get', 'post'] as const)(
      'imports a default-only array validator for %s without shadowing Error',
      async (verb) => {
        const output = createOutput({
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        });
        const operation = createVerbOption({
          verb,
          operationName: verb === 'post' ? 'createPet' : 'getPetById',
          response: baseResponse({
            imports: [{ name: 'Error' }],
            definition: { success: 'Error[]', errors: 'Error[]' },
            types: {
              success: [],
              errors: [
                {
                  ...createSuccessType('Error[]', 'application/json'),
                  key: 'default',
                },
              ],
            },
          }),
        });
        const { imports } = await generateHttpResourceClient(
          operation,
          createGeneratorOptions({ context: createContextSpec(output) }),
          'angular',
          output,
        );
        expect(imports).not.toContainEqual({ name: 'Error' });
        expect(imports).toContainEqual({
          name: 'Error',
          alias: 'ErrorSchema',
          values: true,
        });
        expect(imports).toContainEqual({
          name: 'ErrorOutput',
          zodBaseName: 'Error',
        });
        expect(imports).toContainEqual(
          expect.objectContaining({ name: 'zod', namespaceImport: true }),
        );
      },
    );

    it('keeps zod array response imports type-only when validation is off', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: angularOverride('httpResource', false),
        } as NormalizedOutputOptions['override'],
      });
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet[]', errors: 'Error' },
          types: {
            success: [createSuccessType('Pet[]', 'application/json')],
            errors: [],
          },
        }),
      });

      const result = await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({
          route: '/api/pets',
          context: createContextSpec(output),
          override: output.override,
          output: output.target,
        }),
        'angular',
        output,
      );

      expect(result.imports).toContainEqual({ name: 'Pet' });
      expect(result.imports).not.toContainEqual({ name: 'Pet', values: true });
      expect(result.imports).not.toContainEqual(
        expect.objectContaining({ name: 'zod' }),
      );
    });

    it('leaves a primitive-element array unvalidated', async () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [],
          definition: { success: 'string[]', errors: 'Error' },
          types: {
            success: [createSuccessType('string[]', 'application/json')],
            errors: [],
          },
        }),
      });

      const result = await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({
          route: '/api/names',
          context: createContextSpec(output),
          override: output.override,
          output: output.target,
        }),
        'angular',
        output,
      );

      expect(result.imports).not.toContainEqual(
        expect.objectContaining({ name: 'zod' }),
      );
    });

    const generateMutationImports = async (
      requestBodies: boolean,
      bodyName = 'CreatePetsBody',
      formatTypeCodecs?: boolean,
    ) => {
      const angular = {
        ...angularOverride('httpResource'),
        runtimeValidation: {
          enabled: true,
          strategy: 'throw',
          requestBodies,
        },
      } as const;
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular,
        } as NormalizedOutputOptions['override'],
      });
      const verbOption = createVerbOption({
        operationId: 'createPets',
        operationName: 'createPets',
        verb: Verbs.POST,
        body: {
          implementation: 'body',
          definition: bodyName,
          imports: [{ name: bodyName }],
          schemas: [],
          originalSchema: { content: {} },
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
          formatTypeCodecs,
        },
        override: {
          ...createVerbOption().override,
          angular,
        } as GeneratorVerbOptions['override'],
      });

      const result = await generateHttpResourceClient(
        verbOption,
        createGeneratorOptions({
          route: '/api/pets',
          context: createContextSpec(output),
          override: output.override,
          output: output.target,
        }),
        'angular',
        output,
      );
      return result.imports;
    };

    it.each([
      [true, 'imports the parsed body schema as a value and defer'],
      [false, 'keeps the body type-only without requestBodies'],
    ])('requestBodies=%s on a mutation: %s (#4145)', async (requestBodies) => {
      const imports = await generateMutationImports(requestBodies);

      const valueImport = { name: 'CreatePetsBody', values: true };
      // oxlint-disable-next-line typescript/no-unsafe-assignment
      const deferImport = expect.objectContaining({ name: 'defer' });
      if (requestBodies) {
        expect(imports).toContainEqual(valueImport);
        expect(imports).toContainEqual(deferImport);
      } else {
        expect(imports).not.toContainEqual(valueImport);
        expect(imports).not.toContainEqual(deferImport);
      }
    });

    it('aliases a parsed `Error` body schema so it does not shadow the global (#4145)', async () => {
      const imports = await generateMutationImports(true, 'Error');

      expect(imports).toContainEqual({
        name: 'Error',
        alias: 'ErrorSchema',
        values: true,
      });
      expect(imports).not.toContainEqual({ name: 'Error', values: true });
    });

    it('imports the zod namespace to encode a parsed body back through its formatType codecs', async () => {
      // oxlint-disable-next-line typescript/no-unsafe-assignment
      const zodImport = expect.objectContaining({
        name: 'zod',
        namespaceImport: true,
      });

      expect(
        await generateMutationImports(true, 'CreatePetsBody', true),
      ).toContainEqual(zodImport);
      expect(await generateMutationImports(true)).not.toContainEqual(zodImport);
    });
  });

  // ─── Route registry fallback ──────────────────────────────────────

  describe('route fallback', () => {
    it('uses verbOption.route when registry has no entry', () => {
      const verbOption = createVerbOption({
        route: '/pets/${petId}',
      });
      // Do NOT set routeRegistry

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      // Should fall back to the verbOption.route (URL-only form for simple GET)
      expect(header).toContain('`/pets/${petId()}`');
    });
  });

  // ─── Header: resource generation ──────────────────────────────────

  describe('header generation', () => {
    it('generates httpResource function for GET endpoints', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export function getPetByIdResource');
      expect(header).toContain('petId: Signal<string | undefined>');
      expect(header).toContain(
        'options?: OrvalHttpResourceOptions<Pet, unknown>',
      );
      expect(header).toContain('HttpResourceRef<Pet | undefined>');
      // Simple GET with only path params uses the URL-only form
      expect(header).toContain(
        'applyOrvalRequestExtension(`/api/pets/${petId()}`, options)',
      );
      // The generated function body itself does not build a `{ url: ... }`
      // request object (the shared `applyOrvalRequestExtension` utility does
      // that internally when normalizing a bare URL string).
      const headerString = asHeaderString(header);
      const functionSection = headerString.slice(
        headerString.indexOf('export function getPetByIdResource'),
      );
      expect(functionSection).not.toContain('url:');
    });

    it('omits version remarks and experimental tags from resource JSDoc', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      const headerString = asHeaderString(header);
      expect(headerString).not.toContain('@remarks');
      expect(headerString).not.toContain('@experimental');
    });

    it('scopes generated resources by tag when tag is provided', () => {
      const petsVerb = createVerbOption({
        tags: ['Pets'],
      });
      const healthVerb = createVerbOption({
        operationId: 'getHealth',
        operationName: 'getHealth',
        route: '/health',
        pathRoute: '/health',
        tags: ['Health'],
        params: [],
        props: [],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('getHealth', '/api/health');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: {
          getPetById: petsVerb,
          getHealth: healthVerb,
        },
        tag: 'health',
        clientImplementation: '',
      } as never);

      expect(header).toContain('export function getHealthResource');
      expect(header).not.toContain('export function getPetByIdResource');
    });

    it('treats retrieval POST operations as httpResource functions', () => {
      const verbOption = createVerbOption({
        operationId: 'searchPets',
        operationName: 'searchPets',
        verb: 'post',
        route: '/pets/search',
        pathRoute: '/pets/search',
        body: {
          implementation: 'searchPetsBody',
          definition: 'SearchPetsBody',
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
            name: 'searchPetsBody',
            definition: 'searchPetsBody: SearchPetsBody',
            implementation: 'searchPetsBody: SearchPetsBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        params: [],
      });
      routeRegistry.set('searchPets', '/api/pets/search');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { searchPets: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export function searchPetsResource');
      expect(header).toContain('httpResource<Pet>');
      expect(header).toContain("method: 'POST'");
      expect(header).toContain('body: searchPetsBody()');
    });

    it('omits event and response option types for mutations when observeOverloads is false (#4458)', () => {
      const verbOption = createVerbOption({
        operationId: 'deletePet',
        operationName: 'deletePet',
        verb: 'delete',
      });
      verbOption.override.angular.observeOverloads = false;
      routeRegistry.set('deletePet', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { deletePet: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export class PetService');
      expect(header).toContain('type HttpClientBodyOptions');
      expect(header).not.toContain('HttpClientEventOptions');
      expect(header).not.toContain('HttpClientResponseOptions');
    });

    // Regression for #3700: an optional retrieval POST body maps to an optional
    // Signal parameter. When the caller omits it, the request factory must
    // return `undefined` so the resource stays idle, instead of firing a request
    // with an undefined body. Past the guard the signal is known to be defined,
    // so it is invoked directly (no optional chaining).
    it('guards optional retrieval POST bodies and keeps the resource idle (#3700)', () => {
      const verbOption = createVerbOption({
        operationId: 'searchPets',
        operationName: 'searchPets',
        verb: 'post',
        route: '/pets/search',
        pathRoute: '/pets/search',
        body: {
          implementation: 'searchPetsBody',
          definition: 'SearchPetsBody',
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
            name: 'searchPetsBody',
            definition: 'searchPetsBody?: SearchPetsBody',
            implementation: 'searchPetsBody?: SearchPetsBody',
            default: false,
            required: false,
            type: GetterPropType.BODY,
          },
        ],
        params: [],
      });
      routeRegistry.set('searchPets', '/api/pets/search');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { searchPets: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'searchPetsBody?: Signal<SearchPetsBody | undefined>',
      );
      // Idle guard is emitted at the top of the request factory; it also
      // covers a body signal that currently holds `undefined` (#4423).
      expect(header).toContain(
        'if (searchPetsBody?.() === undefined) return undefined;',
      );
      // The body signal is invoked directly once past the guard.
      expect(header).toContain('body: searchPetsBody()');
      // The unconditional optional-call form must no longer be emitted.
      expect(header).not.toContain('body: searchPetsBody?.()');
    });

    it('keeps mutations in HttpClient service methods', () => {
      const verbOption = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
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
        params: [],
      });
      routeRegistry.set('createPet', '/api/pets');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { createPet: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export class PetService');
      expect(header).toContain('createPet');
      expect(header).toContain('this.http.post');
    });

    it('emits Accept helpers for multi-content mutations', () => {
      const verbOption = createVerbOption({
        operationId: 'updatePetById',
        operationName: 'updatePetById',
        verb: 'put',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        body: {
          implementation: 'updatePetByIdBody',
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
            name: 'petId',
            definition: 'petId: string',
            implementation: 'petId: string',
            default: false,
            required: true,
            type: GetterPropType.PARAM,
          },
          {
            name: 'updatePetByIdBody',
            definition: 'updatePetByIdBody: CreatePetBody',
            implementation: 'updatePetByIdBody: CreatePetBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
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
      routeRegistry.set('updatePetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { updatePetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export type UpdatePetByIdAccept');
      expect(header).toContain("accept: 'application/json'");
      expect(header).toContain("accept: 'text/plain'");
      expect(header).toContain(
        "accept: UpdatePetByIdAccept = 'application/json'",
      );
    });

    it('generates both resources and service class for mixed GET + mutation', () => {
      const getVerb = createVerbOption();
      const postVerb = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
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
        params: [],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('createPet', '/api/pets');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: getVerb, createPet: postVerb },
        clientImplementation: '',
      } as never);

      // Resource function for GET
      expect(header).toContain('export function getPetByIdResource');
      // Service class for mutation
      expect(header).toContain('export class PetService');
      expect(header).toContain('this.http.post');
    });

    it('emits filterParams helper only once for mixed resource and mutation query params', () => {
      const getVerb = createVerbOption({
        queryParams: {
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          name: 'params',
          definition: 'params: ListPetsParams',
          implementation: 'params: ListPetsParams',
          default: false,
          required: false,
          type: GetterPropType.QUERY_PARAM,
        } as never,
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
            name: 'params',
            definition: 'params: ListPetsParams',
            implementation: 'params: ListPetsParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
      });
      const postVerb = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        queryParams: {
          schema: { name: 'CreatePetParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          name: 'params',
          definition: 'params: CreatePetParams',
          implementation: 'params: CreatePetParams',
          default: false,
          required: false,
          type: GetterPropType.QUERY_PARAM,
        } as never,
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
          {
            name: 'params',
            definition: 'params: CreatePetParams',
            implementation: 'params: CreatePetParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
        params: [],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('createPet', '/api/pets');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: getVerb, createPet: postVerb },
        clientImplementation: '',
      } as never);

      expect(header.match(/type AngularHttpParamValue =/g)).toHaveLength(1);
      expect(header.match(/preserveRequiredNullables = false,/g)).toHaveLength(
        1,
      );
    });

    // Issue #3326 — schema-aware passthrough + custom paramsFilter mutator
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
        routeRegistry.set('getPetById', '/api/pets/${petId}');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { getPetById: verbOption },
          clientImplementation: '',
        } as never);

        // Without a serializer the passthrough set would make `filterParams`
        // return `unknown` (uncompilable against HttpClient). See #3326.
        expect(header).not.toContain('new Set<string>(["filters"])');
      });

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
        routeRegistry.set('getPetById', '/api/pets/${petId}');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { getPetById: verbOption },
          clientImplementation: '',
        } as never);

        expect(header).toContain(
          'const encodedParams = { ...params?.() };\nencodedParams.after = toIso(encodedParams.after);',
        );
        expect(header).toContain('params: filterParams(encodedParams');
      });

      it.each(['post', 'query'] as const)(
        'serializes the JSON body of a %s request with useBigInt',
        (verb) => {
          const base = createVerbOption();
          const output = createOutput();
          output.override.useBigInt = true;
          routeRegistry.set('searchPets', '/pets/search');

          const header = generateHttpResourceHeader({
            title: 'PetService',
            isRequestOptions: true,
            isMutator: false,
            isGlobalMutator: false,
            provideIn: 'root',
            hasAwaitedType: false,
            output,
            verbOptions: {
              searchPets: createVerbOption({
                operationId: 'searchPets',
                operationName: 'searchPets',
                verb,
                params: [],
                props: [],
                body: {
                  ...base.body,
                  definition: 'Pet',
                  implementation: 'pet',
                  contentType: 'application/json',
                  isOptional: false,
                },
                override: { ...base.override, useBigInt: true },
              }),
            },
            clientImplementation: '',
          } as never);

          expect(header).toContain(
            'body: globalThis.JSON.stringify(pet(), (_key, v: unknown)',
          );
          expect(header).toContain(
            "headers: { 'Content-Type': 'application/json' }",
          );
        },
      );

      it('encodes `content` query values as JSON', () => {
        const verbOption = createVerbOption({
          queryParams: {
            schema: { name: 'GetPetByIdParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            jsonKeys: ['filter'],
          },
        });
        routeRegistry.set('getPetById', '/api/pets/${petId}');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { getPetById: verbOption },
          clientImplementation: '',
        } as never);

        expect(header).toContain(
          'params: filterParams(Object.fromEntries(Object.entries({ ...params?.() ?? {} })',
        );
        expect(header).toContain("['filter'].includes(key)");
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
          routeRegistry.set('getPetById', '/api/pets/${petId}');

          const header = generateHttpResourceHeader({
            title: 'PetService',
            isRequestOptions: true,
            isMutator: false,
            isGlobalMutator: false,
            provideIn: 'root',
            hasAwaitedType: false,
            output: createOutput(),
            verbOptions: { getPetById: verbOption },
            clientImplementation: '',
          } as never);

          // `filterParams` would drop the object in `filters`.
          expect(header).toContain(
            'mySerializer(Object.fromEntries(Object.entries(params?.() ?? {}).filter(([, value]) => value != null)) as any)',
          );
        },
      );

      it.each([
        { exactOptionalPropertyTypes: true, hasMutator: false },
        { exactOptionalPropertyTypes: false, hasMutator: false },
        {
          exactOptionalPropertyTypes: true,
          hasMutator: true,
          hasSecondArg: true,
        },
        {
          exactOptionalPropertyTypes: false,
          hasMutator: true,
          hasSecondArg: false,
        },
      ])(
        'writes the params of a paramsSerializer: %j',
        ({ exactOptionalPropertyTypes, hasMutator, hasSecondArg }) => {
          const mutator = {
            default: false,
            hasErrorType: false,
            errorTypeName: '',
            hasSecondArg: false,
            hasThirdArg: false,
            isHook: false,
          };
          const verbOption = createVerbOption({
            queryParams: {
              schema: { name: 'GetPetByIdParams', model: '', imports: [] },
              deps: [],
              isOptional: true,
              originalSchema: {} as never,
              requiredNullableKeys: [],
            },
            paramsSerializer: {
              ...mutator,
              name: 'mySerializer',
              path: './my-serializer',
            },
            mutator: hasMutator
              ? {
                  ...mutator,
                  name: 'customRequest',
                  path: './custom-request',
                  hasSecondArg: hasSecondArg ?? false,
                }
              : undefined,
          });
          routeRegistry.set('getPetById', '/api/pets/${petId}');

          const header = generateHttpResourceHeader({
            title: 'PetService',
            isRequestOptions: true,
            isMutator: false,
            isGlobalMutator: false,
            provideIn: 'root',
            hasAwaitedType: false,
            output: createOutput({
              tsconfig: {
                compilerOptions: { exactOptionalPropertyTypes },
              },
            }),
            verbOptions: { getPetById: verbOption },
            clientImplementation: '',
          } as never);

          if (hasMutator) {
            // A mutator takes the params object as it is, so the serializer is not called.
            expect(header).toContain(
              'params: Object.fromEntries(Object.entries(params?.() ?? {}).filter(([, value]) => value != null))',
            );
            expect(header).not.toContain('mySerializer(');
          } else {
            expect(header).toContain(
              '...(params?.() ? { params: mySerializer(',
            );
          }
        },
      );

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
        routeRegistry.set('getPetById', '/api/pets/${petId}');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { getPetById: verbOption },
          clientImplementation: '',
        } as never);

        // The user's filter is invoked directly with `params?.()`.
        expect(header).toContain('myFilter(params?.() ?? {})');
        // No built-in helper body is emitted when every retrieval has paramsFilter.
        expect(header).not.toContain('function filterParams(');
      });

      it('emits the shared helper when at least one retrieval lacks paramsFilter', () => {
        const verbA = createVerbOption({
          operationName: 'a',
          queryParams: {
            schema: { name: 'AParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            originalSchema: {} as never,
            requiredNullableKeys: [],
          },
          paramsFilter: customFilter,
        });
        const verbB = createVerbOption({
          operationName: 'b',
          queryParams: {
            schema: { name: 'BParams', model: '', imports: [] },
            deps: [],
            isOptional: true,
            originalSchema: {} as never,
            requiredNullableKeys: [],
          },
        });
        routeRegistry.set('a', '/api/a');
        routeRegistry.set('b', '/api/b');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { a: verbA, b: verbB },
          clientImplementation: '',
        } as never);

        // Helper present (for verbB) AND user filter referenced (for verbA).
        expect(header).toContain('function filterParams(');
        expect(header).toContain('myFilter(params?.() ?? {})');
      });
    });

    // Issue #3705 — object-typed query params serialized per style/explode
    describe('query parameter object serialization (#3705)', () => {
      const objectQueryParams: GeneratorVerbOptions['queryParams'] = {
        schema: { name: 'SearchCatalogParams', model: '', imports: [] },
        deps: [],
        isOptional: true,
        originalSchema: {} as never,
        requiredNullableKeys: [],
        objectQueryParams: [{ key: 'arg0', strategy: 'flatten' }],
      };

      it('emits the strategies map by default (no serializer/filter)', () => {
        const verbOption = createVerbOption({
          operationName: 'searchCatalog',
          queryParams: objectQueryParams,
        });
        routeRegistry.set('searchCatalog', '/api/catalog-items');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { searchCatalog: verbOption },
          clientImplementation: '',
        } as never);

        expect(header).toContain('{"arg0":"flatten"} as const');
      });

      it('passes object params to a paramsSerializer without the strategies', () => {
        const verbOption = createVerbOption({
          operationName: 'searchCatalog',
          queryParams: { ...objectQueryParams, nonPrimitiveKeys: ['arg0'] },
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
        routeRegistry.set('searchCatalog', '/api/catalog-items');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { searchCatalog: verbOption },
          clientImplementation: '',
        } as never);

        expect(header).not.toContain('as const');
        expect(header).toContain(
          'mySerializer(Object.fromEntries(Object.entries(params?.() ?? {}).filter(([, value]) => value != null)) as any)',
        );
      });

      it('suppresses the strategies when a paramsFilter is configured', () => {
        const verbOption = createVerbOption({
          operationName: 'searchCatalog',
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
        routeRegistry.set('searchCatalog', '/api/catalog-items');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { searchCatalog: verbOption },
          clientImplementation: '',
        } as never);

        expect(header).not.toContain('as const');
        expect(header).toContain('myFilter(params?.() ?? {})');
      });

      it('restores the pre-#3705 (dropping) behavior with queryObjectSerialization: legacy', () => {
        const legacyVerbOption = createVerbOption({
          operationName: 'searchCatalog',
          queryParams: objectQueryParams,
          override: {
            ...createVerbOption().override,
            angular: {
              ...angularOverride('httpResource'),
              queryObjectSerialization: 'legacy',
            },
          },
        });
        routeRegistry.set('searchCatalog', '/api/catalog-items');

        const legacyHeader = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { searchCatalog: legacyVerbOption },
          clientImplementation: '',
        } as never);

        expect(legacyHeader).not.toContain('as const');
        expect(legacyHeader).not.toContain('objectParamStrategies');
      });

      it('includes the object-serialization overload in the helper only when needed', () => {
        const verbOption = createVerbOption({
          operationName: 'searchCatalog',
          queryParams: objectQueryParams,
        });
        routeRegistry.set('searchCatalog', '/api/catalog-items');
        routeRegistry.set('getPetById', '/api/pets/${petId}');

        const headerWithObjectParams = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { searchCatalog: verbOption },
          clientImplementation: '',
        } as never);

        const headerWithoutObjectParams = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { getPetById: createVerbOption() },
          clientImplementation: '',
        } as never);

        expect(headerWithObjectParams).toContain('objectParamStrategies');
        expect(headerWithoutObjectParams).not.toContain(
          'objectParamStrategies',
        );
      });
    });
  });

  // ─── Tag scoping (modes: tags, tags-split) ────────────────────────

  it.each([
    { version: '22.0.0', angularType: true },
    { version: '21.2.28', angularType: false },
  ])(
    'declares HttpClientOptions for mutations on Angular $version (#4898)',
    ({ version, angularType }) => {
      const header = asHeaderString(
        generateHttpResourceHeader(
          createHeaderParams({
            output: createOutput({
              packageJson: { dependencies: { '@angular/core': version } },
            }),
            verbOptions: {
              createPet: createVerbOption({
                operationId: 'createPet',
                operationName: 'createPet',
                verb: Verbs.POST,
              }),
            },
          }),
        ),
      );

      expect(header.includes('interface HttpClientOptions')).toBe(!angularType);
      expect(
        header.includes(
          "type HttpClientOptions = Omit<HttpClientCommonOptions, 'observe' | 'responseType'>;",
        ),
      ).toBe(angularType);
    },
  );

  describe('tag scoping', () => {
    // https://github.com/orval-labs/orval/issues/3209 — in `tags`/`tags-split`
    // modes each tag file is written with per-tag imports; emitting every
    // operation's resource into every tag file caused the file-local import
    // filter to drop the types that came from other tags' operations.
    it('restricts retrievals and mutations to the requested tag', () => {
      const petsVerb = createVerbOption({
        operationId: 'getPetById',
        operationName: 'getPetById',
        tags: ['pets'],
        route: '/pets/${petId}',
      });
      const healthVerb = createVerbOption({
        operationId: 'healthCheck',
        operationName: 'healthCheck',
        tags: ['health'],
        verb: 'get',
        route: '/health',
        params: [],
        props: [],
        response: baseResponse({
          definition: { success: 'string', errors: 'Error' },
          types: {
            success: [createSuccessType('string', 'text/plain')],
            errors: [],
          },
          isBlob: false,
        }),
      });
      const petsMutation = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        tags: ['pets'],
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        body: {
          implementation: 'createPetBody',
          definition: 'CreatePetBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isOptional: false,
          isBlob: false,
        },
        params: [],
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
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('healthCheck', '/api/health');
      routeRegistry.set('createPet', '/api/pets');

      const petsHeader = generateHttpResourceHeader({
        title: 'PetsService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: {
          getPetById: petsVerb,
          healthCheck: healthVerb,
          createPet: petsMutation,
        },
        tag: 'pets',
        clientImplementation: '',
      } as never);

      expect(petsHeader).toContain('getPetByIdResource');
      expect(petsHeader).toContain('createPet');
      expect(petsHeader).not.toContain('healthCheckResource');
    });

    it('only emits resources belonging to the requested tag', () => {
      const petsVerb = createVerbOption({
        operationId: 'getPetById',
        operationName: 'getPetById',
        tags: ['pets'],
        route: '/pets/${petId}',
      });
      const healthVerb = createVerbOption({
        operationId: 'healthCheck',
        operationName: 'healthCheck',
        tags: ['health'],
        verb: 'get',
        route: '/health',
        params: [],
        props: [],
        response: baseResponse({
          definition: { success: 'string', errors: 'Error' },
          types: {
            success: [createSuccessType('string', 'text/plain')],
            errors: [],
          },
          isBlob: false,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('healthCheck', '/api/health');

      const healthHeader = generateHttpResourceHeader({
        title: 'HealthService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: petsVerb, healthCheck: healthVerb },
        tag: 'health',
        clientImplementation: '',
      } as never);

      expect(healthHeader).toContain('healthCheckResource');
      expect(healthHeader).not.toContain('getPetByIdResource');
      expect(healthHeader).not.toContain('Pet');
    });

    it('matches tags case-insensitively (camelCase comparison)', () => {
      const verbOption = createVerbOption({
        tags: ['Pet Store'],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetStoreService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        tag: 'pet-store',
        clientImplementation: '',
      } as never);

      expect(header).toContain('getPetByIdResource');
    });

    it('falls back to all verb options when no tag is provided', () => {
      const petsVerb = createVerbOption({
        operationId: 'getPetById',
        operationName: 'getPetById',
        tags: ['pets'],
        route: '/pets/${petId}',
      });
      const healthVerb = createVerbOption({
        operationId: 'healthCheck',
        operationName: 'healthCheck',
        tags: ['health'],
        verb: 'get',
        route: '/health',
        params: [],
        props: [],
        response: baseResponse({
          definition: { success: 'string', errors: 'Error' },
          types: {
            success: [createSuccessType('string', 'text/plain')],
            errors: [],
          },
          isBlob: false,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('healthCheck', '/api/health');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: petsVerb, healthCheck: healthVerb },
        clientImplementation: '',
      } as never);

      expect(header).toContain('getPetByIdResource');
      expect(header).toContain('healthCheckResource');
    });

    it('emits filterParams helper for untagged operations in tags-split default file (#3103)', () => {
      const verbOptionWithQueryParams = createVerbOption({
        tags: [],
        queryParams: createQueryParams({
          schema: { name: 'GetApiProductParams', model: '', imports: [] },
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader(
        createHeaderParams({
          title: 'DefaultService',
          verbOptions: { getPetById: verbOptionWithQueryParams },
          tag: 'default',
        }),
      );

      expect(header).toContain('function filterParams(');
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

      const header = generateHttpResourceHeader(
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
      routeRegistry.set('getTaggedDefaultProduct', '/api/products/default');

      const header = generateHttpResourceHeader(
        createHeaderParams({
          title: 'DefaultService',
          verbOptions: { getTaggedDefaultProduct: explicitDefaultVerb },
          tag: 'default',
        }),
      );

      expect(header).not.toContain('function filterParams(');
    });
  });

  // ─── Response type factories ──────────────────────────────────────

  describe('response type factories', () => {
    it('uses httpResource.text for text responses', () => {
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
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource.text<string>');
    });

    it('uses httpResource.blob for image content types', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Blob', errors: 'Error' },
          types: {
            success: [createSuccessType('Blob', 'image/png')],
            errors: [],
          },
          contentTypes: ['image/png'],
          isBlob: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource.blob<Blob>');
    });

    it('uses httpResource.blob for binary text content types', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Blob', errors: 'Error' },
          types: {
            success: [createSuccessType('Blob', 'text/csv')],
            errors: [],
          },
          contentTypes: ['text/csv'],
          isBlob: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource.blob<Blob>');
      expect(header).toContain('HttpResourceOptions<Blob, Blob');
      expect(header).not.toContain('httpResource.text');
    });

    it('uses httpResource.arrayBuffer for octet-stream content', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'ArrayBuffer', errors: 'Error' },
          types: {
            success: [
              createSuccessType('ArrayBuffer', 'application/octet-stream'),
            ],
            errors: [],
          },
          contentTypes: ['application/octet-stream'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource.arrayBuffer<ArrayBuffer>');
    });

    it('uses httpResource.arrayBuffer for PDF content', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'ArrayBuffer', errors: 'Error' },
          types: {
            success: [createSuccessType('ArrayBuffer', 'application/pdf')],
            errors: [],
          },
          contentTypes: ['application/pdf'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource.arrayBuffer<ArrayBuffer>');
    });

    it('uses plain httpResource for JSON content', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource<Pet>');
      expect(header).not.toContain('httpResource.text');
      expect(header).not.toContain('httpResource.blob');
      expect(header).not.toContain('httpResource.arrayBuffer');
    });

    // A path param with a schema default is declared optional by core, so it
    // has to follow the required `accept` literal. `0`, `false` and `''` are
    // defaults like any other (#3889).
    it.each([
      ['number', 1, '1'],
      ['number', 0, '0'],
      ['boolean', false, 'false'],
      ['string', '', "''"],
    ] as const)(
      'places a %s path param with default %j after accept for multiple content types',
      (type, defaultValue, literal) => {
        const versionParam = {
          name: 'version',
          definition: `version?: ${type}`,
          implementation: `version: ${type} = ${literal}`,
          default: defaultValue,
          required: true,
        };
        const verbOption = createVerbOption({
          route: '/v${version}/pets',
          pathRoute: '/v{version}/pets',
          params: [{ ...versionParam, imports: [] }],
          props: [
            {
              name: 'params',
              definition: 'params: GetPetByIdParams',
              implementation: 'params: GetPetByIdParams',
              default: undefined,
              required: true,
              type: GetterPropType.QUERY_PARAM,
            },
            { ...versionParam, type: GetterPropType.PARAM },
          ],
          response: baseResponse({
            definition: { success: 'string | Pet', errors: 'Error' },
            types: {
              success: [
                createSuccessType('string', 'text/plain'),
                createSuccessType('Pet', 'application/json'),
              ],
              errors: [],
            },
            contentTypes: ['text/plain', 'application/json'],
          }),
        });
        routeRegistry.set('getPetById', '/api/v${version}/pets');

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { getPetById: verbOption },
          clientImplementation: '',
        } as never);

        for (const accept of [
          "accept: 'text/plain'",
          "accept: 'application/json'",
          "accept: GetPetByIdAccept = 'application/json'",
        ]) {
          expect(header).toMatch(
            new RegExp(
              `params: Signal<GetPetByIdParams \\| undefined>,\\s*${accept},\\s*version\\?: Signal<${type}>,`,
            ),
          );
        }
        // TS1016: an optional parameter must not precede a required one.
        expect(header).not.toMatch(/version\?: Signal<[a-z]+>,\s*accept: '/);
      },
    );

    it('prefers httpResource when JSON is available alongside text', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Pet', 'application/json'),
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'application/json'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export type GetPetByIdAccept');
      expect(header).toContain("accept: 'text/plain'");
      expect(header).toContain("accept: 'application/json'");
      expect(header).toContain("accept: GetPetByIdAccept = 'application/json'");
      expect(header).toContain('httpResource<Pet>');
      expect(header).toContain('httpResource.text<string>');
      expect(header).toContain('Accept: accept');
      expect(header).toContain('httpResource<Pet>(buildRequest');
      expect(header).toContain('httpResource.text<string>(buildRequest');
      // Lowercase specs keep the original check, so their output is unchanged.
      expect(header).toContain(
        "if (accept.includes('json') || accept.includes('+json'))",
      );
    });

    // A `$ref` response lists its further media types on the first one, so
    // it gets the same `accept` overloads as the inline response (#5053).
    it('generates accept-aware signatures for a referenced response', () => {
      const output = createOutput();
      const context = createContextSpec(output);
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
        params: [],
        props: [],
        response: getResponse({
          responses: { '200': { $ref: '#/components/responses/Report' } },
          operationName: 'readRef',
          context,
          resolveRepresentations: true,
        }),
      });
      routeRegistry.set('readRef', '/api/ref');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { readRef: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export type ReadRefAccept');
      expect(header).toContain("accept: 'application/json'");
      expect(header).toContain("accept: 'text/plain'");
      // The shortest call omits `accept`, as in the HttpClient service.
      expect(header).toContain("accept?: 'application/json'");
      expect(header).toContain('httpResource<ReportResponseOne>');
      expect(header).toContain('httpResource.text<string>');
      expect(header).toContain('Accept: accept');
    });

    // A `default`-only response is read through its first media type, as
    // inline, so it gets no `accept` overloads (#5053).
    it('generates no accept argument for a default-only referenced response', () => {
      const output = createOutput();
      const context = createContextSpec(output);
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
        params: [],
        props: [],
        response: getResponse({
          responses: { default: { $ref: '#/components/responses/Report' } },
          operationName: 'readRef',
          context,
          resolveRepresentations: true,
        }),
      });
      routeRegistry.set('readRef', '/api/ref');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { readRef: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).not.toContain('ReadRefAccept');
      expect(header).not.toContain('accept:');
      expect(header).toContain(
        'options?: OrvalHttpResourceOptions<ReportResponse, unknown>',
      );
      expect(header).toContain('httpResource<ReportResponse>');
    });

    // Media type names are case-insensitive (RFC 9110 §8.3.1). A spec that
    // declares `application/JSON` has to get a JSON resource, not a Blob
    // one (#4365).
    it('routes uppercase JSON media types to httpResource', () => {
      const verbOption = createVerbOption({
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
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain("if (accept.toLowerCase().includes('json'))");
      expect(header).toContain('HttpResourceRef<Pet | undefined>');
      expect(header).not.toContain('httpResource<Blob>');
    });

    // The text, blob and arrayBuffer branches match case-insensitively too.
    // Their types and their emitted checks have to agree, or a branch is
    // typed for one factory and served by another (#4369, #4370).
    it('routes uppercase text and binary media types to their factories', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet | Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('Pet', 'APPLICATION/XML'),
              createSuccessType('Blob', 'IMAGE/PNG'),
              createSuccessType('Blob', 'Application/PDF'),
            ],
            errors: [],
          },
          contentTypes: [
            'application/json',
            'APPLICATION/XML',
            'IMAGE/PNG',
            'Application/PDF',
          ],
          isBlob: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        "accept: 'APPLICATION/XML',\n    options?: OrvalHttpResourceOptions<string, string>",
      );
      expect(header).toContain(
        "accept: 'Application/PDF',\n    options?: OrvalHttpResourceOptions<ArrayBuffer, ArrayBuffer>",
      );
      expect(header).toContain(
        "if (accept.toLowerCase().startsWith('text/') || accept.toLowerCase().includes('xml')) {\n    return httpResource.text<string>(buildRequest",
      );
      expect(header).toContain(
        "if (accept.toLowerCase().startsWith('image/') || accept.toLowerCase().includes('blob')) {\n    return httpResource.blob<Blob>(buildRequest",
      );
      expect(header).toContain(
        "if (accept.toLowerCase().includes('octet-stream') || accept.toLowerCase().includes('pdf')) {\n    return httpResource.arrayBuffer<ArrayBuffer>(buildRequest",
      );
    });

    // Without a text media type, a text branch would receive the JSON options
    // and fail to typecheck (#4370).
    it('omits the text branch when no text media type is declared', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('Pet', 'application/vnd.api+json'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/vnd.api+json'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource<Pet>(buildRequest');
      expect(header).not.toContain("accept.startsWith('text/')");
      expect(header).not.toContain('httpResource.text');
    });

    // A binary type makes `response.isBlob` true for the whole operation.
    // The JSON branch still parses JSON, so its options must not take the
    // blob's `Blob` raw type, and the blob branch must get the blob's own
    // options (#4370).
    it('types each branch by its own media type when a binary type is declared', () => {
      const verbOption = createVerbOption({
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
          isBlob: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        "accept: 'application/json',\n    options?: OrvalHttpResourceOptions<Pet, unknown>",
      );
      expect(header).toContain(
        'httpResource<Pet>(buildRequest, options as unknown as OrvalHttpResourceOptions<Pet, unknown>)',
      );
      expect(header).toContain(
        'httpResource.blob<Blob>(buildRequest, options as unknown as OrvalHttpResourceOptions<Blob, Blob>)',
      );
    });

    // The dispatch sends `application/json` to the JSON branch whatever its
    // schema, so a `string` schema must not get text options or a text
    // branch (#4370).
    it('types a JSON string response as JSON in a multi-content resource', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('string', 'application/json'),
              createSuccessType('Pet', 'application/vnd.api+json'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/vnd.api+json'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'httpResource<string>(buildRequest, options as unknown as OrvalHttpResourceOptions<string, unknown>)',
      );
      expect(header).not.toContain('httpResource.text');
    });

    // `application/zip` matches no dispatch branch, so the fallback is the
    // only code that serves it. JSON-parsing it there would break at runtime
    // while the overload promises a Blob (#4370).
    it('serves a media type that matches no branch from the fallback', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet | Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('Blob', 'application/zip'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/zip'],
          isBlob: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        "accept: 'application/zip',\n    options?: OrvalHttpResourceOptions<Blob, Blob>",
      );
      expect(header).toContain(
        '  return httpResource.blob<Blob>(buildRequest, options as unknown as OrvalHttpResourceOptions<Blob, Blob>);\n}',
      );
    });

    // A media type no branch matches is typed `Blob` even when its schema is
    // an object and nothing in the operation is binary, so the fallback must
    // read it as a Blob instead of JSON-parsing it (#4370).
    // The dispatch matches `pdf` and `octet-stream` anywhere in the media
    // type, so `application/x-pdf` lands in the arrayBuffer branch and must
    // be typed as an ArrayBuffer (#4370).
    it('types a media type in the arrayBuffer branch as ArrayBuffer', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet | Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('Blob', 'application/x-pdf'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/x-pdf'],
          isBlob: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        "accept: 'application/x-pdf',\n    options?: OrvalHttpResourceOptions<ArrayBuffer, ArrayBuffer>): HttpResourceRef<ArrayBuffer | undefined>",
      );
      expect(header).toContain(
        'httpResource.arrayBuffer<ArrayBuffer>(buildRequest, options as unknown as OrvalHttpResourceOptions<ArrayBuffer, ArrayBuffer>)',
      );
    });

    // Several statuses with one media type make a single-content resource,
    // so its result alias must follow the resource type, not the
    // multi-content dispatch (#4370).
    it('types the result alias of a single-content resource like the resource', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Blob', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Blob', 'application/x-pdf'),
              { ...createSuccessType('Blob', 'application/x-pdf'), key: '203' },
            ],
            errors: [],
          },
          contentTypes: ['application/x-pdf'],
          isBlob: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('httpResource.blob<Blob>(');
      expect(header).toContain(
        'export type GetPetByIdResourceResult = NonNullable<Blob>',
      );
    });

    it('serves an unmatched non-binary media type as a Blob', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('Pet', 'application/yaml'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/yaml'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        "accept: 'application/yaml',\n    options?: OrvalHttpResourceOptions<Blob, Blob>): HttpResourceRef<Blob | undefined>",
      );
      expect(header).toContain(
        '  return httpResource.blob<Blob>(buildRequest, options as unknown as OrvalHttpResourceOptions<Blob, Blob>);\n}',
      );
    });
  });

  // ─── Multi-content resource reactivity (issue #3713) ───────────────

  describe('multi-content resource reactivity', () => {
    it('reads query/param signals inside the httpResource factory', () => {
      const verbOption = createVerbOption({
        queryParams: createQueryParams(),
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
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
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never) as string;

      const buildRequestIndex = header.indexOf(
        'const buildRequest = (): HttpResourceRequest | undefined =>',
      );
      expect(buildRequestIndex).toBeGreaterThan(-1);
      expect(header.indexOf('params?.()')).toBeGreaterThan(buildRequestIndex);
      expect(header).toContain('httpResource<Pet>(buildRequest');
      expect(header).toContain('httpResource.text<string>(buildRequest');
    });

    it('interpolates path-param signals inside the factory for url-only multi-content resources', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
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
      routeRegistry.set('getPetById', '/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never) as string;

      const buildRequestIndex = header.indexOf('const buildRequest');
      expect(buildRequestIndex).toBeGreaterThan(-1);
      expect(header.indexOf('${petId()}')).toBeGreaterThan(buildRequestIndex);
      expect(header).toContain(
        'return setOrvalAcceptHeader(applyOrvalRequestExtension(request, options), accept);',
      );
    });

    it('passes buildRequest to the arrayBuffer branch', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet | ArrayBuffer', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('ArrayBuffer', 'application/octet-stream'),
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'application/octet-stream'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'httpResource.arrayBuffer<ArrayBuffer>(buildRequest',
      );
    });

    it('dispatches blob accept values to the blob branch', () => {
      const verbOption = createVerbOption({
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
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never) as string;

      expect(header).toContain(
        "if (accept.startsWith('image/') || accept.includes('blob'))",
      );
      expect(header).toContain('httpResource.blob<Blob>(buildRequest');
    });

    it('reads the request body signal inside the factory for POST retrieval resources', () => {
      const verbOption = createVerbOption({
        operationId: 'searchPets',
        operationName: 'searchPets',
        verb: 'post',
        route: '/pets/search',
        pathRoute: '/pets/search',
        params: [],
        props: [
          {
            name: 'searchPetsBody',
            definition: 'searchPetsBody: SearchPetsBody',
            implementation: 'searchPetsBody: SearchPetsBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        body: {
          implementation: 'searchPetsBody',
          definition: 'searchPetsBody: SearchPetsBody',
          imports: [],
          schemas: [],
          originalSchema: { content: {} },
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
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
      routeRegistry.set('searchPets', '/api/pets/search');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { searchPets: verbOption },
        clientImplementation: '',
      } as never) as string;

      const buildRequestIndex = header.indexOf('const buildRequest');
      expect(buildRequestIndex).toBeGreaterThan(-1);
      const bodyAccessIndex = header.indexOf('searchPetsBody()');
      expect(bodyAccessIndex).toBeGreaterThan(-1);
      expect(bodyAccessIndex).toBeGreaterThan(buildRequestIndex);
    });
  });

  // ─── Signal wrapping ──────────────────────────────────────────────

  describe('signal wrapping', () => {
    it('wraps query params as Signals', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          name: 'params',
          definition: 'params: GetPetByIdParams',
          implementation: 'params: GetPetByIdParams',
          default: false,
          required: false,
          type: GetterPropType.QUERY_PARAM,
        } as never,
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
            name: 'params',
            definition: 'params: GetPetByIdParams',
            implementation: 'params: GetPetByIdParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('params?: Signal<GetPetByIdParams | undefined>');
      expect(header).toContain(
        'options?: OrvalHttpResourceOptions<Pet, unknown>',
      );
      expect(header).toContain('params: filterParams(params?.() ?? {}');
    });

    it('wraps named path params with pathParams: Signal<...>', () => {
      const verbOption = createVerbOption({
        props: [
          {
            name: 'pathParams',
            definition: 'pathParams: GetPetByIdPathParams',
            implementation: 'pathParams: GetPetByIdPathParams',
            default: false,
            required: true,
            type: GetterPropType.NAMED_PATH_PARAMS,
            schema: { name: 'GetPetByIdPathParams' },
          } as never,
        ],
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
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'pathParams: Signal<GetPetByIdPathParams | undefined>',
      );
      expect(header).toContain('pathParams()?.petId');
    });
  });

  // ─── Mutator support ──────────────────────────────────────────────

  // Enum values and defaults can hold `=`, so the default comes from the
  // parameter metadata and not from a split of the signature text.
  describe('path param types and defaults containing = (#4917)', () => {
    const angular21 = { dependencies: { '@angular/core': '21.0.0' } };
    const angular22 = { dependencies: { '@angular/core': '22.0.2' } };

    // The shape `getParams` in core gives a path param.
    const pathParam = (type: string, literal?: string, value?: unknown) => ({
      name: 'kind',
      definition: `kind${literal === undefined ? '' : '?'}: ${type}`,
      implementation: `kind: ${type}${literal === undefined ? '' : ` = ${literal}`}`,
      default: value,
      required: true,
      imports: [],
    });

    const generate = (
      param: ReturnType<typeof pathParam>,
      packageJson: NormalizedOutputOptions['packageJson'],
    ) => {
      routeRegistry.set('getPetById', '/items/${kind}');
      return asHeaderString(
        generateHttpResourceHeader(
          createHeaderParams({
            output: createOutput({ packageJson }),
            verbOptions: {
              getPetById: createVerbOption({
                route: '/items/${kind}',
                pathRoute: '/items/{kind}',
                params: [param],
                props: [{ ...param, type: GetterPropType.PARAM }],
              }),
            },
          }),
        ),
      );
    };

    it.each([["'a=b' | 'c'"], ["'a=>b' | 'c'"], ['(value: string) => string']])(
      'keeps a required %s param without a default',
      (type) => {
        const param = pathParam(type);

        const v21 = generate(param, angular21);
        expect(v21).toContain(`kind: Signal<${type} | undefined>`);
        expect(v21).toContain('kind() === undefined ? undefined :');
        expect(v21).toContain('`/items/${kind()}`');

        const v22 = generate(param, angular22);
        expect(v22).toContain(
          `kind: (ctx: ResourceParamsContext) => ${type} | undefined`,
        );
        expect(v22).toContain('`/items/${kind(ctx)}`');
      },
    );

    it.each([
      ["'a=b' | 'c'", "'a=b'", 'a=b'],
      ["'a=>b' | 'c'", "'a=>b'", 'a=>b'],
      ['string', "'it\\'s = \"x\"'", 'it\'s = "x"'],
      ['number', '0', 0],
      ['Temporal.Instant', "Temporal.Instant.from('a=b')", 'a=b'],
    ])('makes a %s param with default %s optional', (type, literal, value) => {
      const param = pathParam(type, literal, value);

      const v21 = generate(param, angular21);
      expect(v21).toContain(`kind?: Signal<${type}>`);
      expect(v21).toContain(`\`/items/\${kind?.() ?? ${literal}}\``);
      expect(v21).not.toContain('kind() === undefined');

      const v22 = generate(param, angular22);
      expect(v22).toContain(`kind?: (ctx: ResourceParamsContext) => ${type}`);
      expect(v22).toContain(`\`/items/\${kind?.(ctx) ?? ${literal}}\``);
    });
  });

  describe('mutator support', () => {
    it('passes request through mutator function', () => {
      const verbOption = createVerbOption({
        mutator: {
          name: 'customHttpRequest',
          path: './custom-http.ts',
          default: false,
          hasSecondArg: false,
          hasThirdArg: false,
        } as GeneratorMutator,
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'return applyOrvalRequestExtension(customHttpRequest(request), options);',
      );
    });

    it('warns when a two-argument mutator is skipped', () => {
      const verbOption = createVerbOption({
        mutator: {
          name: 'customHttpRequest',
          path: './custom-http.ts',
          default: false,
          hasSecondArg: true,
          hasThirdArg: false,
        } as GeneratorMutator,
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(warn).toHaveBeenCalledWith(
        'getPetById: httpResource skipped the two-argument mutator customHttpRequest; httpResource has no HttpClient instance to pass to it.',
      );
    });

    describe('several response media types', () => {
      const named = (name: string) =>
        ({
          name,
          path: './custom.ts',
          default: false,
          hasSecondArg: false,
          hasThirdArg: false,
        }) as GeneratorMutator;

      const generate = (
        mutator: Partial<GeneratorMutator> | undefined,
        overrides: Partial<GeneratorVerbOptions> = {},
        route = '/api/pets/${petId}',
        otherOperations: Record<string, GeneratorVerbOptions> = {},
      ) => {
        routeRegistry.set('getPetById', route);
        return asHeaderString(
          generateHttpResourceHeader({
            title: 'PetService',
            isRequestOptions: true,
            isMutator: false,
            isGlobalMutator: false,
            provideIn: 'root',
            hasAwaitedType: false,
            output: createOutput(),
            verbOptions: {
              getPetById: createVerbOption({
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
                ...(mutator && {
                  mutator: { ...named('addTenant'), ...mutator },
                }),
                ...overrides,
              }),
              ...otherOperations,
            },
            clientImplementation: '',
          } as never),
        );
      };

      it('runs a one-argument mutator once, before the extension and Accept', () => {
        const header = generate({});

        expect(header).toContain(
          'return setOrvalAcceptHeader(applyOrvalRequestExtension(addTenant(request), options), accept);',
        );
        expect(header.match(/addTenant\(/g)).toHaveLength(1);
      });

      it('warns when a two-argument mutator is skipped', () => {
        const warn = vi
          .spyOn(logger, 'warn')
          .mockImplementation(() => undefined);

        const header = generate({ hasSecondArg: true });

        expect(warn).toHaveBeenCalledExactlyOnceWith(
          'getPetById: httpResource skipped the two-argument mutator addTenant; httpResource has no HttpClient instance to pass to it.',
        );
        expect(header).not.toContain('addTenant');
      });

      it('drops every spelling of accept before it sets Accept', () => {
        const header = generate(undefined);

        expect(header).toContain("([key]) => key.toLowerCase() !== 'accept'");
      });

      it.each(['request', 'buildRequest'])(
        'does not shadow a mutator named %s',
        (name) => {
          const header = generate({ name });

          expect(header).toContain(`const ${name}2 = `);
          expect(header).not.toContain(`const ${name} = `);
          expect(header).toContain(
            name === 'request'
              ? 'applyOrvalRequestExtension(request(request2), options)'
              : 'applyOrvalRequestExtension(buildRequest(request), options)',
          );
        },
      );

      it.each<[string, Partial<GeneratorVerbOptions>]>([
        ['mutator', { mutator: named('setOrvalAcceptHeader') }],
        ['form data hook', { formData: named('setOrvalAcceptHeader') }],
        [
          'form url encoded hook',
          { formUrlEncoded: named('setOrvalAcceptHeader') },
        ],
        ['params filter', { paramsFilter: named('setOrvalAcceptHeader') }],
        [
          'params serializer',
          { paramsSerializer: named('setOrvalAcceptHeader') },
        ],
        [
          'path param encoder',
          {
            params: [
              {
                ...createVerbOption().params[0],
                formatTypeEncoding: { encode: 'setOrvalAcceptHeader' },
              },
            ],
          },
        ],
      ])(
        'renames the Accept helper when a %s has its name',
        (_kind, overrides) => {
          const header = generate(undefined, overrides);

          expect(header).toContain('function setOrvalAcceptHeader2(');
          expect(header).not.toContain('function setOrvalAcceptHeader(');
          expect(header).toContain(
            `return setOrvalAcceptHeader2(applyOrvalRequestExtension(${overrides.mutator ? 'setOrvalAcceptHeader(request)' : 'request'}, options), accept);`,
          );
        },
      );

      it('renames the Accept helper when another operation in the file uses its name', () => {
        const base = generate(undefined);
        expect(base).toContain('function setOrvalAcceptHeader(');

        const header = generate(undefined, {}, undefined, {
          createPet: createVerbOption({
            operationId: 'createPet',
            operationName: 'createPet',
            typeName: 'createPet',
            verb: Verbs.POST,
            mutator: named('setOrvalAcceptHeader'),
          }),
        });

        expect(header).toContain('function setOrvalAcceptHeader2(');
        expect(header).not.toContain('function setOrvalAcceptHeader(');
      });

      it.each(['setOrvalAcceptHeader', 'request', 'buildRequest'])(
        'does not reuse the name of a runtime base URL named %s',
        (name) => {
          const header = generate(
            undefined,
            {},
            `\${${name}}/api/pets/\${petId}`,
          );

          expect(header).toContain(`\`\${${name}}/api/pets/\${petId()}\``);
          expect(header).toMatch(new RegExp(`(function|const) ${name}2\\b`));
          expect(header).not.toMatch(new RegExp(`(function|const) ${name}\\b`));
        },
      );

      it('does not shadow an input named request', () => {
        const [param] = createVerbOption().params;
        const request = {
          ...param,
          name: 'request',
          definition: 'request: string',
          implementation: 'request: string',
        };
        const header = generate(
          undefined,
          {
            params: [request],
            props: [{ ...request, type: GetterPropType.PARAM }],
          },
          '/api/requests/${request}',
        );

        expect(header).toContain(
          'const request2 = `/api/requests/${request()}`;',
        );
      });

      it.each([
        [{ encode: 'toIso' }, 'toIso(petId()!)'],
        [{ encode: 'String' }, 'String(petId())'],
        [
          { encode: 'toIso', nullable: true },
          '((value) => value == null ? value : toIso(value))(petId())',
        ],
      ])('passes a guarded path param to the encoder %j', (encoding, read) => {
        const [param] = createVerbOption().params;
        const header = generate(undefined, {
          params: [{ ...param, formatTypeEncoding: encoding }],
        });

        expect(header).toContain(`const request = \`/api/pets/\${${read}}\`;`);
      });

      it('emits no Accept helper when only a path has its name', () => {
        const header = generate(
          undefined,
          { response: createVerbOption().response },
          '/setOrvalAcceptHeader(/${petId}',
        );

        expect(header).toContain('/setOrvalAcceptHeader(/');
        expect(header).not.toContain('function setOrvalAcceptHeader');
      });

      it('keeps its names when only static route text matches them', () => {
        const header = generate(undefined, {}, '/api/request/${petId}');

        expect(header).toContain('const request = `/api/request/${petId()}`;');
      });
    });

    it('supports caller-provided defaultValue overloads', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'options: OrvalHttpResourceOptions<Pet, unknown> & { defaultValue: NoInfer<Pet> }',
      );
      expect(header).toContain(
        'options?: OrvalHttpResourceOptions<Pet, unknown>): HttpResourceRef<Pet | undefined>;',
      );
    });

    it('marks a comma-bearing optional param as undefined without splitting its type', () => {
      const verbOption = createVerbOption({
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
            name: 'filter',
            definition: 'filter?: Record<string, string>',
            implementation: 'filter?: Record<string, string>',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      // The `| undefined` belongs after the whole `Signal<...>`; a comma inside
      // the type must not end the rewrite early.
      expect(header).toContain(
        'filter: Signal<Record<string, string> | undefined> | undefined',
      );
      expect(header).not.toContain('Record<string | undefined');
    });
  });

  // ─── Idle inputs (#4423) ──────────────────────────────────────────

  describe('static requestOptions (#4914)', () => {
    const generateHeader = (
      requestOptions: Record<string, unknown> | boolean,
      overrides: Partial<GeneratorVerbOptions> = {},
      route = '/api/pets/${petId}',
    ) => {
      const verbOption = createVerbOption(overrides);
      routeRegistry.set('getPetById', route);
      return asHeaderString(
        generateHttpResourceHeader(
          createHeaderParams({
            verbOptions: {
              getPetById: {
                ...verbOption,
                override: { ...verbOption.override, requestOptions },
              },
            },
          }),
        ),
      );
    };

    const generate = (...args: Parameters<typeof generateHeader>) =>
      generateHeader(...args).replaceAll(/\s+/g, ' ');

    const addTenant = {
      name: 'addTenant',
      path: './custom.ts',
      default: false,
      hasSecondArg: false,
      hasThirdArg: false,
    } as GeneratorMutator;

    const jsonOrText = baseResponse({
      definition: { success: 'Pet | string', errors: 'Error' },
      types: {
        success: [
          createSuccessType('Pet', 'application/json'),
          createSuccessType('string', 'text/plain'),
        ],
        errors: [],
      },
      contentTypes: ['application/json', 'text/plain'],
    });

    const operationHeaders: Partial<GeneratorVerbOptions> = {
      headers: {
        schema: { name: 'GetPetByIdHeaders', model: '', imports: [] },
        deps: [],
        isOptional: true,
      },
      props: [
        ...createVerbOption().props,
        {
          name: 'headers',
          definition: 'headers?: GetPetByIdHeaders',
          implementation: 'headers?: GetPetByIdHeaders',
          default: undefined,
          required: false,
          type: GetterPropType.HEADER,
        },
      ],
    };

    it('sets the static options on a request that was only a URL', () => {
      const header = generate({ withCredentials: true, timeout: 5000 });

      expect(header).toContain(
        'const request = ({ url: `/api/pets/${petId()}`, withCredentials: true, timeout: 5000 }); return applyOrvalRequestExtension(request, options);',
      );
      expect(header).toContain('if (petId() === undefined) return undefined;');
    });

    it('sets the static options for several response media types', () => {
      const header = generate(
        { withCredentials: true, headers: { 'X-Tenant': 'acme' } },
        { response: jsonOrText },
      );

      expect(header).toContain(
        "const request = ({ url: `/api/pets/${petId()}`, headers: { 'X-Tenant': 'acme', }, withCredentials: true }); return setOrvalAcceptHeader(applyOrvalRequestExtension(request, options), accept);",
      );
    });

    it.each([
      ['one media type', baseResponse()],
      ['several media types', jsonOrText],
    ])(
      'passes the static options to a one-argument mutator: %s',
      (_, response) => {
        const header = generate(
          { timeout: 5000 },
          { response, mutator: addTenant },
        );

        expect(header).toContain(
          'const request = ({ url: `/api/pets/${petId()}`, timeout: 5000 });',
        );
        expect(header).toContain(
          'applyOrvalRequestExtension(addTenant(request), options)',
        );
      },
    );

    it('writes every key of HttpResourceRequest that the config can set', () => {
      const requestOptions = {
        withCredentials: true,
        timeout: 5000,
        reportProgress: true,
        keepalive: true,
        cache: 'no-store',
        credentials: 'include',
        priority: 'high',
        mode: 'cors',
        redirect: 'follow',
        referrer: 'about:client',
        referrerPolicy: 'no-referrer',
        integrity: 'sha256-x',
        transferCache: { includeHeaders: ['etag'] },
      };

      expect(generate(requestOptions)).toContain(
        "withCredentials: true, timeout: 5000, reportProgress: true, keepalive: true, cache: 'no-store', credentials: 'include', priority: 'high', mode: 'cors', redirect: 'follow', referrer: 'about:client', referrerPolicy: 'no-referrer', integrity: 'sha256-x', transferCache: { includeHeaders: ['etag'], } });",
      );
    });

    it.each([
      true,
      false,
      {},
      {
        observe: 'response',
        responseType: 'json',
        reportUploadProgress: true,
        reportDownloadProgress: true,
        url: '/other',
        method: 'POST',
        body: {},
        context: { a: 1 },
        params: { a: 1 },
        custom: true,
        timeout: undefined,
      },
    ])('leaves the request as it is for %j', (requestOptions) => {
      expect(generate(requestOptions)).toBe(generate(true));
    });

    it('merges the operation headers over the static ones', () => {
      expect(
        generate({ headers: { 'X-Tenant': 'acme' } }, operationHeaders),
      ).toContain(
        `headers: mergeOrvalResourceHeaders({ 'X-Tenant': 'acme', }, ${getAngularHeadersExpression('headers?.() ?? {}').replaceAll(/\s+/g, ' ')}) });`,
      );
    });

    it('ignores the case of header names only in files with static headers', () => {
      const ignoresCase = 'const replaced = new Set(Object.keys(extra)';

      expect(generate({ headers: { 'X-Tenant': 'acme' } })).toContain(
        ignoresCase,
      );
      expect(generate({ timeout: 5000 })).not.toContain(ignoresCase);
    });

    it('renames the header merge helper when an input has its name', () => {
      const param = {
        name: 'mergeOrvalResourceHeaders',
        definition: 'mergeOrvalResourceHeaders: string',
        implementation: 'mergeOrvalResourceHeaders: string',
        default: undefined,
        required: true,
      };
      const generateWithInput = (
        requestOptions: Record<string, unknown> | boolean,
      ) =>
        generate(
          requestOptions,
          {
            ...operationHeaders,
            params: [{ ...param, imports: [] }],
            props: [
              { ...param, type: GetterPropType.PARAM },
              ...(operationHeaders.props?.slice(1) ?? []),
            ],
          },
          '/api/pets/${mergeOrvalResourceHeaders}',
        );

      const header = generateWithInput({ headers: { 'X-Tenant': 'acme' } });

      expect(header).toContain('function mergeOrvalResourceHeaders2(');
      expect(header).toContain(
        'headers: mergeOrvalResourceHeaders2(next.headers, extraHeaders)',
      );
      expect(header).toContain(
        "headers: mergeOrvalResourceHeaders2({ 'X-Tenant': 'acme', },",
      );
      // Every use of the plain name reads the input.
      expect(header.match(/mergeOrvalResourceHeaders\((?!\))/g)).toBeNull();
      expect(generateWithInput({ timeout: 5000 })).toContain(
        'function mergeOrvalResourceHeaders2(',
      );
    });

    it('renames copyOrvalResourceOptions and filterParams on collision (#4966)', () => {
      const collidingFilter = {
        name: 'filterParams',
        path: './helpers.ts',
        default: false,
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      } as GeneratorVerbOptions['paramsFilter'];
      const collidingParam = {
        name: 'copyOrvalResourceOptions',
        definition: 'copyOrvalResourceOptions: string',
        implementation: 'copyOrvalResourceOptions: string',
        default: undefined,
        required: true,
      };
      const output = createOutput({
        packageJson: { dependencies: { '@angular/core': '22.0.0' } },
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
          },
          requestOptions: { timeout: 5000 },
        },
      });
      const readX = createVerbOption({
        operationId: 'readX',
        operationName: 'readX',
        typeName: 'ReadX',
        queryParams: createQueryParams(),
        paramsFilter: collidingFilter,
      });
      const readY = createVerbOption({
        operationId: 'readY',
        operationName: 'readY',
        typeName: 'ReadY',
        params: [{ ...collidingParam, imports: [] }],
        props: [{ ...collidingParam, type: GetterPropType.PARAM }],
        queryParams: createQueryParams(),
      });
      routeRegistry.set('readX', '/api/x');
      routeRegistry.set('readY', '/api/y/${copyOrvalResourceOptions}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { readX, readY },
        clientImplementation: '',
      } as never);

      expect(header).toContain('function filterParams2(');
      expect(header).not.toContain('function filterParams(');
      expect(header).toContain('filterParams(');
      expect(header).toContain('filterParams2(');
      expect(header).toContain('function copyOrvalResourceOptions2<');
      expect(header).not.toContain('function copyOrvalResourceOptions<');
      expect(header).toContain('...copyOrvalResourceOptions2(options)');
    });

    it('aliases a mutator named applyOrvalRequestExtension without renaming the export (#4966)', async () => {
      const mutator = {
        name: 'applyOrvalRequestExtension',
        path: './helpers.ts',
        default: false,
        hasSecondArg: false,
        hasThirdArg: false,
        hasErrorType: false,
        errorTypeName: '',
        isHook: false,
      };
      const output = createOutput({
        override: {
          ...createOutput().override,
          mutator,
        },
      });
      const verbOption = createVerbOption({
        operationId: 'readPet',
        operationName: 'readPet',
        typeName: 'ReadPet',
        mutator,
      });
      routeRegistry.set('readPet', '/api/pets/${petId}');

      const clientResult = await generateHttpResourceClient(
        verbOption,
        {
          route: '/api/pets/${petId}',
          context: { spec: { paths: {} }, output },
        } as never,
        'angular',
      );
      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: true,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { readPet: verbOption },
        clientImplementation: '',
      } as never);

      expect(clientResult.mutatorOverrides?.mutator?.localAlias).toBe(
        'applyOrvalRequestExtension2',
      );
      expect(header).toContain('export function applyOrvalRequestExtension(');
      expect(header).toContain(
        'applyOrvalRequestExtension(applyOrvalRequestExtension2(request), options)',
      );
    });

    describe('with a JSON body and useBigInt', () => {
      const base = createVerbOption();
      const generateWithBody = (
        staticHeaders: Record<string, string>,
        input = 'petId',
      ) => {
        const param = {
          name: input,
          definition: `${input}: string`,
          implementation: `${input}: string`,
          default: undefined,
          required: true,
        };
        return generateHeader(
          { headers: staticHeaders },
          {
            verb: Verbs.QUERY,
            params: [{ ...param, imports: [] }],
            props: [
              { ...param, type: GetterPropType.PARAM },
              {
                name: 'pet',
                definition: 'pet: Pet',
                implementation: 'pet: Pet',
                default: undefined,
                required: true,
                type: GetterPropType.BODY,
              },
            ],
            body: {
              ...base.body,
              definition: 'Pet',
              implementation: 'pet',
              contentType: 'application/json',
              isOptional: false,
            },
            override: { ...base.override, useBigInt: true },
          },
          `/api/pets/\${${input}}`,
        );
      };

      /** The headers of the request that the generated resource builds. */
      const sentHeaders = (header: string, options?: object) => {
        const request = runInNewContext(
          `${toScript(header.replaceAll('export ', ''))}; getPetByIdResource(() => '1', () => ({ id: 1n }), options)`,
          {
            options,
            HttpHeaders: class {},
            httpResource: (build: () => unknown) => build(),
          },
        ) as { headers: Record<string, string> };
        return { ...request.headers };
      };

      it.each(['petId', 'mergeOrvalResourceHeaders'])(
        'puts a static Content-Type over the default and the caller over both, with an input named %s',
        (input) => {
          const header = generateWithBody(
            { 'content-type': 'application/x-static', 'X-Tenant': 'acme' },
            input,
          );

          expect(sentHeaders(header)).toEqual({
            'content-type': 'application/x-static',
            'X-Tenant': 'acme',
          });
          expect(
            sentHeaders(header, {
              headers: { 'Content-Type': 'application/x-caller' },
            }),
          ).toEqual({
            'Content-Type': 'application/x-caller',
            'X-Tenant': 'acme',
          });
        },
      );

      it.each([
        ['petId', 'mergeOrvalResourceHeaders'],
        ['mergeOrvalResourceHeaders', 'mergeOrvalResourceHeaders2'],
      ])(
        'merges the default into other static headers, with an input named %s',
        (input, helper) => {
          const header = generateWithBody({ 'X-Tenant': 'acme' }, input);

          expect(header).toContain(`headers: ${helper}({ 'X-Tenant': 'acme',`);
          expect(sentHeaders(header)).toEqual({
            'X-Tenant': 'acme',
            'Content-Type': 'application/json',
          });
        },
      );
    });

    it('keeps an input named `request` readable in the request factory', () => {
      const param = {
        name: 'request',
        definition: 'request: string',
        implementation: 'request: string',
        default: undefined,
        required: true,
      };

      expect(
        generate(
          { timeout: 5000 },
          {
            params: [{ ...param, imports: [] }],
            props: [{ ...param, type: GetterPropType.PARAM }],
          },
          '/api/pets/${request}',
        ),
      ).toContain(
        'const request2 = ({ url: `/api/pets/${request()}`, timeout: 5000 }); return applyOrvalRequestExtension(request2, options);',
      );
    });
  });

  describe('idle inputs (#4423)', () => {
    const generate = (verbOption: ReturnType<typeof createVerbOption>) => {
      const header = asHeaderString(
        generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput(),
          verbOptions: { getPetById: verbOption },
          clientImplementation: '',
        } as never),
      );
      return header.slice(header.indexOf('export function getPetByIdResource'));
    };

    const queryParamsProp = (required: boolean) => ({
      name: 'params',
      definition: 'params: GetPetByIdParams',
      implementation: 'params: GetPetByIdParams',
      default: false,
      required,
      type: GetterPropType.QUERY_PARAM,
    });

    it('keeps the resource idle while a required input holds undefined', () => {
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      const header = generate(
        createVerbOption({
          queryParams: createQueryParams({ isOptional: false }),
          props: [
            {
              name: 'petId',
              definition: 'petId: string',
              implementation: 'petId: string',
              default: false,
              required: true,
              type: GetterPropType.PARAM,
            },
            queryParamsProp(true),
          ],
        }),
      );

      expect(header).toContain('petId: Signal<string | undefined>');
      expect(header).toContain('params: Signal<GetPetByIdParams | undefined>');
      const guards = header.indexOf(
        'if (petId() === undefined) return undefined;\n    if (params() === undefined) return undefined;',
      );
      expect(guards).toBeGreaterThan(-1);
      expect(guards).toBeLessThan(header.indexOf('const request ='));
    });

    it('still sends without omitted optional query params, but waits while a passed signal holds undefined', () => {
      routeRegistry.set('getPetById', '/api/pets');
      const header = generate(
        createVerbOption({
          route: '/pets',
          pathRoute: '/pets',
          queryParams: createQueryParams(),
          props: [queryParamsProp(false)],
          params: [],
        }),
      );

      expect(header).toContain('params?: Signal<GetPetByIdParams | undefined>');
      expect(header).toContain(
        'if (params && params() === undefined) return undefined;',
      );
    });

    it('leaves path params with a default as they are', () => {
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      const header = generate(
        createVerbOption({
          params: [
            {
              name: 'petId',
              definition: 'petId?: string',
              implementation: "petId: string = 'mine'",
              default: 'mine',
              required: false,
              imports: [],
            },
          ],
          props: [
            {
              name: 'petId',
              definition: 'petId?: string',
              implementation: "petId: string = 'mine'",
              default: 'mine',
              required: false,
              type: GetterPropType.PARAM,
            },
          ],
        }),
      );

      expect(header).toContain('petId?: Signal<string>');
      expect(header).toContain("petId?.() ?? 'mine'");
      expect(header).not.toContain('petId() === undefined');
    });

    it.each([
      ['formData', false, 'const formData = 1;', 'searchBody()'],
      ['formUrlEncoded', false, 'const formUrlEncoded = 1;', 'searchBody()'],
      ['formData', true, 'const formData = 1;', 'searchBody?.()'],
    ])(
      'builds the %s of a body from the value of its signal, optional: %s (#5042)',
      (name, isOptional, form, value) => {
        routeRegistry.set('getPetById', '/api/pets/search');
        const header = generate(
          createVerbOption({
            verb: Verbs.POST,
            params: [],
            props: [],
            body: {
              ...createVerbOption().body,
              definition: 'SearchBody',
              implementation: 'searchBody',
              isOptional,
              [name]: form,
            },
            override: {
              ...createVerbOption().override,
              formData: { disabled: false, arrayHandling: 'serialize' },
            },
          }),
        );

        const code = header.replaceAll(/\s+/g, ' ');
        expect(code).toContain(`const ${name} = ((searchBody) => {`);
        expect(code).toContain(`return ${name}; })(${value});`);
        expect(code).toContain(`body: ${name} `);
      },
    );

    it('keeps multi-content resources idle before it builds a form or calls the mutator', () => {
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      const header = generate(
        createVerbOption({
          queryParams: createQueryParams(),
          verb: Verbs.POST,
          body: {
            ...createVerbOption().body,
            definition: 'SearchBody',
            implementation: 'searchBody',
            formData: 'const formData = new FormData();',
          },
          override: {
            ...createVerbOption().override,
            formData: { disabled: false, arrayHandling: 'serialize' },
          },
          mutator: {
            name: 'addTenant',
            path: './add-tenant.ts',
            default: false,
            hasSecondArg: false,
            hasThirdArg: false,
          } as GeneratorMutator,
          response: baseResponse({
            definition: { success: 'string | Pet', errors: 'Error' },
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

      expect(header).toContain('petId: Signal<string | undefined>,');
      const guard = header.indexOf(
        'if (petId() === undefined) return undefined;',
      );
      const form = header.indexOf('const formData = new FormData();');
      expect(guard).toBeGreaterThan(-1);
      expect(form).toBeGreaterThan(guard);
      expect(header.indexOf('addTenant(request)')).toBeGreaterThan(form);
    });
  });

  // ─── URL-only form for simple GETs ────────────────────────────────

  describe('URL-only form', () => {
    it('uses URL-only form for simple GET with only path params', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      // URL-only: no request object, no "const request"; the path param
      // keeps the resource idle while it holds `undefined` (#4423).
      expect(header).toContain(
        'httpResource<Pet>(() => (petId() === undefined ? undefined : applyOrvalRequestExtension(`/api/pets/${petId()}`, options)), options)',
      );
      expect(header).not.toContain('const request');
    });

    it('uses request object form when query params are present', () => {
      const verbOption = createVerbOption({
        queryParams: {
          schema: { name: 'GetPetByIdParams', model: '', imports: [] },
          deps: [],
          isOptional: true,
          name: 'params',
          definition: 'params: GetPetByIdParams',
          implementation: 'params: GetPetByIdParams',
          default: false,
          required: false,
          type: GetterPropType.QUERY_PARAM,
        } as never,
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
            name: 'params',
            definition: 'params: GetPetByIdParams',
            implementation: 'params: GetPetByIdParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('url: `/api/pets/${petId()}`');
      expect(header).toContain('params: filterParams(params?.() ?? {}');
    });

    it('uses request object form for POST verbs', () => {
      const verbOption = createVerbOption({
        operationId: 'searchPets',
        operationName: 'searchPets',
        verb: 'post',
        route: '/pets/search',
        pathRoute: '/pets/search',
        body: {
          implementation: 'searchPetsBody',
          definition: 'SearchPetsBody',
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
            name: 'searchPetsBody',
            definition: 'searchPetsBody: SearchPetsBody',
            implementation: 'searchPetsBody: SearchPetsBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        params: [],
      });
      routeRegistry.set('searchPets', '/api/pets/search');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { searchPets: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain("method: 'POST'");
      expect(header).toContain('const request');
    });

    it('uses request object form when mutator is present', () => {
      const verbOption = createVerbOption({
        mutator: {
          name: 'customHttpRequest',
          path: './custom-http.ts',
          default: false,
          hasSecondArg: false,
          hasThirdArg: false,
        } as GeneratorMutator,
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      // Mutators need the request object to transform
      expect(header).toContain('const request');
      expect(header).toContain(
        'return applyOrvalRequestExtension(customHttpRequest(request), options);',
      );
    });
  });

  // ─── Request descriptor extension (#3710) ──────────────────────────

  describe('request descriptor extension (#3710)', () => {
    it('emits the OrvalHttpResourceRequestExtension type and helpers', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'export interface OrvalHttpResourceRequestExtension',
      );
      expect(header).toContain(
        "headers?: HttpResourceRequest['headers'] | (() => HttpResourceRequest['headers']);",
      );
      expect(header).toContain('context?: HttpContext | (() => HttpContext);');
      expect(header).toContain(
        'request?: (request: HttpResourceRequest) => HttpResourceRequest;',
      );
      expect(header).toContain(
        'export type OrvalHttpResourceOptions<TValue, TRaw = unknown, TOmitParse extends boolean = false> =',
      );
      expect(header).toContain('OrvalHttpResourceRequestExtension;');
      expect(header).toContain('function mergeOrvalResourceHeaders(');
      expect(header).toContain('export function applyOrvalRequestExtension(');
    });

    // Regression for #3909. `HttpResourceRequest['headers']` is an indexed
    // access on an *optional* property, so the union carries `undefined` and
    // assigning the merge result as a present `headers:` key made every
    // generated `.resource.ts` fail TS2375 under `exactOptionalPropertyTypes`.
    it('types the header merge helper so its result is never undefined (#3909)', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        "extra: NonNullable<HttpResourceRequest['headers']>,",
      );
      expect(header).toContain(
        "): NonNullable<HttpResourceRequest['headers']> {",
      );
      // `extra` is non-nullable, so the guard returning the possibly-`undefined`
      // `base` is unreachable and must stay removed.
      expect(header).not.toContain('if (!extra) return base;');
    });

    it('applies the extension inside the reactive factory for request-object GETs', () => {
      const verbOption = createVerbOption({
        queryParams: createQueryParams(),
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
            name: 'params',
            definition: 'params: GetPetByIdParams',
            implementation: 'params: GetPetByIdParams',
            default: false,
            required: false,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('const request');
      expect(header).toContain(
        'return applyOrvalRequestExtension(request, options);',
      );
    });

    it('forwards OpenAPI in:header parameters via the headers signal', () => {
      const verbOption = createVerbOption({
        headers: {
          schema: { name: 'GetPetByIdHeaders', model: '', imports: [] },
          deps: [],
          isOptional: false,
          requiredNullableKeys: ['X-Reviewer'],
        } as never,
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
            name: 'headers',
            definition: 'headers: GetPetByIdHeaders',
            implementation: 'headers: GetPetByIdHeaders',
            default: false,
            required: true,
            type: GetterPropType.HEADER,
          },
        ],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      // Pins a fix alongside #3710: `headersProp.default` is hardcoded to
      // the boolean sentinel `false` by `getProps()` (never a real default),
      // so `withSignal`'s naive `prop.default !== undefined` fallback used
      // to treat every HEADER/QUERY_PARAM/BODY prop as "has a default" and
      // silently rendered required ones as optional Signals. `headers:` and
      // `headers?:` are distinct substrings, so this pins the required form.
      expect(header).toContain('headers: Signal<GetPetByIdHeaders>');
      expect(header).not.toContain('headers?: Signal<GetPetByIdHeaders>');
      expect(header).toContain(
        `headers: ${getAngularHeadersExpression('headers?.() ?? {}', ['X-Reviewer'])}`,
      );
    });

    it('renders required QUERY_PARAM/BODY props as required Signals, not optional', () => {
      const baseVerbOption = createVerbOption();
      const verbOption = createVerbOption({
        operationId: 'searchPets',
        operationName: 'searchPets',
        verb: 'post',
        route: '/pets/search',
        pathRoute: '/pets/search',
        override: {
          ...baseVerbOption.override,
          operations: {
            ...baseVerbOption.override.operations,
            searchPets: {
              angular: {
                ...baseVerbOption.override.angular,
                client: 'httpResource',
              },
            },
          },
        },
        body: {
          implementation: 'searchPetsBody',
          definition: 'SearchPetsBody',
          imports: [],
          schemas: [],
          originalSchema: {} as never,
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isBlob: false,
          isOptional: false,
        },
        queryParams: createQueryParams({ isOptional: false }),
        props: [
          {
            name: 'searchPetsBody',
            definition: 'searchPetsBody: SearchPetsBody',
            implementation: 'searchPetsBody: SearchPetsBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
          {
            name: 'params',
            definition: 'params: SearchPetsParams',
            implementation: 'params: SearchPetsParams',
            default: false,
            required: true,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
        params: [],
      });
      routeRegistry.set('searchPets', '/api/pets/search');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { searchPets: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'searchPetsBody: Signal<SearchPetsBody | undefined>',
      );
      expect(header).not.toContain('searchPetsBody?: Signal<');
      expect(header).toContain('params: Signal<SearchPetsParams | undefined>');
      expect(header).not.toContain('params?: Signal<');
    });

    it('re-applies Accept after the extension in multi-content-type branches', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Pet', 'application/json'),
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'application/json'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      // Every accept-based branch gets the same `buildRequest` closure.
      expect(header).toContain('const buildRequest');

      const headerString = asHeaderString(header);
      expect(headerString.match(/const buildRequest/g)).toHaveLength(1);
      // Accept is applied AFTER the extension, so caller headers/context can
      // never override branch dispatch.
      expect(headerString).toContain(
        'return setOrvalAcceptHeader(applyOrvalRequestExtension(request, options), accept);',
      );
    });

    it('keeps the request extension fields on Zod-backed (TOmitParse=true) resource options', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('TOmitParse extends boolean = true');
      expect(header).toContain(
        "? Omit<HttpResourceOptions<TValue, TRaw>, 'parse'>",
      );
      expect(header).toContain('OrvalHttpResourceRequestExtension;');
      expect(header).toContain(
        'export interface OrvalHttpResourceRequestExtension',
      );
    });
  });

  // ─── Zod parse option ─────────────────────────────────────────────

  describe('zod parse option', () => {
    it('auto-detects zod parse when schemas.type is zod', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('parse: Pet.parse');
    });

    // A bodyless 204 beside a multi-media response answers with a null
    // body, which the JSON branch schema would reject (#5053).
    it('guards the parse against a bodyless sibling', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet | string | void', errors: 'Error' },
          types: {
            success: [
              createSuccessType('Pet', 'application/json'),
              createSuccessType('string', 'text/plain'),
              {
                ...createSuccessType('EmptyResponseResponse', ''),
                key: '204',
              },
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'parse: (raw: unknown) => (raw == null ? undefined : Pet.parse(raw))',
      );
      expect(header).not.toContain('parse: Pet.parse');
    });

    // A nullable JSON schema beside a bodyless 204 must still receive a
    // valid JSON `null` and return it; only an empty (undefined) body
    // becomes the `void` of the 204.
    it('lets a JSON null reach a nullable schema beside a bodyless sibling', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Pet | string | void', errors: 'Error' },
          types: {
            success: [
              {
                ...createSuccessType('Pet', 'application/json'),
                originalSchema: {
                  anyOf: [
                    { $ref: '#/components/schemas/Pet' },
                    { type: 'null' },
                  ],
                },
              },
              createSuccessType('string', 'text/plain'),
              {
                ...createSuccessType('EmptyResponseResponse', ''),
                key: '204',
              },
            ],
            errors: [],
          },
          contentTypes: ['application/json', 'text/plain'],
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      const expression =
        '(raw: unknown) => (raw === undefined ? undefined : Pet.parse(raw))';
      expect(header).toContain(`parse: ${expression}`);
      const parse = runInNewContext(
        `(${expression.replace(': unknown', '')})`,
        {
          Pet: {
            parse: (raw: unknown) => {
              if (raw === undefined) throw new Error('undefined');
              return raw;
            },
          },
        },
      ) as (raw: unknown) => unknown;
      expect(parse(undefined)).toBeUndefined();
      expect(parse(null)).toBeNull();
    });

    // The nullability can hide behind two references: a referenced
    // response whose single JSON representation names a nullable
    // component. The alias and the unresolved schema reference carry no
    // `null` spelling, but a JSON `null` is still a valid body (#5053).
    it('lets a JSON null reach a nullable schema behind a referenced response', () => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const base = createContextSpec(output);
      const context: ContextSpec = {
        ...base,
        spec: {
          ...base.spec,
          components: {
            schemas: {
              Pet: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              NullablePet: {
                anyOf: [{ $ref: '#/components/schemas/Pet' }, { type: 'null' }],
              },
            },
            responses: {
              MaybePet: {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/NullablePet' },
                  },
                },
              },
              AllOfMaybePet: {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      allOf: [
                        { $ref: '#/components/schemas/NullablePet' },
                        { $ref: '#/components/schemas/NullablePet' },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      };
      const verbOption = createVerbOption({
        response: getResponse({
          responses: {
            '200': { $ref: '#/components/responses/MaybePet' },
            '201': {
              description: 'created',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
            '204': { description: 'empty' },
          },
          operationName: 'getPetById',
          context,
          resolveRepresentations: true,
        }),
      });
      const allOfVerbOption = createVerbOption({
        operationId: 'getAllOfPetById',
        operationName: 'getAllOfPetById',
        response: getResponse({
          responses: {
            '200': { $ref: '#/components/responses/AllOfMaybePet' },
            '204': { description: 'empty' },
          },
          operationName: 'getAllOfPetById',
          context,
          resolveRepresentations: true,
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('getAllOfPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: {
          getPetById: verbOption,
          getAllOfPetById: allOfVerbOption,
        },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'parse: (raw: unknown) => (raw === undefined ? undefined : MaybePetResponse.parse(raw))',
      );
      // The single-ref `allOf` collapses to the same alias, so both
      // operations guard their parse the same way.
      expect(
        header.match(
          /parse: \(raw: unknown\) => \(raw === undefined \? undefined : MaybePetResponse\.parse\(raw\)\)/g,
        ),
      ).toHaveLength(2);
      expect(header).not.toContain('raw == null ? undefined');
    });

    it('wraps parse in the Standard Schema helper', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      output.override.angular.runtimeValidation = {
        enabled: true,
        strategy: 'throw',
        standardSchema: true,
      };

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'parse: (raw: unknown) => orvalParseStandardSchema(Pet, raw)',
      );
      expect(header).not.toContain('Pet.parse');
    });

    it('does not add parse when schemas.type is not zod', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).not.toContain('parse:');
    });

    it('does not add parse for primitive response types with zod', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string', errors: 'Error' },
          types: {
            success: [createSuccessType('string', 'text/plain')],
            errors: [],
          },
          contentTypes: ['text/plain'],
          imports: [{ name: 'string' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).not.toContain('parse:');
    });

    it('does not add parse for non-JSON response factories', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'Blob', errors: 'Error' },
          types: {
            success: [createSuccessType('Blob', 'image/png')],
            errors: [],
          },
          contentTypes: ['image/png'],
          isBlob: true,
          imports: [{ name: 'Blob' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).not.toContain('parse:');
    });

    it('does not add parse when response type has no matching import', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          // No imports — the response type doesn't resolve to a zod schema
          imports: [],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).not.toContain('parse:');
    });

    it('does not add parse when runtimeValidation is explicitly false', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: angularOverride('httpResource', false),
        },
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).not.toContain('parse:');
    });

    describe('several JSON media types', () => {
      const renderJsonTypes = (
        jsonTypes: Record<string, string>,
        outputOverrides: Partial<NormalizedOutputOptions> = {
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        },
      ) => {
        const verbOption = createVerbOption({
          response: baseResponse({
            imports: [{ name: 'Pet' }, { name: 'Owner' }, { name: 'Error' }],
            definition: {
              success: Object.values(jsonTypes).join(' | '),
              errors: 'Error',
            },
            types: {
              success: Object.entries(jsonTypes).map(([contentType, value]) =>
                createSuccessType(value, contentType),
              ),
              errors: [],
            },
            contentTypes: Object.keys(jsonTypes),
          }),
        });
        routeRegistry.set('getPetById', '/api/pets/${petId}');
        return asHeaderString(
          generateHttpResourceHeader(
            createHeaderParams({
              output: createOutput(outputOverrides),
              verbOptions: { getPetById: verbOption },
            }),
          ),
        );
      };

      it('validates each media type with its own schema (#4927)', () => {
        const header = renderJsonTypes({
          'application/json': 'Pet',
          'application/vnd.api+json': 'Owner[]',
        });

        expect(header).toMatch(
          /if \(accept === 'application\/json'\) \{\s*return httpResource<PetOutput>\(buildRequest, \{[^}]*parse: Pet\.parse\s*\}/,
        );
        expect(header).toMatch(
          /if \(accept === 'application\/vnd\.api\+json'\) \{\s*return httpResource<OwnerOutput\[\]>\(buildRequest, \{[^}]*parse: zod\.array\(Owner\)\.parse\s*\}/,
        );
        expect(header).not.toContain("accept.includes('json')");
      });

      it('keeps one branch when the media types share a schema (#4927)', () => {
        const header = renderJsonTypes({
          'application/json': 'Pet',
          'application/vnd.api+json': 'Pet',
        });

        expect(header).toContain(
          "if (accept.includes('json') || accept.includes('+json')) {",
        );
        expect(header).not.toContain('accept ===');
      });

      it('types each media type without schemas (#4927)', () => {
        const header = renderJsonTypes(
          {
            'application/json': 'string',
            'application/vnd.api+json': 'Pet',
          },
          {},
        );

        expect(header).toMatch(
          /accept === 'application\/json'\) \{\s*return httpResource<string>\(/,
        );
        expect(header).toMatch(
          /accept === 'application\/vnd\.api\+json'\) \{\s*return httpResource<Pet>\(/,
        );
      });

      it('compares each media type as declared (#4927)', () => {
        const header = renderJsonTypes({
          'application/JSON; profile=A': 'Pet',
          'application/JSON; profile=a': 'Owner',
        });

        expect(header).toMatch(
          /if \(accept === 'application\/JSON; profile=A'\) \{[^}]*parse: Pet\.parse/,
        );
        expect(header).toMatch(
          /if \(accept === 'application\/JSON; profile=a'\) \{[^}]*parse: Owner\.parse/,
        );
      });

      it('parses a schema named `Error` through its alias (#4927)', () => {
        const header = renderJsonTypes({
          'application/json': 'Error',
          'application/vnd.api+json': 'Error[]',
        });

        expect(header).toContain('parse: ErrorSchema.parse');
        expect(header).toContain('parse: zod.array(ErrorSchema).parse');
        expect(header).not.toContain('parse: Error.parse');
      });
    });

    it.each(['httpResource', 'both'] as const)(
      'aliases `Error` past a schema named `ErrorSchema` in %s output (#4927)',
      async (retrievalClient) => {
        const output = createOutput({
          target: '/tmp/pets.ts',
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        });
        const base = createContextSpec(output);
        const context: ContextSpec = {
          ...base,
          spec: {
            ...base.spec,
            components: {
              schemas: {
                Error: { type: 'object' },
                ErrorSchema: { type: 'object' },
              },
            },
          },
        };
        const verbOption = createVerbOption({
          response: baseResponse({
            imports: [{ name: 'Error' }, { name: 'ErrorSchema' }],
            definition: { success: 'Error | ErrorSchema', errors: 'unknown' },
            types: {
              success: [
                createSuccessType('Error', 'application/json'),
                createSuccessType('ErrorSchema', 'application/schema+json'),
              ],
              errors: [],
            },
          }),
        });

        let code: string;
        if (retrievalClient === 'both') {
          const [file] = await generateHttpResourceExtraFiles(
            { getPetById: verbOption },
            output,
            context,
          );
          code = file.content;
          expect(code).toMatch(
            /import \{[^}]*Error as ErrorSchema2,\s*ErrorSchema\s*\} from/,
          );
        } else {
          const { imports } = await generateHttpResourceClient(
            verbOption,
            createGeneratorOptions({ context }),
            'angular',
            output,
          );
          expect(imports).toContainEqual({
            name: 'Error',
            alias: 'ErrorSchema2',
            values: true,
          });
          expect(imports).toContainEqual({ name: 'ErrorSchema', values: true });
          code = asHeaderString(
            generateHttpResourceHeader(
              createHeaderParams({
                output,
                verbOptions: { getPetById: verbOption },
              }),
            ),
          );
        }

        expect(code).toMatch(
          /accept === 'application\/json'\) \{[^}]*parse: ErrorSchema2\.parse/,
        );
        expect(code).toMatch(
          /accept === 'application\/schema\+json'\) \{[^}]*parse: ErrorSchema\.parse/,
        );
      },
    );

    describe('a parsed schema named `Error` (#4927)', () => {
      const generateErrorImports = async (
        success: ResReqTypesValue[],
        definition: string,
      ) => {
        const output = createOutput({
          schemas: {
            type: 'zod',
            path: '/tmp/schemas',
          } as NormalizedOutputOptions['schemas'],
        });
        const { imports } = await generateHttpResourceClient(
          createVerbOption({
            response: baseResponse({
              imports: [{ name: 'Error' }, { name: 'Pet' }],
              definition: { success: definition, errors: 'unknown' },
              types: { success, errors: [] },
            }),
          }),
          createGeneratorOptions({ context: createContextSpec(output) }),
          'angular',
          output,
        );
        return imports;
      };
      const valueImport = {
        name: 'Error',
        alias: 'ErrorSchema',
        values: true,
      };

      it('imports only the aliased value when nothing names the type', async () => {
        const imports = await generateErrorImports(
          [createSuccessType('Error', 'application/json')],
          'Error',
        );

        expect(imports).toContainEqual(valueImport);
        expect(imports).not.toContainEqual({ name: 'Error' });
        expect(imports).not.toContainEqual({ name: 'Error', values: true });
      });

      it('keeps the type import when the value type names it', async () => {
        const imports = await generateErrorImports(
          [
            createSuccessType('Error', 'application/json'),
            { ...createSuccessType('Pet', 'application/json'), key: '201' },
          ],
          'Error | Pet',
        );

        expect(imports).toContainEqual({ name: 'Error' });
      });
    });

    it('combines parse and configured httpResource options', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: angularOverride('httpResource', true, {
            defaultValue: { id: 'fallback' },
            debugName: 'getPetByIdResource',
          }),
        },
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('parse: Pet.parse');
      expect(header).toContain('defaultValue: {"id":"fallback"}');
      expect(header).toContain('debugName: "getPetByIdResource"');
    });
  });

  describe('httpResource options', () => {
    it('supports global defaultValue/debugName/injector/equal options', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        override: {
          ...createOutput().override,
          angular: angularOverride('httpResource', true, {
            defaultValue: { id: 'fallback' },
            debugName: 'getPetByIdResource',
            injector: 'inject(Injector)',
            equal: '(a, b) => a?.id === b?.id',
          }),
        },
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('HttpResourceRef<Pet>');
      expect(header).not.toContain('HttpResourceRef<Pet | undefined>');
      expect(header).toContain(
        'options?: OrvalHttpResourceOptions<Pet, unknown>',
      );
      expect(header).toContain('defaultValue: {"id":"fallback"}');
      expect(header).toContain('debugName: "getPetByIdResource"');
      expect(header).toContain('injector: inject(Injector)');
      expect(header).toContain('equal: (a, b) => a?.id === b?.id');
    });

    it('prefers operation-level httpResource options over global options', () => {
      const baseVerbOption = createVerbOption();
      const verbOption = createVerbOption({
        override: {
          ...baseVerbOption.override,
          operations: {
            ...baseVerbOption.override.operations,
            getPetById: {
              angular: {
                provideIn: 'root',
                client: 'httpResource',
                runtimeValidation: { enabled: true, strategy: 'throw' },
                queryObjectSerialization: 'spec',
                observeOverloads: true,
                httpResource: {
                  debugName: 'operation-level',
                },
              },
            },
          },
          angular: angularOverride('httpResource', true),
        },
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        override: {
          ...createOutput().override,
          angular: angularOverride('httpResource', true, {
            debugName: 'global-level',
          }),
        },
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('debugName: "operation-level"');
      expect(header).not.toContain('debugName: "global-level"');
    });

    describe('httpResource options per tag', () => {
      type HttpResourceOptions = Parameters<typeof angularOverride>[2];
      const angular = (httpResource: HttpResourceOptions) => ({
        angular: angularOverride('httpResource', true, httpResource),
      });
      const generateHeader = (
        global: HttpResourceOptions,
        tag: HttpResourceOptions,
        operation: HttpResourceOptions,
      ) => {
        const verbOption = createVerbOption({
          tags: ['pets'],
          override: {
            ...createVerbOption().override,
            operations: { getPetById: angular(operation) },
            tags: {
              pets: angular(tag),
              other: angular({ debugName: 'other', equal: 'otherEqual' }),
            },
          },
        });
        routeRegistry.set('getPetById', '/api/pets/${petId}');

        return generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput({
            override: { ...createOutput().override, ...angular(global) },
          }),
          verbOptions: { getPetById: verbOption },
          clientImplementation: '',
        } as never);
      };

      it.each([
        ['debugName', JSON.stringify],
        ['injector', String],
        ['equal', String],
        ['defaultValue', JSON.stringify],
      ] as const)(
        'takes %s from the operation, then the tag, then the global options',
        (option, print) => {
          const set = (value: string) => ({ [option]: value });
          const line = (value: string) => `${option}: ${print(value)}`;

          const global = set('a');
          const tag = set('b');
          const operation = set('c');
          expect(generateHeader(global, {}, {})).toContain(line('a'));
          expect(generateHeader(global, tag, {})).toContain(line('b'));
          expect(generateHeader(global, tag, operation)).toContain(line('c'));
          expect(generateHeader({}, tag, {})).toContain(line('b'));
        },
      );

      it('merges the options of the levels and ignores the other tags', () => {
        const header = generateHeader(
          { injector: 'globalInjector', equal: 'globalEqual' },
          { injector: 'tagInjector' },
          { debugName: 'operation-level' },
        );

        expect(header).toContain('debugName: "operation-level"');
        expect(header).toContain('injector: tagInjector');
        expect(header).toContain('equal: globalEqual');
        expect(header).not.toContain('otherEqual');
      });

      it('leaves undefined out of the type for a defaultValue set per tag', () => {
        const header = generateHeader({}, { defaultValue: { id: 'tag' } }, {});

        expect(header).toContain('HttpResourceRef<Pet>');
        expect(header).not.toContain('HttpResourceRef<Pet | undefined>');
      });
    });

    describe('default debugName', () => {
      const generateHeader = (
        packageJson: NormalizedOutputOptions['packageJson'],
        httpResource?: Parameters<typeof angularOverride>[2],
        response = createVerbOption().response,
      ) => {
        routeRegistry.set('getPetById', '/api/pets/${petId}');

        return generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output: createOutput({
            packageJson,
            override: {
              ...createOutput().override,
              angular: angularOverride('httpResource', true, httpResource),
            },
          }),
          verbOptions: { getPetById: createVerbOption({ response }) },
          clientImplementation: '',
        } as never);
      };

      it.each([
        { dependencies: { '@angular/core': '^21.1.0' } },
        { dependencies: { '@angular/core': '22.0.2' } },
        {
          dependencies: { '@angular/core': 'catalog:angular' },
          resolvedVersions: { '@angular/core': '21.1.0' },
        },
      ])('puts the operation name before the caller options: %j', (pkg) => {
        expect(generateHeader(pkg)).toMatch(
          /debugName: "getPetById",\s*\.\.\.copyOrvalResourceOptions\(options\)/,
        );
      });

      it.each([
        undefined,
        {},
        { dependencies: { '@angular/core': '^20.3.0' } },
        { dependencies: { '@angular/core': '^21.0.0' } },
        { dependencies: { '@angular/core': 'catalog:angular' } },
        {
          dependencies: { '@angular/core': '>=20.0.0' },
          resolvedVersions: { '@angular/core': '21.0.0' },
        },
      ])('is omitted when Angular may not support it: %j', (pkg) => {
        expect(generateHeader(pkg)).not.toContain('debugName');
      });

      it('yields to a configured debugName', () => {
        const header = generateHeader(
          { dependencies: { '@angular/core': '22.0.2' } },
          { debugName: 'configured' },
        );

        expect(header).toContain('debugName: "configured"');
        expect(header).not.toContain('debugName: "getPetById"');
      });

      it.each([
        {
          types: [
            ['Pet', 'application/json'],
            ['string', 'text/plain'],
          ],
          expectedFactories: ['httpResource.text<string>('],
        },
        {
          types: [
            ['string', 'text/plain'],
            ['Blob', 'image/png'],
          ],
          expectedFactories: [
            'httpResource.text<string>(',
            'httpResource.blob<Blob>(',
          ],
        },
      ])(
        'is set on every content type branch: $types',
        ({ types, expectedFactories }) => {
          const contentType = (value: string, type: string) => ({
            value,
            type: 'string' as const,
            key: '200',
            contentType: type,
            isEnum: false,
            isRef: false,
            hasReadonlyProps: false,
            imports: [],
            schemas: [],
            dependencies: [],
          });
          const response = {
            ...createVerbOption().response,
            contentTypes: types.map(([, type]) => type),
            types: {
              success: types.map(([value, type]) => contentType(value, type)),
              errors: [],
            },
          } as never;
          for (const debugName of [undefined, 'configured']) {
            const header = generateHeader(
              { dependencies: { '@angular/core': '22.0.2' } },
              debugName ? { debugName } : undefined,
              response,
            );
            for (const factory of expectedFactories) {
              expect(header).toContain(factory);
            }
            const calls = header.match(/return httpResource[^;]*;/g) ?? [];
            expect(calls.length).toBeGreaterThan(1);
            for (const call of calls) {
              expect(call).toContain(
                `debugName: "${debugName ?? 'getPetById'}"`,
              );
            }
          }
        },
      );
    });

    describe('chained resources', () => {
      const angular22 = { dependencies: { '@angular/core': '22.0.2' } };

      const generateHeader = (
        verbOption: GeneratorVerbOptions,
        packageJson: NormalizedOutputOptions['packageJson'],
        route = '/api/pets/${petId}',
      ) => {
        routeRegistry.set('getPetById', route);

        return asHeaderString(
          generateHttpResourceHeader(
            createHeaderParams({
              output: createOutput({ packageJson }),
              verbOptions: { getPetById: verbOption },
            }),
          ),
        ).replaceAll(/\s+/g, ' ');
      };

      const createProp = (
        name: string,
        type: string,
        propType: GetterPropType,
        required = true,
      ) =>
        ({
          name,
          definition: `${name}${required ? '' : '?'}: ${type}`,
          implementation: `${name}${required ? '' : '?'}: ${type}`,
          default: false,
          required,
          type: propType,
        }) as GeneratorVerbOptions['props'][number];

      const queryParams = {
        schema: { name: 'ListPetsParams', model: '', imports: [] },
        deps: [],
        isOptional: true,
        originalSchema: {} as never,
        requiredNullableKeys: [],
        nonPrimitiveKeys: [],
      };
      const jsonBody = (isOptional: boolean) => ({
        ...createVerbOption().body,
        implementation: 'searchBody',
        definition: 'SearchBody',
        contentType: 'application/json',
        isOptional,
      });
      const multiContent = baseResponse({
        contentTypes: ['application/json', 'text/plain'],
        types: {
          success: [
            createSuccessType('Pet', 'application/json'),
            createSuccessType('string', 'text/plain'),
          ],
          errors: [],
        },
      });
      const mutator = {
        name: 'customRequest',
        path: './custom-request',
        default: false,
        hasErrorType: false,
        errorTypeName: '',
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      };
      const defaultParam = {
        name: 'version',
        definition: 'version?: number',
        implementation: 'version: number = 1',
        default: 1,
        required: false,
        imports: [],
      };

      const inputKinds: {
        kind: string;
        overrides: Partial<GeneratorVerbOptions>;
        route?: string;
        wide: string[];
        narrow: string[];
      }[] = [
        {
          kind: 'path param',
          overrides: {},
          wide: [
            'petId: (ctx: ResourceParamsContext) => string | undefined,',
            'httpResource<Pet>((ctx) => (petId(ctx) === undefined ? undefined : applyOrvalRequestExtension(`/api/pets/${petId(ctx)}`, options))',
          ],
          narrow: [
            'petId: Signal<string | undefined>,',
            'httpResource<Pet>(() => (petId() === undefined ? undefined : applyOrvalRequestExtension(`/api/pets/${petId()}`, options))',
          ],
        },
        {
          kind: 'path param with a default',
          route: '/v${version}/pets',
          overrides: {
            params: [defaultParam],
            props: [{ ...defaultParam, type: GetterPropType.PARAM }],
          },
          wide: [
            // Without the parentheses, `| undefined` would belong to the
            // return type and the argument could not be `undefined`.
            'version: ((ctx: ResourceParamsContext) => number) | undefined,',
            'version?: (ctx: ResourceParamsContext) => number,',
            '((ctx) => applyOrvalRequestExtension(`/v${version?.(ctx) ?? 1}/pets`, options)',
          ],
          narrow: [
            'version: Signal<number> | undefined,',
            'version?: Signal<number>,',
            '(() => applyOrvalRequestExtension(`/v${version?.() ?? 1}/pets`, options)',
          ],
        },
        {
          kind: 'named path params',
          overrides: {
            props: [
              {
                ...createProp(
                  'pathParams',
                  'GetPetByIdPathParams',
                  GetterPropType.NAMED_PATH_PARAMS,
                ),
                schema: { name: 'GetPetByIdPathParams' },
              } as never,
            ],
          },
          wide: [
            'pathParams: (ctx: ResourceParamsContext) => GetPetByIdPathParams | undefined,',
            '(ctx) => (pathParams(ctx) === undefined',
            '`/api/pets/${pathParams(ctx)?.petId}`',
          ],
          narrow: [
            'pathParams: Signal<GetPetByIdPathParams | undefined>,',
            '() => (pathParams() === undefined',
            '`/api/pets/${pathParams()?.petId}`',
          ],
        },
        {
          kind: 'optional query params',
          route: '/api/pets',
          overrides: {
            params: [],
            queryParams,
            props: [
              createProp(
                'params',
                'ListPetsParams',
                GetterPropType.QUERY_PARAM,
                false,
              ),
            ],
          },
          wide: [
            'params: ((ctx: ResourceParamsContext) => ListPetsParams | undefined) | undefined,',
            'params?: (ctx: ResourceParamsContext) => ListPetsParams | undefined,',
            '(ctx) => { if (params && params(ctx) === undefined) return undefined;',
            'filterParams(params?.(ctx) ?? {}',
          ],
          narrow: [
            'params: Signal<ListPetsParams | undefined> | undefined,',
            'params?: Signal<ListPetsParams | undefined>,',
            '() => { if (params && params() === undefined) return undefined;',
            'filterParams(params?.() ?? {}',
          ],
        },
        {
          kind: 'headers',
          route: '/api/pets',
          overrides: {
            params: [],
            headers: queryParams as never,
            props: [
              createProp('headers', 'ListPetsHeaders', GetterPropType.HEADER),
            ],
          },
          wide: [
            'headers: (ctx: ResourceParamsContext) => ListPetsHeaders,',
            '(ctx) => { const request',
            'Object.entries(headers?.(ctx) ?? {})',
          ],
          narrow: [
            'headers: Signal<ListPetsHeaders>,',
            '() => { const request',
            'Object.entries(headers?.() ?? {})',
          ],
        },
        {
          kind: 'required body with a mutator',
          route: '/api/pets/search',
          overrides: {
            verb: Verbs.POST,
            params: [],
            body: jsonBody(false),
            mutator,
            props: [
              createProp('searchBody', 'SearchBody', GetterPropType.BODY),
            ],
          },
          wide: [
            'searchBody: (ctx: ResourceParamsContext) => SearchBody | undefined,',
            '(ctx) => { if (searchBody(ctx) === undefined) return undefined;',
            'body: searchBody(ctx)',
            'applyOrvalRequestExtension(customRequest(request), options)',
          ],
          narrow: [
            'searchBody: Signal<SearchBody | undefined>,',
            '() => { if (searchBody() === undefined) return undefined;',
            'body: searchBody()',
            'applyOrvalRequestExtension(customRequest(request), options)',
          ],
        },
        {
          kind: 'several response media types with an optional body',
          overrides: {
            verb: Verbs.POST,
            body: jsonBody(true),
            response: multiContent,
            props: [
              createVerbOption().props[0],
              createProp(
                'searchBody',
                'SearchBody',
                GetterPropType.BODY,
                false,
              ),
            ],
          },
          wide: [
            "petId: (ctx: ResourceParamsContext) => string | undefined, accept: 'text/plain', searchBody?: (ctx: ResourceParamsContext) => SearchBody | undefined,",
            'const buildRequest = (ctx: ResourceParamsContext): HttpResourceRequest | undefined => { if (petId(ctx) === undefined) return undefined; if (searchBody && searchBody(ctx) === undefined) return undefined; const request',
            'url: `/api/pets/${petId(ctx)}`',
            'body: searchBody?.(ctx)',
          ],
          narrow: [
            "petId: Signal<string | undefined>, accept: 'text/plain', searchBody?: Signal<SearchBody | undefined>,",
            'const buildRequest = (): HttpResourceRequest | undefined => { if (petId() === undefined) return undefined; if (searchBody && searchBody() === undefined) return undefined; const request',
            'url: `/api/pets/${petId()}`',
            'body: searchBody?.()',
          ],
        },
      ];

      it.each(inputKinds)(
        'passes the Angular 22 context: $kind',
        ({ overrides, route, wide }) => {
          const header = generateHeader(
            createVerbOption(overrides),
            angular22,
            route,
          );

          for (const expected of wide) expect(header).toContain(expected);
          expect(header).not.toContain('Signal<');
        },
      );

      it('reads the signal of a form body without the context (#5042)', () => {
        const header = generateHeader(
          createVerbOption({
            verb: Verbs.POST,
            body: { ...jsonBody(false), formData: 'const formData = 1;' },
            override: {
              ...createVerbOption().override,
              formData: { disabled: false, arrayHandling: 'serialize' },
            },
          }),
          angular22,
        );

        expect(header).toContain('petId(ctx) === undefined');
        expect(header).toContain('return formData; })(searchBody())');
      });

      it.each(inputKinds)(
        'keeps the signal type before Angular 22: $kind',
        ({ overrides, route, narrow }) => {
          const header = generateHeader(
            createVerbOption(overrides),
            { dependencies: { '@angular/core': '^21.2.0' } },
            route,
          );

          for (const expected of narrow) expect(header).toContain(expected);
          expect(header).not.toContain('ctx');
          expect(header).not.toContain('ResourceParamsContext');
        },
      );

      it.each([
        undefined,
        {},
        { dependencies: { '@angular/core': 'catalog:angular' } },
        { dependencies: { '@angular/core': '^20.3.0' } },
        {
          dependencies: { '@angular/core': '>=21.0.0' },
          resolvedVersions: { '@angular/core': '21.2.28' },
        },
      ])('keeps signals when Angular may be older than 22: %j', (pkg) => {
        const header = generateHeader(createVerbOption(), pkg);

        expect(header).toContain('petId: Signal<string | undefined>');
        expect(header).not.toContain('ResourceParamsContext');
      });

      it('uses the installed version over the declared range', () => {
        const header = generateHeader(createVerbOption(), {
          dependencies: { '@angular/core': 'catalog:angular' },
          resolvedVersions: { '@angular/core': '22.0.0' },
        });

        expect(header).toContain('petId: (ctx: ResourceParamsContext) =>');
      });

      it('declares no context when an operation has no inputs', () => {
        const header = generateHeader(
          createVerbOption({ params: [], props: [] }),
          angular22,
          '/api/health',
        );

        expect(header).toContain('httpResource<Pet>(() =>');
        expect(header).not.toContain('ctx');
      });

      it('encodes a path param read with the context', () => {
        routeRegistry.set('getPetById', '/api/pets/${petId}');
        const header = generateHttpResourceHeader(
          createHeaderParams({
            output: createOutput({
              packageJson: angular22,
              urlEncodeParameters: true,
            }),
          }),
        );

        expect(header).toContain(
          '`/api/pets/${encodeURIComponent(String(petId(ctx)))}`',
        );
      });

      it('does not shadow an input named ctx', () => {
        const [param] = createVerbOption().params;
        const ctx = {
          ...param,
          name: 'ctx',
          definition: 'ctx: string',
          implementation: 'ctx: string',
        };
        const header = generateHeader(
          createVerbOption({
            params: [ctx],
            props: [{ ...ctx, type: GetterPropType.PARAM }],
          }),
          angular22,
          '/api/pets/${ctx}',
        );

        expect(header).toContain('(ctx2) => (ctx(ctx2) === undefined');
        expect(header).toContain('`/api/pets/${ctx(ctx2)}`');
      });

      it.each<{
        kind: string;
        overrides: Partial<GeneratorVerbOptions>;
        route?: string;
        read: string;
      }>([
        {
          kind: 'mutator',
          overrides: { mutator: { ...mutator, name: 'ctx' } },
          read: 'applyOrvalRequestExtension(ctx(request), options)',
        },
        {
          kind: 'params serializer',
          overrides: {
            queryParams,
            paramsSerializer: { ...mutator, name: 'ctx' },
          },
          read: '...(params?.(ctx2) ? { params: ctx(',
        },
        {
          kind: 'params filter',
          overrides: { queryParams, paramsFilter: { ...mutator, name: 'ctx' } },
          read: 'params: ctx(params?.(ctx2) ?? {})',
        },
        {
          kind: 'form data mutator',
          overrides: {
            verb: Verbs.POST,
            body: { ...jsonBody(false), formData: 'form' },
            formData: { ...mutator, name: 'ctx' },
            override: {
              ...createVerbOption().override,
              formData: { disabled: false, arrayHandling: 'serialize' },
            },
          },
          read: 'const formData = ctx(searchBody)',
        },
        {
          kind: 'path param encoder',
          overrides: {
            params: [
              {
                ...createVerbOption().params[0],
                formatTypeEncoding: { encode: 'ctx' },
              },
            ],
          },
          read: '`/api/pets/${ctx(petId(ctx2)!)}`',
        },
        {
          kind: 'query param encoder',
          overrides: {
            queryParams: {
              ...queryParams,
              formatTypeEncoding: {
                statements: ['encodedParams.day = ctx(encodedParams.day);'],
              },
            },
          },
          read: 'encodedParams.day = ctx(encodedParams.day);',
        },
        {
          kind: 'runtime base URL',
          overrides: {},
          route: '${ctx.baseUrl}/pets/${petId}',
          read: '`${ctx.baseUrl}/pets/${petId(ctx2)}`',
        },
        {
          kind: 'body input after a route ending in a dot',
          route: '/api/search.',
          overrides: {
            verb: Verbs.POST,
            params: [],
            body: { ...jsonBody(false), implementation: 'ctx' },
            props: [createProp('ctx', 'SearchBody', GetterPropType.BODY)],
          },
          read: 'body: ctx(ctx2)',
        },
        {
          kind: 'mutator after a route ending in a dot',
          route: '/api/pets/${petId}.',
          overrides: { mutator: { ...mutator, name: 'ctx' } },
          read: 'applyOrvalRequestExtension(ctx(request), options)',
        },
        {
          kind: 'path param encoder after a route ending in a dot',
          route: '/api/pets/${petId}.',
          overrides: {
            params: [
              {
                ...createVerbOption().params[0],
                formatTypeEncoding: { encode: 'ctx' },
              },
            ],
          },
          read: '`/api/pets/${ctx(petId(ctx2)!)}.`',
        },
      ])('does not shadow a $kind named ctx', ({ overrides, route, read }) => {
        const header = generateHeader(
          createVerbOption(overrides),
          angular22,
          route,
        );

        expect(header).toContain('httpResource<Pet>((ctx2) =>');
        expect(header).toContain(read);
      });

      // The form is built from the input itself, so it never receives the
      // context.
      it('keeps the signal type of a form body', () => {
        const header = generateHeader(
          createVerbOption({
            verb: Verbs.POST,
            params: [],
            body: {
              ...jsonBody(false),
              contentType: 'multipart/form-data',
              formData: 'const formData = new FormData();',
            },
            override: {
              ...createVerbOption().override,
              formData: { disabled: false, arrayHandling: 'serialize' },
            },
            props: [
              createProp('searchBody', 'SearchBody', GetterPropType.BODY),
            ],
          }),
          angular22,
          '/api/pets/search',
        );

        expect(header).toContain('searchBody: Signal<SearchBody>,');
        expect(header).not.toContain('ctx');
      });

      it.each([
        { packageJson: angular22, count: 1 },
        {
          packageJson: { dependencies: { '@angular/core': '^21.2.0' } },
          count: 0,
        },
      ])(
        'imports the context type $count time(s) in a resource file',
        async ({ packageJson, count }) => {
          const output = createOutput({ packageJson });
          const [file] = await generateHttpResourceExtraFiles(
            {
              getPetById: createVerbOption(),
              getOwnerById: createVerbOption({
                operationId: 'getOwnerById',
                operationName: 'getOwnerById',
              }),
            },
            output,
            createContextSpec(output),
          );
          const imports =
            file.content.match(/import[^;]*from '@angular\/core';/g) ?? [];

          expect(
            imports.join('\n').match(/\bResourceParamsContext\b/g) ?? [],
          ).toHaveLength(count);
        },
      );
    });

    it('emits the shared httpResource options helper type', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('export type OrvalHttpResourceOptions');
      expect(header).toContain('TOmitParse extends boolean = false');
      expect(header).toContain(': HttpResourceOptions<TValue, TRaw>) &');
      expect(header).toContain('OrvalHttpResourceRequestExtension');
    });

    it('omits parse from resource options when generating Zod-backed resources', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('TOmitParse extends boolean = true');
      expect(header).toContain(
        "? Omit<HttpResourceOptions<TValue, TRaw>, 'parse'>",
      );
    });
  });

  // ─── Footer ───────────────────────────────────────────────────────

  describe('footer generation', () => {
    it('emits resource utilities in footer', () => {
      const footer = generateHttpResourceFooter({
        operationNames: ['getPetById'],
        title: 'PetService',
        hasMutator: false,
        hasAwaitedType: false,
        output: createOutput(),
        outputClient: 'angular',
        titles: { implementation: 'PetService', implementationMock: '' },
      } as never);

      expect(footer).toContain('ResourceState');
      expect(footer).toContain('toResourceState');
      expect(footer).toContain(
        'readonly hasValue: () => this is ResolvedResourceState<T>;',
      );
      expect(footer).toContain(
        'export interface ResolvedResourceState<T> extends ResourceState<T>',
      );
      expect(footer).toContain(
        'readonly value: Signal<Exclude<T, undefined>>;',
      );
      expect(footer).toContain(
        'hasValue(this: ResourceState<T>): this is ResolvedResourceState<T>',
      );
    });

    it.each(['put', 'get'] as const)(
      'names httpResource in a %s file only when it calls it',
      (verb) => {
        const output = createOutput();
        const verbOption = createVerbOption(
          verb === 'put'
            ? { verb, operationName: 'updateThing', params: [], props: [] }
            : { verb },
        );
        routeRegistry.set(
          verbOption.operationName,
          verb === 'put' ? '/api/things' : '/api/pets/${petId}',
        );

        const header = generateHttpResourceHeader({
          title: 'PetService',
          isRequestOptions: true,
          isMutator: false,
          isGlobalMutator: false,
          provideIn: 'root',
          hasAwaitedType: false,
          output,
          verbOptions: { [verbOption.operationName]: verbOption },
          clientImplementation: '',
        } as never);
        const footer = generateHttpResourceFooter({
          operationNames: [verbOption.operationName],
          operations: [],
          title: 'PetService',
          hasMutator: false,
          hasAwaitedType: false,
          output,
          outputClient: 'angular',
          titles: { implementation: 'PetService', implementationMock: '' },
        } as never);

        expect(
          getReferencedIdentifiers(header + footer).has('httpResource'),
        ).toBe(verb === 'get');
      },
    );

    it('emits ResourceResult type aliases after header generation', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput(),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain('GetPetByIdResourceResult');
      expect(header).toContain('NonNullable<Pet>');
    });

    it('emits Zod output types in ResourceResult aliases', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'export type GetPetByIdResourceResult = NonNullable<PetOutput>',
      );
    });

    it('uses only declared media types for multi-content Zod results and the fallback', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: {
            success: 'string | Pet | EmptyResponse',
            errors: 'Error',
          },
          imports: [{ name: 'Pet' }, { name: 'EmptyResponse' }],
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Pet', 'application/json'),
              {
                ...createSuccessType('EmptyResponse', ''),
                key: '204',
                isRef: true,
              },
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'application/json', ''],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const header = generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output,
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);

      expect(header).toContain(
        'export type GetPetByIdResourceResult = NonNullable<string | PetOutput>',
      );
      expect(header).not.toContain('EmptyResponse');
    });
  });

  // ─── Extra files (both mode) ──────────────────────────────────────

  describe('extra files', () => {
    it('generates a .resource.ts file in both mode', async () => {
      const getVerb = createVerbOption();
      const postVerb = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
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
        params: [],
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('both'),
          },
        },
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: getVerb, createPet: postVerb },
        output,
        context,
      );

      expect(extraFiles[0].path.endsWith('.resource.ts')).toBe(true);
      expect(extraFiles[0].content).toContain('getPetByIdResource');
      expect(extraFiles[0].content).not.toContain('createPet');
      expect(extraFiles[0].content).toContain('ResourceState');
    });

    it.each([
      ['/tmp/pets.ts', './pets'],
      ['/tmp/pets.gen.ts', './pets.gen'],
    ])(
      'imports from the single mode target %s with a custom fileExtension (#5041)',
      async (target, module) => {
        const output = createOutput({
          target,
          schemas: undefined,
          fileExtension: '.gen.ts',
          override: {
            ...createOutput().override,
            angular: angularOverride('both'),
          },
        });

        const [file] = await generateHttpResourceExtraFiles(
          {
            getPetById: createVerbOption({
              response: baseResponse({
                imports: [{ name: 'Pet' }],
                contentTypes: ['application/json', 'text/plain'],
                types: {
                  success: [
                    createSuccessType('Pet', 'application/json'),
                    createSuccessType('string', 'text/plain'),
                  ],
                  errors: [],
                },
              }),
            }),
          },
          output,
          createContextSpec(output, { workspace: '/tmp', target }),
        );

        const content = file.content.replaceAll(/\s+/g, ' ');
        expect(content).toContain(`import type { Pet } from '${module}';`);
        expect(content).toContain(
          `import type { GetPetByIdAccept } from '${module}.ts';`,
        );
      },
    );

    it('does not import rxjs map into the resource file (#4143)', async () => {
      // The resource emits response validation through httpResource's own
      // `parse` option, never `.pipe(map(...))` — only the service does that.
      // The candidate import survived the usage filter because the query-param
      // serializer every resource file carries contains `.map((item) => ...)`,
      // which reads as a reference to a bare `map`. Projects with
      // `noUnusedLocals` or an unused-import lint rule failed on the result.
      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpResource'),
            runtimeValidation: { enabled: true, strategy: 'throw' },
          },
        },
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        {
          getPetById: createVerbOption({
            // A query param is what pulls in the serializer helper carrying
            // the `.map((item) => ...)` call.
            queryParams: {
              schema: { name: 'GetPetByIdParams', model: '', imports: [] },
              deps: [],
              isOptional: true,
              name: 'params',
              definition: 'params: GetPetByIdParams',
              implementation: 'params: GetPetByIdParams',
              default: false,
              required: false,
              type: GetterPropType.QUERY_PARAM,
            } as never,
          }),
        },
        output,
        context,
      );

      const content = extraFiles[0].content;

      // rxjs is pulled in for nothing else here, so its absence is the check.
      expect(content).not.toContain("from 'rxjs'");
      // The array helper that made `map` look referenced is still emitted, so
      // the assertion above is about the import and not a vanished helper.
      expect(content).toContain('.map((item) =>');
    });

    it('imports paramsSerializer only when a resource calls it', async () => {
      // A configured `paramsSerializer` is attached to every operation, but
      // only operations with query params call it. A resource file without
      // any such operation must not import it, or `noUnusedLocals` fails.
      const paramsSerializer = {
        name: 'customParamsSerializer',
        path: '../serializer',
        default: false,
        hasErrorType: false,
        errorTypeName: 'ErrorType',
        hasSecondArg: false,
        hasThirdArg: false,
        isHook: false,
      };
      const output = createOutput({
        target: '/tmp/pets.ts',
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('both'),
          },
        },
      });
      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });
      const importLine =
        "import { customParamsSerializer } from '../serializer';";

      const [withoutQueryParams] = await generateHttpResourceExtraFiles(
        { getPetById: createVerbOption({ paramsSerializer }) },
        output,
        context,
      );
      expect(withoutQueryParams.content).not.toContain(importLine);

      const [withQueryParams] = await generateHttpResourceExtraFiles(
        {
          getPetById: createVerbOption({
            paramsSerializer,
            queryParams: {
              schema: { name: 'GetPetByIdParams', model: '', imports: [] },
              deps: [],
              isOptional: true,
              name: 'params',
              definition: 'params: GetPetByIdParams',
              implementation: 'params: GetPetByIdParams',
              default: false,
              required: false,
              type: GetterPropType.QUERY_PARAM,
            } as never,
          }),
        },
        output,
        context,
      );
      expect(withQueryParams.content).toContain(importLine);
      expect(withQueryParams.content).toContain('customParamsSerializer(');
    });

    it('generates per-tag .resource.ts files in both tags-split mode', async () => {
      const petsVerb = createVerbOption({
        tags: ['Pets'],
      });
      const healthVerb = createVerbOption({
        operationId: 'getHealth',
        operationName: 'getHealth',
        route: '/health',
        pathRoute: '/health',
        tags: ['Health'],
        params: [],
        props: [],
      });
      const postVerb = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        tags: ['Pets'],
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
        params: [],
      });

      const output = createOutput({
        target: '/tmp/endpoints.ts',
        mode: 'tags-split',
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('both'),
          },
        },
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/endpoints.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        {
          getPetById: petsVerb,
          getHealth: healthVerb,
          createPet: postVerb,
        },
        output,
        context,
      );

      expect(extraFiles.map((file) => file.path).toSorted()).toEqual([
        '/tmp/health/health.resource.ts',
        '/tmp/pets/pets.resource.ts',
      ]);

      const petsFile = extraFiles.find(
        (file) => file.path === '/tmp/pets/pets.resource.ts',
      );
      const healthFile = extraFiles.find(
        (file) => file.path === '/tmp/health/health.resource.ts',
      );

      expect(petsFile?.content).toContain('getPetByIdResource');
      expect(petsFile?.content).not.toContain('getHealthResource');
      expect(petsFile?.content).not.toContain('createPet');
      expect(healthFile?.content).toContain('getHealthResource');
      expect(healthFile?.content).not.toContain('getPetByIdResource');

      // Regression guard: `getHttpResourceVerbImports` used to list rxjs's
      // `map` as a candidate import with an explicit `importPath`, and
      // `buildSchemaImportDependencies` has no concept of `importPath`, so it
      // bucketed the candidate under the schemas dependency and emitted an
      // `import { map } from '<schemas path>'` that the schemas module never
      // exports. The candidate is gone now (#4143) — a resource never uses the
      // operator — which settles the misrouting too: no import of `map` from
      // anywhere.
      const mapImportLine = healthFile?.content
        .split('\n')
        .find((line) => /\bimport\b.*\bmap\b/.test(line));
      expect(mapImportLine).toBeUndefined();
    });

    // Both siblings feed the `tags-split` barrel through `export *`. A name
    // declared in both makes the barrel ambiguous (TS2308), so the resource
    // file imports the `Accept` helpers the service already exports.
    it.each(['setOrvalAcceptHeader', 'request', 'buildRequest', 'ctx'])(
      'does not reuse the name of a runtime base URL named %s in the resource file',
      async (name) => {
        const output = createOutput({
          target: '/tmp/endpoints.ts',
          baseUrl: { runtime: name },
          packageJson: { dependencies: { '@angular/core': '^22.0.0' } },
          override: {
            ...createOutput().override,
            angular: { ...angularOverride('both') },
          },
        });

        const [file] = await generateHttpResourceExtraFiles(
          {
            getPetById: createVerbOption({
              response: baseResponse({
                definition: { success: 'string | Pet', errors: 'Error' },
                types: {
                  success: [
                    createSuccessType('string', 'text/plain'),
                    createSuccessType('Pet', 'application/json'),
                  ],
                  errors: [],
                },
                contentTypes: ['text/plain', 'application/json'],
              }),
            }),
          },
          output,
          createContextSpec(output, {
            workspace: '/tmp',
            target: '/tmp/endpoints.ts',
            projectName: 'pets',
          }),
        );

        expect(file.content).toContain(`\`\${${name}}/`);
        expect(file.content).toMatch(
          new RegExp(`(function |const |\\()${name}2\\b`),
        );
        expect(file.content).not.toMatch(
          new RegExp(`(function|const) ${name}\\b`),
        );
      },
    );

    it('imports Accept helpers from the service sibling instead of redeclaring them', async () => {
      const petsVerb = createVerbOption({
        tags: ['Pets'],
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Pet', 'application/json'),
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'application/json'],
        }),
      });

      const output = createOutput({
        target: '/tmp/endpoints.ts',
        mode: 'tags-split',
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('both'),
          },
        },
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/endpoints.ts',
        projectName: 'pets',
      });

      const [petsFile] = await generateHttpResourceExtraFiles(
        { getPetById: petsVerb },
        output,
        context,
      );

      expect(petsFile.path).toBe('/tmp/pets/pets.resource.ts');
      expect(petsFile.content).toMatch(
        /import type \{\s*GetPetByIdAccept\s*\} from '\.\/pets\.service';/,
      );
      expect(petsFile.content).toContain(
        "accept: GetPetByIdAccept = 'application/json'",
      );
      expect(petsFile.content).not.toContain('export type GetPetByIdAccept');
      expect(petsFile.content).not.toContain('export const GetPetByIdAccept');
    });

    it('declares the Standard Schema helper in the sibling resource file', async () => {
      const verb = createVerbOption({
        response: baseResponse({ imports: [{ name: 'Pet' }] }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
        override: {
          ...createOutput().override,
          angular: { ...angularOverride('both') },
        },
      });
      output.override.angular.runtimeValidation = {
        enabled: true,
        strategy: 'throw',
        standardSchema: true,
      };
      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const [file] = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
      );

      expect(file.content).toContain('orvalParseStandardSchema(Pet, raw)');
      expect(file.content).toContain('function orvalParseStandardSchema');
      expect(file.content).toContain('function orvalSafeParseStandardSchema');
    });

    it('imports Accept helpers from the target file in single mode', async () => {
      const petsVerb = createVerbOption({
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Pet', 'application/json'),
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'application/json'],
        }),
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('both'),
          },
        },
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const [petsFile] = await generateHttpResourceExtraFiles(
        { getPetById: petsVerb },
        output,
        context,
      );

      expect(petsFile.path).toBe('/tmp/pets.resource.ts');
      expect(petsFile.content).toMatch(
        /import type \{\s*GetPetByIdAccept\s*\} from '\.\/pets';/,
      );
      expect(petsFile.content).not.toContain('export type GetPetByIdAccept');
    });

    // A rename cannot desynchronise `sharedExports`, but a new shared
    // declaration that nobody adds to the list can. This catches that.
    it('declares exactly the names its per-tag resource files share', async () => {
      const petsVerb = createVerbOption({ tags: ['Pets'] });
      const healthVerb = createVerbOption({
        operationId: 'getHealth',
        operationName: 'getHealth',
        route: '/health',
        pathRoute: '/health',
        tags: ['Health'],
        params: [],
        props: [],
      });

      const output = createOutput({
        target: '/tmp/endpoints.ts',
        mode: 'tags-split',
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('both'),
          },
        },
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/endpoints.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: petsVerb, getHealth: healthVerb },
        output,
        context,
      );

      expect(extraFiles).toHaveLength(2);

      const exportedNames = (content: string): Set<string> =>
        new Set(
          content
            .split('\n')
            .map(
              (line) =>
                line.match(
                  /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:type|interface|const|let|var|function|class|enum)\s+([A-Za-z_$][\w$]*)/,
                )?.[1],
            )
            .filter((name): name is string => name !== undefined),
        );

      const [first, second] = extraFiles;
      const secondNames = exportedNames(second.content);
      const actuallyShared = [...exportedNames(first.content)]
        .filter((name) => secondNames.has(name))
        .toSorted();

      expect(actuallyShared.length).toBeGreaterThan(0);
      expect(
        [
          ...(first.sharedExports?.types ?? []),
          ...(first.sharedExports?.values ?? []),
        ].toSorted(),
      ).toEqual(actuallyShared);
      expect(second.sharedExports).toEqual(first.sharedExports);

      // The barrel gives a name one line, so a name listed under both
      // categories would be claimed as a value and lose nothing — but a name
      // that is a type in one file and a value in another has no single
      // owner, and `buildBarrelReExports` leaves it ambiguous on purpose.
      // Keeping the two lists disjoint is what makes the barrel resolvable.
      const types = new Set(first.sharedExports?.types ?? []);
      expect(
        (first.sharedExports?.values ?? []).filter((name) => types.has(name)),
      ).toEqual([]);
    });
  });

  // ─── Zod schema import flags (#3932) ──────────────────────────────

  describe('zod schema import flags', () => {
    it('keeps a query params schema type-only when nothing parses it', async () => {
      const verb = createVerbOption({
        operationId: 'listPets',
        operationName: 'listPets',
        typeName: 'listPets',
        route: '/pets',
        pathRoute: '/pets',
        params: [],
        props: [
          {
            name: 'params',
            definition: 'params: ListPetsParams',
            implementation: 'params: ListPetsParams',
            default: false,
            required: true,
            type: GetterPropType.QUERY_PARAM,
          },
        ],
        queryParams: createQueryParams({
          schema: { name: 'ListPetsParams', model: '', imports: [] },
          isOptional: false,
        }),
        response: baseResponse({
          imports: [{ name: 'Pets' }],
          definition: { success: 'Pets', errors: 'Error' },
          types: {
            success: [createSuccessType('Pets', 'application/json')],
            errors: [],
          },
        }),
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const [file] = await generateHttpResourceExtraFiles(
        { listPets: verb },
        output,
        context,
      );
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      const content = file?.content ?? '';

      // `Pets` is parsed at runtime, so it stays a value import.
      expect(content).toMatch(
        /import \{[^}]*\bPets\b[^}]*\} from '[^']*schemas/,
      );
      // `ListPetsParams` only types the `params` signal.
      expect(content).toMatch(
        /import type \{[^}]*\bListPetsParams\b[^}]*\} from '[^']*schemas/,
      );
    });
  });

  // ─── Zod output-type-ref imports (#3924) ───────────────────────────

  describe('zod output-type-ref imports', () => {
    it('imports a parsed schema Output type as type-only, not as a value', async () => {
      const verb = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet', errors: 'Error' },
        }),
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
      );

      const content = extraFiles[0]?.content ?? '';

      // Match whole import blocks; bindings may wrap onto their own lines.
      const importBlocks = [
        ...content.matchAll(
          /import\s+(type\s+)?\{([^}]*)\}\s+from\s+'[^']*';/g,
        ),
      ].map(([, typeKeyword, names]) => ({
        isTypeOnly: !!typeKeyword,
        names: names
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean),
      }));

      const petOutputBlocks = importBlocks.filter((block) =>
        block.names.includes('PetOutput'),
      );

      // `PetOutput` is a type alias, so it must never be imported as a value.
      expect(petOutputBlocks.length).toBeGreaterThan(0);
      for (const block of petOutputBlocks) {
        expect(block.isTypeOnly).toBe(true);
      }

      // `Pet` is the actual schema object and must still import as a value.
      const petValueBlocks = importBlocks.filter(
        (block) => block.names.includes('Pet') && !block.isTypeOnly,
      );
      expect(petValueBlocks.length).toBeGreaterThan(0);
    });

    it('resolves the Output alias through the base schema file, not a missing *-output module', async () => {
      // #3968: with indexFiles false and a zod schemas output, the `PetOutput`
      // alias must import from `pet.zod` (where the alias is declared), not
      // `pet-output.zod` (a file nobody emits). The import needs `zodBaseName`
      // so `resolveSchemaImportDependencies` routes it by the base schema.
      const verb = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet', errors: 'Error' },
        }),
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: {
          type: 'zod',
          path: '/tmp/model',
        } as NormalizedOutputOptions['schemas'],
        schemaFileExtension: '.zod.ts',
        indexFiles: false,
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
      );

      const content = extraFiles[0]?.content ?? '';

      // The alias resolves through the base schema file.
      expect(content).toMatch(
        /import\s+type\s+\{[^}]*PetOutput[^}]*\}\s+from\s+'[^']*\/pet\.zod'/,
      );
      // Not through a missing `pet-output.zod` module.
      expect(content).not.toMatch(/pet-output\.zod/);
    });
  });

  it('sends a date-only path parameter as YYYY-MM-DD', () => {
    routeRegistry.set('getPetById', '/api/pets/${petId}');
    const output = createOutput();
    output.override.useDates = true;
    const [param] = createVerbOption().params;
    const dateParam = {
      ...param,
      originalSchema: { type: 'string', format: 'date' },
    };

    const header = asHeaderString(
      generateHttpResourceHeader(
        createHeaderParams({
          output,
          verbOptions: {
            getPetById: createVerbOption({
              params: [dateParam],
            }),
          },
        }),
      ),
    );

    expect(header).toMatch(
      /`\/api\/pets\/\$\{.*\.toISOString\(\)\.slice\(0, 10\).*\(petId\(\)\)\}`/,
    );
  });

  // ── urlEncodeParameters ─────────────────────────────────────────────

  describe('schema import extension follows tsconfig module', () => {
    it('appends .js to per-schema imports under module: NodeNext with indexFiles false', async () => {
      const verb = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet', errors: 'Error' },
        }),
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: '/tmp/model',
        indexFiles: false,
        tsconfig: {
          compilerOptions: { module: 'NodeNext' },
        },
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
      );

      const resourceFile = extraFiles[0];
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).toMatch(
        /from\s+['"]\.\/model\/pet\.js['"]/,
      );
    });

    it('keeps per-schema imports extensionless without tsconfig', async () => {
      const verb = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet', errors: 'Error' },
        }),
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: '/tmp/model',
        indexFiles: false,
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
      );

      const resourceFile = extraFiles[0];
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).toMatch(/from\s+['"]\.\/model\/pet['"]/);
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).not.toMatch(/from\s+['"]\.\/model\/pet\./);
    });
  });

  describe('schema import resolution', () => {
    // Mirrors the matrix in `packages/core/src/utils/schema-import-path.test.ts`.
    // Keep the two in step: together they pin that a `*.resource.ts` file
    // resolves schemas in the same way as its sibling `*.service.ts` file.
    const createSchemas = (
      overrides: Partial<{
        path: string;
        type: 'typescript' | 'zod';
        importPath: string;
        splitByTags: boolean;
      }> = {},
      // Matches the shape of `normalizeSchemasOption`: `type` and
      // `splitByTags` are always set.
    ): NormalizedOutputOptions['schemas'] =>
      ({
        path: '/libs/models/src/lib/generated/schemas',
        type: 'typescript',
        splitByTags: false,
        ...overrides,
      }) as NormalizedOutputOptions['schemas'];

    const TAG_MAP = new Map([
      ['Pet', 'pets'],
      // `'.'` is the shared sentinel: referenced by 0 or 2+ tags, stays at root.
      ['Error', '.'],
    ]);

    const generateResource = async (
      output: NormalizedOutputOptions,
      schemaTagMap?: Map<string, string>,
    ) => {
      const verb = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet', errors: 'Error' },
        }),
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: output.target,
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
        schemaTagMap,
      );

      return extraFiles[0];
    };

    const CROSS_PACKAGE_TARGET =
      '/libs/data-access/src/lib/generated/client/pets.ts';

    it.each([
      ['single', '/tmp/api.ts', {}, './api'],
      [
        'single',
        '/tmp/api.ts',
        { compilerOptions: { module: 'NodeNext' } },
        './api.js',
      ],
      ['single', '/tmp/out', {}, './pets'],
      ['split', '/tmp/api.ts', {}, './api.schemas'],
    ] as const)(
      'imports schemas in %s mode for %s with tsconfig %j from %s (#4923)',
      async (mode, target, tsconfig, specifier) => {
        const resourceFile = await generateResource(
          createOutput({ target, mode, schemas: undefined, tsconfig }),
        );

        expect(resourceFile.content).toContain(`from '${specifier}'`);
      },
    );

    it('emits the package specifier verbatim instead of a relative path', async () => {
      const resourceFile = await generateResource(
        createOutput({
          target: CROSS_PACKAGE_TARGET,
          schemas: createSchemas({ importPath: '@acme/models' }),
        }),
      );

      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).toMatch(/from\s+['"]@acme\/models['"]/);
      // The deep relative cross-package import this fix removes: it breaks
      // module-boundary lint rules in monorepos (e.g. Nx libs).
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).not.toMatch(/from\s+['"]\.\.\//);
    });

    it('returns the barrel verbatim even when schemas are split by tag', async () => {
      // `splitByTags` still emits a root index re-exporting each tag dir, so
      // the barrel covers everything and needs no tag segment.
      const resourceFile = await generateResource(
        createOutput({
          target: CROSS_PACKAGE_TARGET,
          schemas: createSchemas({
            importPath: '@acme/models',
            splitByTags: true,
          }),
        }),
        TAG_MAP,
      );

      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).toMatch(/from\s+['"]@acme\/models['"]/);
    });

    it('appends no file extension to package sub-paths when indexFiles is false', async () => {
      const resourceFile = await generateResource(
        createOutput({
          target: CROSS_PACKAGE_TARGET,
          indexFiles: false,
          schemas: createSchemas({ importPath: '@acme/models' }),
        }),
      );

      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).toMatch(
        /from\s+['"]@acme\/models\/pet['"]/,
      );
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).not.toMatch(
        /from\s+['"]@acme\/models\/pet\./,
      );
    });

    it('inserts the tag subdirectory when indexFiles is false', async () => {
      const resourceFile = await generateResource(
        createOutput({
          target: CROSS_PACKAGE_TARGET,
          indexFiles: false,
          schemas: createSchemas({
            importPath: '@acme/models',
            splitByTags: true,
          }),
        }),
        TAG_MAP,
      );

      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).toMatch(
        /from\s+['"]@acme\/models\/pets\/pet['"]/,
      );
    });

    it('still resolves a relative path when importPath is not set', async () => {
      const resourceFile = await generateResource(
        createOutput({ target: '/tmp/pets.ts', schemas: '/tmp/model' }),
      );

      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).toMatch(/from\s+['"]\.\/model['"]/);
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      expect(resourceFile?.content).not.toContain('@acme/models');
    });
  });

  describe('zod schema import deduplication', () => {
    // One schema can reach an operation twice: once as a value (the
    // response's runtime-validation schema, tagged by
    // `getHttpResourceVerbImports`) and once as type-only (a named
    // path-params type). `dedupeSchemaImports` merges the type-only entry
    // into its value twin, because a value import also serves the type
    // position.
    //
    // The merge itself is pinned by core's `schema-import-path.test.ts`
    // ("merges a type-only and a value import of one binding"). Core's
    // `generateDependency` also `unique()`s its specifiers, so this case
    // renders correctly with or without the merge. This test is an
    // integration guard on the rendered resource file, not the pin.
    it('collapses a schema imported once as a value and once as a type into a single specifier', async () => {
      const verb = createVerbOption({
        response: baseResponse({
          // Auto-detected as the runtime-validation schema (schemas.type is
          // 'zod' and runtimeValidation is on by default), so this import is
          // forced to `values: true` by `getHttpResourceVerbImports`.
          imports: [{ name: 'Pet' }],
          definition: { success: 'Pet', errors: 'Error' },
        }),
        // A named path-params prop pulls in its schema as a plain,
        // type-only import (no `values` field set). Reusing the `Pet` name
        // here reproduces the type-only + value duplicate.
        props: [
          {
            type: GetterPropType.NAMED_PATH_PARAMS,
            name: 'params',
            definition: 'params: Pet',
            implementation: 'params: Pet',
            default: false,
            required: true,
            destructured: '{ petId }',
            schema: { name: 'Pet', model: '', imports: [] },
          } as never,
        ],
      });

      const output = createOutput({
        target: '/tmp/pets.ts',
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
          splitByTags: false,
        } as NormalizedOutputOptions['schemas'],
      });

      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: output.target,
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
      );

      const resourceFile = extraFiles[0];
      // The schema import may be pretty-printed across multiple lines, so
      // isolate the `import { ... } from './schemas'` block rather than a
      // single line.
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      const schemaImportBlock = resourceFile?.content.match(
        /import\s*\{([^}]*)\}\s*from\s*['"]\.\/schemas['"];?/,
      );

      expect(schemaImportBlock).toBeDefined();
      const specifiers = schemaImportBlock?.[1]
        .split(',')
        .map((specifier) => specifier.trim())
        .filter(Boolean);

      // Exactly one `Pet` specifier, not `import { Pet, Pet } from '...'`.
      expect(specifiers?.filter((specifier) => specifier === 'Pet')).toEqual([
        'Pet',
      ]);
    });
  });

  describe('urlEncodeParameters', () => {
    const generateRetrievalHeader = (urlEncodeParameters: boolean): string => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      return generateHttpResourceHeader({
        title: 'PetService',
        isRequestOptions: true,
        isMutator: false,
        isGlobalMutator: false,
        provideIn: 'root',
        hasAwaitedType: false,
        output: createOutput({ urlEncodeParameters }),
        verbOptions: { getPetById: verbOption },
        clientImplementation: '',
      } as never);
    };

    it('encodes the signal path parameter when urlEncodeParameters is true', () => {
      const header = generateRetrievalHeader(true);

      expect(header).toContain(
        '`/api/pets/${encodeURIComponent(String(petId()))}`',
      );
      expect(header).not.toContain('`/api/pets/${petId()}`');
    });

    it('leaves the route unchanged when urlEncodeParameters is false', () => {
      const header = generateRetrievalHeader(false);

      expect(header).toContain('`/api/pets/${petId()}`');
      expect(header).not.toContain('encodeURIComponent');
    });
  });

  // ── override.angular.baseUrl (DI base-url token) ─────────────────────

  describe('override.angular.baseUrl', () => {
    const outputWithBaseUrl = (
      overrides: Partial<NormalizedOutputOptions> = {},
    ) =>
      createOutput({
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpResource'),
            baseUrl: { apiId: 'example-api' },
          },
        },
        ...overrides,
      });

    it('injects an injector-aware baseUrl const in the URL-only resource shape', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader(
        createHeaderParams({
          output: outputWithBaseUrl(),
          verbOptions: { getPetById: verbOption },
        }),
      );

      expect(header).toContain(
        'const baseUrl = options?.injector ? options.injector.get(EXAMPLE_API_BASE_URL) : inject(EXAMPLE_API_BASE_URL);',
      );
      expect(header).toContain('`${baseUrl}/api/pets/${petId()}`');
    });

    it('injects the baseUrl const in the default (body-form) resource shape', () => {
      // `search*` is retrieval-classified by name even though it's a POST
      // with a body (see `isRetrievalVerb`), landing it in the non-url-only
      // "default" resource shape.
      const searchVerb = createVerbOption({
        operationId: 'searchPets',
        operationName: 'searchPets',
        verb: 'post',
        route: '/pets/search',
        pathRoute: '/pets/search',
        body: {
          implementation: 'searchPetsBody',
          definition: 'SearchPetsBody',
          imports: [],
          schemas: [],
          originalSchema: { content: {} },
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isOptional: false,
          isBlob: false,
        },
        props: [
          {
            name: 'searchPetsBody',
            definition: 'searchPetsBody: SearchPetsBody',
            implementation: 'searchPetsBody: SearchPetsBody',
            default: false,
            required: true,
            type: GetterPropType.BODY,
          },
        ],
        params: [],
      });
      routeRegistry.set('searchPets', '/api/pets/search');

      const header = generateHttpResourceHeader(
        createHeaderParams({
          output: outputWithBaseUrl(),
          verbOptions: { searchPets: searchVerb },
        }),
      );

      expect(header).toContain(
        'const baseUrl = options?.injector ? options.injector.get(EXAMPLE_API_BASE_URL) : inject(EXAMPLE_API_BASE_URL);',
      );
      expect(header).toContain('`${baseUrl}/api/pets/search`');
    });

    it('injects the baseUrl const in the multi-content-type resource shape', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          definition: { success: 'string | Pet', errors: 'Error' },
          types: {
            success: [
              createSuccessType('string', 'text/plain'),
              createSuccessType('Pet', 'application/json'),
            ],
            errors: [],
          },
          contentTypes: ['text/plain', 'application/json'],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader(
        createHeaderParams({
          output: outputWithBaseUrl(),
          verbOptions: { getPetById: verbOption },
        }),
      );

      expect(header).toContain(
        'const baseUrl = options?.injector ? options.injector.get(EXAMPLE_API_BASE_URL) : inject(EXAMPLE_API_BASE_URL);',
      );
      expect(header).toContain('`${baseUrl}/api/pets/${petId()}`');
    });

    it('does not wrap the `${baseUrl}` prefix in encodeURIComponent when urlEncodeParameters is also set', () => {
      const verbOption = createVerbOption();
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const header = generateHttpResourceHeader(
        createHeaderParams({
          output: outputWithBaseUrl({ urlEncodeParameters: true }),
          verbOptions: { getPetById: verbOption },
        }),
      );

      expect(header).toContain(
        '`${baseUrl}/api/pets/${encodeURIComponent(String(petId()))}`',
      );
      expect(header).not.toContain('encodeURIComponent(String(baseUrl))');
    });

    it('injects a `baseUrl` field into the mutation service class shell (both mode)', () => {
      const getVerb = createVerbOption();
      const postVerb = createVerbOption({
        operationId: 'createPet',
        operationName: 'createPet',
        verb: 'post',
        route: '/pets',
        pathRoute: '/pets',
        body: {
          implementation: 'createPetBody',
          definition: 'CreatePetBody',
          imports: [],
          schemas: [],
          originalSchema: { content: {} },
          contentType: 'application/json',
          formData: '',
          formUrlEncoded: '',
          isOptional: false,
          isBlob: false,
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
        params: [],
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');
      routeRegistry.set('createPet', '/api/pets');

      const output = outputWithBaseUrl({
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('both'),
            baseUrl: { apiId: 'example-api' },
          },
        },
      });

      const header = generateHttpResourceHeader(
        createHeaderParams({
          output,
          verbOptions: { getPetById: getVerb, createPet: postVerb },
        }),
      );

      expect(header).toContain(
        'private readonly baseUrl = inject(EXAMPLE_API_BASE_URL);',
      );
    });

    it('adds the base-url token dependency to the both-mode resource extra file', async () => {
      const verb = createVerbOption();

      const output = outputWithBaseUrl({ target: '/tmp/pets.ts' });
      const context = createContextSpec(output, {
        workspace: '/tmp',
        target: '/tmp/pets.ts',
        projectName: 'pets',
      });

      const extraFiles = await generateHttpResourceExtraFiles(
        { getPetById: verb },
        output,
        context,
      );

      expect(extraFiles[0].content).toMatch(
        /import\s*\{\s*EXAMPLE_API_BASE_URL\s*\}\s*from\s+['"]\.\/pets\.base-url['"]/,
      );
    });

    it('coexists with zod runtime validation (parse hooks unaffected)', () => {
      const verbOption = createVerbOption({
        response: baseResponse({
          imports: [{ name: 'Pet' }],
        }),
      });
      routeRegistry.set('getPetById', '/api/pets/${petId}');

      const output = outputWithBaseUrl({
        schemas: { type: 'zod', path: '/tmp/schemas' } as never,
        override: {
          ...createOutput().override,
          angular: {
            ...angularOverride('httpResource', true),
            baseUrl: { apiId: 'example-api' },
          },
        },
      });

      const header = generateHttpResourceHeader(
        createHeaderParams({
          output,
          verbOptions: { getPetById: verbOption },
        }),
      );

      expect(header).toContain('`${baseUrl}/api/pets/${petId()}`');
      expect(header).toContain('parse: Pet.parse');
      expect(header).toContain(
        'const baseUrl = options?.injector ? options.injector.get(EXAMPLE_API_BASE_URL) : inject(EXAMPLE_API_BASE_URL);',
      );
    });
  });
});

describe('useDatesTransform', () => {
  beforeEach(() => {
    routeRegistry.reset();
  });

  const schemas = {
    Pet: {
      type: 'object',
      required: ['bornAt'],
      properties: {
        bornAt: { type: 'string', format: 'date-time' },
        adoptedOn: { type: 'string', format: 'date' },
      },
    },
    Litter: {
      type: 'object',
      required: ['pets'],
      properties: {
        pets: {
          type: 'array',
          items: { $ref: '#/components/schemas/Pet' },
        } as const,
      },
    },
    Tag: { type: 'object', properties: { name: { type: 'string' } } },
  } satisfies Record<string, OpenApiSchemaObject>;

  const datesOutput = (
    outputOverrides: Partial<NormalizedOutputOptions> = {},
    angular = angularOverride('httpResource'),
  ): NormalizedOutputOptions => {
    const output = createOutput(outputOverrides);
    return {
      ...output,
      override: {
        ...output.override,
        angular,
        useDates: true,
        useDatesTransform: true,
      },
    };
  };

  const zodOutput = (angular = angularOverride('httpResource')) =>
    datesOutput(
      {
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      },
      angular,
    );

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

  const petBody: GeneratorVerbOptions['body'] = {
    implementation: 'petBody',
    definition: 'Pet',
    imports: [{ name: 'Pet' }],
    schemas: [],
    originalSchema: {
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/Pet' } },
      },
    },
    contentType: 'application/json',
    formData: '',
    formUrlEncoded: '',
    isBlob: false,
    isOptional: false,
  };

  const datedVerb = (
    overrides: Partial<GeneratorVerbOptions> = {},
  ): GeneratorVerbOptions => {
    const verb = createVerbOption({ response: refResponse('Pet') });
    return {
      ...verb,
      override: { ...verb.override, useDatesTransform: true },
      ...overrides,
    };
  };

  const postVerb = (operationName: string, retrieval = false) => {
    const verb = datedVerb();
    return datedVerb({
      operationId: operationName,
      operationName,
      typeName: operationName,
      verb: Verbs.POST,
      route: '/pets',
      pathRoute: '/pets',
      body: petBody,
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
      override: retrieval
        ? {
            ...verb.override,
            operations: {
              [operationName]: {
                angular: { ...verb.override.angular, client: 'httpResource' },
              },
            },
          }
        : verb.override,
    });
  };

  const datesContext = (output: NormalizedOutputOptions) => {
    const context = createContextSpec(output);
    return { ...context, spec: { ...context.spec, components: { schemas } } };
  };

  /** Runs the per-operation builder, then the header, as the writer does. */
  const generateFile = async (
    verbOptions: GeneratorVerbOptions[],
    output = datesOutput(),
  ) => {
    const clients = await Promise.all(
      verbOptions.map(async (verbOption) =>
        generateHttpResourceClient(
          verbOption,
          createGeneratorOptions({
            route: verbOption.route,
            context: datesContext(output),
            override: output.override,
          }),
          'angular',
          output,
        ),
      ),
    );
    const clientImplementation = clients
      .map(({ implementation }) => implementation)
      .join('\n');
    const header = asHeaderString(
      generateHttpResourceHeader(
        createHeaderParams({
          output,
          verbOptions: Object.fromEntries(
            verbOptions.map((verbOption) => [
              verbOption.operationId,
              verbOption,
            ]),
          ),
          clientImplementation,
        }),
      ),
    );
    return { clients, clientImplementation, header };
  };

  it('returns the helpers as the operation code, without its doc comment', async () => {
    const { clients } = await generateFile([datedVerb()]);

    expect(clients[0].implementation).toContain(
      'const deserializeGetPetByIdResponse = (data: Pet): Pet => {',
    );
    expect(clients[0].implementation).toContain(
      "data.bornAt = typeof data.bornAt === 'string' ? new Date(data.bornAt) : data.bornAt;",
    );
    expect(clients[0].docComment).toBe('');
  });

  it('converts the response in the resource parse option', async () => {
    const { header } = await generateFile([datedVerb()]);

    expect(header).toContain(
      'parse: (raw: unknown) => deserializeGetPetByIdResponse(raw as Pet)',
    );
    // The generated parse replaces the caller's.
    expect(header).toContain(
      'options?: OrvalHttpResourceOptions<Pet, unknown, true>',
    );
  });

  // Nullability of the array items does not make the response itself
  // nullable: a bodyless 204 still answers `undefined`, and a JSON `null`
  // body is not a valid array, so the guard must swallow both (#5053).
  it('does not treat nullable array items as a nullable response beside a 204', async () => {
    const output = datesOutput();
    const context = datesContext(output);
    const verb = datedVerb({
      operationId: 'listPets',
      operationName: 'listPets',
      typeName: 'listPets',
      route: '/pets',
      params: [],
      props: [],
      response: getResponse({
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: {
                    anyOf: [
                      { $ref: '#/components/schemas/Pet' },
                      { type: 'null' },
                      { $ref: '#/components/schemas/Tag' },
                    ],
                  },
                },
              },
            },
          },
          '204': { description: 'empty' },
        },
        operationName: 'listPets',
        context,
        resolveRepresentations: true,
      }),
    });

    const { header } = await generateFile([verb], output);

    expect(header).toContain('raw == null ? undefined');
    expect(header).not.toContain('raw === undefined');
  });

  // The JSON branch of a referenced multi-media response gets its own
  // deserializer; the alias-wide one would redeclare the same name (#5053).
  it('declares one deserializer for a referenced multi-media response', async () => {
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
      operationId: 'readRef',
      operationName: 'readRef',
      typeName: 'readRef',
      route: '/ref',
      params: [],
      props: [],
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'readRef',
        context,
        resolveRepresentations: true,
      }),
    });

    const { clientImplementation, header } = await generateFile([verb], output);

    expect(
      clientImplementation.match(/const deserializeReadRefResponse = /g),
    ).toHaveLength(1);
    expect(header).toContain(
      'parse: (raw: unknown) => deserializeReadRefResponse(raw as PetSchema)',
    );
    expect(header).toContain("accept: 'text/plain'");
  });

  // A schema-less JSON sibling in another media type must not suppress
  // the selected branch's deserializer (#5053).
  it('converts dates beside a schema-less problem+json sibling', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = { schemas };
    const verb = datedVerb({
      operationId: 'readPet',
      operationName: 'readPet',
      typeName: 'readPet',
      route: '/pet',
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
          '201': {
            description: 'created',
            content: { 'application/problem+json': {} },
          },
        },
        operationName: 'readPet',
        context,
        resolveRepresentations: true,
      }),
    });

    const { clientImplementation, header } = await generateFile([verb], output);

    expect(clientImplementation).toContain(
      'const deserializeReadPetResponse = ',
    );
    expect(clientImplementation).toContain('new Date(data.bornAt)');
    expect(header).toContain('deserializeReadPetResponse');
  });

  // Media type names are case-insensitive, so a schema-less
  // `Application/JSON` sibling still suppresses conversion (#5053).
  it('leaves out a deserializer beside a schema-less Application/JSON sibling', async () => {
    const output = datesOutput();
    const context = createContextSpec(output);
    context.spec.components = { schemas };
    const verb = datedVerb({
      operationId: 'readPet',
      operationName: 'readPet',
      typeName: 'readPet',
      route: '/pet',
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
          '201': {
            description: 'created',
            content: { 'Application/JSON': {} },
          },
        },
        operationName: 'readPet',
        context,
        resolveRepresentations: true,
      }),
    });

    const { clientImplementation } = await generateFile([verb], output);

    expect(clientImplementation).not.toContain('deserializeReadPetResponse');
    expect(clientImplementation).not.toContain('new Date(data.bornAt)');
  });

  // The schema is named only by the referenced response, so its value
  // import has to come from the JSON branch, not the alias (#5053).
  it.each([
    ['a named schema', { $ref: '#/components/schemas/Pet' }, 'PetSchema.parse'],
    [
      'an array of a named schema',
      { type: 'array', items: { $ref: '#/components/schemas/Pet' } } as const,
      'zod.array(PetSchema).parse',
    ],
  ])(
    'imports the branch schema of a referenced response with %s under Zod',
    async (_label, schema, parse) => {
      const output = zodOutput();
      const context = createContextSpec(output);
      context.spec.components = {
        schemas,
        responses: {
          Report: {
            description: 'ok',
            content: {
              'application/json': { schema },
              'text/plain': { schema: { type: 'string' } },
            },
          },
        },
      };
      const verb = datedVerb({
        operationId: 'readRef',
        operationName: 'readRef',
        typeName: 'readRef',
        route: '/ref',
        params: [],
        props: [],
        response: getResponse({
          responses: { '200': { $ref: '#/components/responses/Report' } },
          operationName: 'readRef',
          context,
          resolveRepresentations: true,
        }),
      });

      const { clients, header } = await generateFile([verb], output);

      expect(header).toContain(parse);
      expect(clients[0].imports).toContainEqual(
        expect.objectContaining({ name: 'PetSchema', values: true }),
      );
      if (parse.startsWith('zod.')) {
        expect(clients[0].imports).toContainEqual(
          expect.objectContaining({ name: 'zod', values: true }),
        );
      }
    },
  );

  // The alias union would strip the inline branch's fields (#5053).
  it('does not parse an inline JSON branch beside a named one', () => {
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
    const verb = createVerbOption({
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
      override: {
        ...createVerbOption().override,
        angular: output.override.angular,
      } as GeneratorVerbOptions['override'],
    });
    const header = generateHttpResourceHeader({
      title: 'PetService',
      isRequestOptions: true,
      isMutator: false,
      isGlobalMutator: false,
      provideIn: 'root',
      hasAwaitedType: false,
      output,
      verbOptions: { readRef: verb },
      clientImplementation: '',
    } as never);
    expect(header).toContain('parse: PetSchema.parse');
    expect(header).not.toContain('ReportResponse.parse');
  });

  // A mutation in httpResource mode dispatches on accept too (#5053).
  it('passes accept to the deserializer in a mutation', async () => {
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
            'application/vnd.full+json': {
              schema: {
                type: 'object',
                properties: {
                  seenAt: { type: 'string', format: 'date-time' },
                },
              },
            },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    };
    const verb = {
      ...postVerb('createReport'),
      response: getResponse({
        responses: { '200': { $ref: '#/components/responses/Report' } },
        operationName: 'createReport',
        context,
        resolveRepresentations: true,
      }),
    };
    const { header } = await generateFile([verb], output);
    expect(header).toContain(
      'deserializeCreateReportResponse(data as ReportResponse, accept)',
    );
  });

  it('parses an inline JSON branch beside a binary type with the alias', () => {
    const output = zodOutput();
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
                properties: { name: { type: 'string' } },
              },
            },
            'image/png': { schema: { type: 'string', format: 'binary' } },
          },
        },
      },
    };
    const verb = createVerbOption({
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
      override: {
        ...createVerbOption().override,
        angular: output.override.angular,
      } as GeneratorVerbOptions['override'],
    });
    const header = generateHttpResourceHeader({
      title: 'PetService',
      isRequestOptions: true,
      isMutator: false,
      isGlobalMutator: false,
      provideIn: 'root',
      hasAwaitedType: false,
      output,
      verbOptions: { readRef: verb },
      clientImplementation: '',
    } as never);
    expect(header).toContain('parse: ReportResponse.parse');
  });

  // Without a JSON media type the fallback serves the declared branches,
  // so it is typed with their union, not the unimported alias (#5053).
  it.each([
    ['without a bodyless status', {}, 'Blob | string'],
    ['next to a bodyless status', { '204': { description: 'empty' } }, 'void'],
  ])(
    'types the fallback of a JSON-less referenced response %s',
    async (_label, extra, overall) => {
      const output = datesOutput();
      const context = createContextSpec(output);
      context.spec.components = {
        schemas,
        responses: {
          Report: {
            description: 'ok',
            content: {
              'image/png': { schema: { type: 'string', format: 'binary' } },
              'text/plain': { schema: { type: 'string' } },
            },
          },
        },
      };
      const verb = datedVerb({
        operationId: 'readRef',
        operationName: 'readRef',
        typeName: 'readRef',
        route: '/ref',
        params: [],
        props: [],
        response: getResponse({
          responses: {
            '200': { $ref: '#/components/responses/Report' },
            ...extra,
          },
          operationName: 'readRef',
          context,
          resolveRepresentations: true,
        }),
      });

      const { header } = await generateFile([verb], output);

      expect(header).not.toContain('httpResource<ReportResponse>');
      expect(header).toContain(`httpResource<${overall}>`);
    },
  );

  it('generates nothing for a response without dates', async () => {
    const { clients, header } = await generateFile([
      datedVerb({ response: refResponse('Tag') }),
    ]);

    expect(clients[0].implementation).toBe('\n');
    expect(header).not.toContain('deserialize');
    expect(header).not.toContain('parse:');
    expect(header).toContain(
      'options?: OrvalHttpResourceOptions<Tag, unknown>',
    );
  });

  it.each(['200', 'default'])(
    'converts dates before Zod parses a %s response',
    async (key) => {
      const verb = datedVerb();
      if (key === 'default') {
        const { success } = verb.response.types;
        verb.response.types = { success: [], errors: [{ ...success[0], key }] };
      }
      const { header } = await generateFile([verb], zodOutput());

      expect(header).toContain(
        'parse: (raw: unknown) => Pet.parse(deserializeGetPetByIdResponse(raw as Pet))',
      );
    },
  );

  it('logs and re-throws after converting under the both strategy', async () => {
    const angular = angularOverride('httpResource');
    const { header } = await generateFile(
      [datedVerb()],
      zodOutput({
        ...angular,
        runtimeValidation: { enabled: true, strategy: 'both' },
      }),
    );

    expect(header).toContain(
      "parse: (raw: unknown) => (() => { const result = Pet.safeParse(deserializeGetPetByIdResponse(raw as Pet)); if (!result.success) { console.error('[orval] getPetById response validation failed', result.error); throw result.error; } return result.data; })()",
    );
  });

  it('serializes the body of a retrieval', async () => {
    const { header } = await generateFile([postVerb('searchPets', true)]);

    expect(header).toContain('body: serializeSearchPetsRequest(petBody()!)');
  });

  it('calls a helper numbered past a parameter of the same name', async () => {
    const verb = datedVerb();
    const param = 'deserializeGetPetByIdResponse';
    const { header } = await generateFile([
      {
        ...verb,
        params: [{ ...verb.params[0], name: param }],
        props: [
          {
            ...verb.props[0],
            name: param,
            definition: `${param}: string`,
            implementation: `${param}: string`,
          },
        ],
      },
    ]);

    expect(header).toContain(
      'parse: (raw: unknown) => deserializeGetPetByIdResponse2(raw as Pet)',
    );
  });

  it('converts both directions of a mutation method', async () => {
    const { header } = await generateFile([postVerb('createPet')]);

    expect(header).toMatch(/`\/pets`,\s*serializeCreatePetRequest\(petBody\),/);
    expect(header).toContain(
      '.pipe(map(data => deserializeCreatePetResponse(data as Pet) as TData))',
    );
    expect(header).toContain(
      'event.clone({ body: deserializeCreatePetResponse(event.body as Pet) as TData })',
    );
  });

  it('imports HttpResponse as a value for a mutation that narrows events', async () => {
    const { clients } = await generateFile([postVerb('createPet')]);

    expect(clients[0].imports).toContainEqual(
      expect.objectContaining({ name: 'HttpResponse', values: true }),
    );
  });

  describe('several response media types (#4940)', () => {
    const successRef = (name: string, contentType: string) => ({
      ...createSuccessType(name, contentType),
      originalSchema: { $ref: `#/components/schemas/${name}` },
      isRef: true,
    });
    const text = createSuccessType('string', 'text/plain');
    const multiVerb = (
      success: ResReqTypesValue[],
      overrides: Partial<GeneratorVerbOptions> = {},
      isBlob = false,
    ) =>
      datedVerb({
        response: baseResponse({
          imports: [{ name: 'Pet' }, { name: 'Litter' }, { name: 'Tag' }],
          definition: {
            success: [...new Set(success.map(({ value }) => value))].join(
              ' | ',
            ),
            errors: 'Error',
          },
          types: { success, errors: [] },
          contentTypes: success.map(({ contentType }) => contentType),
          isBlob,
        }),
        ...overrides,
      });
    const countParses = (header: string) => header.split('parse:').length - 1;

    it('converts only the JSON branch', async () => {
      const { header, clientImplementation } = await generateFile([
        multiVerb([successRef('Pet', 'application/json'), text]),
      ]);

      expect(clientImplementation).toContain(
        'const deserializeGetPetByIdResponse = (data: Pet): Pet => {',
      );
      const parse =
        'parse: (raw: unknown) => deserializeGetPetByIdResponse(raw as Pet)';
      // The JSON branch and the fallback, which serves the default `accept`.
      expect(header.split(parse)).toHaveLength(3);
      expect(countParses(header)).toBe(2);
    });

    it('leaves a text type with json in a parameter to the text branch', async () => {
      const { header, clientImplementation } = await generateFile(
        [
          multiVerb([
            successRef('Pet', 'application/json'),
            successRef('Litter', 'text/plain; profile=json'),
          ]),
        ],
        zodOutput(),
      );

      expect(clientImplementation.match(/const deserialize/g)).toHaveLength(1);
      expect(header).toContain(
        "if ((accept.split(';')[0] ?? '').includes('json')) {",
      );
      expect(header).toMatch(
        /startsWith\('text\/'\)[^{]*\{\s*return httpResource\.text<string>/,
      );
      expect(header).not.toContain('Litter.parse');
    });

    it('omits `parse` from the options of the JSON branch only', async () => {
      const verb = multiVerb([successRef('Pet', 'application/json'), text]);

      const { header } = await generateFile([verb]);
      expect(header).toContain(
        'options?: OrvalHttpResourceOptions<Pet, unknown, true>): ',
      );
      expect(header).toContain(
        'options?: OrvalHttpResourceOptions<string, string>): ',
      );

      const { header: zodHeader } = await generateFile([verb], zodOutput());
      expect(zodHeader).toContain(
        'options?: OrvalHttpResourceOptions<PetOutput, unknown, true>): ',
      );
      expect(zodHeader).toContain(
        'options?: OrvalHttpResourceOptions<string, string, false>): ',
      );
    });

    it('converts JSON next to a binary media type', async () => {
      const { header } = await generateFile([
        multiVerb(
          [
            successRef('Pet', 'application/json'),
            createSuccessType('Blob', 'application/pdf'),
          ],
          {},
          true,
        ),
      ]);

      expect(header).toContain('deserializeGetPetByIdResponse(raw as Pet)');
    });

    it('gives each JSON media type the deserializer of its own type', async () => {
      const { header, clientImplementation } = await generateFile(
        [
          multiVerb([
            successRef('Pet', 'application/json'),
            successRef('Litter', 'application/vnd.api+json'),
          ]),
        ],
        zodOutput(),
      );

      expect(clientImplementation).toContain(
        'const deserializeGetPetByIdResponse2 = (data: Litter): Litter => {',
      );
      expect(header).toMatch(
        /accept === 'application\/json'\) \{[^}]*parse: \(raw: unknown\) => Pet\.parse\(deserializeGetPetByIdResponse\(raw as Pet\)\)/,
      );
      expect(header).toMatch(
        /accept === 'application\/vnd\.api\+json'\) \{[^}]*parse: \(raw: unknown\) => Litter\.parse\(deserializeGetPetByIdResponse2\(raw as Litter\)\)/,
      );
    });

    it('shares the deserializer and the branch of one schema', async () => {
      const { header, clientImplementation } = await generateFile([
        multiVerb([
          successRef('Pet', 'application/json'),
          successRef('Pet', 'application/vnd.api+json'),
        ]),
      ]);

      expect(clientImplementation.match(/const deserialize/g)).toHaveLength(1);
      expect(header).toContain("accept.includes('json')");
      expect(header).not.toContain('accept ===');
    });

    it('declares nothing for a JSON media type without dates', async () => {
      const { header, clientImplementation } = await generateFile([
        multiVerb([
          successRef('Tag', 'application/json'),
          successRef('Pet', 'application/vnd.api+json'),
        ]),
      ]);

      expect(clientImplementation.match(/const deserialize/g)).toHaveLength(1);
      expect(countParses(header)).toBe(1);
      expect(header).toContain('deserializeGetPetByIdResponse2(raw as Pet)');
    });

    it('converts the types of every status that shares the media type', async () => {
      const { header, clientImplementation } = await generateFile([
        multiVerb([
          successRef('Pet', 'application/json'),
          { ...successRef('Litter', 'application/json'), key: '201' },
          text,
        ]),
      ]);

      expect(clientImplementation).toContain(
        'const deserializeGetPetByIdResponse = (data: Pet | Litter): Pet | Litter => {',
      );
      expect(header).toContain('deserializeGetPetByIdResponse(raw as Pet)');
    });

    it('numbers a helper past the parameters and the mutator', async () => {
      const verb = datedVerb();
      const param = 'deserializeGetPetByIdResponse';
      const { header, clientImplementation } = await generateFile([
        multiVerb(
          [
            successRef('Pet', 'application/json'),
            successRef('Litter', 'application/vnd.api+json'),
          ],
          {
            params: [{ ...verb.params[0], name: param }],
            props: [
              {
                ...verb.props[0],
                name: param,
                definition: `${param}: string`,
                implementation: `${param}: string`,
              },
            ],
            mutator: {
              name: `${param}2`,
              path: './mutator',
              default: false,
              hasErrorType: false,
              errorTypeName: 'ErrorType',
              hasSecondArg: false,
              hasThirdArg: false,
              isHook: false,
            },
          },
        ),
      ]);

      expect(clientImplementation).toContain(`const ${param}3 = (data: Pet)`);
      expect(clientImplementation).toContain(
        `const ${param}4 = (data: Litter)`,
      );
      expect(header).toContain(`${param}3(raw as Pet)`);
      expect(header).toContain(`${param}4(raw as Litter)`);
    });

    it('declares the helpers in a both-mode resource file', async () => {
      const output = datesOutput(
        { target: '/tmp/pets.ts' },
        angularOverride('both'),
      );
      const [file] = await generateHttpResourceExtraFiles(
        {
          getPetById: multiVerb([successRef('Pet', 'application/json'), text]),
        },
        output,
        datesContext(output),
      );

      expect(file.content).toContain(
        'const deserializeGetPetByIdResponse = (data: Pet): Pet => {',
      );
      expect(file.content).toContain(
        'deserializeGetPetByIdResponse(raw as Pet)',
      );
    });
  });

  it('declares the helpers of a both-mode resource file there', async () => {
    const output = datesOutput(
      { target: '/tmp/pets.ts' },
      angularOverride('both'),
    );
    const [file] = await generateHttpResourceExtraFiles(
      { getPetById: datedVerb() },
      output,
      datesContext(output),
    );

    expect(file.content).toContain(
      'parse: (raw: unknown) => deserializeGetPetByIdResponse(raw as Pet)',
    );
    expect(file.content).toContain(
      'const deserializeGetPetByIdResponse = (data: Pet): Pet => {',
    );
  });

  it.each([
    ['single', '../helpers'],
    ['tags-split', '../../helpers'],
  ] as const)(
    'imports the runtime baseUrl in a both-mode resource file (%s)',
    async (mode, importPath) => {
      const output = datesOutput(
        {
          target: '/tmp/endpoints.ts',
          mode,
          baseUrl: {
            runtime: 'apiBase',
            imports: [{ name: 'apiBase', importPath: '../helpers' }],
          },
        },
        angularOverride('both'),
      );
      const [file] = await generateHttpResourceExtraFiles(
        { getPetById: datedVerb({ tags: ['pets'] }) },
        output,
        datesContext(output),
      );

      expect(file.content).toContain('${apiBase}/pets/');
      expect(file.content).toMatch(
        new RegExp(String.raw`import \{\s*apiBase\s*\} from '${importPath}';`),
      );
    },
  );

  it('resolves a relative formatType import from a tags-split resource file', async () => {
    const base = datesOutput(
      { target: '/tmp/endpoints.ts', mode: 'tags-split' },
      angularOverride('both'),
    );
    const output = {
      ...base,
      override: {
        ...base.override,
        formatType: {
          'date-time': {
            type: 'Dayjs',
            decode: 'toDayjs',
            decodeImport: { name: 'toDayjs', importPath: '../lib/dates' },
          },
        },
      },
    };
    const [file] = await generateHttpResourceExtraFiles(
      { getPetById: datedVerb({ tags: ['pets'] }) },
      output,
      datesContext(output),
    );

    expect(file.path).toBe('/tmp/pets/pets.resource.ts');
    expect(file.content).toMatch(
      /import \{\s*toDayjs\s*\} from '\.\.\/\.\.\/lib\/dates';/,
    );
  });
});

describe('responses without content (#4974)', () => {
  const generate = (
    content: NonNullable<OpenApiResponseObject['content']>,
    output = createOutput(),
  ) =>
    asHeaderString(
      generateHttpResourceHeader(
        createHeaderParams({
          output,
          verbOptions: {
            readX: createVerbOption({
              operationName: 'readX',
              params: [],
              props: [],
              response: getResponse({
                responses: {
                  '200': { description: 'ok', content },
                  '204': { description: 'empty' },
                },
                operationName: 'readX',
                context: createTestContextSpec({
                  spec: {
                    components: { schemas: { Name: { type: 'string' } } },
                  },
                  override: { formatType: { raw: { type: 'string' } } },
                }),
              }),
            }),
          },
        }),
      ),
    );

  it.each<
    [string, NonNullable<OpenApiResponseObject['content']>[string], string]
  >([
    [
      'text/plain',
      { schema: { type: 'string' } },
      'httpResource.text<string | void>(',
    ],
    ['image/png', {}, 'httpResource.blob<Blob | void>('],
    ['application/zip', {}, 'httpResource.blob<Blob | void>('],
    ['application/pdf', {}, 'httpResource.arrayBuffer<ArrayBuffer | void>('],
    [
      'application/octet-stream',
      {},
      'httpResource.arrayBuffer<ArrayBuffer | void>(',
    ],
  ])('generates no accept for %s and a 204', (mediaType, content, call) => {
    const header = generate({ [mediaType]: content });

    expect(header).not.toContain('ReadXAccept');
    expect(header).not.toContain('accept:');
    expect(header).toContain(call);
  });

  // Orval parses no text or binary body, so the caller can.
  it.each([
    ['text/plain', { schema: { type: 'string' } }, 'string | void, string'],
    ['application/pdf', {}, 'ArrayBuffer | void, ArrayBuffer'],
  ] as const)(
    'accepts a parse option for %s and a 204 with Zod schemas',
    (mediaType, content, types) => {
      const output = createOutput({
        schemas: {
          type: 'zod',
          path: '/tmp/schemas',
        } as NormalizedOutputOptions['schemas'],
      });
      const header = generate({ [mediaType]: content }, output);

      expect(header).toContain(
        `options?: OrvalHttpResourceOptions<${types}, false>)`,
      );
      expect(header).not.toContain(`<${types}, true>`);
    },
  );

  // `httpResource.text` returns a string, which is not assignable to a branded
  // type.
  it.each([
    [false, 'Name | void'],
    [true, 'string | void'],
  ])(
    'types a named string with useBrandedTypes %s as %s',
    (useBrandedTypes, valueType) => {
      const output = createOutput();
      output.override.useBrandedTypes = useBrandedTypes;
      const header = generate(
        { 'text/plain': { schema: { $ref: '#/components/schemas/Name' } } },
        output,
      );

      expect(header).toContain(`httpResource.text<${valueType}>(`);
      expect(header).toContain(
        `options?: OrvalHttpResourceOptions<${valueType}, string>)`,
      );
    },
  );

  it('keeps the accept of binary text with a format mapped to string', () => {
    const header = generate({
      'text/plain': {
        schema: {
          type: 'string',
          format: 'raw',
          contentMediaType: 'application/octet-stream',
        },
      },
    });

    expect(header).toContain("accept: ReadXAccept = 'application/json'");
    expect(header).toContain('httpResource.text<string>(');
  });

  it('keeps the application/json fallback for text, an image and a 204', () => {
    const header = generate({
      'text/plain': { schema: { type: 'string' } },
      'image/png': {},
    });

    expect(header).toContain("accept: ReadXAccept = 'application/json'");
    expect(header).toContain(
      '): HttpResourceRef<string | Blob | void | undefined> {',
    );
    expect(header).toContain('return httpResource<void>(buildRequest,');
  });

  it('keeps the application/json accept for vendor JSON, text and a 204', () => {
    const header = generate({
      'application/vnd.test+json': { schema: { type: 'integer' } },
      'text/plain': { schema: { type: 'string' } },
    });

    expect(header).toContain(
      "accept: ReadXAccept = 'application/vnd.test+json'",
    );
    expect(header).toContain('return httpResource<number>(buildRequest,');
    expect(header).toContain('return httpResource<void>(buildRequest,');
  });
});
