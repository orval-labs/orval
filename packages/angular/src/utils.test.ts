import type {
  GeneratorVerbOptions,
  ResReqTypesValue,
  Verbs,
} from '@orval/core';
import { GetterPropType } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { createTestContextSpec } from '../../core/src/test-utils';
import {
  buildAcceptJsonCondition,
  buildAcceptTextCondition,
  buildServiceClassOpen,
  createRouteRegistry,
  generateAngularTitle,
  getDefaultSuccessType,
  getRelevantVerbOptionsForTag,
  getSchemaOutputTypeRef,
  hasGatedObjectQueryParamStrategies,
  isJsonContentType,
  isMutationVerb,
  isPrimitiveType,
  isRetrievalVerb,
  isZodSchemaOutput,
} from './utils';

// ---------------------------------------------------------------------------
// generateAngularTitle
// ---------------------------------------------------------------------------

describe('generateAngularTitle', () => {
  it('pascal-cases a simple title and appends Service', () => {
    expect(generateAngularTitle('pet')).toBe('PetService');
  });

  it('handles multi-word titles', () => {
    expect(generateAngularTitle('pet store')).toBe('PetstoreService');
  });

  it('handles already pascal-cased titles', () => {
    expect(generateAngularTitle('PetStore')).toBe('PetStoreService');
  });
});

// ---------------------------------------------------------------------------
// isRetrievalVerb / isMutationVerb
// ---------------------------------------------------------------------------

describe('isRetrievalVerb', () => {
  it('returns true for GET regardless of operationName', () => {
    expect(isRetrievalVerb('get' as Verbs)).toBe(true);
    expect(isRetrievalVerb('get' as Verbs, 'deletePet')).toBe(true);
  });

  it.each([
    'searchPets',
    'listPets',
    'findPet',
    'queryUsers',
    'getPetById',
    'fetchOrders',
    'lookupAddress',
    'filterOrders',
  ])('returns true for POST with retrieval name "%s"', (operationName) => {
    expect(isRetrievalVerb('post' as Verbs, operationName)).toBe(true);
  });

  it.each([
    'SearchPets',
    'SEARCH_PETS',
    'ListAllItems',
    'FindByName',
    'GetUser',
    'FetchData',
    'LookupRecord',
    'QueryResults',
  ])('is case-insensitive for retrieval prefix "%s"', (operationName) => {
    expect(isRetrievalVerb('post' as Verbs, operationName)).toBe(true);
  });

  it.each(['createPet', 'updateUser', 'deletePet', 'postMessage', 'sendEmail'])(
    'returns false for POST with mutation name "%s"',
    (operationName) => {
      expect(isRetrievalVerb('post' as Verbs, operationName)).toBe(false);
    },
  );

  it.each(['search', 'list_pets', 'find-pet', 'get2faStatus'])(
    'returns true for POST when the prefix is a whole word in "%s"',
    (operationName) => {
      expect(isRetrievalVerb('post' as Verbs, operationName)).toBe(true);
    },
  );

  it.each(['listenForEvents', 'ListenForEvents', 'getaway', 'filterable'])(
    'returns false for POST when the prefix is only part of a word in "%s"',
    (operationName) => {
      expect(isRetrievalVerb('post' as Verbs, operationName)).toBe(false);
    },
  );

  it('returns false for POST without operationName', () => {
    expect(isRetrievalVerb('post' as Verbs)).toBe(false);
  });

  it.each(['put', 'patch', 'delete', 'head', 'options'] as Verbs[])(
    'returns false for %s verb',
    (verb) => {
      expect(isRetrievalVerb(verb)).toBe(false);
    },
  );

  describe('per-operation clientOverride', () => {
    it('httpResource override forces POST mutation to be retrieval', () => {
      expect(
        isRetrievalVerb('post' as Verbs, 'createPet', 'httpResource'),
      ).toBe(true);
    });

    it('httpClient override forces GET to be mutation', () => {
      expect(isRetrievalVerb('get' as Verbs, 'getPetById', 'httpClient')).toBe(
        false,
      );
    });

    it('httpClient override forces POST retrieval-name to be mutation', () => {
      expect(isRetrievalVerb('post' as Verbs, 'searchPets', 'httpClient')).toBe(
        false,
      );
    });

    it('httpResource override forces PUT to be retrieval', () => {
      expect(isRetrievalVerb('put' as Verbs, 'updatePet', 'httpResource')).toBe(
        true,
      );
    });

    it('both override falls through to default heuristic', () => {
      expect(isRetrievalVerb('get' as Verbs, 'getPet', 'both')).toBe(true);
      expect(isRetrievalVerb('post' as Verbs, 'createPet', 'both')).toBe(false);
    });

    it('undefined override falls through to default heuristic', () => {
      expect(isRetrievalVerb('post' as Verbs, 'searchPets')).toBe(true);
      expect(isRetrievalVerb('post' as Verbs, 'createPet')).toBe(false);
    });
  });
});

describe('isMutationVerb', () => {
  it('is the inverse of isRetrievalVerb', () => {
    expect(isMutationVerb('get' as Verbs)).toBe(false);
    expect(isMutationVerb('post' as Verbs, 'createPet')).toBe(true);
    expect(isMutationVerb('post' as Verbs, 'searchPets')).toBe(false);
    expect(isMutationVerb('put' as Verbs)).toBe(true);
    expect(isMutationVerb('patch' as Verbs)).toBe(true);
    expect(isMutationVerb('delete' as Verbs)).toBe(true);
  });

  it('respects clientOverride', () => {
    expect(isMutationVerb('get' as Verbs, 'getPet', 'httpClient')).toBe(true);
    expect(isMutationVerb('post' as Verbs, 'createPet', 'httpResource')).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// buildServiceClassOpen
// ---------------------------------------------------------------------------

describe('buildServiceClassOpen', () => {
  it('emits filterParams when a global mutator handles query parameters', () => {
    const result = buildServiceClassOpen({
      title: 'PetsService',
      isRequestOptions: true,
      isMutator: true,
      isGlobalMutator: true,
      provideIn: 'root',
      hasQueryParams: true,
    });

    expect(result).toContain('function filterParams');
    expect(result).toContain('export class PetsService');
  });

  it('qualifies Record next to a schema of that name', () => {
    const options = {
      title: 'PetsService',
      isRequestOptions: true,
      isMutator: false,
      isGlobalMutator: false,
      provideIn: 'root',
      hasQueryParams: true,
    };
    const context = createTestContextSpec({
      spec: { components: { schemas: { Record: { type: 'object' } } } },
    });

    expect(buildServiceClassOpen({ ...options, context })).not.toMatch(
      /(?<!\.)\bRecord</,
    );
    expect(buildServiceClassOpen(options)).not.toContain('globalThis.Record');
  });

  it('omits filterParams when no operation has query parameters', () => {
    const result = buildServiceClassOpen({
      title: 'PetsService',
      isRequestOptions: true,
      isMutator: true,
      isGlobalMutator: true,
      provideIn: 'root',
      hasQueryParams: false,
    });

    expect(result).not.toContain('function filterParams');
  });
});

// ---------------------------------------------------------------------------
// createRouteRegistry
// ---------------------------------------------------------------------------

describe('createRouteRegistry', () => {
  it('stores and retrieves routes', () => {
    const registry = createRouteRegistry();
    registry.set('getPetById', '/api/pets/${petId}');
    expect(registry.get('getPetById', '/fallback')).toBe('/api/pets/${petId}');
  });

  it('returns fallback for unknown operations', () => {
    const registry = createRouteRegistry();
    expect(registry.get('unknown', '/fallback')).toBe('/fallback');
  });

  it('clears all entries on reset', () => {
    const registry = createRouteRegistry();
    registry.set('getPetById', '/api/pets/${petId}');
    registry.reset();
    expect(registry.get('getPetById', '/fallback')).toBe('/fallback');
  });

  it('overwrites existing routes', () => {
    const registry = createRouteRegistry();
    registry.set('getPetById', '/v1/pets/${petId}');
    registry.set('getPetById', '/v2/pets/${petId}');
    expect(registry.get('getPetById', '/fallback')).toBe('/v2/pets/${petId}');
  });
});

// ---------------------------------------------------------------------------
// getDefaultSuccessType
// ---------------------------------------------------------------------------

describe('getDefaultSuccessType', () => {
  const makeType = (value: string, contentType: string): ResReqTypesValue =>
    ({
      value,
      contentType,
      key: '200',
      type: 'object',
      isEnum: false,
      hasReadonlyProps: false,
      imports: [],
      schemas: [],
      isRef: false,
      dependencies: [],
    }) as ResReqTypesValue;

  it('returns the single content type when there is only one', () => {
    const result = getDefaultSuccessType(
      [makeType('Pet', 'application/json')],
      'unknown',
    );
    expect(result.contentType).toBe('application/json');
    expect(result.value).toBe('Pet');
  });

  it('falls back to application/json when no content types exist', () => {
    const result = getDefaultSuccessType(
      [{ ...makeType('Pet', ''), contentType: '' }],
      'Pet',
    );
    expect(result.contentType).toBe('application/json');
  });

  it('prefers application/json when multiple content types include json', () => {
    const result = getDefaultSuccessType(
      [
        makeType('string', 'text/plain'),
        makeType('Pet', 'application/json'),
        makeType('Pet', 'application/xml'),
      ],
      'unknown',
    );
    expect(result.contentType).toBe('application/json');
    expect(result.value).toBe('Pet');
  });

  it('uses fallback value when no matching type is found', () => {
    const result = getDefaultSuccessType([], 'FallbackType');
    expect(result.value).toBe('FallbackType');
  });
});

// ---------------------------------------------------------------------------
// isPrimitiveType
// ---------------------------------------------------------------------------

describe('isPrimitiveType', () => {
  it.each(['string', 'number', 'boolean', 'void', 'unknown'])(
    'returns true for primitive "%s"',
    (t) => {
      expect(isPrimitiveType(t)).toBe(true);
    },
  );

  it.each(['Pet', 'object', 'array', 'null', ''])(
    'returns false for non-primitive "%s"',
    (t) => {
      expect(isPrimitiveType(t)).toBe(false);
    },
  );

  it('returns false for undefined', () => {
    const value = undefined as string | undefined;
    expect(isPrimitiveType(value)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getSchemaOutputTypeRef
// ---------------------------------------------------------------------------

describe('getSchemaOutputTypeRef', () => {
  it('appends Output to the type name', () => {
    expect(getSchemaOutputTypeRef('Pet')).toBe('PetOutput');
  });

  it('handles already-suffixed names', () => {
    expect(getSchemaOutputTypeRef('PetOutput')).toBe('PetOutputOutput');
  });
});

// ---------------------------------------------------------------------------
// isZodSchemaOutput
// ---------------------------------------------------------------------------

describe('isZodSchemaOutput', () => {
  const makeOutput = (schemas: unknown) =>
    ({ schemas }) as Parameters<typeof isZodSchemaOutput>[0];

  it('returns true when schemas.type is "zod"', () => {
    expect(isZodSchemaOutput(makeOutput({ type: 'zod' }))).toBe(true);
  });

  it('returns false when schemas.type is not "zod"', () => {
    expect(isZodSchemaOutput(makeOutput({ type: 'ts' }))).toBe(false);
  });

  it('returns false when schemas is a string path', () => {
    expect(isZodSchemaOutput(makeOutput('/tmp/schemas'))).toBe(false);
  });

  it('returns false when schemas is undefined', () => {
    const value = undefined as unknown;
    expect(isZodSchemaOutput(makeOutput(value))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getRelevantVerbOptionsForTag
// ---------------------------------------------------------------------------

const makeVerb = (operationId: string, tags: string[]): GeneratorVerbOptions =>
  ({
    operationId,
    operationName: operationId,
    typeName: operationId,
    verb: 'get' as Verbs,
    route: `/api/${operationId}`,
    pathRoute: `/api/${operationId}`,
    tags,
    summary: '',
    doc: '',
    response: {
      imports: [],
      definition: { success: 'void', errors: '' },
      types: { success: [], errors: [] },
      contentTypes: [],
      isBlob: false,
      schemas: [],
    } as GeneratorVerbOptions['response'],
    body: {
      implementation: '',
      definition: '',
      imports: [],
      schemas: [],
      originalSchema: { content: {} },
      contentType: '',
      formData: '',
      formUrlEncoded: '',
      isOptional: true,
      isBlob: false,
    },
    headers: undefined,
    queryParams: undefined,
    params: [],
    props: [
      {
        name: 'id',
        definition: 'id: string',
        implementation: 'id: string',
        default: false,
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
      formData: { disabled: false, arrayHandling: 'serialize' },
      formUrlEncoded: true,
      paramsSerializerOptions: undefined,
      angular: {
        provideIn: 'root',
        client: 'httpClient',
        runtimeValidation: { enabled: false, strategy: 'throw' },
      },
    } as GeneratorVerbOptions['override'],
    deprecated: false,
    originalOperation: {} as GeneratorVerbOptions['originalOperation'],
  }) as GeneratorVerbOptions;

describe('getRelevantVerbOptionsForTag', () => {
  it('returns all verbs when no tag is given', () => {
    const verbOptions = {
      op1: makeVerb('op1', ['pets']),
      op2: makeVerb('op2', ['users']),
    };
    expect(getRelevantVerbOptionsForTag(verbOptions)).toHaveLength(2);
  });

  it('filters verbs to those matching the requested tag', () => {
    const verbOptions = {
      op1: makeVerb('op1', ['pets']),
      op2: makeVerb('op2', ['users']),
    };
    const result = getRelevantVerbOptionsForTag(verbOptions, 'pets');
    expect(result).toHaveLength(1);
    expect(result[0].operationId).toBe('op1');
  });

  it('includes untagged operations in the implicit default bucket', () => {
    const verbOptions = {
      tagged: makeVerb('tagged', ['default']),
      untagged: makeVerb('untagged', []),
    };
    const result = getRelevantVerbOptionsForTag(verbOptions, 'default');
    expect(result).toHaveLength(2);
    expect(result.map((v) => v.operationId)).toContain('untagged');
  });

  it('does not pull in untagged ops when target tag is default but no untagged ops exist', () => {
    const verbOptions = {
      op1: makeVerb('op1', ['default']),
      op2: makeVerb('op2', ['pets']),
    };
    const result = getRelevantVerbOptionsForTag(verbOptions, 'default');
    expect(result).toHaveLength(1);
    expect(result[0].operationId).toBe('op1');
  });

  it('does not include untagged operations for non-default tags', () => {
    const verbOptions = {
      untagged: makeVerb('untagged', []),
      op1: makeVerb('op1', ['pets']),
    };
    const result = getRelevantVerbOptionsForTag(verbOptions, 'pets');
    expect(result).toHaveLength(1);
    expect(result[0].operationId).toBe('op1');
  });

  it('matches tags case-insensitively via kebab normalisation', () => {
    const verbOptions = {
      op1: makeVerb('op1', ['Pet-Store']),
    };
    const result = getRelevantVerbOptionsForTag(verbOptions, 'pet-store');
    expect(result).toHaveLength(1);
  });

  it('matches multi-word tags with acronym prefixes (e.g. "AB Widget" → "ab-widget")', () => {
    const verbOptions = {
      op1: makeVerb('op1', ['AB Widget']),
      op2: makeVerb('op2', ['Widget']),
    };
    const abResult = getRelevantVerbOptionsForTag(verbOptions, 'ab-widget');
    expect(abResult).toHaveLength(1);
    expect(abResult[0].operationId).toBe('op1');

    const widgetResult = getRelevantVerbOptionsForTag(verbOptions, 'widget');
    expect(widgetResult).toHaveLength(1);
    expect(widgetResult[0].operationId).toBe('op2');
  });

  it('returns empty array when no verbs match the tag', () => {
    const verbOptions = {
      op1: makeVerb('op1', ['pets']),
    };
    expect(getRelevantVerbOptionsForTag(verbOptions, 'users')).toHaveLength(0);
  });

  it('returns empty array for empty verbOptions', () => {
    expect(getRelevantVerbOptionsForTag({}, 'pets')).toHaveLength(0);
  });

  it('treats an empty-string tag as the default bucket, not as "no filter"', () => {
    const verbOptions = {
      untagged: makeVerb('untagged', []),
      tagged: makeVerb('tagged', ['pets']),
    };
    const result = getRelevantVerbOptionsForTag(verbOptions, '');
    expect(result).toHaveLength(1);
    expect(result[0].operationId).toBe('untagged');
  });
});

// ---------------------------------------------------------------------------
// isJsonContentType
// ---------------------------------------------------------------------------

describe('isJsonContentType', () => {
  it.each([
    'application/json',
    'application/problem+json',
    'application/merge-patch+json',
    // Media type names are case-insensitive (RFC 9110 §8.3.1).
    'application/JSON',
    'application/VND.API+JSON',
  ])('treats "%s" as JSON', (contentType) => {
    expect(isJsonContentType(contentType)).toBe(true);
  });

  it.each([
    'text/plain',
    'application/xml',
    'application/octet-stream',
    'text/plain; profile=json',
    // Sequential JSON is not one JSON value HttpClient can parse.
    'application/x-ndjson',
    'application/jsonl',
    'application/json-seq',
  ])('does not treat "%s" as JSON', (contentType) => {
    expect(isJsonContentType(contentType)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildAcceptJsonCondition
// ---------------------------------------------------------------------------

describe('buildAcceptJsonCondition', () => {
  it('leaves out the parameters when a declared type has json in one', () => {
    expect(
      buildAcceptJsonCondition([
        'application/json',
        'text/plain; profile=json',
      ]),
    ).toBe("(accept.split(';')[0] ?? '').includes('json')");
    expect(
      buildAcceptJsonCondition([
        'application/JSON',
        'text/plain; profile=json',
      ]),
    ).toBe("(accept.toLowerCase().split(';')[0] ?? '').includes('json')");
  });

  it('routes JSON and non-JSON content types with and without parameters', () => {
    const condition = buildAcceptJsonCondition([
      'application/JSON',
      'application/problem+json; charset=utf-8',
      'text/plain; profile=json',
    ]);
    const routesToJson = (accept: string): boolean =>
      // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call
      new Function('accept', `return ${condition}`)(accept) as boolean;

    expect(routesToJson('application/json')).toBe(true);
    expect(routesToJson('application/JSON')).toBe(true);
    expect(routesToJson('application/json; charset=utf-8')).toBe(true);
    expect(routesToJson('application/problem+json; charset=utf-8')).toBe(true);
    expect(routesToJson('text/plain')).toBe(false);
    expect(routesToJson('text/plain; profile=json')).toBe(false);
    expect(routesToJson('')).toBe(false);
  });

  it('does not route sequential JSON to the JSON branch', () => {
    const condition = buildAcceptJsonCondition([
      'application/json',
      'application/x-ndjson',
      'text/plain',
    ]);
    const routesToJson = (accept: string): boolean =>
      // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call
      new Function('accept', `return ${condition}`)(accept) as boolean;

    expect(routesToJson('application/json')).toBe(true);
    expect(routesToJson('application/x-ndjson')).toBe(false);
    expect(routesToJson('application/jsonl')).toBe(false);
    expect(routesToJson('application/json-seq')).toBe(false);
    // Whitespace around the media type must not defeat the suffix and
    // sequence checks.
    expect(routesToJson(' application/json ')).toBe(true);
    expect(routesToJson(' application/problem+json ')).toBe(true);
    expect(routesToJson(' application/jsonl ')).toBe(false);
    expect(routesToJson('application/vnd.x+json-seq ; charset=utf-8')).toBe(
      false,
    );
  });

  // Specs with lowercase media types must keep byte-identical output (#4365).
  // An uppercase parameter value such as `charset=UTF-8` is common in
  // generated specs and must not switch them to the lowercasing check.
  it.each([
    [['application/json', 'text/plain']],
    [['application/json; charset=UTF-8', 'text/plain']],
  ])('keeps the original check for %j', (contentTypes) => {
    expect(buildAcceptJsonCondition(contentTypes)).toBe(
      "accept.includes('json') || accept.includes('+json')",
    );
  });

  it.each([
    [['application/JSON', 'text/plain']],
    [['application/VND.API+JSON; charset=utf-8', 'text/plain']],
  ])('lowercases at runtime for %j', (contentTypes) => {
    expect(buildAcceptJsonCondition(contentTypes)).toBe(
      "accept.toLowerCase().includes('json')",
    );
  });
});

// ---------------------------------------------------------------------------
// buildAcceptTextCondition
// ---------------------------------------------------------------------------

describe('buildAcceptTextCondition', () => {
  // Specs whose declared types the substring check already routes the same
  // way `isTextContentType` types them must keep byte-identical output.
  it.each([
    [['application/json', 'text/plain']],
    [['application/atom+xml', 'text/plain']],
    [['application/xml; charset=utf-8', 'application/octet-stream']],
  ])('keeps the original check for %j', (contentTypes) => {
    expect(buildAcceptTextCondition(contentTypes)).toBe(
      "accept.startsWith('text/') || accept.includes('xml')",
    );
  });

  // A declared type the substring check would misroute to the text branch
  // (its overload is typed Blob) gets the precise predicate instead.
  // Slash-free `xml` is text per isTextContentType; the precise check
  // must keep accepting it (and reject multi-slash `foo/bar/xml`).
  it.each([
    [['text/plain', 'application/xmlfoo']],
    [['application/json; note=xml', 'text/plain']],
    [['xml', 'application/xmlfoo']],
  ])('emits the precise check for %j', (contentTypes) => {
    expect(buildAcceptTextCondition(contentTypes)).toBe(
      "(accept.split(';')[0] ?? '').trim().startsWith('text/') || " +
        '/^(?:[^/]*\\/)?(xml|xml-dtd|xml-external-parsed-entity)$/' +
        ".test((accept.split(';')[0] ?? '').trim()) || " +
        "(accept.split(';')[0] ?? '').trim().endsWith('+xml')",
    );
  });

  // Execute the emitted predicate, not just its spelling: slash-free `xml`
  // routes to text, multi-slash `foo/bar/xml` does not, and parameters do not
  // misroute non-text media types.
  it('routes text and XML content types with and without parameters', () => {
    const condition = buildAcceptTextCondition([
      'xml',
      'application/xmlfoo',
      'application/json; note=xml',
    ]);
    const routesToText = (accept: string): boolean =>
      // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call
      new Function('accept', `return ${condition}`)(accept) as boolean;
    expect(routesToText('xml')).toBe(true);
    expect(routesToText('xml; charset=utf-8')).toBe(true);
    expect(routesToText('text/plain')).toBe(true);
    expect(routesToText('text/plain; charset=utf-8')).toBe(true);
    expect(routesToText('application/xml')).toBe(true);
    expect(routesToText('application/xml; charset=utf-8')).toBe(true);
    expect(routesToText('application/atom+xml')).toBe(true);
    expect(routesToText('application/atom+xml; charset=utf-8')).toBe(true);
    expect(routesToText('foo/bar/xml')).toBe(false);
    expect(routesToText('application/xmlfoo')).toBe(false);
    expect(routesToText('application/json; note=xml')).toBe(false);
    expect(routesToText('')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// hasGatedObjectQueryParamStrategies
// ---------------------------------------------------------------------------

describe('hasGatedObjectQueryParamStrategies', () => {
  const verbWith = (
    angular: { queryObjectSerialization: 'spec' | 'legacy' },
    queryParams: unknown = {
      objectQueryParams: [{ key: 'filter', strategy: 'flatten' }],
    },
  ) =>
    ({
      queryParams,
      override: { angular },
    }) as never;

  it('gates object query params serialized with the spec strategy', () => {
    expect(
      hasGatedObjectQueryParamStrategies(
        verbWith({ queryObjectSerialization: 'spec' }),
      ),
    ).toBe(true);
  });

  it('does not gate legacy serialization', () => {
    expect(
      hasGatedObjectQueryParamStrategies(
        verbWith({ queryObjectSerialization: 'legacy' }),
      ),
    ).toBe(false);
  });

  it('does not gate operations without object query params', () => {
    expect(
      hasGatedObjectQueryParamStrategies(
        verbWith(
          { queryObjectSerialization: 'spec' },
          { objectQueryParams: [] },
        ),
      ),
    ).toBe(false);
  });
});
