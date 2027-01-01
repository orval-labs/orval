import { describe, expect, it } from 'vite-plus/test';

import {
  filterByContentType,
  findMediaType,
  getFormDataFieldFileType,
  getMediaTypeKind,
  hasStreamingSuccessResponse,
  isBinaryContentType,
  isFormDataContentType,
  isFormUrlEncodedContentType,
  isOctetStreamContentType,
  isSameMediaType,
  isStreamingContentType,
  isTextContentType,
  type MediaTypeKind,
} from './content-type';

describe('getMediaTypeKind', () => {
  it.each<[MediaTypeKind, string]>([
    ['json', 'application/json'],
    ['json', 'Application/JSON; charset=utf-8'],
    ['json', 'text/json'],
    ['json', 'application/problem+json'],
    ['json', 'application/vnd.api+json'],
    ['json', 'application/json; profile=ndjson'],
    ['json', 'application/vnd.ndjson-service+json'],
    ['json', 'application/vnd.command-json'],
    ['ndjson', 'application/x-ndjson'],
    ['ndjson', 'application/ndjson'],
    ['ndjson', 'application/nd-json'],
    ['ndjson', 'application/vnd.item+ndjson'],
    ['ndjson', 'application/vnd.acme_ndjson'],
    ['ndjson', 'application/vnd.acme.ndjson.v1'],
    ['ndjson', 'application/x-ndjson+gzip'],
    ['ndjson', 'application/x-ndjson; profile=json'],
    ['ndjson', 'application/jsonl'],
    ['ndjson', 'Application/JSON-Seq; charset=utf-8'],
    ['ndjson', 'application/vnd.example+json-seq'],
    ['ndjson', 'text/vnd.example+json-seq'],
    ['json', 'application/+json-seq'],
    ['json', 'application/json; profile="jsonl"'],
    ['json', 'application/vnd.jsonld+json'],
    ['text', 'text/plain'],
    ['text', 'text/plain; profile=json'],
    ['text', 'text/plain; profile=ndjson'],
    ['text', 'text/csv'],
    ['text', 'application/xml'],
    ['text', 'application/atom+xml'],
    ['event-stream', 'text/event-stream'],
    ['event-stream', 'text/event-stream; charset=utf-8'],
    ['binary', 'image/png'],
    ['binary', 'image/svg+xml'],
    ['binary', 'image/vnd.json'],
    ['binary', 'image/vnd.ndjson'],
    ['binary', 'application/pdf'],
    ['binary', 'application/zip'],
    ['other', ''],
    ['other', 'application/x-www-form-urlencoded'],
    ['other', 'multipart/form-data'],
    ['other', '*/*'],
  ])('reads %s from "%s"', (kind, contentType) => {
    expect(getMediaTypeKind(contentType)).toBe(kind);
  });
});

describe('isSameMediaType', () => {
  it('matches type/subtype case-insensitively', () => {
    expect(isSameMediaType('Application/JSON', 'application/json')).toBe(true);
    expect(
      isSameMediaType(
        'Application/JSON; charset=utf-8',
        'application/json; charset=utf-8',
      ),
    ).toBe(true);
  });

  it('matches parameter names case-insensitively, in any order', () => {
    expect(
      isSameMediaType(
        'Application/JSON; Charset = utf-8; profile=Foo',
        'application/json; profile=Foo; charset=utf-8',
      ),
    ).toBe(true);
    expect(isSameMediaType('application/json;', 'application/json')).toBe(true);
  });

  it('keeps parameter case', () => {
    expect(
      isSameMediaType(
        'application/json; profile=Foo',
        'application/json; profile=foo',
      ),
    ).toBe(false);
    expect(
      isSameMediaType('application/json', 'application/problem+json'),
    ).toBe(false);
  });

  it('does not split parameters inside quoted values', () => {
    expect(
      isSameMediaType(
        'application/json; profile="Foo;Bar"',
        'application/json; profile="Foo;bar"',
      ),
    ).toBe(false);
    expect(
      isSameMediaType(
        String.raw`application/json; profile="a\";Bar"`,
        String.raw`application/json; profile="a\";bar"`,
      ),
    ).toBe(false);
    expect(
      isSameMediaType(
        'application/json; Profile="Foo;Bar"; charset=utf-8',
        'application/json; charset=utf-8; profile="Foo;Bar"',
      ),
    ).toBe(true);
  });

  it('compares parameter values without their quotes and escapes', () => {
    expect(
      isSameMediaType(
        'application/json; profile=Foo',
        'application/json; profile="Foo"',
      ),
    ).toBe(true);
    expect(
      isSameMediaType(
        'application/json; profile="Foo"',
        String.raw`application/json; profile="F\oo"`,
      ),
    ).toBe(true);
    expect(
      isSameMediaType(
        'application/json; profile=Foo',
        'application/json; profile="foo"',
      ),
    ).toBe(false);
  });

  it('does not read a quoted value as further parameters', () => {
    expect(
      isSameMediaType(
        'application/json; a="x;b=y"',
        'application/json; a=x; b=y',
      ),
    ).toBe(false);
  });
});

describe('isBinaryContentType', () => {
  it('treats image, audio, video and font families as binary', () => {
    expect(isBinaryContentType('image/png')).toBe(true);
    expect(isBinaryContentType('audio/mpeg')).toBe(true);
    expect(isBinaryContentType('video/mp4')).toBe(true);
    expect(isBinaryContentType('font/woff2')).toBe(true);
  });

  it('treats only known application/* types as binary', () => {
    expect(isBinaryContentType('application/octet-stream')).toBe(true);
    expect(isBinaryContentType('application/pdf')).toBe(true);
    expect(isBinaryContentType('application/json')).toBe(false);
  });

  it('ignores media type parameters', () => {
    expect(isBinaryContentType('image/png; charset=binary')).toBe(true);
    expect(isBinaryContentType('text/csv; charset=utf-8')).toBe(false);
  });

  // Media type names are case-insensitive (RFC 9110 §8.3.1), so a spec that
  // declares `IMAGE/PNG` still describes a binary payload (#4369).
  it.each(['IMAGE/PNG', 'Application/Octet-Stream', 'application/PDF'])(
    'treats "%s" as binary',
    (contentType) => {
      expect(isBinaryContentType(contentType)).toBe(true);
    },
  );
});

describe('isStreamingContentType', () => {
  it('accepts event streams and newline-delimited JSON', () => {
    expect(isStreamingContentType('text/event-stream')).toBe(true);
    expect(isStreamingContentType('application/x-ndjson')).toBe(true);
    expect(isStreamingContentType('Application/NDJSON')).toBe(true);
    expect(isStreamingContentType('application/jsonl')).toBe(true);
    expect(isStreamingContentType('application/json-seq')).toBe(true);
    expect(isStreamingContentType('application/vnd.example+json-seq')).toBe(
      true,
    );
  });

  it('rejects snapshot responses', () => {
    expect(isStreamingContentType('application/json')).toBe(false);
    expect(isStreamingContentType('application/octet-stream')).toBe(false);
  });
});

describe('hasStreamingSuccessResponse', () => {
  const declared = (originalSchema: Record<string, unknown>) =>
    ({
      types: { success: [], errors: [] },
      originalSchema,
    }) as unknown as Parameters<typeof hasStreamingSuccessResponse>[0];
  const sse = { content: { 'text/event-stream': {} } };
  const json = { content: { 'application/json': { schema: {} } } };

  it('detects a schema-less stream declared under a 2XX range key', () => {
    expect(hasStreamingSuccessResponse(declared({ '2XX': sse }))).toBe(true);
  });

  it('treats default as a success only when no 2xx response is declared', () => {
    expect(hasStreamingSuccessResponse(declared({ default: sse }))).toBe(true);
    expect(
      hasStreamingSuccessResponse(declared({ '200': json, default: sse })),
    ).toBe(false);
  });

  it('ignores error streams', () => {
    expect(
      hasStreamingSuccessResponse(declared({ '200': json, '400': sse })),
    ).toBe(false);
  });

  it('honors the content-type filter the response getter applied', () => {
    const both = {
      content: { 'application/json': { schema: {} }, 'text/event-stream': {} },
    };
    expect(hasStreamingSuccessResponse(declared({ '200': both }))).toBe(true);
    expect(
      hasStreamingSuccessResponse(declared({ '200': both }), {
        include: ['application/json'],
      }),
    ).toBe(false);
    expect(
      hasStreamingSuccessResponse(declared({ '200': both }), {
        exclude: ['text/event-stream'],
      }),
    ).toBe(false);
    expect(
      hasStreamingSuccessResponse(declared({ '200': both }), {
        include: ['text/event-stream'],
      }),
    ).toBe(true);
  });
});

describe('parameterised media types', () => {
  // Specs declare keys such as `multipart/form-data; charset=utf-8`; the
  // parameters must not stop the body being recognised as form data.
  it('recognises form bodies declared with parameters', () => {
    expect(isFormDataContentType('multipart/form-data; charset=utf-8')).toBe(
      true,
    );
    expect(
      isFormUrlEncodedContentType(
        'application/x-www-form-urlencoded; charset=UTF-8',
      ),
    ).toBe(true);
    expect(isOctetStreamContentType('application/octet-stream; x=1')).toBe(
      true,
    );
    expect(isFormDataContentType('application/json; charset=utf-8')).toBe(
      false,
    );
  });

  it('classifies text by base type, not by parameter text', () => {
    expect(isTextContentType(' text/plain; charset=utf-8')).toBe(true);
    expect(isTextContentType('application/atom+xml; charset=utf-8')).toBe(true);
    expect(isTextContentType('application/json; note=xml')).toBe(false);
    expect(isTextContentType('application/xmlfoo')).toBe(false);
    expect(isTextContentType('application/xml-dtd')).toBe(true);
    expect(isTextContentType('application/xml-external-parsed-entity')).toBe(
      true,
    );
  });
});

describe('findMediaType', () => {
  const json = { schema: { type: 'string' as const } };
  const upperJson = { schema: { type: 'number' as const } };

  // Generators that pick one media type by name read the spec themselves, so
  // `APPLICATION/JSON` must be found like `application/json` (#4369).
  it('finds a media type declared in another case', () => {
    expect(
      findMediaType({ 'APPLICATION/JSON': upperJson }, 'application/json'),
    ).toBe(upperJson);
  });

  it('prefers the exact spelling when both are declared', () => {
    expect(
      findMediaType(
        { 'APPLICATION/JSON': upperJson, 'application/json': json },
        'application/json',
      ),
    ).toBe(json);
  });

  it('finds a media type declared with parameters', () => {
    expect(
      findMediaType(
        { 'application/json; charset=utf-8': json },
        'application/json',
      ),
    ).toBe(json);
    expect(
      findMediaType(
        { 'multipart/form-data; charset=utf-8': json },
        'multipart/form-data',
      ),
    ).toBe(json);
  });

  it('does not let a parameterised key shadow a full-key match', () => {
    expect(
      findMediaType(
        { 'application/json; v=1': json, 'APPLICATION/JSON': upperJson },
        'application/json',
      ),
    ).toBe(upperJson);
  });

  it('returns undefined for a missing media type or content', () => {
    expect(findMediaType({ 'text/plain': json }, 'application/json')).toBe(
      undefined,
    );
    expect(findMediaType(undefined, 'application/json')).toBe(undefined);
  });
});

describe('filterByContentType', () => {
  const items = [
    { contentType: 'application/json' },
    { contentType: 'TEXT/PLAIN' },
  ];

  // `override.contentType` entries and spec keys are both media types, so a
  // spelling difference must not make an entry silently match nothing (#4369).
  it('includes media types regardless of case', () => {
    expect(
      filterByContentType(items, {
        include: ['APPLICATION/JSON', 'text/plain'],
      }),
    ).toEqual(items);
  });

  it('matches media types declared with parameters', () => {
    expect(
      filterByContentType(
        [{ contentType: 'application/json; charset=utf-8' }],
        { include: ['application/json'] },
      ),
    ).toEqual([{ contentType: 'application/json; charset=utf-8' }]);
    expect(
      filterByContentType(items, {
        exclude: ['application/json; charset=utf-8'],
      }),
    ).toEqual([{ contentType: 'TEXT/PLAIN' }]);
  });

  it('excludes media types regardless of case', () => {
    expect(
      filterByContentType(items, {
        exclude: ['Application/Json', 'text/plain'],
      }),
    ).toEqual([]);
  });
});

describe('getFormDataFieldFileType', () => {
  it('classifies a plain string part by its contentMediaType', () => {
    expect(
      getFormDataFieldFileType(
        { type: 'string', contentMediaType: 'application/octet-stream' },
        undefined,
      ),
    ).toBe('binary');
    expect(
      getFormDataFieldFileType(
        { type: 'string', contentMediaType: 'text/csv' },
        undefined,
      ),
    ).toBe('text');
  });

  // `resolveSpec` rewrites `{ type: 'string', nullable: true }` to a type
  // union, so a nullable file part reaches the getters as ['string', 'null'].
  // Rejecting that union made the part fall through to plain `string`. (#4141)
  it('classifies an OAS 3.1 nullable string part the same as a plain one', () => {
    expect(
      getFormDataFieldFileType(
        {
          type: ['string', 'null'],
          contentMediaType: 'application/octet-stream',
        },
        undefined,
      ),
    ).toBe('binary');
    expect(
      getFormDataFieldFileType({ type: ['string', 'null'] }, 'text/csv'),
    ).toBe('text');
  });

  it('lets encoding.contentType win over contentMediaType on a nullable part', () => {
    expect(
      getFormDataFieldFileType(
        {
          type: ['string', 'null'],
          contentMediaType: 'text/csv',
        },
        'image/png',
      ),
    ).toBe('binary');
  });

  it('returns undefined when the part is an encoded string', () => {
    expect(
      getFormDataFieldFileType(
        {
          type: ['string', 'null'],
          contentMediaType: 'application/octet-stream',
          contentEncoding: 'base64',
        },
        undefined,
      ),
    ).toBeUndefined();
  });

  it('returns undefined when the part has no effective content type', () => {
    expect(
      getFormDataFieldFileType({ type: ['string', 'null'] }, undefined),
    ).toBeUndefined();
  });

  it('returns undefined for non-string parts', () => {
    expect(
      getFormDataFieldFileType({ type: 'object' }, 'application/octet-stream'),
    ).toBeUndefined();
    expect(
      getFormDataFieldFileType(
        { type: 'array', items: { type: 'string' } },
        'application/octet-stream',
      ),
    ).toBeUndefined();
  });

  // Mirrors `isBinaryScalarSchema`: a union that also admits a non-string,
  // non-null member is not dispatched as a string by `getScalar`, so it must
  // not be promised file semantics here either.
  it('returns undefined for unions mixing string with other types', () => {
    expect(
      getFormDataFieldFileType(
        {
          type: ['string', 'integer'],
          contentMediaType: 'application/octet-stream',
        },
        undefined,
      ),
    ).toBeUndefined();
  });
});
