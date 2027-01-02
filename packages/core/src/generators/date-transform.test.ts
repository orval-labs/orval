import vm from 'node:vm';

import { describe, expect, it, vi } from 'vite-plus/test';

import { getFormatTypeFunctionImports, getResponse } from '../getters';
import { projectReadonlyRequests } from '../schema-graph/request-projection';
import { createTestContextSpec } from '../test-utils';
import { toScript, typeCheck } from '../test-utils/typescript';
import type {
  ContextSpec,
  GetterBody,
  GetterResponse,
  OpenApiNonBooleanSchemaObject,
  OpenApiReferenceObject,
  OpenApiResponseObject,
  OpenApiSchemaObject,
} from '../types';
import { GetterPropType } from '../types';
import { logger } from '../utils';
import { generateComponentDefinition } from './component-definition';
import {
  buildDateTransformStatements,
  buildRequestDateSerializeStatements,
  generateRequestDateSerializer,
  generateResponseDateDeserializer,
  getQueryParamsEncoding,
  getQueryParamsFormatTypeEncoding,
} from './date-transform';
import { generateSchemasDefinition } from './schema-definition';

const makeContext = (
  schemas: Record<string, OpenApiSchemaObject> = {},
): ContextSpec =>
  createTestContextSpec({
    target: 'core-test',
    workspace: '/tmp',
    spec: {
      components: { schemas },
    },
    override: { useDates: true, useDatesTransform: true },
  });

/**
 * Strips the TypeScript a generated transformer carries so `vm` can run it:
 * the `(data: T): T =>` signature, `as unknown as` casts and the non-null
 * assertions on index reads. The signature is cut with `indexOf` rather than
 * a backtracking regex.
 */
const toRunnableJs = (implementation: string): string => {
  const start = implementation.indexOf('(data: ');
  const arrow = implementation.indexOf('=>', start);
  return `${implementation.slice(0, start)}(data) ${implementation.slice(arrow)}`
    .replace(/ as unknown as [\w<>[\] |.]+/g, '')
    .replaceAll(']!', ']');
};

describe('buildDateTransformStatements', () => {
  it.each(['anyOf', 'oneOf'])(
    'leaves an enum with a nullable date in its %s as it is',
    (key) => {
      const date = { type: 'string', format: 'date' };
      const statements = (schema: object) =>
        buildDateTransformStatements({
          schema: {
            type: 'object',
            properties: {
              day: { ...schema, [key]: [date, { type: 'null' }] },
            },
          } as OpenApiSchemaObject,
          accessor: 'data',
          context: makeContext(),
        });

      expect(statements({ ...date, enum: ['2026-01-01'] })).toEqual([]);
      expect(statements({}).join()).toContain('new Date(data.day)');
    },
  );

  it('leaves an enum with a date in its allOf as it is', () => {
    const date = { type: 'string', format: 'date' };

    expect(
      buildDateTransformStatements({
        schema: {
          type: 'object',
          properties: {
            day: { ...date, enum: ['2026-01-01'], allOf: [date] },
            other: { allOf: [date] },
          },
        } as OpenApiSchemaObject,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.other != null) {',
      "  data.other = typeof data.other === 'string' ? new Date(data.other) : data.other;",
      '}',
    ]);
  });

  it('emits a guarded assignment for an optional date property', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startTime'],
      properties: {
        startTime: { type: 'string', format: 'date-time' },
        endTime: { type: ['string', 'null'], format: 'date-time' },
      },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context: makeContext(),
    });

    expect(statements.join('\n')).toBe(
      [
        "data.startTime = typeof data.startTime === 'string' ? new Date(data.startTime) : data.startTime;",
        'if (data.endTime != null) {',
        "  data.endTime = typeof data.endTime === 'string' ? new Date(data.endTime) : data.endTime;",
        '}',
      ].join('\n'),
    );
  });

  it('emits an index loop for arrays so date-string elements can be reassigned', () => {
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: { type: 'string', format: 'date' },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context: makeContext(),
    });

    expect(statements.join('\n')).toBe(
      [
        'for (let i0 = 0; i0 < data.length; i0++) {',
        "  data[i0] = typeof data[i0]! === 'string' ? new Date(data[i0]!) : data[i0]!;",
        '}',
      ].join('\n'),
    );
  });

  it('hoists array items into a const so optional-date narrowing survives', () => {
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          resolvedAt: { type: 'string', format: 'date-time' },
        },
      },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context: makeContext(),
    });

    expect(statements.join('\n')).toBe(
      [
        'for (let i0 = 0; i0 < data.length; i0++) {',
        '  const item0 = data[i0]!;',
        '  if (item0.resolvedAt != null) {',
        "    item0.resolvedAt = typeof item0.resolvedAt === 'string' ? new Date(item0.resolvedAt) : item0.resolvedAt;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('recurses through $ref, allOf and nested arrays, pruning date-free branches', () => {
    const context = makeContext({
      LogEvent: {
        type: 'object',
        required: ['createdAt'],
        properties: {
          createdAt: { type: 'string', format: 'date-time' },
          message: { type: 'string' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [
        {
          type: 'object',
          properties: {
            log: {
              type: 'array',
              items: { $ref: '#/components/schemas/LogEvent' },
            },
          },
        },
        { type: 'object', properties: { name: { type: 'string' } } },
      ],
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if (data.log != null) {',
        '  for (let i0 = 0; i0 < data.log.length; i0++) {',
        '    const item0 = data.log[i0]!;',
        "    item0.createdAt = typeof item0.createdAt === 'string' ? new Date(item0.createdAt) : item0.createdAt;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('guards nullable date-string array elements', () => {
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: { type: ['string', 'null'], format: 'date-time' },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'for (let i0 = 0; i0 < data.length; i0++) {',
      '  if (data[i0] != null) {',
      "    data[i0] = typeof data[i0]! === 'string' ? new Date(data[i0]!) : data[i0]!;",
      '  }',
      '}',
    ]);
  });

  it('guards nullable object array elements around the hoisted item', () => {
    const context = makeContext({
      LogEvent: {
        type: 'object',
        required: ['createdAt'],
        properties: { createdAt: { type: 'string', format: 'date-time' } },
      },
    });
    const schema = {
      type: 'array',
      items: {
        anyOf: [{ $ref: '#/components/schemas/LogEvent' }, { type: 'null' }],
      },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'for (let i0 = 0; i0 < data.length; i0++) {',
      '  const item0 = data[i0]!;',
      '  if (item0 != null) {',
      "    item0.createdAt = typeof item0.createdAt === 'string' ? new Date(item0.createdAt) : item0.createdAt;",
      '  }',
      '}',
    ]);
  });

  it('uses bracket access for non-identifier property names', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['created-at'],
      properties: { 'created-at': { type: 'string', format: 'date-time' } },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context: makeContext(),
    });

    expect(statements).toEqual([
      'data["created-at"] = typeof data["created-at"] === \'string\' ? new Date(data["created-at"]) : data["created-at"];',
    ]);
  });

  it('transforms repeated sibling $refs independently', () => {
    const context = makeContext({
      Actor: {
        type: 'object',
        required: ['at'],
        properties: { at: { type: 'string', format: 'date-time' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdBy', 'updatedBy'],
      properties: {
        createdBy: { $ref: '#/components/schemas/Actor' },
        updatedBy: { $ref: '#/components/schemas/Actor' },
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'if (data.createdBy != null) {',
      "  data.createdBy.at = typeof data.createdBy.at === 'string' ? new Date(data.createdBy.at) : data.createdBy.at;",
      '}',
      'if (data.updatedBy != null) {',
      "  data.updatedBy.at = typeof data.updatedBy.at === 'string' ? new Date(data.updatedBy.at) : data.updatedBy.at;",
      '}',
    ]);
  });

  it('applies allOf branches and sibling properties together', () => {
    const context = makeContext({
      Audit: {
        type: 'object',
        required: ['updatedAt'],
        properties: { updatedAt: { type: 'string', format: 'date-time' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/Audit' }],
      required: ['createdAt'],
      properties: { createdAt: { type: 'string', format: 'date-time' } },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      "data.updatedAt = typeof data.updatedAt === 'string' ? new Date(data.updatedAt) : data.updatedAt;",
      "data.createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;",
    ]);
  });

  it('returns [] for date-free and circular schemas', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        properties: { child: { $ref: '#/components/schemas/Node' } },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: { type: 'object', properties: { name: { type: 'string' } } },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  // Pinned against pre-fix behaviour: a bare `oneOf` with a single
  // object-shaped variant and no discriminator at all used to return [] —
  // the old rule skipped every undiscriminated union outright. The
  // structural walk now converts it like any other single-variant union.
  it('walks a bare oneOf with a single object variant structurally', () => {
    const context = makeContext();

    expect(
      buildDateTransformStatements({
        schema: {
          oneOf: [
            {
              type: 'object',
              properties: { at: { type: 'string', format: 'date-time' } },
            },
          ],
        },
        accessor: 'data',
        context,
      }),
    ).toEqual([
      'if ("at" in data && data.at != null) {',
      "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
      '}',
    ]);
  });
});

describe('buildDateTransformStatements — discriminated unions', () => {
  const makeUnionContext = () =>
    makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: {
          vaccinatedAt: { type: 'string', format: 'date-time' },
        },
      },
      Dog: {
        type: 'object',
        properties: {
          adoptedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
    });

  it('emits a switch with one case per mapping key, in mapping order', () => {
    const context = makeUnionContext();
    const schema: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/Cat' },
        { $ref: '#/components/schemas/Dog' },
      ],
      discriminator: {
        propertyName: 'petType',
        mapping: {
          cat: '#/components/schemas/Cat',
          dog: '#/components/schemas/Dog',
        },
      },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'switch (data.petType) {',
        '  case "cat": {',
        "    data.vaccinatedAt = typeof data.vaccinatedAt === 'string' ? new Date(data.vaccinatedAt) : data.vaccinatedAt;",
        '    break;',
        '  }',
        '  case "dog": {',
        '    if (data.adoptedAt != null) {',
        "      data.adoptedAt = typeof data.adoptedAt === 'string' ? new Date(data.adoptedAt) : data.adoptedAt;",
        '    }',
        '    break;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('emits identical case bodies when two mapping keys point at the same ref', () => {
    const context = makeUnionContext();
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/Dog' }],
      discriminator: {
        propertyName: 'petType',
        mapping: {
          dog: '#/components/schemas/Dog',
          puppy: '#/components/schemas/Dog',
        },
      },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'switch (data.petType) {',
        '  case "dog": {',
        '    if (data.adoptedAt != null) {',
        "      data.adoptedAt = typeof data.adoptedAt === 'string' ? new Date(data.adoptedAt) : data.adoptedAt;",
        '    }',
        '    break;',
        '  }',
        '  case "puppy": {',
        '    if (data.adoptedAt != null) {',
        "      data.adoptedAt = typeof data.adoptedAt === 'string' ? new Date(data.adoptedAt) : data.adoptedAt;",
        '    }',
        '    break;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('omits a case for a mapping key whose variant has no dates', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: {
          vaccinatedAt: { type: 'string', format: 'date-time' },
        },
      },
      DateFree: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/Cat' },
        { $ref: '#/components/schemas/DateFree' },
      ],
      discriminator: {
        propertyName: 'petType',
        mapping: {
          cat: '#/components/schemas/Cat',
          date_free: '#/components/schemas/DateFree',
        },
      },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'switch (data.petType) {',
        '  case "cat": {',
        "    data.vaccinatedAt = typeof data.vaccinatedAt === 'string' ? new Date(data.vaccinatedAt) : data.vaccinatedAt;",
        '    break;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('returns [] when every mapped variant is date-free', () => {
    const context = makeContext({
      DateFreeA: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
      DateFreeB: {
        type: 'object',
        properties: { label: { type: 'string' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/DateFreeA' },
        { $ref: '#/components/schemas/DateFreeB' },
      ],
      discriminator: {
        propertyName: 'kind',
        mapping: {
          a: '#/components/schemas/DateFreeA',
          b: '#/components/schemas/DateFreeB',
        },
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([]);
  });

  it('walks a discriminator without a mapping structurally', () => {
    const context = makeUnionContext();
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/Cat' }],
      discriminator: {
        propertyName: 'petType',
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }).join(
        '\n',
      ),
    ).toBe(
      [
        'if ("vaccinatedAt" in data && data.vaccinatedAt != null) {',
        "  data.vaccinatedAt = typeof data.vaccinatedAt === 'string' ? new Date(data.vaccinatedAt) : data.vaccinatedAt;",
        '}',
      ].join('\n'),
    );
  });

  it('wraps a discriminated union nested under an optional property in the property guard', () => {
    const context = makeUnionContext();
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        details: {
          oneOf: [
            { $ref: '#/components/schemas/Cat' },
            { $ref: '#/components/schemas/Dog' },
          ],
          discriminator: {
            propertyName: 'petType',
            mapping: {
              cat: '#/components/schemas/Cat',
              dog: '#/components/schemas/Dog',
            },
          },
        },
      },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if (data.details != null) {',
        '  switch (data.details.petType) {',
        '    case "cat": {',
        "      data.details.vaccinatedAt = typeof data.details.vaccinatedAt === 'string' ? new Date(data.details.vaccinatedAt) : data.details.vaccinatedAt;",
        '      break;',
        '    }',
        '    case "dog": {',
        '      if (data.details.adoptedAt != null) {',
        "        data.details.adoptedAt = typeof data.details.adoptedAt === 'string' ? new Date(data.details.adoptedAt) : data.details.adoptedAt;",
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('emits a hoisted item and a switch for a discriminated union inside array items', () => {
    const context = makeUnionContext();
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: {
        oneOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
        discriminator: {
          propertyName: 'petType',
          mapping: {
            cat: '#/components/schemas/Cat',
            dog: '#/components/schemas/Dog',
          },
        },
      } satisfies OpenApiSchemaObject,
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'for (let i0 = 0; i0 < data.length; i0++) {',
        '  const item0 = data[i0]!;',
        '  switch (item0.petType) {',
        '    case "cat": {',
        "      item0.vaccinatedAt = typeof item0.vaccinatedAt === 'string' ? new Date(item0.vaccinatedAt) : item0.vaccinatedAt;",
        '      break;',
        '    }',
        '    case "dog": {',
        '      if (item0.adoptedAt != null) {',
        "        item0.adoptedAt = typeof item0.adoptedAt === 'string' ? new Date(item0.adoptedAt) : item0.adoptedAt;",
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('does not emit a blind Object.keys loop for a discriminated-union variant that is a bare map', () => {
    // A variant that is only `additionalProperties` (no `properties` of its
    // own) sits at the very accessor the discriminator switch has just
    // guarded on — that level is guaranteed to carry the discriminator key at
    // runtime, so a blind key loop there would revisit (and corrupt) it, the
    // same hazard `mapSuppressed` already guards against for an `allOf`
    // branch. With nothing else to convert, the "extras" case contributes no
    // statements and is dropped from the switch entirely, in both
    // directions — see the mirror of this test in the
    // `buildRequestDateSerializeStatements` describe block below.
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: { vaccinatedAt: { type: 'string', format: 'date-time' } },
      },
      Extras: {
        type: 'object',
        additionalProperties: { type: 'string', format: 'date-time' },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/Cat' },
        { $ref: '#/components/schemas/Extras' },
      ],
      discriminator: {
        propertyName: 'kind',
        mapping: {
          cat: '#/components/schemas/Cat',
          extras: '#/components/schemas/Extras',
        },
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'switch (data.kind) {',
      '  case "cat": {',
      "    data.vaccinatedAt = typeof data.vaccinatedAt === 'string' ? new Date(data.vaccinatedAt) : data.vaccinatedAt;",
      '    break;',
      '  }',
      '}',
    ]);
  });
});

describe('buildDateTransformStatements — undiscriminated unions', () => {
  const makeRecordContext = () =>
    makeContext({
      VisitRecord: {
        type: 'object',
        required: ['recordType', 'visitedOn'],
        properties: {
          recordType: { type: 'string', enum: ['visit'] },
          visitedOn: { type: 'string', format: 'date' },
          seenBy: { type: 'string' },
        },
      },
      VisitSeriesRecord: {
        type: 'object',
        required: ['recordType', 'entries'],
        properties: {
          recordType: { type: 'string', enum: ['visit'] },
          entries: {
            type: 'array',
            items: { $ref: '#/components/schemas/VisitRecord' },
          },
        },
      },
      WeightRecord: {
        type: 'object',
        required: ['recordType', 'kilograms'],
        properties: {
          recordType: { type: 'string', enum: ['weight'] },
          kilograms: { type: 'number' },
        },
      },
      TreatmentRecord: {
        type: 'object',
        required: ['recordType', 'administeredAt'],
        properties: {
          recordType: { type: 'string', enum: ['treatment'] },
          administeredAt: { type: 'string', format: 'date-time' },
          visitedOn: { type: 'string', format: 'date' },
        },
      },
      LegacyVisitRecord: {
        type: 'object',
        properties: {
          visitedOn: { type: 'string', format: 'date-time' },
          closedAt: { type: 'string', format: 'date-time' },
        },
      },
      ConflictVisitRecord: {
        type: 'object',
        properties: {
          visitedOn: { type: 'string' },
          closedAt: { type: 'string', format: 'date-time' },
        },
      },
      ArrayVisitRecord: {
        type: 'object',
        properties: {
          visitedOn: {
            type: 'array',
            items: { type: 'string', format: 'date-time' },
          },
        },
      },
    });

  it('guards each variant property on its presence', () => {
    const context = makeRecordContext();
    const statements = buildDateTransformStatements({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/VisitRecord' },
          { $ref: '#/components/schemas/WeightRecord' },
        ],
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if ("visitedOn" in data && data.visitedOn != null) {',
        "  data.visitedOn = typeof data.visitedOn === 'string' ? new Date(data.visitedOn) : data.visitedOn;",
        '}',
      ].join('\n'),
    );
  });

  it('emits one block for a property two variants treat identically', () => {
    const context = makeRecordContext();
    const statements = buildDateTransformStatements({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/VisitRecord' },
          { $ref: '#/components/schemas/TreatmentRecord' },
        ],
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if ("visitedOn" in data && data.visitedOn != null) {',
        "  data.visitedOn = typeof data.visitedOn === 'string' ? new Date(data.visitedOn) : data.visitedOn;",
        '}',
        'if ("administeredAt" in data && data.administeredAt != null) {',
        "  data.administeredAt = typeof data.administeredAt === 'string' ? new Date(data.administeredAt) : data.administeredAt;",
        '}',
      ].join('\n'),
    );
  });

  it('skips only the property whose variants disagree', () => {
    const context = makeRecordContext();
    const statements = buildDateTransformStatements({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/LegacyVisitRecord' },
          { $ref: '#/components/schemas/ConflictVisitRecord' },
        ],
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if ("closedAt" in data && data.closedAt != null) {',
        "  data.closedAt = typeof data.closedAt === 'string' ? new Date(data.closedAt) : data.closedAt;",
        '}',
      ].join('\n'),
    );
  });

  // The comparator must catch disagreement even when BOTH variants produce
  // non-empty statements for the property — not only the "one converts, one
  // doesn't" case above. Here `visitedOn` is a scalar `date-time` in one
  // variant and an array of `date-time` in the other: both convert, but to
  // textually different code, so the property is still dropped.
  it('drops a property when both variants convert it, but differently', () => {
    const context = makeRecordContext();
    const statements = buildDateTransformStatements({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/LegacyVisitRecord' },
          { $ref: '#/components/schemas/ArrayVisitRecord' },
        ],
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if ("closedAt" in data && data.closedAt != null) {',
        "  data.closedAt = typeof data.closedAt === 'string' ? new Date(data.closedAt) : data.closedAt;",
        '}',
      ].join('\n'),
    );
  });

  it('reaches dates nested in an array inside a variant', () => {
    const context = makeRecordContext();
    const statements = buildDateTransformStatements({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/VisitSeriesRecord' },
          { $ref: '#/components/schemas/WeightRecord' },
        ],
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if ("entries" in data && data.entries != null) {',
        '  for (let i0 = 0; i0 < data.entries.length; i0++) {',
        '    const item0 = data.entries[i0]!;',
        "    item0.visitedOn = typeof item0.visitedOn === 'string' ? new Date(item0.visitedOn) : item0.visitedOn;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('emits nothing when a variant is not object-shaped', () => {
    const context = makeRecordContext();
    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { $ref: '#/components/schemas/VisitRecord' },
            { type: 'string' },
          ],
        },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  it('emits nothing when no variant carries a date', () => {
    const context = makeRecordContext();
    expect(
      buildDateTransformStatements({
        schema: { anyOf: [{ $ref: '#/components/schemas/WeightRecord' }] },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  it('walks a union used as a map value', () => {
    const context = makeRecordContext();
    const statements = buildDateTransformStatements({
      schema: {
        type: 'object',
        additionalProperties: {
          anyOf: [
            { $ref: '#/components/schemas/VisitRecord' },
            { $ref: '#/components/schemas/WeightRecord' },
          ],
        },
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'for (const key0 of Object.keys(data)) {',
        '  const item0 = data[key0]!;',
        '  if ("visitedOn" in item0 && item0.visitedOn != null) {',
        "    item0.visitedOn = typeof item0.visitedOn === 'string' ? new Date(item0.visitedOn) : item0.visitedOn;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  // CRITICAL fix-round-1 regression, expectation corrected in fix-round-2: a
  // variant resolved through a fresh, call-local `normalizeSchema` (rather
  // than through the same `visitedRefs` bookkeeping `buildStatements` uses
  // everywhere else) never registered its own `$ref`, so a variant that
  // refers back to an ancestor already being walked resolved successfully
  // every time and recursed forever — this schema overflowed the stack.
  //
  // The fix-round-1 patch stopped the overflow but returned a plain
  // `emptyResult()` on the cycle, which only dropped the union itself
  // (`child`) while leaving `at` converted — but the generated model types
  // `child.at` as `Date` too, so a caller reading it would call
  // `.toISOString()` on a string and throw at runtime. Every OTHER recursive
  // shape in this file emits nothing for the WHOLE subtree once a cycle
  // closes (see `'emits nothing for a recursive schema rather than
  // converting only its first level'` below), and the discriminated-union
  // spelling of this same schema (`buildMappedUnionStatements`, which
  // propagates `inner.cyclicRefs`) already followed that rule — the
  // structural path now does too: the cycle is signalled via `cyclicRefs`,
  // so Node's own `buildStatements` call sees its own ref come back and
  // drops `at` as well.
  it('emits nothing for the whole schema when a union variant recursively refers back to an ancestor', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            anyOf: [
              { $ref: '#/components/schemas/Node' },
              { $ref: '#/components/schemas/Leaf' },
            ],
          },
        },
      },
      Leaf: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
    });

    expect(() =>
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context,
      }),
    ).not.toThrow();

    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);

    // The discriminated-union spelling of the identical schema (mapping
    // `child`'s two variants instead of leaving them undiscriminated) must
    // agree: both are "a union variant recursively refers back to an
    // ancestor," and both must drop the whole schema, not just the union.
    const mappedContext = makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Node' },
              { $ref: '#/components/schemas/Leaf' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                node: '#/components/schemas/Node',
                leaf: '#/components/schemas/Leaf',
              },
            },
          },
        },
      },
      Leaf: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context: mappedContext,
      }),
    ).toEqual([]);
  });

  // ALSO FIX, fix-round-2: registering every variant's ref for the whole
  // union body (rather than one at a time) made a reference from one
  // variant to an unrelated SIBLING variant look identical to a genuine
  // cycle — `Dog`'s ref was still active from resolving it as `anyOf`'s
  // second member while `Cat.pal: { $ref: Dog }` was being walked, so
  // `pal`'s conversion was silently dropped even though nothing here is
  // recursive. This walked fine before the fix-round-1 amend; pinning it so
  // it can't regress again.
  it('walks a property that references a sibling variant of the same union', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        properties: {
          vaccinatedOn: { type: 'string', format: 'date-time' },
          pal: { $ref: '#/components/schemas/Dog' },
        },
      },
      Dog: {
        type: 'object',
        properties: {
          adoptedOn: { type: 'string', format: 'date-time' },
        },
      },
    });

    const statements = buildDateTransformStatements({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/Cat' },
          { $ref: '#/components/schemas/Dog' },
        ],
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if ("vaccinatedOn" in data && data.vaccinatedOn != null) {',
        "  data.vaccinatedOn = typeof data.vaccinatedOn === 'string' ? new Date(data.vaccinatedOn) : data.vaccinatedOn;",
        '}',
        'if ("pal" in data && data.pal != null) {',
        '  if (data.pal.adoptedOn != null) {',
        "    data.pal.adoptedOn = typeof data.pal.adoptedOn === 'string' ? new Date(data.pal.adoptedOn) : data.pal.adoptedOn;",
        '  }',
        '}',
        'if ("adoptedOn" in data && data.adoptedOn != null) {',
        "  data.adoptedOn = typeof data.adoptedOn === 'string' ? new Date(data.adoptedOn) : data.adoptedOn;",
        '}',
      ].join('\n'),
    );
  });

  // IMPORTANT fix-round-3 regression: fix-round-2 restored the recursion
  // rule for a variant referring DIRECTLY back to an ancestor, but two
  // separate leaks still swallowed the `cyclicRefs` signal for every other
  // shape of cycle, so the structural and mapped spellings of an otherwise
  // identical schema could disagree — which is exactly the defect this
  // whole area exists to prevent. All three regressions below assert
  // equivalence between the two spellings directly, rather than only
  // pinning a literal string, since that equivalence is the property that
  // broke.
  //
  // Leak A: a cycle detected *below* a variant's own ref (not at the ref
  // itself — here, one property removed, through a `Wrapper`) surfaced as
  // an empty-statements result that still carried `cyclicRefs`, and the
  // cross-variant comparator's early returns (`first.statements.length ===
  // 0`, and the "variants disagree" branch) both discarded it by returning
  // a fresh `emptyResult()` instead of propagating it.
  it('emits nothing for the whole schema when a union variant refers back to an ancestor through an intermediate schema', () => {
    const buildContext = () =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: {
              anyOf: [
                { $ref: '#/components/schemas/Wrapper' },
                { $ref: '#/components/schemas/Leaf' },
              ],
            },
          },
        },
        Wrapper: {
          type: 'object',
          properties: { back: { $ref: '#/components/schemas/Node' } },
        },
        Leaf: {
          type: 'object',
          properties: { name: { type: 'string' } },
        },
      });

    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context: buildContext(),
      }),
    ).toEqual([]);

    // The mapped spelling of the identical shape (`child` as `oneOf` +
    // `discriminator.mapping` instead of a bare `anyOf`) must agree.
    const mappedContext = makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Wrapper' },
              { $ref: '#/components/schemas/Leaf' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                wrapper: '#/components/schemas/Wrapper',
                leaf: '#/components/schemas/Leaf',
              },
            },
          },
        },
      },
      Wrapper: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Node' } },
      },
      Leaf: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context: mappedContext,
      }),
    ).toEqual([]);
  });

  // Leak B: when the union itself is what registered the cyclic ref (a
  // root-level union, or any union whose variant ref isn't already on an
  // ancestor's stack), nobody above the union ever checks
  // `cyclicRefs.has(ref)` for it — the ordinary `buildResolvedStatements`
  // pairing of "register a ref, then check for it in the merged result" was
  // only half-applied: the union registered the ref but never performed the
  // matching check-and-drop for its own variants.
  it('emits nothing for a root-level union whose own variant refers back to itself', () => {
    const buildContext = () =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            self: { $ref: '#/components/schemas/Node' },
          },
        },
        Leaf: {
          type: 'object',
          properties: { name: { type: 'string' } },
        },
      });

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { $ref: '#/components/schemas/Node' },
            { $ref: '#/components/schemas/Leaf' },
          ],
        },
        accessor: 'data',
        context: buildContext(),
      }),
    ).toEqual([]);

    // The mapped spelling of the identical root union must agree.
    expect(
      buildDateTransformStatements({
        schema: {
          oneOf: [
            { $ref: '#/components/schemas/Node' },
            { $ref: '#/components/schemas/Leaf' },
          ],
          discriminator: {
            propertyName: 'kind',
            mapping: {
              node: '#/components/schemas/Node',
              leaf: '#/components/schemas/Leaf',
            },
          },
        },
        accessor: 'data',
        context: buildContext(),
      }),
    ).toEqual([]);
  });

  // Both leaks together: A and B are mutually recursive through each other
  // (not self-referential individually), so neither the ancestor-registers
  // path nor the union-registers-its-own-ref path alone would have caught
  // this — both fixes are needed, or this over-converts (before the fix,
  // this schema converted `data.x.at` AND `data.at`, neither of which is
  // safe once the model's declared type is considered).
  it('emits nothing for a root-level union of mutually recursive variants', () => {
    const buildContext = () =>
      makeContext({
        A: {
          type: 'object',
          properties: { x: { $ref: '#/components/schemas/B' } },
        },
        B: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            a: { $ref: '#/components/schemas/A' },
          },
        },
      });

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { $ref: '#/components/schemas/A' },
            { $ref: '#/components/schemas/B' },
          ],
        },
        accessor: 'data',
        context: buildContext(),
      }),
    ).toEqual([]);

    // The mapped spelling of the identical root union must agree.
    expect(
      buildDateTransformStatements({
        schema: {
          oneOf: [
            { $ref: '#/components/schemas/A' },
            { $ref: '#/components/schemas/B' },
          ],
          discriminator: {
            propertyName: 'kind',
            mapping: {
              a: '#/components/schemas/A',
              b: '#/components/schemas/B',
            },
          },
        },
        accessor: 'data',
        context: buildContext(),
      }),
    ).toEqual([]);
  });

  // IMPORTANT fix-round-1 regression: `isObjectVariant` resolved a variant's
  // `$ref` unguarded, so a variant pointing at a schema that doesn't exist
  // threw out of `buildDateTransformStatements` (and every caller, none of
  // which catch). An unresolvable variant must mean the union — like a
  // discriminated union's own unresolvable mapping target — contributes
  // nothing, not that generation dies.
  it('emits nothing rather than throwing when a variant ref is unresolvable', () => {
    const context = makeRecordContext();

    expect(() =>
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { $ref: '#/components/schemas/VisitRecord' },
            { $ref: '#/components/schemas/DoesNotExist' },
          ],
        },
        accessor: 'data',
        context,
      }),
    ).not.toThrow();

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { $ref: '#/components/schemas/VisitRecord' },
            { $ref: '#/components/schemas/DoesNotExist' },
          ],
        },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  // An `allOf` variant is flattened only when every branch is a plain object.
  // A branch that is not leaves the variant without properties of its own,
  // so it still disqualifies the whole union.
  it('disqualifies the union when an allOf variant has a branch that is not a plain object', () => {
    const context = makeContext({
      Base: {
        type: 'array',
        items: { type: 'string', format: 'date-time' },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { allOf: [{ $ref: '#/components/schemas/Base' }] },
            {
              type: 'object',
              properties: { on: { type: 'string', format: 'date' } },
            },
          ],
        },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  it('disqualifies the union when an allOf variant has a branch that allows a scalar', () => {
    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              allOf: [
                { type: 'string' },
                { properties: { at: { type: 'string', format: 'date-time' } } },
              ],
            },
            {
              type: 'object',
              properties: { on: { type: 'string', format: 'date' } },
            },
          ],
        },
        accessor: 'data',
        context: makeContext({}),
      }),
    ).toEqual([]);
  });

  it('disqualifies the union when an allOf variant that cannot be flattened declares its own properties', () => {
    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              allOf: [{ type: 'string' }],
              properties: { at: { type: 'string', format: 'date-time' } },
            },
            {
              type: 'object',
              properties: { on: { type: 'string', format: 'date' } },
            },
          ],
        },
        accessor: 'data',
        context: makeContext({}),
      }),
    ).toEqual([]);
  });

  it('disqualifies the union when no level of an allOf variant declares an object type', () => {
    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              allOf: [
                { properties: { at: { type: 'string', format: 'date-time' } } },
              ],
            },
            {
              type: 'object',
              properties: { on: { type: 'string', format: 'date' } },
            },
          ],
        },
        accessor: 'data',
        context: makeContext({}),
      }),
    ).toEqual([]);
  });

  it('walks the own properties of an object-typed variant whose allOf cannot be flattened', () => {
    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              type: 'object',
              allOf: [
                {
                  anyOf: [
                    { type: 'object', properties: { a: { type: 'string' } } },
                    { type: 'object', properties: { b: { type: 'string' } } },
                  ],
                },
              ],
              properties: { at: { type: 'string', format: 'date-time' } },
            },
            {
              type: 'object',
              properties: { on: { type: 'string', format: 'date' } },
            },
          ],
        },
        accessor: 'data',
        context: makeContext({}),
      }),
    ).toEqual([
      'if ("at" in data && data.at != null) {',
      "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
      '}',
      'if ("on" in data && data.on != null) {',
      "  data.on = typeof data.on === 'string' ? new Date(data.on) : data.on;",
      '}',
    ]);
  });

  it('disqualifies the union when a variant with properties also allows a scalar type', () => {
    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              type: ['object', 'string'],
              properties: { at: { type: 'string', format: 'date-time' } },
            },
            {
              type: 'object',
              properties: { on: { type: 'string', format: 'date' } },
            },
          ],
        },
        accessor: 'data',
        context: makeContext({}),
      }),
    ).toEqual([]);
  });

  it('walks the properties a variant inherits through allOf', () => {
    const context = makeContext({
      Pet: {
        type: 'object',
        required: ['kind', 'bornAt'],
        properties: {
          kind: { type: 'string' },
          bornAt: { type: 'string', format: 'date-time' },
        },
      },
      Cat: {
        allOf: [
          { $ref: '#/components/schemas/Pet' },
          { type: 'object', properties: { indoor: { type: 'boolean' } } },
        ],
      },
      Dog: {
        allOf: [
          { $ref: '#/components/schemas/Pet' },
          {
            type: 'object',
            properties: { adoptedAt: { type: 'string', format: 'date-time' } },
          },
        ],
      },
    });

    expect(
      buildDateTransformStatements({
        schema: {
          oneOf: [
            { $ref: '#/components/schemas/Cat' },
            { $ref: '#/components/schemas/Dog' },
          ],
        },
        accessor: 'data',
        context,
      }).join('\n'),
    ).toBe(
      [
        'if ("bornAt" in data && data.bornAt != null) {',
        "  data.bornAt = typeof data.bornAt === 'string' ? new Date(data.bornAt) : data.bornAt;",
        '}',
        'if ("adoptedAt" in data && data.adoptedAt != null) {',
        "  data.adoptedAt = typeof data.adoptedAt === 'string' ? new Date(data.adoptedAt) : data.adoptedAt;",
        '}',
      ].join('\n'),
    );
  });

  it('drops an allOf variant whose inherited branch is recursive, as the mapped spelling does', () => {
    const context = makeContext({
      Tree: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          next: { $ref: '#/components/schemas/Tree' },
        },
      },
      Branch: {
        allOf: [
          { $ref: '#/components/schemas/Tree' },
          { type: 'object', properties: { kind: { type: 'string' } } },
        ],
      },
      Leaf: {
        type: 'object',
        properties: {
          kind: { type: 'string' },
          on: { type: 'string', format: 'date-time' },
        },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: {
          oneOf: [
            { $ref: '#/components/schemas/Branch' },
            { $ref: '#/components/schemas/Leaf' },
          ],
        },
        accessor: 'data',
        context,
      }).join('\n'),
    ).toBe(
      [
        'if ("on" in data && data.on != null) {',
        "  data.on = typeof data.on === 'string' ? new Date(data.on) : data.on;",
        '}',
      ].join('\n'),
    );
  });

  it('converts a date a variant redeclares from its allOf branch once', () => {
    const at = { type: 'string', format: 'date-time' } as const;

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              type: 'object',
              properties: { at },
              allOf: [{ type: 'object', properties: { at } }],
            },
            { type: 'object', properties: { at } },
          ],
        },
        accessor: 'data',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if ("at" in data && data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
      ].join('\n'),
    );
  });

  it('keeps the readOnly of a date a variant redeclares from its allOf branch', () => {
    const at = { type: 'string', format: 'date-time', readOnly: true } as const;

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              type: 'object',
              properties: { at },
              allOf: [{ type: 'object', properties: { at } }],
            },
            {
              type: 'object',
              properties: { n: { type: 'string', format: 'date-time' } },
            },
          ],
        },
        accessor: 'data',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if ("at" in data && data.at != null) {',
        "  (data as { -readonly [K in keyof typeof data]: (typeof data)[K] }).at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if ("n" in data && data.n != null) {',
        "  data.n = typeof data.n === 'string' ? new Date(data.n) : data.n;",
        '}',
      ].join('\n'),
    );
  });

  it('converts the dates of every declaration of a key a variant redeclares', () => {
    const context = makeContext({
      Base: {
        type: 'object',
        properties: {
          payload: {
            type: 'object',
            properties: { created: { type: 'string', format: 'date-time' } },
          },
        },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              allOf: [{ $ref: '#/components/schemas/Base' }],
              properties: {
                payload: {
                  type: 'object',
                  properties: {
                    updated: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
            { type: 'object', properties: { other: { type: 'string' } } },
          ],
        },
        accessor: 'data',
        context,
      }).join('\n'),
    ).toBe(
      [
        'if ("payload" in data && data.payload != null) {',
        '  if (data.payload.created != null) {',
        "    data.payload.created = typeof data.payload.created === 'string' ? new Date(data.payload.created) : data.payload.created;",
        '  }',
        '}',
        'if ("payload" in data && data.payload != null) {',
        '  if (data.payload.updated != null) {',
        "    data.payload.updated = typeof data.payload.updated === 'string' ? new Date(data.payload.updated) : data.payload.updated;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('walks a property referring to a schema the variant also inherits from', () => {
    const context = makeContext({
      Base: {
        type: 'object',
        properties: { at: { type: 'string', format: 'date-time' } },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            {
              allOf: [{ $ref: '#/components/schemas/Base' }],
              properties: { child: { $ref: '#/components/schemas/Base' } },
            },
            { type: 'object', properties: { other: { type: 'string' } } },
          ],
        },
        accessor: 'data',
        context,
      }).join('\n'),
    ).toBe(
      [
        'if ("at" in data && data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if ("child" in data && data.child != null) {',
        '  if (data.child.at != null) {',
        "    data.child.at = typeof data.child.at === 'string' ? new Date(data.child.at) : data.child.at;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  // ALSO FIX fix-round-2, regression guard added fix-round-3: the previous
  // test for "not object-shaped" uses a pure array variant (`type: 'array'`,
  // no `properties`), which `hasOwnProperties` alone already rejects — that
  // test would still pass even with the `items`/`type: 'array'`
  // short-circuit deleted from `isObjectVariant`. This variant declares BOTH
  // `items` and `properties`, so only the short-circuit itself (checked
  // before `hasOwnProperties`) disqualifies it.
  it('disqualifies the union when a variant declares both items and properties', () => {
    const context = makeContext({
      WeightRecord: {
        type: 'object',
        required: ['recordType', 'kilograms'],
        properties: {
          recordType: { type: 'string', enum: ['weight'] },
          kilograms: { type: 'number' },
        },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { $ref: '#/components/schemas/WeightRecord' },
            {
              type: 'array',
              items: { type: 'string' },
              properties: { at: { type: 'string', format: 'date-time' } },
            } as OpenApiSchemaObject,
          ],
        },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  // ---------------------------------------------------------------------
  // Fix round 4: every exit of the union walk must carry what it already
  // learned.
  //
  // Three early returns in the variant loop used to abandon the union
  // mid-walk and return a result built from nothing but the variant that
  // tripped them — an unresolvable sibling, a non-object sibling, or a
  // sibling whose ref an ancestor was already expanding — discarding every
  // `cyclicRefs` entry the variants walked before it had collected. And
  // when the tripping variant came FIRST, the cycle reachable only through
  // a later variant was never discovered at all, so the same shape
  // converted or didn't depending on the order the spec happened to list
  // its variants in. Both orderings are asserted in each test below for
  // that reason.
  //
  // In all four shapes an ancestor (`Node`, or `Outer`) is recursive
  // through one variant, so the standing rule covers the whole schema:
  // emit nothing rather than convert the levels above the cycle and leave
  // the deeper dates as strings while the generated model types them
  // `Date`. The discriminated-with-mapping spelling is the reference
  // implementation of that rule, so each test asserts that spelling of the
  // same cycle beside the structural one — and, so that `[]` can never be
  // mistaken for "nothing here could ever convert", asserts that the same
  // mapped union with the cycle broken does emit a real switch.
  // ---------------------------------------------------------------------

  const nodeStatements = (context: ContextSpec) =>
    buildDateTransformStatements({
      schema: { $ref: '#/components/schemas/Node' },
      accessor: 'data',
      context,
    });

  // `child`'s cycle-carrying variant spelled with a discriminator mapping
  // instead of walked structurally. Its sibling is a named object schema
  // because a mapping key can only target one — the sibling's shape is what
  // the structural walk trips over, not what makes the schema unsafe, and
  // the cycle both spellings have to find, `Wrapper.back` -> `Node`, is
  // identical.
  const makeMappedCyclicNodeContext = () =>
    makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Wrapper' },
              { $ref: '#/components/schemas/Plain' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                wrapper: '#/components/schemas/Wrapper',
                plain: '#/components/schemas/Plain',
              },
            },
          },
        },
      },
      Wrapper: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Node' } },
      },
      Plain: {
        type: 'object',
        properties: { seenAt: { type: 'string', format: 'date-time' } },
      },
    });

  // The same mapped union with the cycle broken — `Wrapper.back` points at
  // the date-carrying `Plain` instead of back at `Node` — and nothing else
  // changed. Every `[]` below is the cycle's doing, not an inert schema.
  const makeMappedAcyclicNodeContext = () =>
    makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Wrapper' },
              { $ref: '#/components/schemas/Plain' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                wrapper: '#/components/schemas/Wrapper',
                plain: '#/components/schemas/Plain',
              },
            },
          },
        },
      },
      Wrapper: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Plain' } },
      },
      Plain: {
        type: 'object',
        properties: { seenAt: { type: 'string', format: 'date-time' } },
      },
    });

  const mappedAcyclicNodeOutput = [
    'if (data.at != null) {',
    "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
    '}',
    'if (data.child != null) {',
    '  switch (data.child.kind) {',
    '    case "wrapper": {',
    '      if (data.child.back != null) {',
    '        if (data.child.back.seenAt != null) {',
    "          data.child.back.seenAt = typeof data.child.back.seenAt === 'string' ? new Date(data.child.back.seenAt) : data.child.back.seenAt;",
    '        }',
    '      }',
    '      break;',
    '    }',
    '    case "plain": {',
    '      if (data.child.seenAt != null) {',
    "        data.child.seenAt = typeof data.child.seenAt === 'string' ? new Date(data.child.seenAt) : data.child.seenAt;",
    '      }',
    '      break;',
    '    }',
    '  }',
    '}',
  ].join('\n');

  it('emits nothing when a cycle sits behind one variant and a scalar variant disqualifies the union', () => {
    const makeScalarSiblingContext = (
      variants: NonNullable<OpenApiNonBooleanSchemaObject['anyOf']>,
    ) =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: { anyOf: variants },
          },
        },
        Wrapper: {
          type: 'object',
          properties: { back: { $ref: '#/components/schemas/Node' } },
        },
      });

    // Walking `Wrapper` collects the `Node` cycle; the scalar sibling then
    // disqualifies the union. The cycle has to survive that either way
    // round, so `data.at` — typed `Date` at every depth of the recursion —
    // is never converted on its own.
    expect(
      nodeStatements(
        makeScalarSiblingContext([
          { $ref: '#/components/schemas/Wrapper' },
          { type: 'string' },
        ]),
      ),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeScalarSiblingContext([
          { type: 'string' },
          { $ref: '#/components/schemas/Wrapper' },
        ]),
      ),
    ).toEqual([]);

    expect(nodeStatements(makeMappedCyclicNodeContext())).toEqual([]);

    expect(nodeStatements(makeMappedAcyclicNodeContext()).join('\n')).toBe(
      mappedAcyclicNodeOutput,
    );
  });

  it('emits nothing when a cycle sits behind the variant beside an array variant', () => {
    const makeArraySiblingContext = (
      variants: NonNullable<OpenApiNonBooleanSchemaObject['anyOf']>,
    ) =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: { anyOf: variants },
          },
        },
        Wrapper: {
          type: 'object',
          properties: { back: { $ref: '#/components/schemas/Node' } },
        },
      });

    expect(
      nodeStatements(
        makeArraySiblingContext([
          { $ref: '#/components/schemas/Wrapper' },
          { type: 'array', items: { type: 'string' } },
        ]),
      ),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeArraySiblingContext([
          { type: 'array', items: { type: 'string' } },
          { $ref: '#/components/schemas/Wrapper' },
        ]),
      ),
    ).toEqual([]);

    expect(nodeStatements(makeMappedCyclicNodeContext())).toEqual([]);

    expect(nodeStatements(makeMappedAcyclicNodeContext()).join('\n')).toBe(
      mappedAcyclicNodeOutput,
    );
  });

  it('emits nothing when a cycle sits behind one variant and an unresolvable variant disqualifies the union', () => {
    const makeBrokenSiblingContext = (
      variants: NonNullable<OpenApiNonBooleanSchemaObject['anyOf']>,
    ) =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: { anyOf: variants },
          },
        },
        Wrapper: {
          type: 'object',
          properties: { back: { $ref: '#/components/schemas/Node' } },
        },
      });

    expect(
      nodeStatements(
        makeBrokenSiblingContext([
          { $ref: '#/components/schemas/Wrapper' },
          { $ref: '#/components/schemas/DoesNotExist' },
        ]),
      ),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeBrokenSiblingContext([
          { $ref: '#/components/schemas/DoesNotExist' },
          { $ref: '#/components/schemas/Wrapper' },
        ]),
      ),
    ).toEqual([]);

    // Here the mapped spelling is the identical schema, mapping the very
    // same two variants: the broken target is skipped, the good one finds
    // the cycle, and the whole schema drops.
    const mappedContext = makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Wrapper' },
              { $ref: '#/components/schemas/DoesNotExist' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                wrapper: '#/components/schemas/Wrapper',
                gone: '#/components/schemas/DoesNotExist',
              },
            },
          },
        },
      },
      Wrapper: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Node' } },
      },
    });

    expect(nodeStatements(mappedContext)).toEqual([]);

    // Same mapped schema, cycle broken (`Wrapper.back` -> `Plain`), broken
    // mapping target left in place: a real switch, with the one resolvable
    // case in it.
    const acyclicMappedContext = makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Wrapper' },
              { $ref: '#/components/schemas/DoesNotExist' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                wrapper: '#/components/schemas/Wrapper',
                gone: '#/components/schemas/DoesNotExist',
              },
            },
          },
        },
      },
      Wrapper: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Plain' } },
      },
      Plain: {
        type: 'object',
        properties: { seenAt: { type: 'string', format: 'date-time' } },
      },
    });

    expect(nodeStatements(acyclicMappedContext).join('\n')).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  switch (data.child.kind) {',
        '    case "wrapper": {',
        '      if (data.child.back != null) {',
        '        if (data.child.back.seenAt != null) {',
        "          data.child.back.seenAt = typeof data.child.back.seenAt === 'string' ? new Date(data.child.back.seenAt) : data.child.back.seenAt;",
        '        }',
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('reports a cycle closing on a further-out ancestor when another variant is the nearer ancestor ref', () => {
    // `Node` is a variant of its own union, so walking that variant hands
    // back `Node` — which `Node` itself then consumes. The cycle that
    // matters is the other one: `Wrapper.back` -> `Outer`, two levels out.
    // Returning only `{ Node }` from the variant loop left `Outer`
    // converting `oat` while everything under `node` stayed a string.
    const makeOuterContext = (
      variants: NonNullable<OpenApiNonBooleanSchemaObject['anyOf']>,
    ) =>
      makeContext({
        Outer: {
          type: 'object',
          properties: {
            oat: { type: 'string', format: 'date-time' },
            node: { $ref: '#/components/schemas/Node' },
          },
        },
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: { anyOf: variants },
          },
        },
        Wrapper: {
          type: 'object',
          properties: { back: { $ref: '#/components/schemas/Outer' } },
        },
      });

    const outerStatements = (context: ContextSpec) =>
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Outer' },
        accessor: 'data',
        context,
      });

    expect(
      outerStatements(
        makeOuterContext([
          { $ref: '#/components/schemas/Wrapper' },
          { $ref: '#/components/schemas/Node' },
        ]),
      ),
    ).toEqual([]);

    expect(
      outerStatements(
        makeOuterContext([
          { $ref: '#/components/schemas/Node' },
          { $ref: '#/components/schemas/Wrapper' },
        ]),
      ),
    ).toEqual([]);

    // The identical schema with `child` spelled as a mapped union.
    const mappedContext = makeContext({
      Outer: {
        type: 'object',
        properties: {
          oat: { type: 'string', format: 'date-time' },
          node: { $ref: '#/components/schemas/Node' },
        },
      },
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Wrapper' },
              { $ref: '#/components/schemas/Node' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                wrapper: '#/components/schemas/Wrapper',
                node: '#/components/schemas/Node',
              },
            },
          },
        },
      },
      Wrapper: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Outer' } },
      },
    });

    expect(outerStatements(mappedContext)).toEqual([]);

    // Both cycles broken — `Wrapper.back` -> `Plain` and the self-mapped
    // `Node` case replaced by `Plain` — and the same mapped union emits a
    // real switch three levels deep.
    const acyclicMappedContext = makeContext({
      Outer: {
        type: 'object',
        properties: {
          oat: { type: 'string', format: 'date-time' },
          node: { $ref: '#/components/schemas/Node' },
        },
      },
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: {
            oneOf: [
              { $ref: '#/components/schemas/Wrapper' },
              { $ref: '#/components/schemas/Plain' },
            ],
            discriminator: {
              propertyName: 'kind',
              mapping: {
                wrapper: '#/components/schemas/Wrapper',
                plain: '#/components/schemas/Plain',
              },
            },
          },
        },
      },
      Wrapper: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Plain' } },
      },
      Plain: {
        type: 'object',
        properties: { seenAt: { type: 'string', format: 'date-time' } },
      },
    });

    expect(outerStatements(acyclicMappedContext).join('\n')).toBe(
      [
        'if (data.oat != null) {',
        "  data.oat = typeof data.oat === 'string' ? new Date(data.oat) : data.oat;",
        '}',
        'if (data.node != null) {',
        '  if (data.node.at != null) {',
        "    data.node.at = typeof data.node.at === 'string' ? new Date(data.node.at) : data.node.at;",
        '  }',
        '  if (data.node.child != null) {',
        '    switch (data.node.child.kind) {',
        '      case "wrapper": {',
        '        if (data.node.child.back != null) {',
        '          if (data.node.child.back.seenAt != null) {',
        "            data.node.child.back.seenAt = typeof data.node.child.back.seenAt === 'string' ? new Date(data.node.child.back.seenAt) : data.node.child.back.seenAt;",
        '          }',
        '        }',
        '        break;',
        '      }',
        '      case "plain": {',
        '        if (data.node.child.seenAt != null) {',
        "          data.node.child.seenAt = typeof data.node.child.seenAt === 'string' ? new Date(data.node.child.seenAt) : data.node.child.seenAt;",
        '        }',
        '        break;',
        '      }',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('walks a disqualifying variant anyway, so a cycle only it can reach still drops the schema', () => {
    // The one variant is both array- and object-shaped, which disqualifies
    // the union outright — but its `properties` are where the cycle back to
    // `Node` lives. Judging the variant and walking it have to be separate
    // steps for this to be found at all: a walk that skipped every variant
    // it had already disqualified would convert `data.at` and leave
    // `data.child.back.at`, typed `Date` by the model, a string.
    const makeHybridContext = (back: string) =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: { anyOf: [{ $ref: '#/components/schemas/Hybrid' }] },
          },
        },
        Hybrid: {
          type: 'array',
          items: { type: 'string' },
          properties: { back: { $ref: back } },
        } as OpenApiSchemaObject,
        Plain: {
          type: 'object',
          properties: { seenAt: { type: 'string', format: 'date-time' } },
        },
      });

    expect(
      nodeStatements(makeHybridContext('#/components/schemas/Node')),
    ).toEqual([]);

    // The mapped spelling of the identical schema agrees: it walks the
    // mapping target whatever shape it is, finds the same cycle, and drops
    // the whole schema.
    const makeMappedHybridContext = (back: string) =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: {
              oneOf: [{ $ref: '#/components/schemas/Hybrid' }],
              discriminator: {
                propertyName: 'kind',
                mapping: { hybrid: '#/components/schemas/Hybrid' },
              },
            },
          },
        },
        Hybrid: {
          type: 'array',
          items: { type: 'string' },
          properties: { back: { $ref: back } },
        } as OpenApiSchemaObject,
        Plain: {
          type: 'object',
          properties: { seenAt: { type: 'string', format: 'date-time' } },
        },
      });

    expect(
      nodeStatements(makeMappedHybridContext('#/components/schemas/Node')),
    ).toEqual([]);

    // Cycle broken, everything else identical: a real switch.
    expect(
      nodeStatements(
        makeMappedHybridContext('#/components/schemas/Plain'),
      ).join('\n'),
    ).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  switch (data.child.kind) {',
        '    case "hybrid": {',
        '      if (data.child.back != null) {',
        '        if (data.child.back.seenAt != null) {',
        "          data.child.back.seenAt = typeof data.child.back.seenAt === 'string' ? new Date(data.child.back.seenAt) : data.child.back.seenAt;",
        '        }',
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it("emits nothing when the only path to a cycle runs through an array variant's items", () => {
    // The array variant disqualifies the union, and the cycle back to `Node`
    // is inside that variant's `items` — a place the per-property walk never
    // reads. A disqualified union emits nothing either way, so it walks its
    // variants the way the mapped spelling does (statements discarded, refs
    // kept); without that, `data.at` converted while every `back.at` under
    // `data.child`, typed `Date` by the model, stayed a string.
    const makeItemsCycleContext = (
      back: string,
      variants: NonNullable<OpenApiNonBooleanSchemaObject['anyOf']>,
    ) =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: { anyOf: variants },
          },
        },
        Obj: {
          type: 'object',
          properties: { seenAt: { type: 'string', format: 'date-time' } },
        },
        Wrapper: {
          type: 'object',
          properties: { back: { $ref: back } },
        },
        Plain: {
          type: 'object',
          properties: { pickedAt: { type: 'string', format: 'date-time' } },
        },
      });

    const objVariant = { $ref: '#/components/schemas/Obj' };
    const arrayVariant = {
      type: 'array',
      items: { $ref: '#/components/schemas/Wrapper' },
    } as OpenApiSchemaObject;

    expect(
      nodeStatements(
        makeItemsCycleContext('#/components/schemas/Node', [
          objVariant,
          arrayVariant,
        ]),
      ),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeItemsCycleContext('#/components/schemas/Node', [
          arrayVariant,
          objVariant,
        ]),
      ),
    ).toEqual([]);

    // Same schema, cycle broken (`Wrapper.back` -> `Plain`): the union
    // converts, so the `[]` above is the cycle's doing.
    expect(
      nodeStatements(
        makeItemsCycleContext('#/components/schemas/Plain', [
          objVariant,
          arrayVariant,
        ]),
      ).join('\n'),
    ).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  if (Array.isArray(data.child)) {',
        '    for (let i0 = 0; i0 < data.child.length; i0++) {',
        '      const item0 = data.child[i0]!;',
        '      if (item0.back != null) {',
        '        if (item0.back.pickedAt != null) {',
        "          item0.back.pickedAt = typeof item0.back.pickedAt === 'string' ? new Date(item0.back.pickedAt) : item0.back.pickedAt;",
        '        }',
        '      }',
        '    }',
        '  }',
        '  if (!Array.isArray(data.child)) {',
        '    if ("seenAt" in data.child && data.child.seenAt != null) {',
        "      data.child.seenAt = typeof data.child.seenAt === 'string' ? new Date(data.child.seenAt) : data.child.seenAt;",
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );

    // The identical schema with `child` spelled as a mapped union: the array
    // variant becomes a named schema, which is the only difference.
    const makeMappedItemsCycleContext = (back: string) =>
      makeContext({
        Node: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            child: {
              oneOf: [
                { $ref: '#/components/schemas/Obj' },
                { $ref: '#/components/schemas/Arr' },
              ],
              discriminator: {
                propertyName: 'kind',
                mapping: {
                  obj: '#/components/schemas/Obj',
                  arr: '#/components/schemas/Arr',
                },
              },
            },
          },
        },
        Obj: {
          type: 'object',
          properties: { seenAt: { type: 'string', format: 'date-time' } },
        },
        Arr: {
          type: 'array',
          items: { $ref: '#/components/schemas/Wrapper' },
        } as OpenApiSchemaObject,
        Wrapper: {
          type: 'object',
          properties: { back: { $ref: back } },
        },
        Plain: {
          type: 'object',
          properties: { pickedAt: { type: 'string', format: 'date-time' } },
        },
      });

    expect(
      nodeStatements(makeMappedItemsCycleContext('#/components/schemas/Node')),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeMappedItemsCycleContext('#/components/schemas/Plain'),
      ).join('\n'),
    ).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  switch (data.child.kind) {',
        '    case "obj": {',
        '      if (data.child.seenAt != null) {',
        "        data.child.seenAt = typeof data.child.seenAt === 'string' ? new Date(data.child.seenAt) : data.child.seenAt;",
        '      }',
        '      break;',
        '    }',
        '    case "arr": {',
        '      for (let i0 = 0; i0 < data.child.length; i0++) {',
        '        const item0 = data.child[i0]!;',
        '        if (item0.back != null) {',
        '          if (item0.back.pickedAt != null) {',
        "            item0.back.pickedAt = typeof item0.back.pickedAt === 'string' ? new Date(item0.back.pickedAt) : item0.back.pickedAt;",
        '          }',
        '        }',
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  // ---------------------------------------------------------------------
  // Fix round 5: detect the cycle without converting.
  //
  // A variant that declares its own `properties` is *admitted* — the union
  // is not disqualified and does convert — but the per-property walk reads
  // `variantSchema.properties` and nothing else, so an `allOf` branch or a
  // nested union sitting beside those properties is never looked at. A
  // cycle hiding there was invisible to this spelling while the mapped
  // spelling of the same schema walked the branch, found it and dropped the
  // whole subtree. Those branches are now walked for their refs alone,
  // their statements discarded: the union stops converting when a cycle is
  // reachable through a branch it may not convert, and keeps converting its
  // own properties when there is none. An `allOf` whose branches are all
  // plain objects is since flattened into the variant instead, so
  // `Base.inherited` below converts in both spellings.
  // ---------------------------------------------------------------------

  const unwalkedBranchUnions = {
    structural: {
      anyOf: [
        { $ref: '#/components/schemas/V1' },
        { $ref: '#/components/schemas/V2' },
      ],
    } as OpenApiSchemaObject,
    mapped: {
      oneOf: [
        { $ref: '#/components/schemas/V1' },
        { $ref: '#/components/schemas/V2' },
      ],
      discriminator: {
        propertyName: 'kind',
        mapping: {
          v1: '#/components/schemas/V1',
          v2: '#/components/schemas/V2',
        },
      },
    } as OpenApiSchemaObject,
  };

  // `V1` is the admitted variant carrying the unwalked branch; the branch
  // points at `Cyc` (which closes a cycle back to `Node`) or at `Base`
  // (which does not).
  const makeUnwalkedBranchContext = (
    union: OpenApiSchemaObject,
    v1: OpenApiSchemaObject,
  ) =>
    makeContext({
      Node: {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          child: union,
        },
      },
      V1: v1,
      V2: {
        type: 'object',
        properties: { p: { type: 'string', format: 'date-time' } },
      },
      Cyc: {
        type: 'object',
        properties: { back: { $ref: '#/components/schemas/Node' } },
      },
      Base: {
        type: 'object',
        properties: { inherited: { type: 'string', format: 'date-time' } },
      },
    });

  const convertsNodeAndVariantProperty = [
    'if (data.at != null) {',
    "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
    '}',
    'if (data.child != null) {',
    '  if ("p" in data.child && data.child.p != null) {',
    "    data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
    '  }',
    '}',
  ].join('\n');

  it("emits nothing when a cycle is reachable only through an admitted variant's allOf branch", () => {
    const v1 = (branch: string): OpenApiSchemaObject => ({
      type: 'object',
      properties: { p: { type: 'string', format: 'date-time' } },
      allOf: [{ $ref: branch }],
    });

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.structural,
          v1('#/components/schemas/Cyc'),
        ),
      ),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.mapped,
          v1('#/components/schemas/Cyc'),
        ),
      ),
    ).toEqual([]);

    // Cycle removed, nothing else changed: the mapped spelling emits a real
    // switch (and converts the `allOf`-inherited property, which is its
    // business, not this spelling's)…
    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.mapped,
          v1('#/components/schemas/Base'),
        ),
      ).join('\n'),
    ).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  switch (data.child.kind) {',
        '    case "v1": {',
        '      if (data.child.inherited != null) {',
        "        data.child.inherited = typeof data.child.inherited === 'string' ? new Date(data.child.inherited) : data.child.inherited;",
        '      }',
        '      if (data.child.p != null) {',
        "        data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
        '      }',
        '      break;',
        '    }',
        '    case "v2": {',
        '      if (data.child.p != null) {',
        "        data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );

    // …and the structural spelling converts the same properties, the one
    // inherited through the flattened `allOf` included.
    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.structural,
          v1('#/components/schemas/Base'),
        ),
      ).join('\n'),
    ).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  if ("inherited" in data.child && data.child.inherited != null) {',
        "    data.child.inherited = typeof data.child.inherited === 'string' ? new Date(data.child.inherited) : data.child.inherited;",
        '  }',
        '  if ("p" in data.child && data.child.p != null) {',
        "    data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it("emits nothing when a cycle is reachable only through a nested union beside a variant's own properties", () => {
    const v1 = (branch: string): OpenApiSchemaObject => ({
      type: 'object',
      properties: { p: { type: 'string', format: 'date-time' } },
      anyOf: [{ $ref: branch }],
    });

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.structural,
          v1('#/components/schemas/Cyc'),
        ),
      ),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.mapped,
          v1('#/components/schemas/Cyc'),
        ),
      ),
    ).toEqual([]);

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.mapped,
          v1('#/components/schemas/Base'),
        ),
      ).join('\n'),
    ).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  switch (data.child.kind) {',
        '    case "v1": {',
        '      if ("inherited" in data.child && data.child.inherited != null) {',
        "        data.child.inherited = typeof data.child.inherited === 'string' ? new Date(data.child.inherited) : data.child.inherited;",
        '      }',
        '      if (data.child.p != null) {',
        "        data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
        '      }',
        '      break;',
        '    }',
        '    case "v2": {',
        '      if (data.child.p != null) {',
        "        data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(
          unwalkedBranchUnions.structural,
          v1('#/components/schemas/Base'),
        ),
      ).join('\n'),
    ).toBe(convertsNodeAndVariantProperty);
  });

  it('keeps converting an admitted variant whose additionalProperties hide a cycle, exactly as the mapped spelling does', () => {
    // Rule 1 suppresses a map that sits beside declared properties for every
    // path in this file, the mapped spelling included, so neither spelling
    // ever walks these values and neither sees the cycle under them. They
    // agree, which is the property this walk is responsible for; pinning it
    // so a later "detect everywhere" change cannot make this spelling alone
    // start dropping the schema without the disagreement being noticed.
    const v1: OpenApiSchemaObject = {
      type: 'object',
      properties: { p: { type: 'string', format: 'date-time' } },
      additionalProperties: { $ref: '#/components/schemas/Cyc' },
    };

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(unwalkedBranchUnions.structural, v1),
      ).join('\n'),
    ).toBe(convertsNodeAndVariantProperty);

    expect(
      nodeStatements(
        makeUnwalkedBranchContext(unwalkedBranchUnions.mapped, v1),
      ).join('\n'),
    ).toBe(
      [
        'if (data.at != null) {',
        "  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
        '}',
        'if (data.child != null) {',
        '  switch (data.child.kind) {',
        '    case "v1": {',
        '      if (data.child.p != null) {',
        "        data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
        '      }',
        '      break;',
        '    }',
        '    case "v2": {',
        '      if (data.child.p != null) {',
        "        data.child.p = typeof data.child.p === 'string' ? new Date(data.child.p) : data.child.p;",
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  // A property named after an `Object.prototype` member is a realistic field
  // name (`constructor` most of all), and it used to take the whole
  // generation down: the keys were collected with `Object.keys` (own keys
  // only) but the declaring-variant filter asked
  // `variantSchema.properties?.[key] !== undefined`, which walks the
  // prototype chain. The variant that never declared `constructor` answered
  // `Object.prototype.constructor`, passed the filter, and the per-key map —
  // which really does only hold own keys — handed back `undefined`, throwing
  // `Cannot read properties of undefined (reading 'cyclicRefs')` for the
  // whole spec. The results are now read from the per-key map itself, so
  // there is only one source of truth about which variants declared a key.
  const makePrototypeNameContext = (
    declared: OpenApiSchemaObject,
  ): ContextSpec =>
    makeContext({
      Vehicle: {
        type: 'object',
        properties: {
          constructor: declared,
          registeredOn: { type: 'string', format: 'date' },
        },
      },
      Trailer: {
        type: 'object',
        properties: { registeredOn: { type: 'string', format: 'date' } },
      },
    });

  const prototypeNameUnion: OpenApiSchemaObject = {
    anyOf: [
      { $ref: '#/components/schemas/Vehicle' },
      { $ref: '#/components/schemas/Trailer' },
    ],
  };

  const convertsRegisteredOn = [
    'if ("registeredOn" in data && data.registeredOn != null) {',
    "  data.registeredOn = typeof data.registeredOn === 'string' ? new Date(data.registeredOn) : data.registeredOn;",
    '}',
  ].join('\n');

  it('does not crash when only one variant declares a property named after an Object.prototype member', () => {
    const context = makePrototypeNameContext({ type: 'string' });

    expect(
      buildDateTransformStatements({
        schema: prototypeNameUnion,
        accessor: 'data',
        context,
      }).join('\n'),
    ).toBe(convertsRegisteredOn);

    // Variant order must not matter either: the undeclaring variant passed
    // the old prototype-chain filter whichever side of the union it sat on.
    expect(
      buildDateTransformStatements({
        schema: {
          anyOf: [
            { $ref: '#/components/schemas/Trailer' },
            { $ref: '#/components/schemas/Vehicle' },
          ],
        },
        accessor: 'data',
        context,
      }).join('\n'),
    ).toBe(convertsRegisteredOn);

    expect(
      buildRequestDateSerializeStatements({
        schema: prototypeNameUnion,
        accessor: 'data',
        context,
      }).join('\n'),
    ).toBe(
      [
        'if ("registeredOn" in data && data.registeredOn != null) {',
        '  data.registeredOn = data.registeredOn instanceof Date ? (data.registeredOn.toISOString().slice(0, 10) as unknown as Date) : data.registeredOn;',
        '}',
      ].join('\n'),
    );
  });

  // With the crash gone, such a key must still emit nothing, because the
  // guard the structural walk is obliged to use is `'key' in accessor` —
  // the only form TypeScript narrows the union by — and `in` walks the
  // prototype chain, so `'constructor' in payload` is true for a `Trailer`
  // that never carried the field. The conversion would then run on the
  // inherited `Object` function and write `Invalid Date` over it. The rest
  // of the union has to keep converting.
  it('emits nothing for a date property named after an Object.prototype member, and still converts its siblings', () => {
    const context = makePrototypeNameContext({
      type: 'string',
      format: 'date',
    });

    const statements = buildDateTransformStatements({
      schema: prototypeNameUnion,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(convertsRegisteredOn);
    expect(statements.join('\n')).not.toContain('constructor');

    // Not a "only one variant declares it" special case either: every
    // variant declaring the property changes nothing, since `in` is no more
    // truthful about it.
    const bothDeclare = makeContext({
      Vehicle: {
        type: 'object',
        properties: {
          toString: { type: 'string' as const, format: 'date' },
          registeredOn: { type: 'string', format: 'date' },
        },
      },
      Trailer: {
        type: 'object',
        properties: {
          toString: { type: 'string' as const, format: 'date' },
          registeredOn: { type: 'string', format: 'date' },
        },
      },
    });

    const shared = buildDateTransformStatements({
      schema: prototypeNameUnion,
      accessor: 'data',
      context: bothDeclare,
    });

    expect(shared.join('\n')).toBe(convertsRegisteredOn);
    expect(shared.join('\n')).not.toContain('toString');
  });

  /** Runs the generated statements on `payload`, which they convert in place. */
  const convert = <T>(
    schema: OpenApiSchemaObject,
    payload: T,
    context = makeContext(),
  ): T => {
    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });
    // `instanceof Date` in the assertions needs this realm's `Date`.
    vm.runInNewContext(toScript(statements.join('\n')), {
      data: payload,
      Date,
    });
    return payload;
  };
  const iso = '2026-07-01T09:30:00.000Z';
  const date = new Date(iso);

  /** The type errors of the deserializer of a response typed as `name`. */
  const typeCheckDeserializer = (
    name: string,
    schemas: Record<string, OpenApiSchemaObject>,
  ) => {
    const context = makeContext(schemas);
    const result = generateResponseDateDeserializer({
      operationName: 'getValue',
      response: makeResponse({
        definition: { success: name, errors: 'unknown' },
        successTypes: [
          {
            value: name,
            originalSchema: {
              $ref: `#/components/schemas/${name}`,
            } as OpenApiSchemaObject,
          },
        ],
      }),
      context,
    });
    if (!result) throw new Error('Expected a response deserializer');
    return typeCheck(
      {
        'deserializer.ts': [
          ...generateSchemasDefinition(schemas, context, '').map(
            ({ model }) => model,
          ),
          result.implementation,
        ].join('\n'),
      },
      {
        compilerOptions: {
          strict: true,
          noUncheckedIndexedAccess: true,
          types: [],
        },
      },
    );
  };

  describe('with an array variant', () => {
    const at: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
    const schemas: Record<string, OpenApiSchemaObject> = {
      Book: { type: 'object', properties: { dueAt: at } },
      Books: {
        type: 'array',
        items: { $ref: '#/components/schemas/Book' } as OpenApiSchemaObject,
      },
      Names: { type: 'array', items: { type: 'string' } },
      Page: {
        type: 'object',
        required: ['openedAt'],
        properties: {
          openedAt: at,
          books: { $ref: '#/components/schemas/Books' },
        },
      },
      Shelf: {
        anyOf: [
          { $ref: '#/components/schemas/Page' },
          { type: 'null' },
          { $ref: '#/components/schemas/Books' },
        ],
      },
    };
    const context = makeContext(schemas);
    const books = { $ref: '#/components/schemas/Books' } as OpenApiSchemaObject;
    const names = { $ref: '#/components/schemas/Names' } as OpenApiSchemaObject;
    const page = { $ref: '#/components/schemas/Page' } as OpenApiSchemaObject;

    it('compiles and converts the array and the object', () => {
      const shelf = {
        $ref: '#/components/schemas/Shelf',
      } as OpenApiSchemaObject;

      expect(typeCheckDeserializer('Shelf', schemas)).toEqual([]);
      expect(convert(shelf, [{ dueAt: iso }, {}], context)).toEqual([
        { dueAt: date },
        {},
      ]);
      expect(
        convert(shelf, { openedAt: iso, books: [{ dueAt: iso }] }, context),
      ).toEqual({ openedAt: date, books: [{ dueAt: date }] });
    });

    it('converts the object beside an array without dates', () => {
      expect(
        convert({ anyOf: [names, page] }, { openedAt: iso }, context),
      ).toEqual({ openedAt: date });
    });

    it('skips a null value, whichever variant allows it', () => {
      const items: OpenApiSchemaObject = {
        anyOf: [{ type: ['array', 'null'], items: at }, page],
      };

      expect(convert({ type: 'array', items }, [null, [iso]], context)).toEqual(
        [null, [date]],
      );
    });

    it('serializes the array and the object without changing the input', () => {
      const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
      const items: OpenApiSchemaObject = {
        anyOf: [
          { type: 'array', items: day },
          { type: 'object', properties: { cleanedOn: day } },
        ],
      };
      const statements = buildRequestDateSerializeStatements({
        schema: { type: 'array', items },
        accessor: 'copy',
        context,
      });
      const input = [[date], { cleanedOn: date }, {}];
      const sandbox = { copy: input, Date };
      vm.runInNewContext(toScript(statements.join('\n')), sandbox);

      expect(sandbox.copy).toEqual([
        ['2026-07-01'],
        { cleanedOn: '2026-07-01' },
        {},
      ]);
      expect(input).toEqual([[date], { cleanedOn: date }, {}]);
    });

    it.each<[string, OpenApiSchemaObject]>([
      ['is one', names],
      ['is one through allOf', { allOf: [names] }],
      ['allows any value', {}],
      ['is an array or a string', { type: ['array', 'string'], items: {} }],
    ])('emits nothing when another variant %s', (_, variant) => {
      expect(
        buildDateTransformStatements({
          schema: { anyOf: [books, variant, page] },
          accessor: 'data',
          context,
        }),
      ).toEqual([]);
    });

    it('emits nothing for a tuple, which a request does not convert', () => {
      expect(
        buildDateTransformStatements({
          schema: {
            anyOf: [{ type: 'array', prefixItems: [at], items: at }, page],
          },
          accessor: 'data',
          context,
        }),
      ).toEqual([]);
    });

    it('emits nothing beside allOf branches or with readonly arrays', () => {
      const anyOf = [books, page];
      const build = (schema: OpenApiSchemaObject, context: ContextSpec) =>
        buildDateTransformStatements({ schema, accessor: 'data', context });
      const readonlyContext = makeContext(schemas);
      readonlyContext.output.override.useReadonlyArrays = true;

      expect(
        build({ allOf: [{ anyOf }, { required: ['id'] }] }, context),
      ).toEqual([]);
      expect(build({ anyOf }, readonlyContext)).toEqual([]);
      expect(
        build(
          { anyOf: [{ type: 'array', readOnly: true, items: at }, page] },
          context,
        ),
      ).toEqual([]);
    });

    it('emits nothing for readOnly objects, in the array or beside it', () => {
      const entry: OpenApiSchemaObject = {
        type: 'object',
        readOnly: true,
        properties: { dueAt: at },
      };

      for (const anyOf of [
        [{ type: 'array', items: entry } as OpenApiSchemaObject, page],
        [books, entry],
      ]) {
        expect(
          buildDateTransformStatements({
            schema: { anyOf },
            accessor: 'data',
            context,
          }),
        ).toEqual([]);
      }
    });
  });

  describe('with a tag', () => {
    const loans: OpenApiSchemaObject = {
      type: 'array',
      items: {
        type: 'object',
        required: ['dueAt'],
        properties: { dueAt: { type: 'string', format: 'date-time' } },
      },
    };
    const screenings: OpenApiSchemaObject = {
      type: 'array',
      items: {
        type: 'object',
        properties: { startsAt: { type: 'string', format: 'date-time' } },
      },
    };
    const makeShelf = (
      items: OpenApiSchemaObject,
      tags: Record<string, OpenApiSchemaObject>,
      required = Object.keys(tags),
    ): OpenApiNonBooleanSchemaObject => ({
      type: 'object',
      required: ['items', ...required],
      properties: { ...tags, items },
    });
    const bookShelf = makeShelf(loans, {
      type: { type: 'string', enum: ['books'] },
    });
    const filmShelf = makeShelf(screenings, {
      type: { type: 'string', const: 'films' },
    });

    it('switches on the tag for a property the variants declare differently', () => {
      const withAgreedDate = (
        schema: OpenApiNonBooleanSchemaObject,
      ): OpenApiSchemaObject => ({
        ...schema,
        properties: {
          ...schema.properties,
          cleanedAt: { type: 'string', format: 'date-time' },
        },
      });
      const statements = buildDateTransformStatements({
        schema: {
          oneOf: [withAgreedDate(bookShelf), withAgreedDate(filmShelf)],
        },
        accessor: 'data',
        context: makeContext(),
      });

      expect(statements).toEqual([
        'if ("cleanedAt" in data && data.cleanedAt != null) {',
        "  data.cleanedAt = typeof data.cleanedAt === 'string' ? new Date(data.cleanedAt) : data.cleanedAt;",
        '}',
        'switch (data.type) {',
        '  case "books": {',
        '    if ("items" in data && data.items != null) {',
        '      for (let i0 = 0; i0 < data.items.length; i0++) {',
        '        const item0 = data.items[i0]!;',
        "        item0.dueAt = typeof item0.dueAt === 'string' ? new Date(item0.dueAt) : item0.dueAt;",
        '      }',
        '    }',
        '    break;',
        '  }',
        '  case "films": {',
        '    if ("items" in data && data.items != null) {',
        '      for (let i0 = 0; i0 < data.items.length; i0++) {',
        '        const item0 = data.items[i0]!;',
        '        if (item0.startsAt != null) {',
        "          item0.startsAt = typeof item0.startsAt === 'string' ? new Date(item0.startsAt) : item0.startsAt;",
        '        }',
        '      }',
        '    }',
        '    break;',
        '  }',
        '}',
      ]);
    });

    it('compiles and converts each variant by its own declaration', () => {
      const schemas = {
        BookShelf: bookShelf,
        FilmShelf: filmShelf,
        Shelf: {
          oneOf: [
            { $ref: '#/components/schemas/BookShelf' },
            { $ref: '#/components/schemas/FilmShelf' },
          ],
        } as OpenApiSchemaObject,
      };
      const context = makeContext(schemas);
      const shelf = {
        $ref: '#/components/schemas/Shelf',
      } as OpenApiSchemaObject;

      expect(typeCheckDeserializer('Shelf', schemas)).toEqual([]);
      expect(
        convert(shelf, { type: 'books', items: [{ dueAt: iso }] }, context),
      ).toEqual({ type: 'books', items: [{ dueAt: date }] });
      expect(
        convert(
          shelf,
          { type: 'films', items: [{ startsAt: iso }, {}] },
          context,
        ),
      ).toEqual({ type: 'films', items: [{ startsAt: date }, {}] });
    });

    it('converts a date that is plain text in another variant', () => {
      const schema: OpenApiSchemaObject = {
        oneOf: [
          makeShelf(
            { type: 'string', format: 'date-time' },
            { type: { type: 'string', enum: ['due', 'overdue'] } },
          ),
          makeShelf({ type: 'string' }, { type: { const: 'note' } }),
        ],
      };

      expect(convert(schema, { type: 'overdue', items: iso })).toEqual({
        type: 'overdue',
        items: date,
      });
      expect(convert(schema, { type: 'note', items: iso })).toEqual({
        type: 'note',
        items: iso,
      });
    });

    it('reads a tag that the variants inherit and narrow', () => {
      const context = makeContext({
        Shelf: {
          type: 'object',
          required: ['type'],
          properties: { type: { type: 'string', enum: ['books', 'films'] } },
        },
      });
      const extend = (schema: OpenApiNonBooleanSchemaObject) => ({
        allOf: [{ $ref: '#/components/schemas/Shelf' }, schema],
      });

      expect(
        convert(
          { oneOf: [extend(bookShelf), extend(filmShelf)] },
          { type: 'books', items: [{ dueAt: iso }] },
          context,
        ),
      ).toEqual({ type: 'books', items: [{ dueAt: date }] });
    });

    it('labels a case with only the values every inherited declaration allows', () => {
      const makeKind = (...values: string[]) =>
        makeShelf(loans, { type: { type: 'string', enum: values } });
      const schemas = {
        Shelf: {
          oneOf: [
            { allOf: [makeKind('books', 'films'), makeKind('books', 'maps')] },
            makeShelf(screenings, { type: { const: 'games' } }),
          ],
        } as OpenApiSchemaObject,
      };

      expect(typeCheckDeserializer('Shelf', schemas)).toEqual([]);
      expect(
        convert(schemas.Shelf, { type: 'books', items: [{ dueAt: iso }] }),
      ).toEqual({ type: 'books', items: [{ dueAt: date }] });
    });

    it('uses the first property that tells every variant apart', () => {
      const statements = buildDateTransformStatements({
        schema: {
          oneOf: [
            makeShelf(loans, {
              builtOn: { type: 'string', format: 'date', enum: ['2024-01-01'] },
              room: { enum: ['a', 'b'] },
              'shelf-type': { const: 'books' },
              kind: { const: 'book' },
            }),
            makeShelf(screenings, {
              builtOn: { type: 'string', format: 'date', enum: ['2025-01-01'] },
              room: { enum: ['b'] },
              kind: { const: 'film' },
              'shelf-type': { const: 'films' },
            }),
          ],
        },
        accessor: 'data',
        context: makeContext(),
      });

      expect(statements).toContain('switch (data.builtOn) {');
    });

    it.each<[string, OpenApiNonBooleanSchemaObject]>([
      [
        'allows null',
        makeShelf(screenings, {
          type: { type: ['string', 'null'], enum: ['films', null] },
        }),
      ],
      [
        'is optional',
        makeShelf(screenings, { type: { type: 'string', const: 'films' } }, []),
      ],
      ['is any string', makeShelf(screenings, { type: { type: 'string' } })],
      [
        'shares a value',
        makeShelf(screenings, { type: { enum: ['books', 'films'] } }),
      ],
      ['is not text', makeShelf(screenings, { type: { const: 1 } })],
      [
        'is readOnly',
        makeShelf(screenings, { type: { const: 'films', readOnly: true } }),
      ],
    ])('skips the property when the tag %s in one variant', (_, variant) => {
      expect(
        buildDateTransformStatements({
          schema: { oneOf: [bookShelf, variant] },
          accessor: 'data',
          context: makeContext(),
        }),
      ).toEqual([]);
    });

    it.each<[string, OpenApiSchemaObject]>([
      [
        'properties',
        { oneOf: [bookShelf, filmShelf], properties: { items: {} } },
      ],
      [
        'an allOf branch',
        { oneOf: [bookShelf, filmShelf], allOf: [{ properties: {} }] },
      ],
    ])('skips the property with %s beside the union', (_, schema) => {
      expect(
        buildDateTransformStatements({
          schema,
          accessor: 'data',
          context: makeContext(),
        }),
      ).toEqual([]);
    });

    it('decodes a plain string once when allOf branches share the union', () => {
      const context = makeContext();
      context.output.override.formatType = {
        slug: { type: 'string', decode: 'decodeSlug' },
      };
      const slug: OpenApiSchemaObject = { type: 'string', format: 'slug' };
      const statements = buildDateTransformStatements({
        schema: {
          allOf: [
            {
              properties: {
                shelf: {
                  oneOf: [
                    makeShelf(slug, { type: { const: 'books' } }),
                    makeShelf(
                      { type: 'integer' },
                      { type: { const: 'films' } },
                    ),
                  ],
                },
              },
            },
            { properties: { shelf: { properties: { items: slug } } } },
          ],
        },
        accessor: 'data',
        context,
      });

      expect(statements.join('\n').match(/decodeSlug\(/g)).toHaveLength(1);
    });

    it('serializes a calendar day by the tag without changing the input', () => {
      const schema: OpenApiSchemaObject = {
        oneOf: [
          makeShelf(
            { type: 'array', items: { type: 'string', format: 'date' } },
            { type: { const: 'days' } },
          ),
          makeShelf(
            { type: 'string', format: 'date' },
            { type: { const: 'day' } },
          ),
        ],
      };
      const statements = buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      });
      const input = { type: 'days', items: [date] };
      const sandbox = { copy: { ...input }, Date };
      vm.runInNewContext(toScript(statements.join('\n')), sandbox);

      expect(sandbox.copy).toEqual({ type: 'days', items: ['2026-07-01'] });
      expect(input.items).toEqual([date]);
    });
  });
});

const makeResponse = (
  overrides: Partial<GetterResponse> & {
    successTypes?: Array<Partial<GetterResponse['types']['success'][number]>>;
  },
): GetterResponse => {
  const { successTypes, ...rest } = overrides;
  return {
    imports: [],
    definition: { success: 'Pet', errors: 'unknown' },
    isBlob: false,
    types: {
      success: (successTypes ?? []).map((type) => ({
        value: 'Pet',
        isEnum: false,
        type: 'object',
        imports: [],
        schemas: [],
        isRef: true,
        key: '200',
        contentType: 'application/json',
        ...type,
      })),
      errors: [],
    },
    contentTypes: ['application/json'],
    schemas: [],
    ...rest,
  } as GetterResponse;
};

describe('buildDateTransformStatements — schema shapes from real-world specs', () => {
  it('writes readOnly date properties through a mutable cast', () => {
    // `readOnly` properties are generated with a `readonly` modifier, so a
    // plain assignment would not type-check.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdAt'],
      properties: {
        createdAt: { type: 'string', format: 'date-time', readOnly: true },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      "(data as { -readonly [K in keyof typeof data]: (typeof data)[K] }).createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;",
    ]);
  });

  it('writes readOnly date properties of a hoisted array item through a mutable cast', () => {
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: {
        type: 'object',
        required: ['createdAt'],
        properties: {
          createdAt: { type: 'string', format: 'date-time', readOnly: true },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'for (let i0 = 0; i0 < data.length; i0++) {',
      '  const item0 = data[i0]!;',
      "  (item0 as { -readonly [K in keyof typeof item0]: (typeof item0)[K] }).createdAt = typeof item0.createdAt === 'string' ? new Date(item0.createdAt) : item0.createdAt;",
      '}',
    ]);
  });

  it('writes allOf-wrapped date elements back through the array slot', () => {
    // Hoisting the element into a const would make the assignment reassign
    // a const, which does not compile.
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: { allOf: [{ type: 'string', format: 'date-time' }] },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'for (let i0 = 0; i0 < data.length; i0++) {',
      "  data[i0] = typeof data[i0]! === 'string' ? new Date(data[i0]!) : data[i0]!;",
      '}',
    ]);
  });

  it('resolves discriminator mappings given as bare component schema names', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: {
          petType: { type: 'string' },
          vaccinatedAt: { type: 'string', format: 'date-time' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/Cat' }],
      discriminator: { propertyName: 'petType', mapping: { cat: 'Cat' } },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'switch (data.petType) {',
      '  case "cat": {',
      "    data.vaccinatedAt = typeof data.vaccinatedAt === 'string' ? new Date(data.vaccinatedAt) : data.vaccinatedAt;",
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('skips an unresolvable discriminator mapping target instead of throwing', () => {
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/Missing' }],
      discriminator: { propertyName: 'petType', mapping: { cat: 'Missing' } },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('keeps converting sibling variants when one mapping variant has a broken nested $ref', () => {
    const context = makeContext({
      Shared: {
        type: 'object',
        required: ['updatedAt'],
        properties: { updatedAt: { type: 'string', format: 'date-time' } },
      },
      TypeA: {
        type: 'object',
        required: ['kind'],
        properties: {
          kind: { type: 'string' },
          shared: { $ref: '#/components/schemas/Shared' },
          broken: { $ref: '#/components/schemas/DoesNotExist' },
        },
      },
      TypeB: {
        type: 'object',
        required: ['kind'],
        properties: {
          kind: { type: 'string' },
          shared: { $ref: '#/components/schemas/Shared' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/TypeA' },
        { $ref: '#/components/schemas/TypeB' },
      ],
      discriminator: {
        propertyName: 'kind',
        mapping: { a: 'TypeA', b: 'TypeB' },
      },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'switch (data.kind) {',
      '  case "b": {',
      '    if (data.shared != null) {',
      "      data.shared.updatedAt = typeof data.shared.updatedAt === 'string' ? new Date(data.shared.updatedAt) : data.shared.updatedAt;",
      '    }',
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('restores visitedRefs when a mapping target throws mid-walk', () => {
    // A leaked entry would make a later, non-cyclic branch look cyclic and
    // silently drop its conversions.
    const context = makeContext({
      TypeA: {
        type: 'object',
        required: ['kind'],
        properties: {
          kind: { type: 'string' },
          broken: { $ref: '#/components/schemas/DoesNotExist' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/TypeA' }],
      discriminator: { propertyName: 'kind', mapping: { a: 'TypeA' } },
    } satisfies OpenApiSchemaObject;
    const visitedRefs = new Set<string>();

    buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
      visitedRefs,
    });

    expect([...visitedRefs]).toEqual([]);
  });

  it('emits nothing for a recursive schema rather than converting only its first level', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        required: ['createdAt', 'children'],
        properties: {
          createdAt: { type: 'string', format: 'date-time' },
          children: {
            type: 'array',
            items: { $ref: '#/components/schemas/Node' },
          },
        },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  it('keeps converting non-recursive siblings of a recursive property', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        required: ['createdAt', 'children'],
        properties: {
          createdAt: { type: 'string', format: 'date-time' },
          children: {
            type: 'array',
            items: { $ref: '#/components/schemas/Node' },
          },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['generatedAt', 'tree'],
      properties: {
        generatedAt: { type: 'string', format: 'date-time' },
        tree: { $ref: '#/components/schemas/Node' },
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      "data.generatedAt = typeof data.generatedAt === 'string' ? new Date(data.generatedAt) : data.generatedAt;",
    ]);
  });

  it('emits nothing for mutually recursive schemas', () => {
    const context = makeContext({
      Parent: {
        type: 'object',
        required: ['createdAt', 'child'],
        properties: {
          createdAt: { type: 'string', format: 'date-time' },
          child: { $ref: '#/components/schemas/Child' },
        },
      },
      Child: {
        type: 'object',
        required: ['parent'],
        properties: { parent: { $ref: '#/components/schemas/Parent' } },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Parent' },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  it('converts an OAS 3.1 nullable date spelled as anyOf with a null branch', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['deletedAt'],
      properties: {
        deletedAt: {
          anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
        },
      },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.deletedAt != null) {',
      "  data.deletedAt = typeof data.deletedAt === 'string' ? new Date(data.deletedAt) : data.deletedAt;",
      '}',
    ]);
  });

  it('converts an OAS 3.1 nullable $ref spelled as anyOf with a null branch', () => {
    const context = makeContext({
      Audit: {
        type: 'object',
        required: ['updatedAt'],
        properties: { updatedAt: { type: 'string', format: 'date-time' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['audit'],
      properties: {
        audit: {
          anyOf: [{ $ref: '#/components/schemas/Audit' }, { type: 'null' }],
        },
      },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'if (data.audit != null) {',
      "  data.audit.updatedAt = typeof data.audit.updatedAt === 'string' ? new Date(data.audit.updatedAt) : data.audit.updatedAt;",
      '}',
    ]);
  });

  it('converts a union of several variants that also allows null', () => {
    const variants: OpenApiSchemaObject = {
      anyOf: [
        {
          type: 'object',
          properties: { at: { type: 'string', format: 'date-time' } },
        },
        {
          type: 'object',
          properties: { on: { type: 'string', format: 'date' } },
        },
        { type: 'null' },
      ],
    };
    const context = makeContext({ Entry: variants });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['last', 'all', 'byDay'],
      properties: {
        last: variants,
        all: { type: 'array', items: variants },
        wrapped: {
          type: 'array',
          items: {
            allOf: [
              { $ref: '#/components/schemas/Entry' },
              { description: 'An entry of the log' },
            ],
          },
        },
        byDay: { type: 'object', additionalProperties: variants },
      },
    };
    const makeData = (at: unknown, on: unknown) => ({
      last: null,
      all: [null, { at }, { on }],
      wrapped: [null, { at }, { on }],
      byDay: { monday: null, tuesday: { on } },
    });

    const data = makeData('2026-07-01T09:30:00.000Z', '2026-07-02');
    vm.runInNewContext(
      toScript(
        buildDateTransformStatements({
          schema,
          accessor: 'data',
          context,
        }).join('\n'),
      ),
      { data, Date },
    );
    expect(data).toEqual(
      makeData(new Date('2026-07-01T09:30:00.000Z'), new Date('2026-07-02')),
    );

    const at = new Date('2026-07-01T09:30:00.000Z');
    const sandbox = { copy: makeData(at, new Date('2026-07-02')), Date };
    vm.runInNewContext(
      toScript(
        buildRequestDateSerializeStatements({
          schema,
          accessor: 'copy',
          context,
        }).join('\n'),
      ),
      sandbox,
    );
    expect(sandbox.copy).toEqual(makeData(at, '2026-07-02'));
  });
});

describe('buildDateTransformStatements — additionalProperties maps', () => {
  it('writes date-only map values back through the key', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['days'],
      properties: {
        days: {
          type: 'object',
          additionalProperties: { type: 'string', format: 'date' },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.days != null) {',
      '  for (const key0 of Object.keys(data.days)) {',
      "    data.days[key0] = typeof data.days[key0]! === 'string' ? new Date(data.days[key0]!) : data.days[key0]!;",
      '  }',
      '}',
    ]);
  });

  it('hoists map values holding an object into a const', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['fills'],
      properties: {
        fills: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            required: ['recordedOn'],
            properties: {
              recordedOn: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.fills != null) {',
      '  for (const key0 of Object.keys(data.fills)) {',
      '    const item0 = data.fills[key0]!;',
      "    item0.recordedOn = typeof item0.recordedOn === 'string' ? new Date(item0.recordedOn) : item0.recordedOn;",
      '  }',
      '}',
    ]);
  });

  it('runs the discriminated-union switch inside the map loop', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: { vaccinatedAt: { type: 'string', format: 'date-time' } },
      },
      Dog: {
        type: 'object',
        properties: {
          adoptedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['pets'],
      properties: {
        pets: {
          type: 'object',
          additionalProperties: {
            oneOf: [
              { $ref: '#/components/schemas/Cat' },
              { $ref: '#/components/schemas/Dog' },
            ],
            discriminator: {
              propertyName: 'petType',
              mapping: {
                cat: '#/components/schemas/Cat',
                dog: '#/components/schemas/Dog',
              },
            },
          } satisfies OpenApiSchemaObject,
        },
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'if (data.pets != null) {',
      '  for (const key0 of Object.keys(data.pets)) {',
      '    const item0 = data.pets[key0]!;',
      '    switch (item0.petType) {',
      '      case "cat": {',
      "        item0.vaccinatedAt = typeof item0.vaccinatedAt === 'string' ? new Date(item0.vaccinatedAt) : item0.vaccinatedAt;",
      '        break;',
      '      }',
      '      case "dog": {',
      '        if (item0.adoptedAt != null) {',
      "          item0.adoptedAt = typeof item0.adoptedAt === 'string' ? new Date(item0.adoptedAt) : item0.adoptedAt;",
      '        }',
      '        break;',
      '      }',
      '    }',
      '  }',
      '}',
    ]);
  });

  // Pinned against pre-fix behaviour: an undiscriminated union used to
  // contribute nothing at all. Each variant here declares a different,
  // non-overlapping property, so both convert — each guarded by its own
  // presence check, exactly as a property only one variant declares does
  // wherever it appears in the structural walk.
  it('walks a map whose values are an undiscriminated union structurally', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        pets: {
          type: 'object',
          additionalProperties: {
            anyOf: [
              {
                type: 'object',
                properties: { at: { type: 'string', format: 'date-time' } },
              },
              {
                type: 'object',
                properties: { on: { type: 'string', format: 'date' } },
              },
            ],
          } satisfies OpenApiSchemaObject,
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.pets != null) {',
      '  for (const key0 of Object.keys(data.pets)) {',
      '    const item0 = data.pets[key0]!;',
      '    if ("at" in item0 && item0.at != null) {',
      "      item0.at = typeof item0.at === 'string' ? new Date(item0.at) : item0.at;",
      '    }',
      '    if ("on" in item0 && item0.on != null) {',
      "      item0.on = typeof item0.on === 'string' ? new Date(item0.on) : item0.on;",
      '    }',
      '  }',
      '}',
    ]);
  });

  it('suppresses the map when a oneOf/discriminator union sits beside additionalProperties, leaving the switch unaffected', () => {
    // The idiomatic discriminated-union spelling: `oneOf` + `discriminator`
    // directly beside `additionalProperties`, no `allOf`, no direct
    // `properties`. Each variant declares its own properties at this same
    // level (merged as a union by the getter's type), so a blind
    // Object.keys loop is exactly as unsafe here as with `properties` or an
    // `allOf` branch — it would revisit (and corrupt) the discriminator key
    // and whatever the switch just converted.
    const context = makeContext({
      A: {
        type: 'object',
        required: ['at'],
        properties: { at: { type: 'string', format: 'date-time' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      oneOf: [{ $ref: '#/components/schemas/A' }],
      discriminator: {
        propertyName: 'type',
        mapping: { a: '#/components/schemas/A' },
      },
      additionalProperties: { type: 'string', format: 'date-time' },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'switch (data.type) {',
      '  case "a": {',
      "    data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('suppresses the map when an anyOf/discriminator union sits beside additionalProperties', () => {
    const context = makeContext({
      A: {
        type: 'object',
        required: ['at'],
        properties: { at: { type: 'string', format: 'date-time' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      anyOf: [{ $ref: '#/components/schemas/A' }],
      discriminator: {
        propertyName: 'type',
        mapping: { a: '#/components/schemas/A' },
      },
      additionalProperties: { type: 'string', format: 'date-time' },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'switch (data.type) {',
      '  case "a": {',
      "    data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;",
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('still walks a map that is a property of a union variant, one level inside the switch case (must not regress)', () => {
    // The variant's own accessor (guarded by the discriminator) suppresses a
    // map loop directly on itself, but a property nested one level inside
    // that variant starts a fresh object level — exactly like an `allOf`
    // branch's own nested properties — and must still be walked as a map.
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['fills'],
        properties: {
          fills: {
            type: 'object',
            additionalProperties: { type: 'string', format: 'date-time' },
          },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/Cat' }],
      discriminator: {
        propertyName: 'kind',
        mapping: { cat: '#/components/schemas/Cat' },
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'switch (data.kind) {',
      '  case "cat": {',
      '    if (data.fills != null) {',
      '      for (const key0 of Object.keys(data.fills)) {',
      "        data.fills[key0] = typeof data.fills[key0]! === 'string' ? new Date(data.fills[key0]!) : data.fills[key0]!;",
      '      }',
      '    }',
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('still guards a nullable map spelled as an OAS 3.1 anyOf null branch (must not regress)', () => {
    // `mapValueSchema`/`declaresProperties` must not mistake the wrapper's
    // own `anyOf` (unwrapped by `normalizeSchema` before this decision is
    // made) for a union sitting beside `additionalProperties`.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        labels: {
          anyOf: [
            {
              type: 'object',
              additionalProperties: { type: 'string', format: 'date-time' },
            },
            { type: 'null' },
          ],
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.labels != null) {',
      '  for (const key0 of Object.keys(data.labels)) {',
      "    data.labels[key0] = typeof data.labels[key0]! === 'string' ? new Date(data.labels[key0]!) : data.labels[key0]!;",
      '  }',
      '}',
    ]);
  });

  it('walks only the declared properties when a schema has both properties and additionalProperties (Rule 1)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdAt'],
      properties: { createdAt: { type: 'string', format: 'date-time' } },
      additionalProperties: { type: 'string', format: 'date-time' },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      "data.createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;",
    ]);
  });

  it('emits nothing for additionalProperties: true or additionalProperties: false (Rule 2)', () => {
    expect(
      buildDateTransformStatements({
        schema: { type: 'object', additionalProperties: true },
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([]);
    expect(
      buildDateTransformStatements({
        schema: { type: 'object', additionalProperties: false },
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('guards a nullable map and nullable map values', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        labels: {
          type: ['object', 'null'],
          additionalProperties: {
            type: ['string', 'null'],
            format: 'date-time',
          },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.labels != null) {',
      '  for (const key0 of Object.keys(data.labels)) {',
      '    if (data.labels[key0] != null) {',
      "      data.labels[key0] = typeof data.labels[key0]! === 'string' ? new Date(data.labels[key0]!) : data.labels[key0]!;",
      '    }',
      '  }',
      '}',
    ]);
  });

  it('emits nothing for a recursive map, like every other cyclic shape', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        additionalProperties: { $ref: '#/components/schemas/Node' },
      },
    });

    expect(
      buildDateTransformStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  it('names key/item locals by depth so a map inside an array inside a map does not shadow', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['outer'],
      properties: {
        outer: {
          type: 'object',
          additionalProperties: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.outer != null) {',
      '  for (const key0 of Object.keys(data.outer)) {',
      '    const item0 = data.outer[key0]!;',
      '    for (let i1 = 0; i1 < item0.length; i1++) {',
      '      const item1 = item0[i1]!;',
      '      for (const key2 of Object.keys(item1)) {',
      "        item1[key2] = typeof item1[key2]! === 'string' ? new Date(item1[key2]!) : item1[key2]!;",
      '      }',
      '    }',
      '  }',
      '}',
    ]);
  });

  it('suppresses the map when additionalProperties sits inside an allOf branch beside a properties-declaring one', () => {
    // The idiomatic "extend a base, allow extra typed keys" spelling:
    // `allOf: [Base, { additionalProperties }]`. Base's properties are
    // merged into the same object by the intersection type, so a blind
    // Object.keys loop from the additionalProperties branch would also
    // revisit and corrupt them.
    const context = makeContext({
      AuditFields: {
        type: 'object',
        required: ['createdAt'],
        properties: {
          createdAt: { type: 'string', format: 'date-time' },
          label: { type: 'string' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/AuditFields' },
        {
          type: 'object',
          additionalProperties: {
            type: 'object',
            required: ['recordedOn'],
            properties: {
              recordedOn: { type: 'string', format: 'date-time' },
            },
          },
        },
      ],
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      "data.createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;",
    ]);
  });

  it('suppresses the map when additionalProperties sits beside an allOf whose branch declares properties', () => {
    // The sibling spelling: `{ allOf: [Base], additionalProperties }` on the
    // very same schema object.
    const context = makeContext({
      AuditFields: {
        type: 'object',
        required: ['createdAt'],
        properties: { createdAt: { type: 'string', format: 'date-time' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/AuditFields' }],
      additionalProperties: {
        type: 'object',
        required: ['recordedOn'],
        properties: { recordedOn: { type: 'string', format: 'date-time' } },
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      "data.createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;",
    ]);
  });

  it('still walks the map when allOf branches declare no properties of their own', () => {
    // The case a careless "any allOf means suppress" fix would over-suppress:
    // no branch anywhere in the composition declares properties, so the map
    // is exactly as safe to walk as if allOf weren't there at all.
    const context = makeContext({
      Taggable: { type: 'object', description: 'marker, no properties' },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/Taggable' }],
      additionalProperties: { type: 'string', format: 'date-time' },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'for (const key0 of Object.keys(data)) {',
      "  data[key0] = typeof data[key0]! === 'string' ? new Date(data[key0]!) : data[key0]!;",
      '}',
    ]);
  });

  it('emits nothing when propertyNames narrows the keys alongside additionalProperties', () => {
    // getters/object.ts types this as Partial<Record<K, V>>, not an index
    // signature — Object.keys() (typed string) can't index it without a
    // TS7053, and even a correctly-typed key would read V | undefined.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      propertyNames: { enum: ['a', 'b'] },
      additionalProperties: { type: 'string', format: 'date-time' },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('emits nothing when propertyNames narrows the keys via a const', () => {
    // Same rationale as the enum case above: getters/object.ts also types a
    // single-literal `const` as `Partial<Record<K, V>>`.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      propertyNames: { const: 'a' },
      additionalProperties: { type: 'string', format: 'date-time' },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('emits nothing when propertyNames is a $ref to a string enum component', () => {
    // The case a hand-rolled "does propertyNames narrow?" check would most
    // likely miss: the narrowing isn't inline, it's resolved through a
    // $ref. getters/object.ts (getPropertyNamesKeyType) still types this as
    // Partial<Record<SomeStringEnum, V>>, so the map must stay suppressed —
    // proving the date transform reuses that same resolution rather than
    // re-deriving its own, narrower predicate.
    const context = makeContext({
      SomeStringEnum: { type: 'string', enum: ['a', 'b'] },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      propertyNames: { $ref: '#/components/schemas/SomeStringEnum' },
      additionalProperties: { type: 'string', format: 'date-time' },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([]);
  });

  it('walks the map when propertyNames only constrains format, not enumerable keys', () => {
    // getters/object.ts types `propertyNames: { format: 'uuid' }` as a plain
    // index signature ([key: string]: V), not Partial<Record<...>> — the
    // narrowing predicate only fires for enum/const/$ref-to-string-enum.
    // Object.keys() indexes a plain index signature fine, so this map must
    // still be walked.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['ids'],
      properties: {
        ids: {
          type: 'object',
          propertyNames: { format: 'uuid' },
          additionalProperties: { type: 'string', format: 'date' },
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.ids != null) {',
      '  for (const key0 of Object.keys(data.ids)) {',
      "    data.ids[key0] = typeof data.ids[key0]! === 'string' ? new Date(data.ids[key0]!) : data.ids[key0]!;",
      '  }',
      '}',
    ]);
  });

  it('walks the map when propertyNames only constrains a pattern, not enumerable keys', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['headers'],
      properties: {
        headers: {
          type: 'object',
          propertyNames: { pattern: '^x-' },
          additionalProperties: { type: 'string', format: 'date-time' },
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.headers != null) {',
      '  for (const key0 of Object.keys(data.headers)) {',
      "    data.headers[key0] = typeof data.headers[key0]! === 'string' ? new Date(data.headers[key0]!) : data.headers[key0]!;",
      '  }',
      '}',
    ]);
  });

  it('walks a uuid-keyed map: additionalProperties + propertyNames: { format: uuid }, values a discriminated oneOf, wrapped in a nullable anyOf', () => {
    // A nullable map keyed by uuid whose values are a discriminated union:
    //   pets:
    //     anyOf:
    //       - type: object
    //         additionalProperties: { oneOf: [IntakeCat, IntakeDog], discriminator: {...} }
    //         propertyNames: { format: uuid }
    //       - type: null
    // orval types the non-null branch as a plain index signature (uuid keys
    // don't narrow), so this must be walked end to end: unwrap the anyOf
    // null spelling, guard the nullable property, loop the map, and run the
    // discriminator switch inside it.
    const context = makeContext({
      IntakeCat: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
      IntakeDog: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: { vaccinatedAt: { type: 'string', format: 'date-time' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['pets'],
      properties: {
        pets: {
          anyOf: [
            {
              type: 'object',
              additionalProperties: {
                oneOf: [
                  { $ref: '#/components/schemas/IntakeCat' },
                  { $ref: '#/components/schemas/IntakeDog' },
                ],
                discriminator: {
                  propertyName: 'petType',
                  mapping: {
                    cat: '#/components/schemas/IntakeCat',
                    dog: '#/components/schemas/IntakeDog',
                  },
                },
              } satisfies OpenApiSchemaObject,
              propertyNames: { format: 'uuid' },
            },
            { type: 'null' },
          ],
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildDateTransformStatements({ schema, accessor: 'data', context }),
    ).toEqual([
      'if (data.pets != null) {',
      '  for (const key0 of Object.keys(data.pets)) {',
      '    const item0 = data.pets[key0]!;',
      '    switch (item0.petType) {',
      '      case "dog": {',
      "        item0.vaccinatedAt = typeof item0.vaccinatedAt === 'string' ? new Date(item0.vaccinatedAt) : item0.vaccinatedAt;",
      '        break;',
      '      }',
      '    }',
      '  }',
      '}',
    ]);
  });

  it('still converts the array when additionalProperties is the empty-object "extra keys allowed" idiom (must not regress)', () => {
    // `additionalProperties: {}` is the common "any extra keys are fine"
    // idiom, not a value schema for a real map — it has no keys of its own
    // to contribute a conversion for. It must not be mistaken for a
    // map-shaped sibling of `items` and trigger the array/map conflict drop
    // below.
    const schema = {
      type: 'array' as const,
      items: { type: 'string' as const, format: 'date' },
      additionalProperties: {},
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'for (let i0 = 0; i0 < data.length; i0++) {',
      "  data[i0] = typeof data[i0]! === 'string' ? new Date(data[i0]!) : data[i0]!;",
      '}',
    ]);
  });

  it('still converts the array when additionalProperties is an empty array (must not regress)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: { type: 'string', format: 'date' },
      // An array is not a legal `additionalProperties` value. The keyword
      // must be a JSON Schema — an object or a boolean — and OpenAPI 3.1
      // Schema Objects use that dialect.
      // https://json-schema.org/draft/2020-12/json-schema-core#section-10.3.2.3
      // https://spec.openapis.org/oas/v3.1.1#schema-object
      // @ts-expect-error — an array is not a legal additionalProperties value
      additionalProperties: [],
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'for (let i0 = 0; i0 < data.length; i0++) {',
      "  data[i0] = typeof data[i0]! === 'string' ? new Date(data[i0]!) : data[i0]!;",
      '}',
    ]);
  });

  it('emits nothing for a schema that is both array-shaped and map-shaped', () => {
    // Nonsensical JSON Schema, but orval still types it, so without a guard
    // both an index loop and a key loop would be emitted over `data`. Unlike
    // the empty-object/empty-array idioms above, this `additionalProperties`
    // is a genuine value schema (it has its own `properties`), so the
    // conflict guard must still fire.
    const schema = {
      type: 'array' as const,
      items: { type: 'string' as const, format: 'date-time' },
      additionalProperties: {
        type: 'object' as const,
        required: ['recordedOn'],
        properties: {
          recordedOn: { type: 'string' as const, format: 'date-time' },
        },
      },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('emits nothing when a schema is array-shaped through allOf and also carries a map-valued additionalProperties', () => {
    // c190412d6 taught isArrayShaped to look through allOf for `items`, not
    // just a sibling `items` key. The array/object conflict guard reuses
    // that same isArrayShaped call for the map case, so a schema that is
    // array-shaped only via an allOf branch must still be caught — in both
    // directions, since the map branch of the conflict guard (unlike the
    // dropArrayObjectConflict branch) is not gated by mode.
    const context = makeContext({
      ArrayBase: { type: 'array', items: { type: 'string', format: 'date' } },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/ArrayBase' }],
      additionalProperties: { type: 'string', format: 'date' },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context,
      }),
    ).toEqual([]);
  });

  it('guards a required map property in the response direction too', () => {
    // The response direction now null-guards required containers the same
    // way the request direction always has (the guardRequiredContainers mode
    // seam was removed) — a required map property's in-place key loop must
    // be wrapped in an `if (<accessor> != null)` guard.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['pets'],
      properties: {
        pets: {
          type: 'object',
          additionalProperties: { type: 'string', format: 'date' },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.pets != null) {',
      '  for (const key0 of Object.keys(data.pets)) {',
      "    data.pets[key0] = typeof data.pets[key0]! === 'string' ? new Date(data.pets[key0]!) : data.pets[key0]!;",
      '  }',
      '}',
    ]);
  });

  it('executes the guarded deserializer at runtime for an omitted required map property', () => {
    // Executed counterpart to the statement-level test above, mirroring the
    // request direction's own "omitted required map property" runtime test:
    // build a real deserializer for a body with a required
    // `additionalProperties` map, strip the TS-only annotations, run it on a
    // payload that omits the map, and confirm it neither throws nor
    // fabricates the key.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['pets'],
      properties: {
        pets: {
          type: 'object',
          additionalProperties: { type: 'string', format: 'date' },
        },
      },
    };

    const result = generateResponseDateDeserializer({
      operationName: 'updateShelterIntake',
      response: makeResponse({ successTypes: [{ originalSchema: schema }] }),
      context: makeContext(),
    });

    expect(result).toBeDefined();

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const runnable = toRunnableJs(result!.implementation);

    const fn = vm.runInThisContext(
      // oxlint-disable-next-line typescript/no-non-null-assertion
      `(() => {\n${runnable}\nreturn ${result!.name};\n})()`,
    ) as (data: Record<string, unknown>) => Record<string, unknown>;

    const input = {};

    expect(() => fn(input)).not.toThrow();
    const output = fn(input);
    expect(output).toEqual({});
    expect('pets' in output).toBe(false);
  });
});

const shadowingParam = (name: string) => ({
  name,
  definition: `${name}: string`,
  implementation: `${name}: string`,
  default: false,
  required: true,
  type: GetterPropType.PARAM,
});

describe('generateResponseDateDeserializer', () => {
  const datedSchema: OpenApiSchemaObject = {
    type: 'object',
    required: ['createdAt'],
    properties: { createdAt: { type: 'string', format: 'date-time' } },
  };

  it('generates a named deserializer for a dated JSON response', () => {
    const result = generateResponseDateDeserializer({
      operationName: 'getPet',
      response: makeResponse({
        successTypes: [{ originalSchema: datedSchema }],
      }),
      context: makeContext(),
    });

    expect(result?.name).toBe('deserializeGetPetResponse');
    expect(result?.implementation).toBe(
      `const deserializeGetPetResponse = (data: Pet): Pet => {
  if (data == null) return data;
  data.createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;
  return data;
};
`,
    );
  });

  describe('eventStream', () => {
    const eventStreamResponse = (
      successTypes: Array<Partial<GetterResponse['types']['success'][number]>>,
    ) =>
      makeResponse({
        definition: { success: 'Pet | void', errors: 'unknown' },
        contentTypes: ['text/event-stream'],
        successTypes,
      });

    it('converts one event of the single event-stream success response', () => {
      const context = makeContext();
      context.output.override.formatType = {
        'date-time': { type: 'Dayjs', decode: 'dayjs' },
      };
      const response = eventStreamResponse([
        {
          contentType: 'text/event-stream; charset=utf-8',
          originalSchema: datedSchema,
        },
        // A bodyless success status yields no event, so it is left out.
        { key: '204', value: 'void', contentType: '', isRef: false },
      ]);

      expect(
        generateResponseDateDeserializer({
          operationName: 'watchPet',
          response,
          context,
          eventStream: true,
        })?.implementation,
      ).toBe(
        `const deserializeWatchPetResponse = (data: Pet): Pet => {
  if (data == null) return data;
  data.createdAt = typeof data.createdAt === 'string' ? dayjs(data.createdAt as unknown as string) : data.createdAt;
  return data;
};
`,
      );
      // Without the flag the event stream is no JSON body to convert.
      expect(
        generateResponseDateDeserializer({
          operationName: 'watchPet',
          response,
          context,
        }),
      ).toBeUndefined();
    });

    it('skips event streams whose statuses declare different events', () => {
      expect(
        generateResponseDateDeserializer({
          operationName: 'watchPet',
          response: eventStreamResponse([
            { contentType: 'text/event-stream', originalSchema: datedSchema },
            {
              key: '206',
              contentType: 'text/event-stream',
              originalSchema: datedSchema,
            },
          ]),
          context: makeContext(),
          eventStream: true,
        }),
      ).toBeUndefined();
    });
  });

  it('numbers the name past a parameter that would shadow it', () => {
    const result = generateResponseDateDeserializer({
      operationName: 'getPet',
      response: makeResponse({
        successTypes: [{ originalSchema: datedSchema }],
      }),
      context: makeContext(),
      props: [shadowingParam('deserializeGetPetResponse')],
    });

    expect(result?.name).toBe('deserializeGetPetResponse2');
    expect(result?.implementation).toMatch(
      /^const deserializeGetPetResponse2 = /,
    );
  });

  it('generates a deserializer with a discriminator switch for a discriminated-union response', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: {
          vaccinatedAt: { type: 'string', format: 'date-time' },
        },
      },
      Dog: {
        type: 'object',
        properties: {
          adoptedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
    });
    const unionSchema: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/Cat' },
        { $ref: '#/components/schemas/Dog' },
      ],
      discriminator: {
        propertyName: 'petType',
        mapping: {
          cat: '#/components/schemas/Cat',
          dog: '#/components/schemas/Dog',
        },
      },
    };

    const result = generateResponseDateDeserializer({
      operationName: 'getPetProfile',
      response: makeResponse({
        successTypes: [{ originalSchema: unionSchema }],
      }),
      context,
    });

    expect(result?.name).toBe('deserializeGetPetProfileResponse');
    expect(result?.implementation).toContain('switch (data.petType) {');
  });

  it('generates a deserializer for an uppercase JSON content type', () => {
    const result = generateResponseDateDeserializer({
      operationName: 'getPet',
      response: makeResponse({
        successTypes: [
          { originalSchema: datedSchema, contentType: 'application/JSON' },
        ],
      }),
      context: makeContext(),
    });

    expect(result?.name).toBe('deserializeGetPetResponse');
  });

  it('returns undefined when the response has no date fields', () => {
    const result = generateResponseDateDeserializer({
      operationName: 'getPet',
      response: makeResponse({
        successTypes: [
          {
            originalSchema: {
              type: 'object',
              properties: { name: { type: 'string' } },
            },
          },
        ],
      }),
      context: makeContext(),
    });
    expect(result).toBeUndefined();
  });

  it('returns undefined for blob, non-JSON, and missing-schema responses', () => {
    const context = makeContext();
    const blob = makeResponse({
      successTypes: [{ originalSchema: datedSchema }],
    });
    blob.isBlob = true;
    expect(
      generateResponseDateDeserializer({
        operationName: 'a',
        response: blob,
        context,
      }),
    ).toBeUndefined();
    expect(
      generateResponseDateDeserializer({
        operationName: 'b',
        response: makeResponse({
          successTypes: [
            { originalSchema: datedSchema, contentType: 'text/plain' },
          ],
        }),
        context,
      }),
    ).toBeUndefined();
    expect(
      generateResponseDateDeserializer({
        operationName: 'c',
        response: makeResponse({ successTypes: [{}] }),
        context,
      }),
    ).toBeUndefined();
  });

  describe('with several success responses', () => {
    const at: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
    const booking = {
      value: 'Booking',
      originalSchema: {
        type: 'object',
        required: ['bookedAt', 'until'],
        properties: { bookedAt: at, until: at },
      } as OpenApiSchemaObject,
    };
    const request = {
      key: '202',
      value: 'BookingRequest',
      originalSchema: {
        type: 'object',
        required: ['queuedAt', 'until'],
        properties: { queuedAt: at, until: { type: 'string' } },
      } as OpenApiSchemaObject,
    };
    const empty = { key: '204', value: 'void', originalSchema: undefined };
    const iso = '2026-07-01T09:30:00.000Z';
    const date = new Date(iso);

    type SuccessTypes = NonNullable<
      Parameters<typeof makeResponse>[0]['successTypes']
    >;
    const build = (successTypes: SuccessTypes) =>
      generateResponseDateDeserializer({
        operationName: 'book',
        response: makeResponse({ successTypes }),
        context: makeContext(),
      });
    const convertBody = (successTypes: SuccessTypes, body: unknown) => {
      const result = build(successTypes);
      if (!result) throw new Error('Expected a response deserializer');
      const deserialize = vm.runInThisContext(
        `(() => {\n'use strict';\n${toRunnableJs(result.implementation)}\nreturn ${result.name};\n})()`,
      ) as (data: unknown) => unknown;
      return deserialize(structuredClone(body));
    };

    it('converts different bodies as a union', () => {
      const types = [booking, request, empty];

      expect(convertBody(types, { bookedAt: iso, until: iso })).toEqual({
        bookedAt: date,
        until: iso,
      });
      expect(convertBody(types, { queuedAt: iso, until: 'Friday' })).toEqual({
        queuedAt: date,
        until: 'Friday',
      });
    });

    it('converts a body several statuses share', () => {
      const list = {
        value: 'Booking[]',
        originalSchema: { type: 'array', items: booking.originalSchema },
      } as const;

      expect(
        convertBody([list, { ...list, key: '201' }], [{ until: iso }]),
      ).toEqual([{ until: date }]);
    });

    it.each(['', 'text', null, undefined])(
      'leaves %j alone when a response can be empty',
      (body) => {
        expect(convertBody([booking, empty], body)).toBe(body);
      },
    );

    it('converts a bare date and leaves an empty body alone', () => {
      const types = [{ value: 'Date', originalSchema: at }, empty];

      expect(convertBody(types, iso)).toEqual(date);
      expect(convertBody(types, '')).toBe('');
    });

    it('skips bodies of the same type whose format differs', () => {
      const day = { type: 'string', format: 'date' } as const;

      expect(
        build([
          { value: 'Date', originalSchema: day },
          { key: '201', value: 'Date', originalSchema: at },
        ]),
      ).toBeUndefined();
    });

    it.each<[string, SuccessTypes[number]]>([
      [
        'text',
        { contentType: 'text/plain', originalSchema: request.originalSchema },
      ],
      [
        'another JSON media type',
        { ...request, contentType: 'application/problem+json' },
      ],
      [
        'several media types',
        {
          ...booking,
          additionalRepresentations: [
            {
              contentType: 'application/problem+json',
              originalSchema: request.originalSchema,
            },
          ],
        },
      ],
      ['no schema', { value: 'unknown', originalSchema: undefined }],
    ])('returns undefined next to a body of %s', (_, other) => {
      expect(build([booking, { key: '201', ...other }])).toBeUndefined();
    });

    it('reads a name that only looks like nd-json as JSON', () => {
      const contentType = 'application/vnd.command-json';
      expect(build([{ ...booking, contentType }, empty])).toBeDefined();
    });

    it('returns undefined for ndjson next to an empty response', () => {
      expect(
        build([{ ...booking, contentType: 'application/x-ndjson' }, empty]),
      ).toBeUndefined();
    });
  });
});

describe('generateResponseDateDeserializer — referenced responses with several media types', () => {
  const JSON_TYPE = 'application/json';
  const PROBLEM = 'application/problem+json';
  const iso = '2026-07-01T09:30:00.000Z';
  const date = new Date(iso);
  const at: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
  const object = (
    properties: Record<string, OpenApiSchemaObject>,
    required: string[] = [],
  ): OpenApiSchemaObject => ({ type: 'object', properties, required });
  const dated = object({ createdAt: at });
  const binary = {
    'application/octet-stream': { type: 'string', format: 'binary' },
  } satisfies Record<string, OpenApiSchemaObject>;
  const text = {
    'text/plain': { type: 'string' },
  } satisfies Record<string, OpenApiSchemaObject>;
  const xml = {
    'application/xml': object({ label: { type: 'string' } }),
  };
  const schemas = {
    Instant: {
      ...at,
      allOf: [{ $ref: '#/components/schemas/Instant' }],
    } as OpenApiSchemaObject,
    Node: object({
      at,
      children: {
        type: 'array',
        items: { $ref: '#/components/schemas/Node' } as OpenApiSchemaObject,
      },
    }),
  };

  const build = (
    content: Record<string, OpenApiSchemaObject>,
    {
      alias = false,
      parsesJsonParameters,
      parsesJsonBranch,
      bodyless = false,
      siblings,
      extraResponses,
    }: {
      alias?: boolean;
      parsesJsonParameters?: boolean;
      parsesJsonBranch?: boolean;
      bodyless?: boolean;
      siblings?: Record<string, OpenApiResponseObject>;
      extraResponses?: Record<
        string,
        OpenApiResponseObject | OpenApiReferenceObject
      >;
    } = {},
  ) => {
    const mixed = {
      description: 'ok',
      content: Object.fromEntries(
        Object.entries(content).map(([type, schema]) => [type, { schema }]),
      ),
    };
    const responses: Record<
      string,
      OpenApiResponseObject | OpenApiReferenceObject
    > = {
      Mixed: mixed,
      ...(alias && { Alias: { $ref: '#/components/responses/Mixed' } }),
      ...extraResponses,
    };
    const context = createTestContextSpec({
      spec: { components: { schemas, responses } },
      override: {
        useDates: true,
        useDatesTransform: true,
        formatType: {
          token: { type: 'URL', decode: '(value) => new URL(value)' },
          upper: { type: 'string', decode: '(value) => value.toUpperCase()' },
        },
        components: { responses: { suffix: 'Response' } },
      },
    });
    const response = getResponse({
      responses: {
        '200': {
          $ref: `#/components/responses/${alias ? 'Alias' : 'Mixed'}`,
        } as never,
        ...(bodyless && { '204': { description: 'empty' } }),
        ...siblings,
      },
      operationName: 'getMixed',
      context,
      resolveRepresentations: true,
    });
    const result = generateResponseDateDeserializer({
      operationName: 'getMixed',
      response,
      context,
      parsesJsonParameters,
      parsesJsonBranch,
    });
    if (!result) return { response };
    const models = [
      ...generateSchemasDefinition(schemas, context, ''),
      ...generateComponentDefinition(responses, context, 'Response'),
    ];
    return {
      response,
      result,
      source: [
        ...new Map(models.map(({ name, model }) => [name, model])).values(),
        `export ${result.implementation}`,
      ].join('\n'),
      run: vm.runInThisContext(
        `(() => {\n'use strict';\n${toScript(result.implementation)}\nreturn ${result.name};\n})()`,
      ) as (body: unknown, contentType?: string) => unknown,
    };
  };

  const blob = new Blob(['x']);
  // Each case: the media types, a JSON body, its conversion, and a body of
  // another media type that must come back as it is.
  const cases: [
    string,
    Record<string, OpenApiSchemaObject>,
    json: unknown,
    converted: unknown,
    other: unknown,
  ][] = [
    [
      'binary',
      { [JSON_TYPE]: dated, ...binary },
      { createdAt: iso },
      { createdAt: date },
      blob,
    ],
    [
      'text',
      { [JSON_TYPE]: dated, ...text },
      { createdAt: iso },
      { createdAt: date },
      iso,
    ],
    [
      'an XML object',
      { [JSON_TYPE]: dated, ...xml },
      { createdAt: iso },
      { createdAt: date },
      '<x/>',
    ],
    [
      'a JSON type with the same schema',
      { [JSON_TYPE]: dated, [PROBLEM]: dated },
      { createdAt: iso },
      { createdAt: date },
      null,
    ],
    [
      'binary, for a root date',
      { [JSON_TYPE]: at, ...binary },
      iso,
      date,
      blob,
    ],
    [
      'binary, for a root date that refers to itself',
      {
        [JSON_TYPE]: {
          $ref: '#/components/schemas/Instant',
        } as OpenApiSchemaObject,
        ...binary,
      },
      iso,
      date,
      blob,
    ],
    [
      'text, for an array of dates',
      { [JSON_TYPE]: { type: 'array', items: at }, ...text },
      [iso],
      [date],
      iso,
    ],
    [
      'binary, for an array of dates or an object',
      {
        [JSON_TYPE]: {
          anyOf: [
            { type: 'array', items: at },
            object({ label: { type: 'string' } }),
          ],
        },
        ...binary,
      },
      [iso],
      [date],
      blob,
    ],
    [
      'binary, for a `formatType.decode` property',
      {
        [JSON_TYPE]: object({ token: { type: 'string', format: 'token' } }),
        ...binary,
      },
      { token: 'https://a.test/' },
      { token: new URL('https://a.test/') },
      blob,
    ],
    [
      'binary, for a recursive schema',
      {
        [JSON_TYPE]: {
          $ref: '#/components/schemas/Node',
        } as OpenApiSchemaObject,
        ...binary,
      },
      { children: [{ at: iso }] },
      { children: [{ at: date }] },
      blob,
    ],
    [
      'binary, for a `formatType` that stays a string',
      { [JSON_TYPE]: { type: 'string', format: 'upper' }, ...binary },
      'a',
      'A',
      blob,
    ],
    [
      'binary, for a string or an object',
      {
        [JSON_TYPE]: {
          type: ['string', 'object'],
          properties: { createdAt: at },
        } as OpenApiSchemaObject,
        ...binary,
      },
      { createdAt: iso },
      { createdAt: date },
      iso,
    ],
  ];

  it.each(cases)(
    'converts only the JSON body beside %s',
    (_, content, json, converted, other) => {
      const { run } = build(content);
      expect(run?.(json)).toEqual(converted);
      expect(run?.(other)).toBe(other);
    },
  );

  const twoJson = {
    [JSON_TYPE]: object({ createdAt: at, shared: at }),
    [PROBLEM]: object({ failedAt: at, shared: at }),
    ...text,
  };

  it('converts each JSON body by its own schema when it knows the content type', () => {
    const { result, run } = build(twoJson);
    const body = () => ({ createdAt: iso, failedAt: iso, shared: iso });

    expect(result?.takesContentType).toBe(true);
    expect(run?.(body(), `${JSON_TYPE}; charset=utf-8`)).toEqual({
      createdAt: date,
      failedAt: iso,
      shared: date,
    });
    expect(run?.(body(), 'Application/Problem+JSON')).toEqual({
      createdAt: iso,
      failedAt: date,
      shared: date,
    });
    for (const other of ['text/plain', 'application/vnd.x+json']) {
      expect(run?.(body(), other)).toEqual(body());
    }
  });

  const string: OpenApiSchemaObject = { type: 'string' };

  it.each([undefined, '', ' '])(
    'converts the first JSON type for the content type %j',
    (contentType) => {
      const { run } = build({
        [JSON_TYPE]: object({ createdAt: at, clash: at }),
        [PROBLEM]: object({ failedAt: at, clash: string }),
      });

      expect(
        run?.({ createdAt: iso, failedAt: iso, clash: iso }, contentType),
      ).toStrictEqual({ createdAt: date, failedAt: iso, clash: date });
    },
  );

  it.each([
    ['an object', dated],
    ['a string', string],
  ])('converts a root date beside %s without a content type', (_, other) => {
    const { run } = build({ [JSON_TYPE]: at, [PROBLEM]: other });

    expect(run?.(iso)).toEqual(date);
    expect(run?.(iso, 'application/vnd.x+json')).toBe(iso);
  });

  it('takes a content type that is neither declared nor JSON for unknown', () => {
    const { run } = build({ ...twoJson, ...xml, ...binary });
    const body = () => ({ createdAt: iso, failedAt: iso });

    expect(run?.(body(), 'text/html;charset=UTF-8')).toEqual({
      createdAt: date,
      failedAt: iso,
    });
    for (const other of [
      'Text/Plain;charset=UTF-8',
      'application/xml',
      'application/octet-stream',
      'application/vnd.x+json',
    ]) {
      expect(run?.(body(), other)).toEqual(body());
    }
  });

  it('takes an undeclared content type for unknown beside parameters', () => {
    const { run } = build({
      [`${JSON_TYPE};profile=a`]: object({ clash: at }),
      [`${JSON_TYPE};profile=b`]: object({ clash: string }),
      ...text,
    });

    expect(run?.({ clash: iso }, 'text/html')).toEqual({ clash: date });
    for (const other of ['text/plain', 'application/vnd.x+json']) {
      expect(run?.({ clash: iso }, other)).toEqual({ clash: iso });
    }
  });

  it('converts nothing without a content type when the first JSON type has no date', () => {
    const { run } = build({
      [JSON_TYPE]: object({ createdAt: string }),
      [PROBLEM]: dated,
    });

    expect(run?.({ createdAt: iso })).toEqual({ createdAt: iso });
    expect(run?.({ createdAt: iso }, PROBLEM)).toEqual({ createdAt: date });
  });

  it('tells media types apart by all their parameters', () => {
    const { run } = build({
      [`${JSON_TYPE};profile=a`]: object({ a: at }),
      [`${JSON_TYPE}; version=2; Profile="A"`]: object({ b: at }),
      [JSON_TYPE]: object({ c: at }),
      [`${PROBLEM};profile=a`]: object({ d: at }),
    });
    const converted = (contentType?: string) =>
      Object.entries(
        run?.({ a: iso, b: iso, c: iso, d: iso }, contentType) as object,
      )
        .filter(([, value]) => value instanceof Date)
        .map(([key]) => key)
        .join('');

    expect(converted(`${JSON_TYPE}; Profile="A"; charset=utf-8`)).toBe('a');
    expect(converted(`${JSON_TYPE};profile=a;version=2`)).toBe('b');
    expect(converted(`${JSON_TYPE};charset=utf-8`)).toBe('c');
    // No other type shares its name, so its parameter decides nothing.
    expect(converted(PROBLEM)).toBe('d');
    expect(converted()).toBe('a');
    expect(converted('application/vnd.x+json;profile=a')).toBe('');
  });

  it('splits parameters only outside quotes', () => {
    const { run } = build({
      [JSON_TYPE]: object({ clash: string }),
      [`${JSON_TYPE};profile="a;version=2"`]: object({ clash: at }),
      [`${JSON_TYPE};profile=a;version=2`]: object({
        clash: string,
        title: string,
      }),
    });

    for (const [parameters, converted] of [
      ['profile=a;version=2', iso],
      ['Version = "2"; charset=utf-8; profile="A"', iso],
      ['profile="a;version=2"', date],
      ['charset="utf-8"; Profile="A;Version=2" ;', date],
      [String.raw`profile="a\";version=2"`, iso],
      ['profile="a; version=2"', iso],
    ] as const) {
      expect(run?.({ clash: iso }, `${JSON_TYPE}; ${parameters}`)).toEqual({
        clash: converted,
      });
    }
  });

  it('converts the first JSON type for a content type without the parameter', () => {
    const { run } = build({
      [`${JSON_TYPE};profile=a`]: object({ clash: at }),
      [`${JSON_TYPE};profile=b`]: object({ clash: string }),
    });

    for (const contentType of [JSON_TYPE, `${JSON_TYPE};profile=c`]) {
      expect(run?.({ clash: iso }, contentType)).toEqual({ clash: date });
    }
    expect(run?.({ clash: iso }, `${JSON_TYPE};profile=b`)).toEqual({
      clash: iso,
    });
  });

  it('adds no required property that the body lacks', () => {
    const required = object({ createdAt: at, nested: object({ at }, ['at']) }, [
      'createdAt',
      'nested',
    ]);
    const { run } = build({ [JSON_TYPE]: required, ...text });

    expect(run?.({ nested: {} })).toStrictEqual({ nested: {} });
  });

  it('leaves every kind of binary body alone', () => {
    const { run } = build({
      [JSON_TYPE]: object({ createdAt: at }, ['createdAt']),
      ...binary,
    });

    for (const body of [new ArrayBuffer(1), new Uint8Array(1), blob]) {
      const keys = Reflect.ownKeys(body);
      expect(run?.(body)).toBe(body);
      expect(Reflect.ownKeys(body)).toEqual(keys);
    }
  });

  it('does not convert an ndjson body', () => {
    const ndjson = { 'application/x-ndjson': dated };
    expect(build({ ...ndjson, ...text }).result).toBeUndefined();

    const { run } = build({ ...ndjson, [JSON_TYPE]: dated });
    expect(run?.({ createdAt: iso }, JSON_TYPE)).toEqual({ createdAt: date });
    expect(run?.({ createdAt: iso }, 'application/x-ndjson')).toEqual({
      createdAt: iso,
    });
  });

  // The client reads the body as the first media type.
  it('does not convert a body with text first, whatever its parameters say', () => {
    for (const type of ['text/plain', 'text/plain; profile=json']) {
      const content = {
        [type]: { type: 'string' as const },
        [JSON_TYPE]: dated,
      };
      expect(build(content).result).toBeUndefined();
    }
  });

  it('converts JSON after text with a JSON parameter for fetch', () => {
    const profiled = 'text/plain; profile=json';
    const { run } = build(
      { [profiled]: { type: 'string' }, [JSON_TYPE]: dated },
      { parsesJsonParameters: true },
    );

    expect(run?.({ createdAt: iso }, JSON_TYPE)).toEqual({ createdAt: date });
    expect(run?.('hello', profiled)).toBe('hello');
  });

  it('tells a text body from a root date by the content type', () => {
    const { result, run } = build({ [JSON_TYPE]: at, ...text });

    expect(result?.takesContentType).toBe(true);
    expect(run?.(iso, JSON_TYPE)).toEqual(date);
    expect(run?.(iso)).toEqual(date);
    expect(run?.('hello', 'text/plain')).toBe('hello');
  });

  it('names the inline types of a response component as its alias does', () => {
    const status: OpenApiSchemaObject = { type: 'string', enum: ['a', 'b'] };
    const content = {
      [JSON_TYPE]: object({ nested: object({ at, status }) }),
      ...text,
    };
    const { response, source } = build(content);

    const names = response.imports.map(({ name }) => name);
    expect(names.length).toBeGreaterThan(1);
    for (const name of names) expect(source).toMatch(`export type ${name} `);
    // An alias of the response names them the same.
    expect(build(content, { alias: true }).response.imports).toEqual(
      response.imports,
    );
  });

  it('is typed against the JSON media type', () => {
    const contents: Record<string, OpenApiSchemaObject>[] = [
      ...cases.map(([, content]) => content),
      twoJson,
      { [JSON_TYPE]: at, ...text },
      { [JSON_TYPE]: at, [PROBLEM]: dated },
      { [JSON_TYPE]: dated, [PROBLEM]: { type: 'array', items: at } },
      { [JSON_TYPE]: object({ name: { type: 'string' } }), [PROBLEM]: dated },
      {
        [JSON_TYPE]: object({
          nested: object({ at, status: { type: 'string', enum: ['a'] } }),
        }),
        ...text,
      },
    ];
    const files = Object.fromEntries(
      contents.map((content, index) => [
        `case${index}.ts`,
        build(content).source,
      ]),
    );

    expect(
      typeCheck(files, {
        compilerOptions: {
          strict: true,
          noUncheckedIndexedAccess: true,
          noFallthroughCasesInSwitch: true,
          lib: ['es2022', 'dom'],
          types: [],
        },
      }),
    ).toEqual([]);
  });

  it('returns undefined when the response does not start with JSON', () => {
    expect(build({ ...text, [JSON_TYPE]: dated }).result).toBeUndefined();
  });

  // A client that dispatches on `Accept` parses the JSON branch anyway.
  it('converts the JSON branch after text when the client parses it', () => {
    const { run } = build(
      { ...text, [JSON_TYPE]: dated },
      { parsesJsonBranch: true },
    );

    expect(run?.({ createdAt: iso })).toEqual({ createdAt: date });
    expect(run?.(iso)).toBe(iso);
  });

  // A binary media type listed first makes the whole response `isBlob`,
  // but the JSON branch is still parsed as JSON (#5053).
  it('converts the JSON branch after binary when the client parses it', () => {
    const { run } = build(
      { 'image/png': { type: 'string', format: 'binary' }, [JSON_TYPE]: dated },
      { parsesJsonBranch: true },
    );

    expect(run?.({ createdAt: iso })).toEqual({ createdAt: date });
    expect(run?.(blob)).toBe(blob);
  });

  it('converts the JSON branch after a text type without a schema', () => {
    const { run } = build(
      { 'text/plain': undefined as never, [JSON_TYPE]: dated },
      { parsesJsonBranch: true },
    );

    expect(run?.({ createdAt: iso })).toEqual({ createdAt: date });
  });

  // A bodyless 204 beside it does not stop the conversion.
  it('converts the JSON branch beside a bodyless 204', () => {
    const { run } = build(
      { [JSON_TYPE]: dated, ...text },
      { parsesJsonBranch: true, bodyless: true },
    );

    expect(run?.({ createdAt: iso })).toEqual({ createdAt: date });
    expect(run?.(iso, 'text/plain')).toBe(iso);
    expect(run?.(null)).toBeNull();
  });

  // A sibling status answering with a parameter value the referenced
  // response converts by another schema cannot share its conversion: the
  // dispatch would apply that other schema to the sibling body.
  it('returns undefined when a sibling profile converts by another schema', () => {
    const { result } = build(
      {
        [`${JSON_TYPE};profile=a`]: object({ clash: at }),
        [`${JSON_TYPE};profile=b`]: object({ clash: { type: 'string' } }),
      },
      {
        parsesJsonBranch: true,
        siblings: {
          '201': {
            description: 'created',
            content: {
              [`${JSON_TYPE};profile=b`]: {
                schema: object({ clash: at }),
              },
            },
          },
        },
      },
    );

    expect(result).toBeUndefined();
  });

  // A sibling JSON body without a schema is unconstrained, so it cannot
  // share the referenced conversion: `{ at: 'hello' }` would come back with
  // an Invalid Date. An explicit string schema is just as incompatible.
  it('returns undefined when a sibling JSON body has no schema', () => {
    const content = { [JSON_TYPE]: dated, ...text };
    const referenced = build(content, {
      parsesJsonBranch: true,
      siblings: {
        '201': { $ref: '#/components/responses/Created' } as never,
      },
      extraResponses: {
        Created: {
          description: 'created',
          content: { [JSON_TYPE]: {} },
        },
      },
    });
    const stringSchema = build(content, {
      parsesJsonBranch: true,
      siblings: {
        '201': {
          description: 'created',
          content: { [JSON_TYPE]: { schema: { type: 'string' } } },
        },
      },
    });
    // The schema-less JSON type can also hide beside a typed text type of
    // the same sibling status, inline or behind a referenced response:
    // resolution drops it, but its body still reaches the deserializer.
    const multiMedia: OpenApiResponseObject['content'] = {
      'text/plain': { schema: { type: 'string' } },
      [JSON_TYPE]: {},
    };
    const inlineMulti = build(content, {
      parsesJsonBranch: true,
      siblings: {
        '201': { description: 'created', content: multiMedia },
      },
    });
    const referencedMulti = build(content, {
      parsesJsonBranch: true,
      siblings: {
        '201': { $ref: '#/components/responses/Created' } as never,
      },
      extraResponses: {
        Created: { description: 'created', content: multiMedia },
      },
    });

    const referencedMultiReversed = build(content, {
      parsesJsonBranch: true,
      siblings: {
        '201': { $ref: '#/components/responses/Created' } as never,
      },
      extraResponses: {
        Created: {
          description: 'created',
          content: {
            [JSON_TYPE]: {},
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    });

    // No typed media type survives to carry the declaration when every
    // media type of the sibling is schema-less.
    const inlineUntyped = build(content, {
      parsesJsonBranch: true,
      siblings: {
        '201': {
          description: 'created',
          content: { 'text/plain': {}, [JSON_TYPE]: {} },
        },
      },
    });
    // The referenced response's own schema-less JSON representation is
    // just as unconstrained.
    const ownUntyped = build(
      {
        [JSON_TYPE]: dated,
        'application/problem+json': undefined as never,
        ...text,
      },
      { parsesJsonBranch: true },
    );

    expect(referenced.result).toBeUndefined();
    expect(stringSchema.result).toBeUndefined();
    expect(inlineMulti.result).toBeUndefined();
    expect(referencedMulti.result).toBeUndefined();
    expect(referencedMultiReversed.result).toBeUndefined();
    expect(inlineUntyped.result).toBeUndefined();
    expect(ownUntyped.result).toBeUndefined();
    // Even when the referenced response has a single JSON type, so no
    // representation conversion is involved.
    const singleJson = build(
      { [JSON_TYPE]: dated },
      {
        parsesJsonBranch: true,
        siblings: {
          '201': {
            description: 'created',
            content: { [JSON_TYPE]: {} },
          },
        },
      },
    );
    expect(singleJson.result).toBeUndefined();
  });

  // A parameter value no referenced type declares still converts when every
  // type of that media type carries the sibling schema.
  it('converts a sibling profile when the media type has one schema', () => {
    const { run } = build(
      { [`${JSON_TYPE};profile=a`]: dated, ...text },
      {
        parsesJsonBranch: true,
        siblings: {
          '201': {
            description: 'created',
            content: {
              [`${JSON_TYPE};profile=c`]: { schema: dated },
            },
          },
        },
      },
    );

    expect(run?.({ createdAt: iso }, `${JSON_TYPE};profile=c`)).toEqual({
      createdAt: date,
    });
  });

  // Parameter order does not tell media types apart.
  it('converts a sibling profile written in another parameter order', () => {
    const { run } = build(
      {
        [`${JSON_TYPE};version=2;profile=a`]: object({ clash: at }),
        [`${JSON_TYPE};profile=b`]: object({ clash: { type: 'string' } }),
      },
      {
        parsesJsonBranch: true,
        siblings: {
          '201': {
            description: 'created',
            content: {
              [`${JSON_TYPE};profile=a;version=2`]: {
                schema: object({ clash: at }),
              },
            },
          },
        },
      },
    );

    expect(run?.({ clash: iso }, `${JSON_TYPE};profile=a;version=2`)).toEqual({
      clash: date,
    });
  });

  // A text body from a sibling status is not one of the referenced
  // representations, but it must still pass through: a root date conversion
  // would turn its date string into a `Date`.
  it.each([
    ['only JSON types', { [JSON_TYPE]: at, [PROBLEM]: at }],
    [
      'a text type of its own',
      {
        [JSON_TYPE]: at,
        'text/csv': { type: 'string' } as OpenApiSchemaObject,
      },
    ],
  ])('leaves a sibling text body alone beside %s', (_, content) => {
    const { run } = build(content, {
      parsesJsonBranch: true,
      siblings: {
        '201': {
          description: 'created',
          content: { 'text/plain': { schema: { type: 'string' } } },
        },
      },
    });

    expect(run?.(iso, JSON_TYPE)).toEqual(date);
    expect(run?.(iso, 'text/plain')).toBe(iso);
    expect(run?.(iso)).toEqual(date);
  });

  it('returns undefined without a JSON media type', () => {
    const { run } = build(
      { 'application/xml': dated, 'text/plain': { type: 'string' } },
      { parsesJsonBranch: true },
    );

    expect(run).toBeUndefined();
  });

  it('returns undefined when the JSON media type holds a file', () => {
    const file: OpenApiSchemaObject = { type: 'string', format: 'binary' };
    for (const other of [text, xml, binary, { [PROBLEM]: dated }]) {
      expect(build({ [JSON_TYPE]: file, ...other }).result).toBeUndefined();
    }
  });
});

describe('generateResponseDateDeserializer — values that are not strings', () => {
  const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
  const iso = '2026-01-01T00:00:00.000Z';
  const deserialize = (schema: OpenApiSchemaObject, data: unknown) => {
    const result = generateResponseDateDeserializer({
      operationName: 'getEvent',
      response: makeResponse({
        successTypes: [{ originalSchema: schema, isRef: false }],
      }),
      context: makeContext(),
    });
    const fn = vm.runInThisContext(
      // oxlint-disable-next-line typescript/no-non-null-assertion
      `(() => {\n${toRunnableJs(result!.implementation)}\nreturn ${result!.name};\n})()`,
    ) as (data: unknown) => unknown;
    return fn(data);
  };

  it.each([null, 0])(
    'leaves %s as it is at every position and converts a string',
    (value) => {
      expect(
        deserialize(
          {
            type: 'object',
            required: ['at', 'list', 'byKey'],
            properties: {
              at: dateTime,
              optionalAt: dateTime,
              list: { type: 'array', items: dateTime },
              byKey: { type: 'object', additionalProperties: dateTime },
            },
          },
          {
            at: value,
            optionalAt: value,
            list: [value, iso],
            byKey: { a: value, b: iso },
          },
        ),
      ).toEqual({
        at: value,
        optionalAt: value,
        list: [value, new Date(iso)],
        byKey: { a: value, b: new Date(iso) },
      });
      expect(deserialize(dateTime, value)).toBe(value);
      expect(deserialize(dateTime, iso)).toEqual(new Date(iso));
    },
  );
});

describe('generateResponseDateDeserializer — tuples (prefixItems)', () => {
  const ref = (name: string) =>
    ({ $ref: `#/components/schemas/${name}` }) as OpenApiSchemaObject;
  const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
  const schemas = {
    Event: {
      type: 'object',
      properties: {
        span: {
          type: 'array',
          prefixItems: [dateTime, dateTime],
          items: false,
        },
        labeled: {
          type: 'array',
          prefixItems: [{ type: 'string' }],
          items: dateTime,
        },
        stamped: {
          type: 'array',
          prefixItems: [
            { type: 'string' },
            { type: 'object', properties: { at: dateTime } },
          ],
        },
      },
    },
  } satisfies Record<string, OpenApiSchemaObject>;
  const context = makeContext(schemas);
  const result = generateResponseDateDeserializer({
    operationName: 'getEvent',
    response: makeResponse({
      definition: { success: 'Event', errors: 'unknown' },
      successTypes: [{ value: 'Event', originalSchema: ref('Event') }],
    }),
    context,
  });

  it('converts the dates of each tuple position and leaves the prefix out of the items loop', () => {
    if (!result) throw new Error('Expected a response deserializer');
    const models = generateSchemasDefinition(schemas, context, '');
    const source = [
      ...models.map(({ model }) => model),
      result.implementation,
    ].join('\n');
    expect(
      typeCheck(
        { 'deserializer.ts': source },
        {
          compilerOptions: {
            strict: true,
            noUncheckedIndexedAccess: true,
            types: [],
          },
        },
      ),
    ).toEqual([]);

    const deserialize = vm.runInThisContext(
      `(() => {\n${toRunnableJs(result.implementation)}\nreturn ${result.name};\n})()`,
    ) as (data: unknown) => Record<string, unknown[]>;
    const data = deserialize({
      span: ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'],
      labeled: ['checkpoints', '2026-03-01T10:00:00.000Z'],
      stamped: ['first', { at: '2026-04-01T00:00:00.000Z' }],
    });

    expect(data.labeled).toEqual([
      'checkpoints',
      new Date('2026-03-01T10:00:00.000Z'),
    ]);
    expect(data.span).toEqual([
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-01-02T00:00:00.000Z'),
    ]);
    expect(data.stamped).toEqual([
      'first',
      { at: new Date('2026-04-01T00:00:00.000Z') },
    ]);
  });

  it('calls a recursive converter once for a tuple position an items loop also covers', () => {
    const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
    const recursive = makeContext({
      Node: {
        type: 'object',
        properties: { at: day, child: ref('Node') },
      },
    });
    recursive.output.override.formatType = {
      date: { type: 'string', decode: 'normalizeDate' },
    };
    const implementation = (schema: OpenApiSchemaObject) =>
      generateResponseDateDeserializer({
        operationName: 'listNodes',
        response: makeResponse({
          successTypes: [
            {
              originalSchema: schema,
              isRef: false,
              imports: [{ name: 'Node' }],
            },
          ],
        }),
        context: recursive,
      })?.implementation ?? '';
    const calls = (code: string) =>
      (code.match(/convertNode\((?!data\.child)/g) ?? []).length;

    for (const allOf of [
      [{ items: ref('Node') }, { prefixItems: [ref('Node')] }],
      [{ prefixItems: [ref('Node')] }, { items: ref('Node') }],
      [{ items: ref('Node') }, { items: ref('Node') }],
    ] as OpenApiSchemaObject[][]) {
      const code = implementation({ type: 'array', allOf });
      expect(code).toContain('convertNode(item0);');
      expect(code).not.toContain('convertNode(data[0])');
      expect(calls(code)).toBe(1);
    }
    // A loop that starts after the tuple position leaves it to the tuple.
    const tuple = implementation({
      type: 'array',
      prefixItems: [ref('Node')],
      items: ref('Node'),
    });
    expect(tuple).toContain('convertNode(data[0]);');
    expect(tuple).toContain('for (let i0 = 1;');
    expect(calls(tuple)).toBe(2);
  });

  it('leaves a tuple shorter than its prefixItems at its length', () => {
    if (!result) throw new Error('Expected a response deserializer');
    const deserialize = vm.runInThisContext(
      `(() => {\n${toRunnableJs(result.implementation)}\nreturn ${result.name};\n})()`,
    ) as (data: unknown) => Record<string, unknown[]>;
    const data = deserialize({ span: ['2026-01-01T00:00:00.000Z'] });

    expect(data.span).toEqual([new Date('2026-01-01T00:00:00.000Z')]);
  });
});

describe('buildRequestDateSerializeStatements', () => {
  it.each([
    { ambiguous: false, nonObject: false },
    { ambiguous: true, nonObject: false },
    { ambiguous: false, nonObject: true },
  ])(
    'chooses date formats for partially tagged request unions (ambiguous: $ambiguous, non-object variant: $nonObject)',
    ({ ambiguous, nonObject }) => {
      const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
      const variant = (
        readOnly: boolean,
        format: string,
      ): OpenApiSchemaObject => ({
        type: 'object',
        required: ['tag', 'value'],
        properties: {
          tag: { type: 'string', readOnly },
          value: { type: 'string', format },
        },
      });
      const context = createTestContextSpec({
        override: {
          useReadonly: true,
          useDates: true,
          useDatesTransform: true,
        },
        spec: {
          components: {
            schemas: {
              Event: {
                ...(nonObject && {
                  properties: { tag: { type: 'string' as const } },
                  required: ['tag'],
                }),
                oneOf: [
                  ref('Day'),
                  ref('Tagged'),
                  ...(ambiguous ? [ref('Instant')] : []),
                  ...(nonObject ? [ref('Values')] : []),
                ],
                discriminator: {
                  propertyName: 'tag',
                  mapping: {
                    day: ref('Day').$ref,
                    tagged: ref('Tagged').$ref,
                    ...(ambiguous && { instant: ref('Instant').$ref }),
                  },
                },
              },
              Day: variant(true, 'date'),
              Instant: variant(true, 'date-time'),
              Tagged: variant(false, ambiguous ? 'date' : 'date-time'),
              Values: {
                type: 'array',
                items: { type: 'string', format: 'date' },
              },
            },
          },
          paths: {
            '/': {
              post: {
                requestBody: {
                  content: { 'application/json': { schema: ref('Event') } },
                },
                responses: {},
              },
            },
          },
        },
      });
      const projected = projectReadonlyRequests(context);
      const source = buildRequestDateSerializeStatements({
        schema: ref('EventRequest'),
        accessor: 'copy',
        context: { ...context, spec: projected },
      }).join('\n');
      const serialize = vm.runInThisContext(
        toScript(`(copy) => { ${source}; return JSON.stringify(copy); }`),
      ) as (value: { value: Date; tag?: string }) => string;
      const iso = '2026-04-03T12:30:00.000Z';
      expect(serialize({ value: new Date(iso), tag: 'tagged' })).toBe(
        JSON.stringify({
          value: ambiguous ? '2026-04-03' : iso,
          tag: 'tagged',
        }),
      );
      for (const tag of [undefined, 'unknown']) {
        expect(serialize({ value: new Date(iso), tag })).toBe(
          JSON.stringify({
            value: ambiguous || nonObject ? iso : '2026-04-03',
            tag,
          }),
        );
      }
    },
  );

  it('formats a required date-only property as a UTC calendar day', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['day'],
      properties: { day: { type: 'string', format: 'date' } },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      'copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;',
    );
  });

  it('emits nothing for date-time, which toJSON already serializes correctly', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['at'],
      properties: { at: { type: 'string', format: 'date-time' } },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('guards an optional date-only property', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { day: { type: 'string', format: 'date' } },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.day != null) {',
        '  copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;',
        '}',
      ].join('\n'),
    );
  });

  it('copies a nested object before writing into it', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['nested'],
      properties: {
        nested: {
          type: 'object',
          required: ['day'],
          properties: { day: { type: 'string', format: 'date' } },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.nested != null) {',
        '  copy.nested = { ...copy.nested };',
        '  copy.nested.day = copy.nested.day instanceof Date ? (copy.nested.day.toISOString().slice(0, 10) as unknown as Date) : copy.nested.day;',
        '}',
      ].join('\n'),
    );
  });

  it('maps an array of date-only items without copying each element', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['days'],
      properties: {
        days: { type: 'array', items: { type: 'string', format: 'date' } },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.days != null) {',
        '  copy.days = copy.days.map((item0) => {',
        '    let value0 = item0;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });

  it('maps a nested array of arrays, reassigning each level through its own let binding', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['grid'],
      properties: {
        grid: {
          type: 'array',
          items: {
            type: 'array',
            items: { type: 'string', format: 'date' },
          },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.grid != null) {',
        '  copy.grid = copy.grid.map((item0) => {',
        '    let value0 = item0;',
        '    value0 = value0.map((item1) => {',
        '      let value1 = item1;',
        '      value1 = value1 instanceof Date ? (value1.toISOString().slice(0, 10) as unknown as Date) : value1;',
        '      return value1;',
        '    });',
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });

  it('copies each element of an array of objects', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['periods'],
      properties: {
        periods: {
          type: 'array',
          items: {
            type: 'object',
            required: ['start'],
            properties: { start: { type: 'string', format: 'date' } },
          },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.periods != null) {',
        '  copy.periods = copy.periods.map((item0) => {',
        '    let value0 = item0;',
        '    value0 = { ...value0 };',
        '    value0.start = value0.start instanceof Date ? (value0.start.toISOString().slice(0, 10) as unknown as Date) : value0.start;',
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });

  it('guards nullable array elements inside the map callback', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['periods'],
      properties: {
        periods: {
          type: 'array',
          items: {
            type: ['object', 'null'],
            required: ['start'],
            properties: { start: { type: 'string', format: 'date' } },
          },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.periods != null) {',
        '  copy.periods = copy.periods.map((item0) => {',
        '    if (item0 == null) return item0;',
        '    let value0 = item0;',
        '    value0 = { ...value0 };',
        '    value0.start = value0.start instanceof Date ? (value0.start.toISOString().slice(0, 10) as unknown as Date) : value0.start;',
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });

  it('emits nothing for a recursive schema rather than a partial conversion', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        required: ['day', 'child'],
        properties: {
          day: { type: 'string', format: 'date' },
          child: { $ref: '#/components/schemas/Node' },
        },
      },
    });

    expect(
      buildRequestDateSerializeStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'copy',
        context,
      }),
    ).toEqual([]);
  });

  it('resolves an OAS 3.1 nullable date-only property', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['day'],
      properties: {
        day: { anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }] },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.day != null) {',
        '  copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;',
        '}',
      ].join('\n'),
    );
  });

  it('leaves the response direction untouched', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['day'],
      properties: { day: { type: 'string', format: 'date' } },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      "data.day = typeof data.day === 'string' ? new Date(data.day) : data.day;",
    );
  });

  it('skips a readOnly date-only property, converting only the writable sibling', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['day', 'recordedAt'],
      properties: {
        day: { type: 'string', format: 'date' },
        recordedAt: { type: 'string', format: 'date', readOnly: true },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      'copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;',
    );
  });

  it('emits nothing when the only date-only property is readOnly', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['recordedAt'],
      properties: {
        recordedAt: { type: 'string', format: 'date', readOnly: true },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('resolves readOnly through a $ref before deciding to skip', () => {
    const context = makeContext({
      RecordedAt: { type: 'string', format: 'date', readOnly: true },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['day', 'recordedAt'],
      properties: {
        day: { type: 'string', format: 'date' },
        recordedAt: { $ref: '#/components/schemas/RecordedAt' },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }).join('\n'),
    ).toBe(
      'copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;',
    );
  });

  it('converts an allOf-inherited property re-declared by a sibling branch idempotently, twice', () => {
    // A very common spec idiom: re-declaring an inherited property just to
    // add a description. `visitedRefs` is cleared on the way out of the
    // `Base` branch (so a later, unrelated cycle isn't mistaken for one),
    // and `mergeResults` doesn't dedup, so `createdOn` is converted once by
    // each allOf branch. Without the `instanceof Date` guard the second
    // statement would call `.toISOString()` on the string the first one
    // just produced and throw at runtime.
    const context = makeContext({
      Base: {
        type: 'object',
        required: ['createdOn'],
        properties: { createdOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/Base' },
        {
          type: 'object',
          required: ['createdOn'],
          properties: {
            createdOn: {
              type: 'string',
              format: 'date',
              description: 'when it was made',
            },
          },
        },
      ],
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([
      'copy.createdOn = copy.createdOn instanceof Date ? (copy.createdOn.toISOString().slice(0, 10) as unknown as Date) : copy.createdOn;',
      'copy.createdOn = copy.createdOn instanceof Date ? (copy.createdOn.toISOString().slice(0, 10) as unknown as Date) : copy.createdOn;',
    ]);
  });

  it('converts a property re-declared by both a discriminated-union variant and the parent schema idempotently, twice', () => {
    // The switch case (from the variant) and the sibling property statement
    // (from the parent schema's own `properties`) both convert the same
    // accessor — the same double-conversion hazard as the allOf case above,
    // but the two statements are textually different (one is wrapped in a
    // `case` block), so a plain dedup of the merged statement list would not
    // catch this shape. The fix must live at the leaf.
    const context = makeContext({
      Variant: {
        type: 'object',
        required: ['madeOn'],
        properties: { madeOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/Variant' }],
      discriminator: {
        propertyName: 'kind',
        mapping: { v: '#/components/schemas/Variant' },
      },
      required: ['madeOn'],
      properties: {
        madeOn: {
          type: 'string',
          format: 'date',
          description: 'redeclared on the parent',
        },
      },
    } satisfies OpenApiSchemaObject;

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }).join('\n'),
    ).toBe(
      [
        'switch (copy.kind) {',
        '  case "v": {',
        '    copy.madeOn = copy.madeOn instanceof Date ? (copy.madeOn.toISOString().slice(0, 10) as unknown as Date) : copy.madeOn;',
        '    break;',
        '  }',
        '}',
        'copy.madeOn = copy.madeOn instanceof Date ? (copy.madeOn.toISOString().slice(0, 10) as unknown as Date) : copy.madeOn;',
      ].join('\n'),
    );
  });

  it('does not emit a blind Object.keys loop for a discriminated-union variant that is a bare map', () => {
    // Mirrors the response-direction test of the same name above: a variant
    // that is only `additionalProperties` (no `properties` of its own) must
    // not get a blind key loop over the discriminator-carrying accessor.
    const context = makeContext({
      Variant: {
        type: 'object',
        required: ['madeOn'],
        properties: { madeOn: { type: 'string', format: 'date' } },
      },
      Extras: {
        type: 'object',
        additionalProperties: { type: 'string', format: 'date' },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [
        { $ref: '#/components/schemas/Variant' },
        { $ref: '#/components/schemas/Extras' },
      ],
      discriminator: {
        propertyName: 'kind',
        mapping: {
          v: '#/components/schemas/Variant',
          extras: '#/components/schemas/Extras',
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([
      'switch (copy.kind) {',
      '  case "v": {',
      '    copy.madeOn = copy.madeOn instanceof Date ? (copy.madeOn.toISOString().slice(0, 10) as unknown as Date) : copy.madeOn;',
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('emits nothing for a root schema that is both array- and object-shaped', () => {
    // OAS 3.1 `type: ['array', 'object']`, or a hand-maintained spec with a
    // stray sibling `properties`. `.map` already builds the new array; a
    // `const copy` reassigned to that `.map` result does not compile, so the
    // whole subtree emits nothing rather than broken code.
    const schema = {
      type: 'array' as const,
      items: { type: 'string' as const, format: 'date' },
      properties: { count: { type: 'string' as const, format: 'date' } },
    } satisfies OpenApiSchemaObject;

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('contributes no statements for a property that is both array- and object-shaped, leaving siblings converted', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['day', 'hybrid'],
      properties: {
        day: { type: 'string', format: 'date' },
        hybrid: {
          type: 'array',
          items: { type: 'string', format: 'date' },
          properties: { count: { type: 'string', format: 'date' } },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([
      'copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;',
    ]);
  });

  it('leaves the response direction combining items and properties on the same schema unchanged', () => {
    // Proves the array/object-conflict guard is request-only: the response
    // direction may freely combine an in-place array loop with property
    // writes on the same schema.
    const schema = {
      type: 'array' as const,
      items: { type: 'string' as const, format: 'date-time' },
      properties: { count: { type: 'string' as const, format: 'date-time' } },
    } satisfies OpenApiSchemaObject;

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'for (let i0 = 0; i0 < data.length; i0++) {',
      "  data[i0] = typeof data[i0]! === 'string' ? new Date(data[i0]!) : data[i0]!;",
      '}',
      'if (data.count != null) {',
      "  data.count = typeof data.count === 'string' ? new Date(data.count) : data.count;",
      '}',
    ]);
  });
});

describe('buildRequestDateSerializeStatements — additionalProperties maps', () => {
  it('serializes date-only map values in place after copying the map', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['days'],
      properties: {
        days: {
          type: 'object',
          additionalProperties: { type: 'string', format: 'date' },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.days != null) {',
        '  copy.days = { ...copy.days };',
        '  for (const key0 of Object.keys(copy.days)) {',
        '    let value0 = copy.days[key0]!;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    copy.days[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('copies each map value holding an object before writing into it', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['fills'],
      properties: {
        fills: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            required: ['recordedOn'],
            properties: { recordedOn: { type: 'string', format: 'date' } },
          },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.fills != null) {',
        '  copy.fills = { ...copy.fills };',
        '  for (const key0 of Object.keys(copy.fills)) {',
        '    let value0 = copy.fills[key0]!;',
        '    value0 = { ...value0 };',
        '    value0.recordedOn = value0.recordedOn instanceof Date ? (value0.recordedOn.toISOString().slice(0, 10) as unknown as Date) : value0.recordedOn;',
        '    copy.fills[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('runs the discriminated-union switch inside the map loop', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedOn'],
        properties: { vaccinatedOn: { type: 'string', format: 'date' } },
      },
      Dog: {
        type: 'object',
        properties: {
          adoptedOn: { type: ['string', 'null'], format: 'date' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['pets'],
      properties: {
        pets: {
          type: 'object',
          additionalProperties: {
            oneOf: [
              { $ref: '#/components/schemas/Cat' },
              { $ref: '#/components/schemas/Dog' },
            ],
            discriminator: {
              propertyName: 'petType',
              mapping: {
                cat: '#/components/schemas/Cat',
                dog: '#/components/schemas/Dog',
              },
            },
          } satisfies OpenApiSchemaObject,
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }).join('\n'),
    ).toBe(
      [
        'if (copy.pets != null) {',
        '  copy.pets = { ...copy.pets };',
        '  for (const key0 of Object.keys(copy.pets)) {',
        '    let value0 = copy.pets[key0]!;',
        '    value0 = { ...value0 };',
        '    switch (value0.petType) {',
        '      case "cat": {',
        '        value0.vaccinatedOn = value0.vaccinatedOn instanceof Date ? (value0.vaccinatedOn.toISOString().slice(0, 10) as unknown as Date) : value0.vaccinatedOn;',
        '        break;',
        '      }',
        '      case "dog": {',
        '        if (value0.adoptedOn != null) {',
        '          value0.adoptedOn = value0.adoptedOn instanceof Date ? (value0.adoptedOn.toISOString().slice(0, 10) as unknown as Date) : value0.adoptedOn;',
        '        }',
        '        break;',
        '      }',
        '    }',
        '    copy.pets[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  // Pinned against pre-fix behaviour: see the response-direction rewrite of
  // this test above. Both variants declare a different date-only property,
  // so both now serialize, each guarded by its own presence check.
  it('walks a map whose values are an undiscriminated union structurally', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        pets: {
          type: 'object',
          additionalProperties: {
            anyOf: [
              {
                type: 'object',
                properties: { at: { type: 'string', format: 'date' } },
              },
              {
                type: 'object',
                properties: { on: { type: 'string', format: 'date' } },
              },
            ],
          } satisfies OpenApiSchemaObject,
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([
      'if (copy.pets != null) {',
      '  copy.pets = { ...copy.pets };',
      '  for (const key0 of Object.keys(copy.pets)) {',
      '    let value0 = copy.pets[key0]!;',
      '    value0 = { ...value0 };',
      '    if ("at" in value0 && value0.at != null) {',
      '      value0.at = value0.at instanceof Date ? (value0.at.toISOString().slice(0, 10) as unknown as Date) : value0.at;',
      '    }',
      '    if ("on" in value0 && value0.on != null) {',
      '      value0.on = value0.on instanceof Date ? (value0.on.toISOString().slice(0, 10) as unknown as Date) : value0.on;',
      '    }',
      '    copy.pets[key0] = value0;',
      '  }',
      '}',
    ]);
  });

  it('suppresses the map when a oneOf/discriminator union sits beside additionalProperties, leaving the switch unaffected', () => {
    const context = makeContext({
      A: {
        type: 'object',
        required: ['madeOn'],
        properties: { madeOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      oneOf: [{ $ref: '#/components/schemas/A' }],
      discriminator: {
        propertyName: 'kind',
        mapping: { a: '#/components/schemas/A' },
      },
      additionalProperties: { type: 'string', format: 'date' },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([
      'switch (copy.kind) {',
      '  case "a": {',
      '    copy.madeOn = copy.madeOn instanceof Date ? (copy.madeOn.toISOString().slice(0, 10) as unknown as Date) : copy.madeOn;',
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('suppresses the map when an anyOf/discriminator union sits beside additionalProperties', () => {
    const context = makeContext({
      A: {
        type: 'object',
        required: ['madeOn'],
        properties: { madeOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      anyOf: [{ $ref: '#/components/schemas/A' }],
      discriminator: {
        propertyName: 'kind',
        mapping: { a: '#/components/schemas/A' },
      },
      additionalProperties: { type: 'string', format: 'date' },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([
      'switch (copy.kind) {',
      '  case "a": {',
      '    copy.madeOn = copy.madeOn instanceof Date ? (copy.madeOn.toISOString().slice(0, 10) as unknown as Date) : copy.madeOn;',
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('still walks a map that is a property of a union variant, one level inside the switch case (must not regress)', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['fills'],
        properties: {
          fills: {
            type: 'object',
            additionalProperties: { type: 'string', format: 'date' },
          },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      oneOf: [{ $ref: '#/components/schemas/Cat' }],
      discriminator: {
        propertyName: 'kind',
        mapping: { cat: '#/components/schemas/Cat' },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([
      'switch (copy.kind) {',
      '  case "cat": {',
      '    if (copy.fills != null) {',
      '      copy.fills = { ...copy.fills };',
      '      for (const key0 of Object.keys(copy.fills)) {',
      '        let value0 = copy.fills[key0]!;',
      '        value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
      '        copy.fills[key0] = value0;',
      '      }',
      '    }',
      '    break;',
      '  }',
      '}',
    ]);
  });

  it('still guards a nullable map spelled as an OAS 3.1 anyOf null branch (must not regress)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        labels: {
          anyOf: [
            {
              type: 'object',
              additionalProperties: { type: 'string', format: 'date' },
            },
            { type: 'null' },
          ],
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.labels != null) {',
        '  copy.labels = { ...copy.labels };',
        '  for (const key0 of Object.keys(copy.labels)) {',
        '    let value0 = copy.labels[key0]!;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    copy.labels[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('walks only the declared properties when a schema has both properties and additionalProperties (Rule 1)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startOn'],
      properties: { startOn: { type: 'string', format: 'date' } },
      additionalProperties: { type: 'string', format: 'date' },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([
      'copy.startOn = copy.startOn instanceof Date ? (copy.startOn.toISOString().slice(0, 10) as unknown as Date) : copy.startOn;',
    ]);
  });

  it('emits nothing for additionalProperties: true or additionalProperties: false (Rule 2)', () => {
    expect(
      buildRequestDateSerializeStatements({
        schema: { type: 'object', additionalProperties: true },
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
    expect(
      buildRequestDateSerializeStatements({
        schema: { type: 'object', additionalProperties: false },
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('guards a nullable map and nullable map values, continuing past a null value', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        labels: {
          type: ['object', 'null'],
          additionalProperties: {
            type: ['string', 'null'],
            format: 'date',
          },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.labels != null) {',
        '  copy.labels = { ...copy.labels };',
        '  for (const key0 of Object.keys(copy.labels)) {',
        '    let value0 = copy.labels[key0]!;',
        '    if (value0 == null) continue;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    copy.labels[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('emits nothing for a recursive map, like every other cyclic shape', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        additionalProperties: { $ref: '#/components/schemas/Node' },
      },
    });

    expect(
      buildRequestDateSerializeStatements({
        schema: { $ref: '#/components/schemas/Node' },
        accessor: 'copy',
        context,
      }),
    ).toEqual([]);
  });

  it('names key/value locals by depth so a map inside an array inside a map does not shadow', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['outer'],
      properties: {
        outer: {
          type: 'object',
          additionalProperties: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: { type: 'string', format: 'date' },
            },
          },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.outer != null) {',
        '  copy.outer = { ...copy.outer };',
        '  for (const key0 of Object.keys(copy.outer)) {',
        '    let value0 = copy.outer[key0]!;',
        '    value0 = value0.map((item1) => {',
        '      let value1 = item1;',
        '      value1 = { ...value1 };',
        '      for (const key2 of Object.keys(value1)) {',
        '        let value2 = value1[key2]!;',
        '        value2 = value2 instanceof Date ? (value2.toISOString().slice(0, 10) as unknown as Date) : value2;',
        '        value1[key2] = value2;',
        '      }',
        '      return value1;',
        '    });',
        '    copy.outer[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('suppresses the map when additionalProperties sits inside an allOf branch beside a properties-declaring one', () => {
    const context = makeContext({
      AuditFields: {
        type: 'object',
        required: ['createdOn'],
        properties: {
          createdOn: { type: 'string', format: 'date' },
          label: { type: 'string' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [
        { $ref: '#/components/schemas/AuditFields' },
        {
          type: 'object',
          additionalProperties: {
            type: 'object',
            required: ['recordedOn'],
            properties: { recordedOn: { type: 'string', format: 'date' } },
          },
        },
      ],
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([
      'copy.createdOn = copy.createdOn instanceof Date ? (copy.createdOn.toISOString().slice(0, 10) as unknown as Date) : copy.createdOn;',
    ]);
  });

  it('suppresses the map when additionalProperties sits beside an allOf whose branch declares properties', () => {
    const context = makeContext({
      AuditFields: {
        type: 'object',
        required: ['createdOn'],
        properties: { createdOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/AuditFields' }],
      additionalProperties: {
        type: 'object',
        required: ['recordedOn'],
        properties: { recordedOn: { type: 'string', format: 'date' } },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([
      'copy.createdOn = copy.createdOn instanceof Date ? (copy.createdOn.toISOString().slice(0, 10) as unknown as Date) : copy.createdOn;',
    ]);
  });

  it('still walks the map when allOf branches declare no properties of their own', () => {
    const context = makeContext({
      Taggable: { type: 'object', description: 'marker, no properties' },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/Taggable' }],
      additionalProperties: { type: 'string', format: 'date' },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }).join('\n'),
    ).toBe(
      [
        'copy = { ...copy };',
        'for (const key0 of Object.keys(copy)) {',
        '  let value0 = copy[key0]!;',
        '  value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '  copy[key0] = value0;',
        '}',
      ].join('\n'),
    );
  });

  it('emits nothing when propertyNames narrows the keys alongside additionalProperties', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      propertyNames: { enum: ['a', 'b'] },
      additionalProperties: { type: 'string', format: 'date' },
    } satisfies OpenApiSchemaObject;

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('emits nothing when propertyNames narrows the keys via a const', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      propertyNames: { const: 'a' },
      additionalProperties: { type: 'string', format: 'date' },
    } satisfies OpenApiSchemaObject;

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('emits nothing when propertyNames is a $ref to a string enum component', () => {
    // The case a hand-rolled predicate would miss: the narrowing is
    // resolved through a $ref, not spelled out inline. Proves this reuses
    // getters/object.ts's own resolution instead of a re-derived check.
    const context = makeContext({
      SomeStringEnum: { type: 'string', enum: ['a', 'b'] },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      propertyNames: { $ref: '#/components/schemas/SomeStringEnum' },
      additionalProperties: { type: 'string', format: 'date' },
    } satisfies OpenApiSchemaObject;

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([]);
  });

  it('maps the map when propertyNames only constrains format, not enumerable keys', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['ids'],
      properties: {
        ids: {
          type: 'object',
          propertyNames: { format: 'uuid' },
          additionalProperties: { type: 'string', format: 'date' },
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.ids != null) {',
        '  copy.ids = { ...copy.ids };',
        '  for (const key0 of Object.keys(copy.ids)) {',
        '    let value0 = copy.ids[key0]!;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    copy.ids[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('maps the map when propertyNames only constrains a pattern, not enumerable keys', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['headers'],
      properties: {
        headers: {
          type: 'object',
          propertyNames: { pattern: '^x-' },
          additionalProperties: { type: 'string', format: 'date' },
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.headers != null) {',
        '  copy.headers = { ...copy.headers };',
        '  for (const key0 of Object.keys(copy.headers)) {',
        '    let value0 = copy.headers[key0]!;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    copy.headers[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('maps a uuid-keyed map: additionalProperties + propertyNames: { format: uuid }, values a discriminated oneOf, wrapped in a nullable anyOf', () => {
    const context = makeContext({
      IntakeCat: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
      IntakeDog: {
        type: 'object',
        required: ['arrivedOn'],
        properties: { arrivedOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['pets'],
      properties: {
        pets: {
          anyOf: [
            {
              type: 'object',
              additionalProperties: {
                oneOf: [
                  { $ref: '#/components/schemas/IntakeCat' },
                  { $ref: '#/components/schemas/IntakeDog' },
                ],
                discriminator: {
                  propertyName: 'petType',
                  mapping: {
                    cat: '#/components/schemas/IntakeCat',
                    dog: '#/components/schemas/IntakeDog',
                  },
                },
              } satisfies OpenApiSchemaObject,
              propertyNames: { format: 'uuid' },
            },
            { type: 'null' },
          ],
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }).join('\n'),
    ).toBe(
      [
        'if (copy.pets != null) {',
        '  copy.pets = { ...copy.pets };',
        '  for (const key0 of Object.keys(copy.pets)) {',
        '    let value0 = copy.pets[key0]!;',
        '    value0 = { ...value0 };',
        '    switch (value0.petType) {',
        '      case "dog": {',
        '        value0.arrivedOn = value0.arrivedOn instanceof Date ? (value0.arrivedOn.toISOString().slice(0, 10) as unknown as Date) : value0.arrivedOn;',
        '        break;',
        '      }',
        '    }',
        '    copy.pets[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('still maps the array when additionalProperties is the empty-object "extra keys allowed" idiom (must not regress)', () => {
    const schema = {
      type: 'array' as const,
      items: { type: 'string' as const, format: 'date' },
      additionalProperties: {},
    } satisfies OpenApiSchemaObject;

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([
      'copy = copy.map((item0) => {',
      '  let value0 = item0;',
      '  value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
      '  return value0;',
      '});',
    ]);
  });

  it('still maps the array when additionalProperties is an empty array (must not regress)', () => {
    const schema: OpenApiSchemaObject = {
      type: 'array',
      items: { type: 'string', format: 'date' },
      // An array is not a legal `additionalProperties` value. The keyword
      // must be a JSON Schema — an object or a boolean — and OpenAPI 3.1
      // Schema Objects use that dialect.
      // https://json-schema.org/draft/2020-12/json-schema-core#section-10.3.2.3
      // https://spec.openapis.org/oas/v3.1.1#schema-object
      // @ts-expect-error — an array is not a legal additionalProperties value
      additionalProperties: [],
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([
      'copy = copy.map((item0) => {',
      '  let value0 = item0;',
      '  value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
      '  return value0;',
      '});',
    ]);
  });

  it('emits nothing for a schema that is both array-shaped and map-shaped', () => {
    const schema = {
      type: 'array' as const,
      items: { type: 'string' as const, format: 'date' },
      additionalProperties: {
        type: 'object' as const,
        required: ['recordedOn'],
        properties: { recordedOn: { type: 'string' as const, format: 'date' } },
      },
    } satisfies OpenApiSchemaObject;

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('emits nothing when a schema is array-shaped through allOf and also carries a map-valued additionalProperties', () => {
    // Mirrors the response-direction pin above: the array/object conflict
    // guard's map branch fires on isArrayShaped regardless of mode, so an
    // array shape reached only through an allOf branch (rather than a
    // sibling `items`) must be caught here too.
    const context = makeContext({
      ArrayBase: { type: 'array', items: { type: 'string', format: 'date' } },
    });
    const schema: OpenApiSchemaObject = {
      allOf: [{ $ref: '#/components/schemas/ArrayBase' }],
      additionalProperties: { type: 'string', format: 'date' },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context,
      }),
    ).toEqual([]);
  });
});

// CRITICAL fix-round-1 regression: an undiscriminated union that writes into
// the accessor's own properties must get the same defensive copy a
// discriminated union already gets (`needsObjectCopy` also true for
// `schema.oneOf`/`schema.anyOf`, not just `schema.discriminator`). Without
// it, the generated request serializer wrote straight into the caller's own
// object, silently turning their `Date` into a string in place. The map-value
// case is pinned above (`'walks a map whose values are an undiscriminated
// union structurally'`); these two pin the other two nested positions.
describe('buildRequestDateSerializeStatements — undiscriminated unions need a defensive copy', () => {
  it('copies an object property before an undiscriminated union writes into it', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        properties: { vaccinatedOn: { type: 'string', format: 'date' } },
      },
      Dog: {
        type: 'object',
        properties: { adoptedOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        pet: {
          anyOf: [
            { $ref: '#/components/schemas/Cat' },
            { $ref: '#/components/schemas/Dog' },
          ],
        },
      },
    };

    const statements = buildRequestDateSerializeStatements({
      schema,
      accessor: 'copy',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if (copy.pet != null) {',
        '  copy.pet = { ...copy.pet };',
        '  if ("vaccinatedOn" in copy.pet && copy.pet.vaccinatedOn != null) {',
        '    copy.pet.vaccinatedOn = copy.pet.vaccinatedOn instanceof Date ? (copy.pet.vaccinatedOn.toISOString().slice(0, 10) as unknown as Date) : copy.pet.vaccinatedOn;',
        '  }',
        '  if ("adoptedOn" in copy.pet && copy.pet.adoptedOn != null) {',
        '    copy.pet.adoptedOn = copy.pet.adoptedOn instanceof Date ? (copy.pet.adoptedOn.toISOString().slice(0, 10) as unknown as Date) : copy.pet.adoptedOn;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('copies each array item before an undiscriminated union writes into it', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        properties: { vaccinatedOn: { type: 'string', format: 'date' } },
      },
      Dog: {
        type: 'object',
        properties: { adoptedOn: { type: 'string', format: 'date' } },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        pets: {
          type: 'array',
          items: {
            anyOf: [
              { $ref: '#/components/schemas/Cat' },
              { $ref: '#/components/schemas/Dog' },
            ],
          },
        },
      },
    };

    const statements = buildRequestDateSerializeStatements({
      schema,
      accessor: 'copy',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if (copy.pets != null) {',
        '  copy.pets = copy.pets.map((item0) => {',
        '    let value0 = item0;',
        '    value0 = { ...value0 };',
        '    if ("vaccinatedOn" in value0 && value0.vaccinatedOn != null) {',
        '      value0.vaccinatedOn = value0.vaccinatedOn instanceof Date ? (value0.vaccinatedOn.toISOString().slice(0, 10) as unknown as Date) : value0.vaccinatedOn;',
        '    }',
        '    if ("adoptedOn" in value0 && value0.adoptedOn != null) {',
        '      value0.adoptedOn = value0.adoptedOn instanceof Date ? (value0.adoptedOn.toISOString().slice(0, 10) as unknown as Date) : value0.adoptedOn;',
        '    }',
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });
});

const makeJsonBody = (
  schema: OpenApiSchemaObject,
  definition = 'Item',
  isOptional = false,
): GetterBody =>
  ({
    originalSchema: { content: { 'application/json': { schema } } },
    definition,
    implementation: 'item',
    contentType: 'application/json',
    imports: [],
    schemas: [],
    isOptional,
    isBlob: false,
  }) satisfies GetterBody;

describe('generateRequestDateSerializer', () => {
  it.each([false, true])('routes partial tags (parent=%s)', (parentTag) => {
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const variant = (
      tag: OpenApiSchemaObject,
      format: string,
    ): OpenApiSchemaObject => ({
      type: 'object',
      required: ['tag', 'value'],
      properties: { tag, value: { type: 'string', format } },
    });
    const body = makeJsonBody(ref('Event'), 'EventRequest');
    const context = createTestContextSpec({
      override: { useReadonly: true, useDates: true, useDatesTransform: true },
      spec: {
        components: {
          schemas: {
            Event: {
              ...(parentTag && {
                properties: { tag: { type: 'string' as const } },
                required: ['tag'],
              }),
              oneOf: [
                ref('Day'),
                ref('Other'),
                ref('Tagged'),
                ref('Timestamp'),
              ],
              discriminator: {
                propertyName: 'tag',
                mapping: {
                  day: ref('Day').$ref,
                  tagged: ref('Tagged').$ref,
                  timestamp: ref('Timestamp').$ref,
                },
              },
            },
            Day: variant({ type: 'string', readOnly: true }, 'date'),
            Other: variant({ type: 'string', enum: ['Other'] }, 'date'),
            Tagged: {
              type: 'object',
              required: ['tag', 'taggedOn'],
              properties: {
                tag: { type: 'string' },
                taggedOn: { type: 'string', format: 'date' },
                nested: {
                  oneOf: [ref('Day'), ref('Timestamp')],
                  discriminator: {
                    propertyName: 'tag',
                    mapping: {
                      day: ref('Day').$ref,
                      timestamp: ref('Timestamp').$ref,
                    },
                  },
                },
              },
            },
            Timestamp: variant({ type: 'string' }, 'date-time'),
          },
        },
        paths: {
          '/': { post: { requestBody: body.originalSchema, responses: {} } },
        },
      },
    });
    const result = generateRequestDateSerializer({
      operationName: 'putEvent',
      body,
      context,
    });
    if (!result) throw new Error('Expected a request serializer');

    const serialize = vm.runInThisContext(
      `(() => {\n${toScript(result.implementation)}\nreturn ${result.name};\n})()`,
    ) as (data: unknown) => unknown;
    const iso = '2026-04-03T12:30:00.000Z';
    const value = new Date(iso);
    for (const tag of ['Other', undefined]) {
      expect(JSON.stringify(serialize(Object.freeze({ tag, value })))).toBe(
        JSON.stringify({ tag, value: '2026-04-03' }),
      );
    }
    expect(JSON.stringify(serialize({ tag: 'timestamp', value }))).toBe(
      JSON.stringify({ tag: 'timestamp', value: iso }),
    );
    const tagged = {
      tag: 'tagged',
      taggedOn: value,
      nested: Object.freeze({ value }),
    };
    expect(serialize(Object.freeze(tagged))).toEqual({
      tag: 'tagged',
      taggedOn: '2026-04-03',
      nested: { value: '2026-04-03' },
    });

    const spec = projectReadonlyRequests(context);
    const models = generateSchemasDefinition(
      spec.components?.schemas,
      { ...context, spec },
      '',
    );
    const source = [
      ...models.map(({ model }) => model),
      result.implementation,
    ].join('\n');
    expect(
      typeCheck(
        { 'serializer.ts': source },
        {
          compilerOptions: {
            strict: true,
            noUncheckedIndexedAccess: true,
            types: [],
          },
        },
      ),
    ).toEqual([]);
  });

  it('wraps a body that is itself a date when asked, so it stays a JSON string', () => {
    const day = generateRequestDateSerializer({
      operationName: 'putDay',
      body: makeJsonBody({ type: ['string', 'null'], format: 'date' }, 'Date'),
      context: makeContext(),
      wrapValueBody: true,
    });
    const item = generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody({
        type: 'object',
        properties: { day: { type: 'string', format: 'date' } },
      }),
      context: makeContext(),
      wrapValueBody: true,
    });

    expect(day?.implementation).toContain(
      'return { toJSON: () => copy } as unknown as Date;',
    );
    expect(item?.implementation).toContain('return copy;');

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const { name, implementation } = day!;
    const fn = vm.runInThisContext(
      `(() => {\n${toRunnableJs(implementation)}\nreturn ${name};\n})()`,
    ) as (data: Date) => unknown;
    expect(JSON.stringify(fn(new Date('2026-07-01')))).toBe('"2026-07-01"');
  });

  it('wraps a date body reached through allOf', () => {
    const result = generateRequestDateSerializer({
      operationName: 'putDay',
      body: makeJsonBody(
        { allOf: [{ $ref: '#/components/schemas/Day' }] },
        'Day',
      ),
      context: makeContext({ Day: { type: 'string', format: 'date' } }),
      wrapValueBody: true,
    });

    expect(result?.implementation).toContain(
      'return { toJSON: () => copy } as unknown as Day;',
    );

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const { name, implementation } = result!;
    const fn = vm.runInThisContext(
      `(() => {\n${toRunnableJs(implementation)}\nreturn ${name};\n})()`,
    ) as (data: Date) => unknown;
    expect(JSON.stringify(fn(new Date('2026-07-01')))).toBe('"2026-07-01"');
  });

  it('encodes and wraps a body that is itself a formatType value', () => {
    const context = makeContext();
    context.output.override.formatType = {
      money: { type: 'Money', encode: 'formatMoney' },
    };
    const result = generateRequestDateSerializer({
      operationName: 'putPrice',
      body: makeJsonBody({ type: 'string', format: 'money' }, 'Money'),
      context,
      wrapValueBody: true,
    });

    expect(result?.implementation).toContain(
      "copy = typeof copy === 'string' ? copy : (formatMoney(copy) as unknown as typeof copy);",
    );
    expect(result?.implementation).toContain(
      'return { toJSON: () => copy } as unknown as Money;',
    );
  });

  it('numbers the name past a parameter that would shadow it', () => {
    const result = generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody({
        type: 'object',
        properties: { day: { type: 'string', format: 'date' } },
      }),
      context: makeContext(),
      props: [
        shadowingParam('serializePutItemRequest'),
        shadowingParam('serializePutItemRequest2'),
      ],
    });

    expect(result?.name).toBe('serializePutItemRequest3');
  });

  it('generates a copying serializer for a date-only body field', () => {
    const result = generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody({
        type: 'object',
        required: ['day'],
        properties: { day: { type: 'string', format: 'date' } },
      }),
      context: makeContext(),
    });

    expect(result?.name).toBe('serializePutItemRequest');
    expect(result?.implementation).toBe(
      `const serializePutItemRequest = (data: Item): Item => {
  if (data == null) return data;
  const copy = { ...data };
  copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;
  return copy;
};
`,
    );
  });

  // CRITICAL fix-round-2 coverage: the root position is the fourth place an
  // undiscriminated union's writes need a defensive copy (map value, array
  // item and object property are pinned elsewhere) — `needsObjectCopy(schema,
  // context)` governs this `declaration` line too, so `data` itself must be
  // shallow-copied into `copy` before the union writes into it, exactly as a
  // root-level discriminated union already gets.
  it('copies the root object before a root-level undiscriminated union writes into it', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        properties: { vaccinatedOn: { type: 'string', format: 'date' } },
      },
      Dog: {
        type: 'object',
        properties: { adoptedOn: { type: 'string', format: 'date' } },
      },
    });

    const result = generateRequestDateSerializer({
      operationName: 'putPet',
      body: makeJsonBody(
        {
          anyOf: [
            { $ref: '#/components/schemas/Cat' },
            { $ref: '#/components/schemas/Dog' },
          ],
        },
        'Pet',
      ),
      context,
    });

    expect(result?.name).toBe('serializePutPetRequest');
    expect(result?.implementation).toBe(
      `const serializePutPetRequest = (data: Pet): Pet => {
  if (data == null) return data;
  const copy = { ...data };
  if ("vaccinatedOn" in copy && copy.vaccinatedOn != null) {
    copy.vaccinatedOn = copy.vaccinatedOn instanceof Date ? (copy.vaccinatedOn.toISOString().slice(0, 10) as unknown as Date) : copy.vaccinatedOn;
  }
  if ("adoptedOn" in copy && copy.adoptedOn != null) {
    copy.adoptedOn = copy.adoptedOn instanceof Date ? (copy.adoptedOn.toISOString().slice(0, 10) as unknown as Date) : copy.adoptedOn;
  }
  return copy;
};
`,
    );
  });

  it('warns that a mapped date without encode is sent through its toJSON', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const context = makeContext();
    context.output.override.formatType = {
      date: { type: 'Dayjs', decode: 'dayjs' },
    };

    generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody({
        type: 'object',
        properties: { day: { type: 'string', format: 'date' } },
      }),
      context,
    });

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "override.formatType.date (Dayjs): operation `putItem`: `useDatesTransform` sends a request body's value through its `toJSON` for lack of `encode`",
    );
    warn.mockRestore();
  });

  // Angular sends an object as JSON whatever its media type.
  it('converts a text body with a JSON parameter', () => {
    const contentType = 'text/plain; profile=json';
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { day: { type: 'string', format: 'date' } },
    };
    const result = generateRequestDateSerializer({
      operationName: 'putItem',
      body: {
        ...makeJsonBody(schema),
        contentType,
        originalSchema: { content: { [contentType]: { schema } } },
      },
      context: makeContext(),
    });

    expect(result?.name).toBe('serializePutItemRequest');
  });

  it('returns undefined when the body has no date-only field', () => {
    expect(
      generateRequestDateSerializer({
        operationName: 'putItem',
        body: makeJsonBody({
          type: 'object',
          required: ['at'],
          properties: { at: { type: 'string', format: 'date-time' } },
        }),
        context: makeContext(),
      }),
    ).toBeUndefined();
  });

  it('returns undefined for a non-JSON body', () => {
    const body = {
      originalSchema: {
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['day'],
              properties: { day: { type: 'string', format: 'date' } },
            },
          },
        },
      },
      definition: 'Item',
      implementation: 'item',
      contentType: 'multipart/form-data',
      imports: [],
      schemas: [],
      isOptional: false,
      isBlob: false,
    } satisfies GetterBody;

    expect(
      generateRequestDateSerializer({
        operationName: 'putItem',
        body,
        context: makeContext(),
      }),
    ).toBeUndefined();
  });

  it('returns undefined for a body offering json alongside a different-schema media type', () => {
    // Mirrors what getBody actually produces for a multi-media-type body:
    // contentType is '' (more than one media type survived filtering) and
    // definition is the union of every surviving type's TS value.
    const body = {
      originalSchema: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['day'],
              properties: { day: { type: 'string', format: 'date' } },
            },
          },
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['name'],
              properties: { name: { type: 'string' } },
            },
          },
        },
      },
      definition: 'Item | Other',
      implementation: 'putItemBody',
      contentType: '',
      imports: [],
      schemas: [],
      isOptional: false,
      isBlob: false,
    } satisfies GetterBody;

    expect(
      generateRequestDateSerializer({
        operationName: 'putItem',
        body,
        context: makeContext(),
      }),
    ).toBeUndefined();
  });

  it('reassigns the root when the body is an array of date-only items', () => {
    const result = generateRequestDateSerializer({
      operationName: 'putDays',
      body: makeJsonBody(
        { type: 'array', items: { type: 'string', format: 'date' } },
        'Date[]',
      ),
      context: makeContext(),
    });

    expect(result?.implementation).toBe(
      `const serializePutDaysRequest = (data: Date[]): Date[] => {
  if (data == null) return data;
  let copy = data;
  copy = copy.map((item0) => {
    let value0 = item0;
    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;
    return value0;
  });
  return copy;
};
`,
    );
  });

  it('casts through the model type when the body is NonReadonly-wrapped', () => {
    const result = generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody(
        {
          type: 'object',
          required: ['day'],
          properties: { day: { type: 'string', format: 'date' } },
        },
        'NonReadonly<Item>',
      ),
      context: makeContext(),
    });

    expect(result?.implementation).toBe(
      `const serializePutItemRequest = (data: NonReadonly<Item>): NonReadonly<Item> => {
  if (data == null) return data;
  const copy = { ...data } as unknown as Item;
  copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;
  return copy as unknown as NonReadonly<Item>;
};
`,
    );
  });

  it('emits no cast when the body type is not NonReadonly-wrapped', () => {
    const result = generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody({
        type: 'object',
        required: ['day'],
        properties: { day: { type: 'string', format: 'date' } },
      }),
      context: makeContext(),
    });

    expect(result?.implementation).toContain('const copy = { ...data };');
    expect(result?.implementation).toContain('  return copy;');
  });

  it('types the signature as T | undefined for an optional (non-required) body', () => {
    // A `requestBody` without `required: true` — the OpenAPI default — makes
    // `getProps` emit the operation prop as `item?: Item`, so the call site
    // passes `Item | undefined`. The serializer signature must match, or the
    // generated call fails to type-check (TS2345).
    const result = generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody(
        {
          type: 'object',
          required: ['day'],
          properties: { day: { type: 'string', format: 'date' } },
        },
        'Item',
        true,
      ),
      context: makeContext(),
    });

    expect(result?.implementation).toBe(
      `const serializePutItemRequest = (data: Item | undefined): Item | undefined => {
  if (data == null) return data;
  const copy = { ...data };
  copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;
  return copy;
};
`,
    );
  });

  it('composes the optional signature with the NonReadonly cast path', () => {
    const result = generateRequestDateSerializer({
      operationName: 'putItem',
      body: makeJsonBody(
        {
          type: 'object',
          required: ['day'],
          properties: { day: { type: 'string', format: 'date' } },
        },
        'NonReadonly<Item>',
        true,
      ),
      context: makeContext(),
    });

    expect(result?.implementation).toBe(
      `const serializePutItemRequest = (data: NonReadonly<Item> | undefined): NonReadonly<Item> | undefined => {
  if (data == null) return data;
  const copy = { ...data } as unknown as Item;
  copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;
  return copy as unknown as NonReadonly<Item>;
};
`,
    );
  });

  it('generates no serializer for a body that is both array- and object-shaped', () => {
    expect(
      generateRequestDateSerializer({
        operationName: 'putHybrid',
        body: makeJsonBody({
          type: 'array',
          items: { type: 'string', format: 'date' },
          properties: { count: { type: 'string', format: 'date' } },
        }),
        context: makeContext(),
      }),
    ).toBeUndefined();
  });
});

describe('review comment fixes — allOf array/object conflicts and required container guards', () => {
  // Comment 1: `needsObjectCopy` recurses into `allOf` to find an object
  // shape, but the conflict guard only ever looked at a sibling `items` — so
  // an array reached through `allOf` disagreed with an object reached
  // through a different `allOf` branch, and both branches' statements were
  // emitted, producing runtime-broken code (`copy.x.map is not a function`
  // after `copy.x` was already turned into an object copy).
  const allOfArrayAndObject = {
    allOf: [
      { type: 'array', items: { type: 'string', format: 'date' } },
      {
        type: 'object',
        required: ['d'],
        properties: { d: { type: 'string', format: 'date' } },
      },
    ],
  } satisfies OpenApiSchemaObject;

  it('drops all statements for a property that is array-shaped via allOf and object-shaped via a sibling allOf branch', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['x'],
      properties: { x: allOfArrayAndObject },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }),
    ).toEqual([]);
  });

  it('generates no serializer for a root body that is array-shaped via allOf and object-shaped via a sibling allOf branch', () => {
    expect(
      generateRequestDateSerializer({
        operationName: 'putX',
        body: makeJsonBody(allOfArrayAndObject, 'X'),
        context: makeContext(),
      }),
    ).toBeUndefined();
  });

  it('leaves the response direction array/object-conflict handling unchanged, but now guards the required property', () => {
    // Pinned against today's (pre-fix) behaviour: the response direction
    // never applies the array/object-conflict guard (`dropArrayObjectConflict`
    // is false there), so it freely combines the in-place array loop from
    // one allOf branch with the property write from the other — that part of
    // this must stay byte-for-byte identical after the request-side fix.
    // What does change: `x` is a required container (writes through its own
    // elements/properties, not the accessor itself), so the response
    // direction now null-guards it the same as the request direction always
    // has, closing the crash this whole fix addresses.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['x'],
      properties: { x: allOfArrayAndObject },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (data.x != null) {',
        '  for (let i0 = 0; i0 < data.x.length; i0++) {',
        "    data.x[i0] = typeof data.x[i0]! === 'string' ? new Date(data.x[i0]!) : data.x[i0]!;",
        '  }',
        "  data.x.d = typeof data.x.d === 'string' ? new Date(data.x.d) : data.x.d;",
        '}',
      ].join('\n'),
    );
  });

  it('does not over-suppress an allOf branch that is array-shaped with no object branch', () => {
    // Guards against a conflict-detection fix that is too eager: a schema
    // whose only allOf branch is array-shaped (no object branch anywhere)
    // must still emit its `.map` conversion.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: {
        x: {
          allOf: [{ type: 'array', items: { type: 'string', format: 'date' } }],
        } satisfies OpenApiSchemaObject,
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.x != null) {',
        '  copy.x = copy.x.map((item0) => {',
        '    let value0 = item0;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });

  // Comment 2: a required, non-nullable container property (object or array)
  // was written without a null guard, so omitting it from the caller's data
  // either silently produced an extra empty object (`"a":{}`) or threw
  // trying to `.map` over `undefined`. A required *date leaf* must stay
  // unguarded — `x instanceof Date ? … : x` already tolerates `undefined`.
  it('guards a request-side required object property, leaving a required date leaf unguarded', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['a', 'when'],
      properties: {
        a: {
          type: 'object',
          required: ['day'],
          properties: { day: { type: 'string', format: 'date' } },
        },
        when: { type: 'string', format: 'date' },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.a != null) {',
        '  copy.a = { ...copy.a };',
        '  copy.a.day = copy.a.day instanceof Date ? (copy.a.day.toISOString().slice(0, 10) as unknown as Date) : copy.a.day;',
        '}',
        'copy.when = copy.when instanceof Date ? (copy.when.toISOString().slice(0, 10) as unknown as Date) : copy.when;',
      ].join('\n'),
    );
  });

  it('guards a request-side required array property', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['slots'],
      properties: {
        slots: { type: 'array', items: { type: 'string', format: 'date' } },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toBe(
      [
        'if (copy.slots != null) {',
        '  copy.slots = copy.slots.map((item0) => {',
        '    let value0 = item0;',
        '    value0 = value0 instanceof Date ? (value0.toISOString().slice(0, 10) as unknown as Date) : value0;',
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });

  it('now guards required object and array containers in the response direction too', () => {
    // Previously pinned against the pre-fix asymmetry (response left required
    // containers unguarded while request guarded them); that asymmetry was
    // exactly this bug — the response mutates a payload it just parsed, but a
    // server can omit a `required` field despite its own contract, and an
    // unguarded container threw before the caller could handle it. Both
    // directions now guard required containers identically.
    const objectSchema: OpenApiSchemaObject = {
      type: 'object',
      required: ['nested'],
      properties: {
        nested: {
          type: 'object',
          required: ['day'],
          properties: { day: { type: 'string', format: 'date-time' } },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema: objectSchema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.nested != null) {',
      "  data.nested.day = typeof data.nested.day === 'string' ? new Date(data.nested.day) : data.nested.day;",
      '}',
    ]);

    const arraySchema: OpenApiSchemaObject = {
      type: 'object',
      required: ['days'],
      properties: {
        days: { type: 'array', items: { type: 'string', format: 'date-time' } },
      },
    };

    expect(
      buildDateTransformStatements({
        schema: arraySchema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.days != null) {',
      '  for (let i0 = 0; i0 < data.days.length; i0++) {',
      "    data.days[i0] = typeof data.days[i0]! === 'string' ? new Date(data.days[i0]!) : data.days[i0]!;",
      '  }',
      '}',
    ]);
  });

  it('executes the guarded serializer at runtime without adding keys for omitted required containers', () => {
    // Comment 2, executed: strip the TS-only syntax (parameter/return type
    // annotations and `as unknown as X` casts) from the emitted function so
    // it can run as plain JS, then call it on a body that omits both a
    // required object and a required array.
    const result = generateRequestDateSerializer({
      operationName: 'updateAppointment',
      body: makeJsonBody({
        type: 'object',
        required: ['day', 'a', 'slots'],
        properties: {
          day: { type: 'string', format: 'date' },
          a: {
            type: 'object',
            required: ['start'],
            properties: { start: { type: 'string', format: 'date' } },
          },
          slots: {
            type: 'array',
            items: {
              type: 'object',
              required: ['start'],
              properties: { start: { type: 'string', format: 'date' } },
            },
          },
        },
      }),
      context: makeContext(),
    });

    expect(result).toBeDefined();

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const runnable = toRunnableJs(result!.implementation);

    // Run in this realm (rather than a fresh vm context) so the `Date`
    // instances the test constructs are `instanceof` the same `Date` the
    // generated `instanceof Date` check compares against.
    const fn = vm.runInThisContext(
      // oxlint-disable-next-line typescript/no-non-null-assertion
      `(() => {\n${runnable}\nreturn ${result!.name};\n})()`,
    ) as (data: Record<string, unknown>) => unknown;

    const input = { day: new Date('2026-07-01') };

    expect(() => fn(input)).not.toThrow();
    expect(fn(input)).toEqual({ day: '2026-07-01' });
  });

  it('executes the guarded serializer at runtime for an omitted required map property', () => {
    // Comment 2, executed, map variant: a required `additionalProperties`
    // map is a container exactly like the object/array cases above — the
    // guard must keep an omitted map out of the payload rather than adding
    // it as `{}`.
    const result = generateRequestDateSerializer({
      operationName: 'updateShelter',
      body: makeJsonBody({
        type: 'object',
        required: ['pets'],
        properties: {
          pets: {
            type: 'object',
            additionalProperties: { type: 'string', format: 'date' },
          },
        },
      }),
      context: makeContext(),
    });

    expect(result).toBeDefined();

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const runnable = toRunnableJs(result!.implementation);

    const fn = vm.runInThisContext(
      // oxlint-disable-next-line typescript/no-non-null-assertion
      `(() => {\n${runnable}\nreturn ${result!.name};\n})()`,
    ) as (data: Record<string, unknown>) => Record<string, unknown>;

    const input = {};

    expect(() => fn(input)).not.toThrow();
    const output = fn(input);
    expect(output).toEqual({});
    expect('pets' in output).toBe(false);
  });
});

describe('additionalProperties maps beside an empty `properties: {}`', () => {
  // The object getter types `properties: {}` + a schema-valued
  // `additionalProperties` as the same index signature as a bare map, so an
  // empty `properties` block declares no keys and must not suppress the map.
  const withEmptyProperties = (): OpenApiSchemaObject => ({
    type: 'object',
    required: ['m'],
    properties: {
      m: {
        type: 'object',
        properties: {},
        additionalProperties: { type: 'string', format: 'date' },
      },
    },
  });
  const withoutProperties = (): OpenApiSchemaObject => ({
    type: 'object',
    required: ['m'],
    properties: {
      m: {
        type: 'object',
        additionalProperties: { type: 'string', format: 'date' },
      },
    },
  });

  it('walks the map in the response direction', () => {
    expect(
      buildDateTransformStatements({
        schema: withEmptyProperties(),
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.m != null) {',
      '  for (const key0 of Object.keys(data.m)) {',
      "    data.m[key0] = typeof data.m[key0]! === 'string' ? new Date(data.m[key0]!) : data.m[key0]!;",
      '  }',
      '}',
    ]);
  });

  it('walks the map in the request direction exactly as for a bare map, copying it once', () => {
    const statements = buildRequestDateSerializeStatements({
      schema: withEmptyProperties(),
      accessor: 'copy',
      context: makeContext(),
    });

    expect(statements).toEqual(
      buildRequestDateSerializeStatements({
        schema: withoutProperties(),
        accessor: 'copy',
        context: makeContext(),
      }),
    );
    expect(
      statements.filter((line) => line.includes('copy.m = { ...copy.m };')),
    ).toHaveLength(1);
  });

  it('does not treat an array with an empty `properties` block as array-and-object shaped', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['days'],
      properties: {
        days: {
          type: 'array',
          properties: {},
          items: { type: 'string', format: 'date' },
        },
      },
    };

    expect(
      buildRequestDateSerializeStatements({
        schema,
        accessor: 'copy',
        context: makeContext(),
      }).join('\n'),
    ).toContain('copy.days = copy.days.map((item0) => {');
  });
});

describe('response direction — required container guards', () => {
  // The response direction used to leave required, non-nullable containers
  // unguarded (see "leaves the response direction ... unchanged" pins
  // above, now updated): a server omitting a required array or object threw
  // a TypeError inside the generated deserializer, before the caller could
  // handle it. Containers are now guarded the same as the request
  // direction; a required *date leaf* stays unguarded either way, since
  // it converts only a string and leaves `undefined` as it is.
  it('guards a response-side required object property containing a date', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['a'],
      properties: {
        a: {
          type: 'object',
          required: ['day'],
          properties: { day: { type: 'string', format: 'date-time' } },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.a != null) {',
      "  data.a.day = typeof data.a.day === 'string' ? new Date(data.a.day) : data.a.day;",
      '}',
    ]);
  });

  it('guards a response-side required array of objects containing a date', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['slots'],
      properties: {
        slots: {
          type: 'array',
          items: {
            type: 'object',
            required: ['start'],
            properties: { start: { type: 'string', format: 'date-time' } },
          },
        },
      },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      'if (data.slots != null) {',
      '  for (let i0 = 0; i0 < data.slots.length; i0++) {',
      '    const item0 = data.slots[i0]!;',
      "    item0.start = typeof item0.start === 'string' ? new Date(item0.start) : item0.start;",
      '  }',
      '}',
    ]);
  });

  it('guards a response-side required discriminated-union property', () => {
    const context = makeContext({
      Cat: {
        type: 'object',
        required: ['vaccinatedAt'],
        properties: {
          vaccinatedAt: { type: 'string', format: 'date-time' },
        },
      },
      Dog: {
        type: 'object',
        properties: {
          adoptedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['pet'],
      properties: {
        pet: {
          oneOf: [
            { $ref: '#/components/schemas/Cat' },
            { $ref: '#/components/schemas/Dog' },
          ],
          discriminator: {
            propertyName: 'petType',
            mapping: {
              cat: '#/components/schemas/Cat',
              dog: '#/components/schemas/Dog',
            },
          },
        },
      },
    };

    const statements = buildDateTransformStatements({
      schema,
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if (data.pet != null) {',
        '  switch (data.pet.petType) {',
        '    case "cat": {',
        "      data.pet.vaccinatedAt = typeof data.pet.vaccinatedAt === 'string' ? new Date(data.pet.vaccinatedAt) : data.pet.vaccinatedAt;",
        '      break;',
        '    }',
        '    case "dog": {',
        '      if (data.pet.adoptedAt != null) {',
        "        data.pet.adoptedAt = typeof data.pet.adoptedAt === 'string' ? new Date(data.pet.adoptedAt) : data.pet.adoptedAt;",
        '      }',
        '      break;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('leaves a response-side required date leaf unguarded', () => {
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['day'],
      properties: { day: { type: 'string', format: 'date-time' } },
    };

    expect(
      buildDateTransformStatements({
        schema,
        accessor: 'data',
        context: makeContext(),
      }),
    ).toEqual([
      "data.day = typeof data.day === 'string' ? new Date(data.day) : data.day;",
    ]);
  });

  it('executes the guarded deserializer at runtime without throwing when required containers are omitted', () => {
    // Executed version of the two statement-level tests above: build a real
    // `deserialize...Response` function for a body with a required object
    // and a required array, strip the TS-only parameter/return annotations,
    // run it on a payload that omits both, and confirm it neither throws nor
    // fabricates keys the payload never had — matching the request
    // direction's own runtime test above.
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['a', 'slots'],
      properties: {
        a: {
          type: 'object',
          required: ['start'],
          properties: { start: { type: 'string', format: 'date-time' } },
        },
        slots: {
          type: 'array',
          items: {
            type: 'object',
            required: ['start'],
            properties: { start: { type: 'string', format: 'date-time' } },
          },
        },
      },
    };

    const result = generateResponseDateDeserializer({
      operationName: 'getAppointment',
      response: makeResponse({ successTypes: [{ originalSchema: schema }] }),
      context: makeContext(),
    });

    expect(result).toBeDefined();

    // oxlint-disable-next-line typescript/no-non-null-assertion
    const runnable = toRunnableJs(result!.implementation);

    const fn = vm.runInThisContext(
      // oxlint-disable-next-line typescript/no-non-null-assertion
      `(() => {\n${runnable}\nreturn ${result!.name};\n})()`,
    ) as (data: Record<string, unknown>) => unknown;

    const input = {};

    expect(() => fn(input)).not.toThrow();
    expect(fn(input)).toEqual({});
  });
});

describe('buildDateTransformStatements — property guards are unchanged', () => {
  it('leaves a required non-nullable date leaf unguarded', () => {
    const context = makeContext({});
    const statements = buildDateTransformStatements({
      schema: {
        type: 'object',
        required: ['seenOn'],
        properties: { seenOn: { type: 'string', format: 'date-time' } },
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      "data.seenOn = typeof data.seenOn === 'string' ? new Date(data.seenOn) : data.seenOn;",
    );
  });

  it('guards an optional date leaf on null only', () => {
    const context = makeContext({});
    const statements = buildDateTransformStatements({
      schema: {
        type: 'object',
        properties: { seenOn: { type: 'string', format: 'date-time' } },
      },
      accessor: 'data',
      context,
    });

    expect(statements.join('\n')).toBe(
      [
        'if (data.seenOn != null) {',
        "  data.seenOn = typeof data.seenOn === 'string' ? new Date(data.seenOn) : data.seenOn;",
        '}',
      ].join('\n'),
    );
  });
});

describe('formatType values', () => {
  const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
  const contextWith = (
    formatType: ContextSpec['output']['override']['formatType'],
  ) => {
    const context = makeContext();
    context.output.override.formatType = formatType;
    return context;
  };
  const dayjs = contextWith({
    'date-time': { type: 'Dayjs', decode: 'dayjs', encode: 'toIso' },
    money: { type: 'Money', decode: 'parseMoney' },
  });
  const deserialize = (schema: OpenApiSchemaObject, context = dayjs) =>
    buildDateTransformStatements({ schema, accessor: 'data', context }).join(
      '\n',
    );
  const serialize = (schema: OpenApiSchemaObject, context = dayjs) =>
    buildRequestDateSerializeStatements({
      schema,
      accessor: 'copy',
      context,
    }).join('\n');

  it('decodes a response value with decode', () => {
    expect(
      deserialize({
        type: 'object',
        required: ['startsAt'],
        properties: {
          startsAt: dateTime,
          amounts: {
            type: 'array',
            items: { type: 'string', format: 'money' },
          },
        },
      }),
    ).toBe(
      [
        "data.startsAt = typeof data.startsAt === 'string' ? dayjs(data.startsAt as unknown as string) : data.startsAt;",
        'if (data.amounts != null) {',
        '  for (let i0 = 0; i0 < data.amounts.length; i0++) {',
        "    data.amounts[i0] = typeof data.amounts[i0]! === 'string' ? parseMoney(data.amounts[i0]! as unknown as string) : data.amounts[i0]!;",
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('converts a `Date` mapping like useDates and leaves enums alone', () => {
    expect(
      deserialize(dateTime, contextWith({ 'date-time': { type: 'Date' } })),
    ).toBe("data = typeof data === 'string' ? new Date(data) : data;");
    expect(deserialize({ ...dateTime, enum: ['2025-01-01T00:00:00Z'] })).toBe(
      '',
    );
  });

  it('fails for a response value without decode', () => {
    expect(() =>
      deserialize(dateTime, contextWith({ 'date-time': { type: 'Dayjs' } })),
    ).toThrow(
      'override.formatType.date-time (Dayjs): `useDatesTransform` needs `decode`',
    );
  });

  it('leaves the values to Zod schemas whose input types hold the strings', () => {
    const context = contextWith({
      'date-time': { type: 'Dayjs', decode: 'dayjs', encode: 'toIso' },
    });
    context.output.schemas = {
      path: './model',
      type: 'zod',
      splitByTags: false,
    };
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startsAt', 'day'],
      properties: {
        startsAt: dateTime,
        day: { type: 'string', format: 'date' },
      },
    };
    expect(deserialize(schema, context)).toBe(
      "data.day = typeof data.day === 'string' ? new Date(data.day) : data.day;",
    );
    expect(serialize(schema, context)).toBe(
      'copy.day = copy.day instanceof Date ? (copy.day.toISOString().slice(0, 10) as unknown as Date) : copy.day;',
    );
  });

  it("converts an operation's unnamed values, which keep the mapped type, with Zod schemas", () => {
    const context = makeContext({
      Event: { type: 'object', properties: { at: dateTime } },
    });
    context.output.override.formatType = {
      'date-time': { type: 'Dayjs', decode: 'dayjs', encode: 'toIso' },
    };
    context.output.schemas = {
      path: './model',
      type: 'zod',
      splitByTags: false,
    };
    const deserializer = (schema: OpenApiSchemaObject, isRef = false) =>
      generateResponseDateDeserializer({
        operationName: 'getEvents',
        response: makeResponse({
          successTypes: [{ originalSchema: schema, isRef }],
        }),
        context,
      })?.implementation;
    const serializer = (schema: OpenApiSchemaObject) =>
      generateRequestDateSerializer({
        operationName: 'putEvents',
        body: makeJsonBody(schema),
        context,
      })?.implementation;
    const unnamed: OpenApiSchemaObject = {
      type: 'array',
      items: { anyOf: [dateTime, { type: 'null' }] },
    };

    expect(deserializer(unnamed)).toContain(
      "data[i0] = typeof data[i0]! === 'string' ? dayjs(data[i0]! as unknown as string) : data[i0]!;",
    );
    expect(serializer(unnamed)).toContain(
      "value0 = typeof value0 === 'string' ? value0 : (toIso(value0) as unknown as typeof value0);",
    );
    // An object, inline or not, and a `$ref` have named types.
    for (const named of [
      { type: 'object', properties: { at: dateTime } },
      { type: 'array', items: { $ref: '#/components/schemas/Event' } },
    ] satisfies OpenApiSchemaObject[]) {
      expect(deserializer(named)).toBeUndefined();
      expect(serializer(named)).toBeUndefined();
    }
    expect(deserializer(unnamed, true)).toBeUndefined();
  });

  it('encodes a request value with encode and leaves the rest to toJSON', () => {
    expect(
      serialize({
        type: 'object',
        required: ['startsAt', 'amount'],
        properties: {
          startsAt: dateTime,
          amount: { type: 'string', format: 'money' },
        },
      }),
    ).toBe(
      "copy.startsAt = typeof copy.startsAt === 'string' || copy.startsAt == null ? copy.startsAt : (toIso(copy.startsAt) as unknown as typeof copy.startsAt);",
    );
  });

  it('leaves a missing request value out of encode where nothing else checks it', () => {
    const encoded = (value: string, checked = true) =>
      `${value} = typeof ${value} === 'string'${checked ? ` || ${value} == null` : ''} ? ${value} : (toIso(${value}) as unknown as typeof ${value});`;
    const nullableDateTime: OpenApiSchemaObject = {
      anyOf: [dateTime, { type: 'null' }],
    };
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['startsAt', 'days', 'byKey'],
      properties: {
        startsAt: dateTime,
        endsAt: dateTime,
        days: { type: 'array', items: dateTime },
        byKey: { type: 'object', additionalProperties: dateTime },
      },
    };

    expect(serialize(schema)).toBe(
      [
        encoded('copy.startsAt'),
        'if (copy.endsAt != null) {',
        `  ${encoded('copy.endsAt', false)}`,
        '}',
        'if (copy.days != null) {',
        '  copy.days = copy.days.map((item0) => {',
        '    let value0 = item0;',
        `    ${encoded('value0')}`,
        '    return value0;',
        '  });',
        '}',
        'if (copy.byKey != null) {',
        '  copy.byKey = { ...copy.byKey };',
        '  for (const key0 of Object.keys(copy.byKey)) {',
        '    let value0 = copy.byKey[key0]!;',
        `    ${encoded('value0')}`,
        '    copy.byKey[key0] = value0;',
        '  }',
        '}',
      ].join('\n'),
    );
    expect(serialize({ type: 'array', items: nullableDateTime })).toBe(
      [
        'copy = copy.map((item0) => {',
        '  if (item0 == null) return item0;',
        '  let value0 = item0;',
        `  ${encoded('value0', false)}`,
        '  return value0;',
        '});',
      ].join('\n'),
    );
    expect(
      serialize({ type: 'object', additionalProperties: nullableDateTime }),
    ).toBe(
      [
        'copy = { ...copy };',
        'for (const key0 of Object.keys(copy)) {',
        '  let value0 = copy[key0]!;',
        '  if (value0 == null) continue;',
        `  ${encoded('value0', false)}`,
        '  copy[key0] = value0;',
        '}',
      ].join('\n'),
    );
    expect(serialize(dateTime)).toBe(encoded('copy'));
    expect(
      generateRequestDateSerializer({
        operationName: 'putStart',
        body: makeJsonBody(dateTime),
        context: dayjs,
      })?.implementation,
    ).toContain(
      `  if (data == null) return data;\n  let copy = data;\n  ${encoded('copy', false)}`,
    );

    const result = generateRequestDateSerializer({
      operationName: 'putEvent',
      body: makeJsonBody(schema),
      context: dayjs,
    });
    const withEncode = vm.runInThisContext(
      // oxlint-disable-next-line typescript/no-non-null-assertion
      `((toIso) => {\n${toRunnableJs(result!.implementation)}\nreturn ${result!.name};\n})`,
    ) as (toIso: (value: Date) => string) => (data: unknown) => unknown;
    const fn = withEncode((value) => String(value.getTime()));

    expect(
      JSON.stringify(
        fn({ days: [undefined, null, new Date(0)], byKey: { a: undefined } }),
      ),
    ).toBe('{"days":[null,null,"0"],"byKey":{}}');
  });

  it('serializes a `date` mapped to `Date` as a calendar day', () => {
    expect(
      serialize(
        { type: 'string', format: 'date' },
        contextWith({ date: { type: 'Date' } }),
      ),
    ).toBe(
      'copy = copy instanceof Date ? (copy.toISOString().slice(0, 10) as unknown as Date) : copy;',
    );
    expect(
      serialize(
        { type: 'string', format: 'date' },
        contextWith({ date: { type: 'Temporal.PlainDate' } }),
      ),
    ).toBe('');
  });

  it('honors decode and decodeImport when formatType maps to built-in Date', () => {
    const parseDateTime = { name: 'parseDateTime', importPath: './dates' };
    const parseDate = { name: 'parseDate', importPath: './dates' };
    const context = contextWith({
      'date-time': {
        type: 'Date',
        decode: 'parseDateTime',
        decodeImport: parseDateTime,
      },
      date: { type: 'Date', decode: 'parseDate', decodeImport: parseDate },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdAt', 'birthday'],
      properties: {
        createdAt: dateTime,
        birthday: { type: 'string', format: 'date' },
      },
    };
    const result = generateResponseDateDeserializer({
      operationName: 'getUser',
      response: makeResponse({ successTypes: [{ originalSchema: schema }] }),
      context,
    });

    expect(result?.implementation).toContain(
      "data.createdAt = typeof data.createdAt === 'string' ? parseDateTime(data.createdAt as unknown as string) : data.createdAt;",
    );
    expect(result?.implementation).toContain(
      "data.birthday = typeof data.birthday === 'string' ? parseDate(data.birthday as unknown as string) : data.birthday;",
    );
    expect(
      getFormatTypeFunctionImports(
        result?.implementation ?? '',
        context.output.override,
      ),
    ).toEqual([
      { ...parseDateTime, values: true },
      { ...parseDate, values: true },
    ]);
  });

  it('honors encode and encodeImport when formatType maps to built-in Date', () => {
    const formatDateTime = { name: 'formatDateTime', importPath: './dates' };
    const formatDate = { name: 'formatDate', importPath: './dates' };
    const context = contextWith({
      'date-time': {
        type: 'Date',
        encode: 'formatDateTime',
        encodeImport: formatDateTime,
      },
      date: { type: 'Date', encode: 'formatDate', encodeImport: formatDate },
    });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdAt', 'birthday'],
      properties: {
        createdAt: dateTime,
        birthday: { type: 'string', format: 'date' },
      },
    };
    const result = generateRequestDateSerializer({
      operationName: 'createUser',
      body: makeJsonBody(schema),
      context,
    });

    expect(result?.implementation).toContain(
      'copy.createdAt = copy.createdAt instanceof Date ? (formatDateTime(copy.createdAt) as unknown as Date) : copy.createdAt;',
    );
    expect(result?.implementation).toContain(
      'copy.birthday = copy.birthday instanceof Date ? (formatDate(copy.birthday) as unknown as Date) : copy.birthday;',
    );
    expect(
      getFormatTypeFunctionImports(
        result?.implementation ?? '',
        context.output.override,
      ),
    ).toEqual([
      { ...formatDateTime, values: true },
      { ...formatDate, values: true },
    ]);
  });

  it('keeps built-in Date behavior when formatType maps to Date without decode or encode', () => {
    const context = contextWith({
      'date-time': { type: 'Date' },
      date: { type: 'Date' },
    });

    expect(deserialize(dateTime, context)).toBe(
      "data = typeof data === 'string' ? new Date(data) : data;",
    );
    expect(serialize(dateTime, context)).toBe('');
    expect(serialize({ type: 'string', format: 'date' }, context)).toBe(
      'copy = copy instanceof Date ? (copy.toISOString().slice(0, 10) as unknown as Date) : copy;',
    );
  });

  it('guards built-in Date encoding with instanceof Date for union schemas', () => {
    const context = contextWith({
      date: { type: 'Date', encode: 'formatDate' },
    });
    const unionDate: OpenApiSchemaObject = {
      type: ['string', 'number'],
      format: 'date',
    };

    expect(serialize(unionDate, context)).toBe(
      'copy = copy instanceof Date ? (formatDate(copy) as unknown as Date) : copy;',
    );
  });

  it('skips built-in Date decode and encode for const literal schemas', () => {
    const context = contextWith({
      'date-time': {
        type: 'Date',
        decode: 'parseDate',
        encode: 'formatDate',
      },
    });
    const constDateTime: OpenApiSchemaObject = {
      type: 'string',
      format: 'date-time',
      const: '2026-01-01T00:00:00Z',
    };

    expect(deserialize(constDateTime, context)).toBe('');
    expect(serialize(constDateTime, context)).toBe('');
  });

  it('applies a plain string hook once to a leaf a union variant inherits and redeclares', () => {
    const context = contextWith({
      date: { type: 'string', decode: 'normalizeDate', encode: 'formatDay' },
    });
    const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
    context.spec.components = {
      schemas: {
        Base: {
          type: 'object',
          properties: {
            payload: { type: 'object', properties: { day } },
          },
        },
      },
    };
    const schema: OpenApiSchemaObject = {
      anyOf: [
        {
          allOf: [{ $ref: '#/components/schemas/Base' }],
          properties: {
            payload: { type: 'object', properties: { day, at: dateTime } },
          },
        },
        { type: 'object', properties: { other: { type: 'string' } } },
      ],
    };

    expect(deserialize(schema, context).match(/normalizeDate\(/g)).toHaveLength(
      1,
    );
    expect(serialize(schema, context).match(/formatDay\(/g)).toHaveLength(1);
  });

  it('applies a plain string hook once to a leaf a union converts and a sibling allOf branch redeclares', () => {
    const context = contextWith({
      date: { type: 'string', decode: 'normalizeDate', encode: 'formatDay' },
    });
    const withDay: OpenApiSchemaObject = {
      type: 'object',
      properties: { day: { type: 'string', format: 'date' } },
    };
    const schema: OpenApiSchemaObject = {
      allOf: [{ anyOf: [{ allOf: [withDay] }, withDay] }, withDay],
    };

    expect(deserialize(schema, context).match(/normalizeDate\(/g)).toHaveLength(
      1,
    );
    expect(serialize(schema, context).match(/formatDay\(/g)).toHaveLength(1);
  });

  it.each([
    ['an array', { type: 'array', items: { type: 'string', format: 'date' } }],
    [
      'a map',
      {
        type: 'object',
        additionalProperties: { type: 'string', format: 'date' },
      },
    ],
    [
      'an array of maps',
      {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: { type: 'string', format: 'date' },
        },
      },
    ],
    [
      'a map of maps',
      {
        type: 'object',
        additionalProperties: {
          type: 'object',
          additionalProperties: { type: 'string', format: 'date' },
        },
      },
    ],
  ] satisfies [string, OpenApiSchemaObject][])(
    'applies a plain string hook once to the elements of %s two allOf branches declare',
    (_, days) => {
      const context = contextWith({
        date: { type: 'string', decode: 'normalizeDate', encode: 'formatDay' },
      });
      const withDays: OpenApiSchemaObject = {
        type: 'object',
        properties: { days },
      };
      for (const schema of [
        { allOf: [withDays, withDays] },
        { allOf: [{ anyOf: [{ allOf: [withDays] }, withDays] }, withDays] },
      ] satisfies OpenApiSchemaObject[]) {
        expect(
          deserialize(schema, context).match(/normalizeDate\(/g),
        ).toHaveLength(1);
        expect(serialize(schema, context).match(/formatDay\(/g)).toHaveLength(
          1,
        );
      }
    },
  );

  it('applies a plain string hook to the elements of each of two arrays', () => {
    const context = contextWith({
      date: { type: 'string', decode: 'normalizeDate', encode: 'formatDay' },
    });
    const days: OpenApiSchemaObject = {
      type: 'array',
      items: { type: 'string', format: 'date' },
    };
    const schema: OpenApiSchemaObject = {
      type: 'object',
      properties: { from: days, to: days },
    };

    expect(deserialize(schema, context).match(/normalizeDate\(/g)).toHaveLength(
      2,
    );
    expect(serialize(schema, context).match(/formatDay\(/g)).toHaveLength(2);
  });

  it('skips plain string formatType without decode or encode under useDatesTransform', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const context = contextWith({ date: { type: 'string' } });
    const schema: OpenApiSchemaObject = {
      type: 'object',
      required: ['createdAt', 'birthday'],
      properties: {
        createdAt: dateTime,
        birthday: { type: 'string', format: 'date' },
      },
    };
    const dateOnlyObject: OpenApiSchemaObject = {
      type: 'object',
      required: ['birthday'],
      properties: {
        birthday: { type: 'string', format: 'date' },
      },
    };

    const deserializer = generateResponseDateDeserializer({
      operationName: 'listItems',
      response: makeResponse({ successTypes: [{ originalSchema: schema }] }),
      context,
    });
    expect(deserializer?.implementation).toContain(
      "data.createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;",
    );
    expect(deserializer?.implementation).not.toContain('birthday');
    expect(
      generateResponseDateDeserializer({
        operationName: 'getBirthday',
        response: makeResponse({
          successTypes: [{ originalSchema: dateOnlyObject }],
        }),
        context,
      }),
    ).toBeUndefined();

    expect(
      generateRequestDateSerializer({
        operationName: 'createItem',
        body: makeJsonBody(schema),
        context,
      }),
    ).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('honors explicit decode and encode on plain string formatType without spurious encode warnings', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const normalizeDate = { name: 'normalizeDate', importPath: './dates' };
    const formatDate = { name: 'formatDate', importPath: './dates' };
    const dateSchema: OpenApiSchemaObject = { type: 'string', format: 'date' };

    const decodeOnly = contextWith({
      date: {
        type: 'string',
        decode: 'normalizeDate',
        decodeImport: normalizeDate,
      },
    });
    expect(deserialize(dateSchema, decodeOnly)).toBe(
      "data = typeof data === 'string' ? normalizeDate(data) : data;",
    );
    expect(
      generateRequestDateSerializer({
        operationName: 'createItem',
        body: makeJsonBody({
          type: 'object',
          required: ['birthday'],
          properties: { birthday: dateSchema },
        }),
        context: decodeOnly,
      }),
    ).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();

    const both = contextWith({
      date: {
        type: 'string',
        decode: 'normalizeDate',
        decodeImport: normalizeDate,
        encode: 'formatDate',
        encodeImport: formatDate,
      },
    });
    const req = generateRequestDateSerializer({
      operationName: 'createItem',
      body: makeJsonBody({
        type: 'object',
        required: ['birthday'],
        properties: { birthday: dateSchema },
      }),
      context: both,
    });
    expect(req?.implementation).toContain(
      "copy.birthday = typeof copy.birthday === 'string' ? formatDate(copy.birthday) : copy.birthday;",
    );
    expect(
      getFormatTypeFunctionImports(
        req?.implementation ?? '',
        both.output.override,
      ),
    ).toEqual([{ ...formatDate, values: true }]);
    expect(deserialize({ ...dateSchema, const: '2026-01-01' }, both)).toBe('');
    expect(serialize({ ...dateSchema, const: '2026-01-01' }, both)).toBe('');
  });

  it('applies plain string encode and decode only once when overlapping allOf branches declare the same property', () => {
    const dateSchema: OpenApiSchemaObject = { type: 'string', format: 'date' };
    const both = contextWith({
      date: {
        type: 'string',
        decode: 'normalizeDate',
        encode: 'encodeDay',
      },
    });
    const overlappingAllOf: OpenApiSchemaObject = {
      allOf: [
        {
          type: 'object',
          required: ['birthday'],
          properties: { birthday: dateSchema },
        },
        {
          type: 'object',
          required: ['birthday', 'anniversary'],
          properties: { birthday: dateSchema, anniversary: dateSchema },
        },
      ],
      properties: { birthday: dateSchema },
    };

    const encoded = serialize(overlappingAllOf, both);
    expect(encoded.match(/encodeDay\(copy\.birthday\)/g)).toHaveLength(1);
    expect(encoded.match(/encodeDay\(copy\.anniversary\)/g)).toHaveLength(1);

    const decoded = deserialize(overlappingAllOf, both);
    expect(decoded.match(/normalizeDate\(data\.birthday\)/g)).toHaveLength(1);
    expect(decoded.match(/normalizeDate\(data\.anniversary\)/g)).toHaveLength(
      1,
    );

    const queryEncoding = getQueryParamsFormatTypeEncoding({
      parameters: [
        {
          parameter: {
            name: 'filter',
            in: 'query' as const,
            schema: overlappingAllOf,
          },
          imports: [],
        },
      ],
      operationName: 'listItems',
      context: both,
    });
    const queryCode = queryEncoding?.statements.join('\n') ?? '';
    expect(
      queryCode.match(/encodeDay\(encodedParams\.filter\.birthday\)/g),
    ).toHaveLength(1);
    expect(
      queryCode.match(/encodeDay\(encodedParams\.filter\.anniversary\)/g),
    ).toHaveLength(1);

    // A tuple position that an overlapping `items` branch also covers is
    // decoded once, by the items loop, whichever branch comes first; the
    // items loop still decodes every element.
    const day = dateSchema;
    for (const allOf of [
      [{ items: day }, { prefixItems: [day] }],
      [{ prefixItems: [day] }, { items: day }],
    ] as OpenApiSchemaObject[][]) {
      const tuple = deserialize({ type: 'array', allOf }, both);
      expect(tuple.match(/normalizeDate\(/g)).toHaveLength(1);
      expect(tuple).toMatch(/normalizeDate\(data\[i0\]!?\)/);
    }
    const nestedTuple = deserialize(
      {
        type: 'array',
        items: day,
        allOf: [{ allOf: [{ prefixItems: [day] }] }],
      },
      both,
    );
    expect(nestedTuple.match(/normalizeDate\(/g)).toHaveLength(1);
    // Overlapping tuples still convert every position, each once.
    const tuples = deserialize(
      {
        type: 'array',
        allOf: [{ prefixItems: [day] }, { prefixItems: [day, day] }],
      },
      both,
    );
    expect(tuples.match(/normalizeDate\(data\[0\]\)/g)).toHaveLength(1);
    expect(tuples.match(/normalizeDate\(data\[1\]\)/g)).toHaveLength(1);
    // An `items` loop that starts after the tuple's positions does not cover
    // them: each prefix position is still decoded, once.
    const prefixThenItems = deserialize(
      { type: 'array', prefixItems: [day], items: day },
      both,
    );
    expect(prefixThenItems.match(/normalizeDate\(data\[0\]\)/g)).toHaveLength(
      1,
    );
    expect(prefixThenItems).toContain('for (let i0 = 1;');
    expect(prefixThenItems.match(/normalizeDate\(/g)).toHaveLength(2);
    const stamp: OpenApiSchemaObject = {
      type: 'object',
      properties: { at: day },
    };
    const objectTuple = deserialize(
      { type: 'array', prefixItems: [stamp], items: stamp },
      both,
    );
    expect(objectTuple.match(/normalizeDate\(data\[0\]\.at\)/g)).toHaveLength(
      1,
    );
    expect(objectTuple.match(/normalizeDate\(item0\.at\)/g)).toHaveLength(1);
    // A later tuple branch skips only the positions an earlier branch's
    // `items` loop reaches.
    const laterTuple = deserialize(
      {
        type: 'array',
        allOf: [
          { prefixItems: [day], items: day },
          { prefixItems: [day, day] },
        ],
      },
      both,
    );
    expect(laterTuple.match(/normalizeDate\(data\[0\]\)/g)).toHaveLength(1);
    expect(laterTuple).not.toContain('normalizeDate(data[1])');
    expect(laterTuple.match(/normalizeDate\(/g)).toHaveLength(2);
    // An `items` loop over every element still covers the tuple's positions.
    const coveredTuple = deserialize(
      {
        type: 'array',
        allOf: [{ items: day }],
        prefixItems: [day],
        items: day,
      },
      both,
    );
    expect(coveredTuple.match(/normalizeDate\(/g)).toHaveLength(1);
    expect(coveredTuple).toContain('for (let i0 = 0;');
    // Two `items` loops that start at different positions: the one that
    // starts earlier decodes only the positions the later one does not
    // reach, so every element is decoded exactly once.
    const plain: OpenApiSchemaObject = { type: 'string' };
    const run = (statements: string) =>
      (
        vm.runInThisContext(
          `((data) => { const normalizeDate = (x) => x + '!';\n${statements.replaceAll(']!', ']')}\nreturn data; })`,
        ) as (data: unknown) => unknown
      )(['label', '2026-01-01', '2026-01-02', '2026-01-03']);
    for (const allOf of [
      [
        { prefixItems: [plain, plain], items: day },
        { prefixItems: [plain], items: day },
      ],
      [
        { prefixItems: [plain], items: day },
        { prefixItems: [plain, plain], items: day },
      ],
    ] as OpenApiSchemaObject[][]) {
      expect(run(deserialize({ type: 'array', allOf }, both))).toEqual([
        'label',
        '2026-01-01!',
        '2026-01-02!',
        '2026-01-03!',
      ]);
    }
    // An `items` loop that starts at a position a tuple walk already
    // converted skips that position only.
    expect(
      run(
        deserialize(
          {
            type: 'array',
            allOf: [
              { prefixItems: [day, day] },
              { prefixItems: [day], items: day },
            ],
          },
          both,
        ),
      ),
    ).toEqual(['label!', '2026-01-01!', '2026-01-02!', '2026-01-03!']);
    // A loop split at another loop's start does not take that loop's
    // coverage for its own: each branch's own field is still decoded.
    const withField = (key: string): OpenApiSchemaObject => ({
      type: 'object',
      properties: { [key]: day },
    });
    const pairs = (
      vm.runInThisContext(
        `((data) => { const normalizeDate = (x) => x + '!';\n${deserialize(
          {
            type: 'array',
            allOf: [
              { prefixItems: [{}, {}], items: withField('a') },
              { prefixItems: [{}], items: withField('b') },
            ],
          },
          both,
        ).replaceAll(']!', ']')}\nreturn data; })`,
      ) as (data: unknown) => unknown
    )([
      { a: 'x', b: 'x' },
      { a: 'x', b: 'x' },
      { a: 'x', b: 'x' },
      { a: 'x', b: 'x' },
    ]);
    expect(pairs).toEqual([
      { a: 'x', b: 'x' },
      { a: 'x', b: 'x!' },
      { a: 'x!', b: 'x!' },
      { a: 'x!', b: 'x!' },
    ]);
    // A position a tuple walk converted is skipped at that position only:
    // a later loop still decodes the same field at the elements after it.
    const positioned = (
      vm.runInThisContext(
        `((data) => { const normalizeDate = (x) => x + '!';\n${deserialize(
          {
            type: 'array',
            allOf: [
              { prefixItems: [{}, withField('a')] },
              { prefixItems: [{}], items: withField('b') },
              { prefixItems: [{}], items: withField('a') },
            ],
          },
          both,
        ).replaceAll(']!', ']')}\nreturn data; })`,
      ) as (data: unknown) => unknown
    )([
      { a: 'x', b: 'x' },
      { a: 'x', b: 'x' },
      { a: 'x', b: 'x' },
    ]);
    expect(positioned).toEqual([
      { a: 'x', b: 'x' },
      { a: 'x!', b: 'x!' },
      { a: 'x!', b: 'x!' },
    ]);

    // Distinct array loops at the same depth must still both encode their items
    const siblingArrays = serialize(
      {
        type: 'object',
        required: ['first', 'second'],
        properties: {
          first: { type: 'array', items: dateSchema },
          second: { type: 'array', items: dateSchema },
        },
      },
      both,
    );
    expect(siblingArrays.match(/encodeDay\(value0\)/g)).toHaveLength(2);
  });
});

describe('query parameter formatType values', () => {
  const parameter = (name: string, schema: OpenApiSchemaObject) => ({
    parameter: { name, in: 'query' as const, schema },
    imports: [],
  });
  const contextWith = (
    formatType: ContextSpec['output']['override']['formatType'],
  ) => {
    const context = makeContext();
    context.output.override.formatType = formatType;
    return context;
  };
  const dateTime: OpenApiSchemaObject = { type: 'string', format: 'date-time' };

  it('encodes a copy of the params', () => {
    const encoding = getQueryParamsFormatTypeEncoding({
      parameters: [
        parameter('after', dateTime),
        parameter('days', { type: 'array', items: dateTime }),
        parameter('page', { type: 'integer' }),
      ],
      operationName: 'listEvents',
      context: contextWith({ 'date-time': { type: 'Dayjs', encode: 'toIso' } }),
    });
    expect(
      getQueryParamsEncoding(
        {
          schema: { name: '', model: '', imports: [] },
          deps: [],
          isOptional: true,
          formatTypeEncoding: encoding,
        },
        'params',
      ),
    ).toBe(
      [
        'const encodedParams = { ...params };',
        'if (encodedParams.after != null) {',
        "  encodedParams.after = typeof encodedParams.after === 'string' ? encodedParams.after : (toIso(encodedParams.after) as unknown as typeof encodedParams.after);",
        '}',
        'if (encodedParams.days != null) {',
        '  encodedParams.days = encodedParams.days.map((item0) => {',
        '    let value0 = item0;',
        "    value0 = typeof value0 === 'string' || value0 == null ? value0 : (toIso(value0) as unknown as typeof value0);",
        '    return value0;',
        '  });',
        '}',
      ].join('\n'),
    );
  });

  it('reads schemas that refer to each other once when there is nothing to encode', () => {
    const names = Array.from({ length: 7 }, (_, index) => `Node${index}`);
    const refs = Object.fromEntries(
      names.map((name) => [name, { $ref: `#/components/schemas/${name}` }]),
    );
    let reads = 0;
    const schemas = Object.fromEntries(
      names.map((name) => [
        name,
        {
          type: 'object' as const,
          get properties() {
            reads++;
            return refs;
          },
        },
      ]),
    );

    expect(
      getQueryParamsFormatTypeEncoding({
        parameters: [parameter('filter', refs.Node0)],
        operationName: 'listNodes',
        context: makeContext(schemas),
      }),
    ).toBeUndefined();
    expect(reads).toBe(names.length);
  });

  it('encodes a value that only a discriminator mapping leads to', () => {
    const context = makeContext({
      Cat: { type: 'object', properties: { at: dateTime } },
    });
    context.output.override.formatType = {
      'date-time': { type: 'Dayjs', encode: 'toIso' },
    };
    const encoding = getQueryParamsFormatTypeEncoding({
      parameters: [
        parameter('filter', {
          oneOf: [{ type: 'object', properties: { kind: { type: 'string' } } }],
          discriminator: { propertyName: 'kind', mapping: { cat: 'Cat' } },
        }),
      ],
      operationName: 'listPets',
      context,
    });
    expect(encoding?.statements.join('\n')).toContain(
      'toIso(encodedParams.filter.at)',
    );
  });

  it('sends a value without encode through String() and warns when read', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const encoding = getQueryParamsFormatTypeEncoding({
      parameters: [parameter('after', dateTime)],
      operationName: 'listEvents',
      context: contextWith({ 'date-time': { type: 'Dayjs' } }),
    });
    expect(warn).not.toHaveBeenCalled();
    expect(
      getQueryParamsEncoding(
        {
          schema: { name: '', model: '', imports: [] },
          deps: [],
          isOptional: true,
          formatTypeEncoding: encoding,
        },
        'params',
      ),
    ).toContain(
      "encodedParams.after = typeof encodedParams.after === 'string' ? encodedParams.after : (String(encodedParams.after) as unknown as typeof encodedParams.after);",
    );
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'override.formatType.date-time (Dayjs): operation `listEvents`, query parameter `after` has no `encode` and is sent through `String()`',
    );
    warn.mockRestore();
    expect(
      getQueryParamsFormatTypeEncoding({
        parameters: [parameter('after', dateTime)],
        operationName: 'listEvents',
        context: makeContext(),
      }),
    ).toBeUndefined();
  });

  it('encodes a readOnly property of a query object, which is sent', () => {
    const encoding = getQueryParamsFormatTypeEncoding({
      parameters: [
        parameter('range', {
          type: 'object',
          properties: { from: { ...dateTime, readOnly: true } },
        }),
      ],
      operationName: 'listEvents',
      context: contextWith({ 'date-time': { type: 'Dayjs', encode: 'toIso' } }),
    });
    expect(encoding).toEqual({
      statements: [
        'if (encodedParams.range != null) {',
        '  encodedParams.range = { ...encodedParams.range };',
        '  if (encodedParams.range.from != null) {',
        "    (encodedParams.range as { -readonly [K in keyof typeof encodedParams.range]: (typeof encodedParams.range)[K] }).from = typeof encodedParams.range.from === 'string' ? encodedParams.range.from : (toIso(encodedParams.range.from) as unknown as typeof encodedParams.range.from);",
        '  }',
        '}',
      ],
      warnings: [],
    });
  });

  it('honors encode when formatType maps to built-in Date and ignores Date without encode', () => {
    const withEncode = getQueryParamsFormatTypeEncoding({
      parameters: [parameter('after', dateTime)],
      operationName: 'listEvents',
      context: contextWith({
        'date-time': { type: 'Date', encode: 'formatDate' },
      }),
    });
    expect(withEncode).toEqual({
      statements: [
        'if (encodedParams.after != null) {',
        '  encodedParams.after = encodedParams.after instanceof Date ? (formatDate(encodedParams.after) as unknown as Date) : encodedParams.after;',
        '}',
      ],
      warnings: [],
    });

    const unionQuery = getQueryParamsFormatTypeEncoding({
      parameters: [
        parameter('after', { type: ['string', 'number'], format: 'date' }),
      ],
      operationName: 'listEvents',
      context: contextWith({
        date: { type: 'Date', encode: 'formatDate' },
      }),
    });
    expect(unionQuery).toEqual({
      statements: [
        'if (encodedParams.after != null) {',
        '  encodedParams.after = encodedParams.after instanceof Date ? (formatDate(encodedParams.after) as unknown as Date) : encodedParams.after;',
        '}',
      ],
      warnings: [],
    });

    const constQuery = getQueryParamsFormatTypeEncoding({
      parameters: [
        parameter('after', {
          type: 'string',
          format: 'date-time',
          const: '2026-01-01T00:00:00Z',
        }),
      ],
      operationName: 'listEvents',
      context: contextWith({
        'date-time': { type: 'Date', encode: 'formatDate' },
      }),
    });
    expect(constQuery).toBeUndefined();

    const withoutEncode = getQueryParamsFormatTypeEncoding({
      parameters: [parameter('after', dateTime)],
      operationName: 'listEvents',
      context: contextWith({ 'date-time': { type: 'Date' } }),
    });
    expect(withoutEncode).toBeUndefined();
  });

  it('skips plain string formatType query parameters without encode and honors explicit encode', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const dateOnly: OpenApiSchemaObject = { type: 'string', format: 'date' };

    expect(
      getQueryParamsFormatTypeEncoding({
        parameters: [parameter('on', dateOnly)],
        operationName: 'listEvents',
        context: contextWith({ date: { type: 'string' } }),
      }),
    ).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();

    expect(
      getQueryParamsFormatTypeEncoding({
        parameters: [parameter('on', dateOnly)],
        operationName: 'listEvents',
        context: contextWith({
          date: { type: 'string', encode: 'formatDate' },
        }),
      }),
    ).toEqual({
      statements: [
        'if (encodedParams.on != null) {',
        "  encodedParams.on = typeof encodedParams.on === 'string' ? formatDate(encodedParams.on) : encodedParams.on;",
        '}',
      ],
      warnings: [],
    });

    expect(
      getQueryParamsFormatTypeEncoding({
        parameters: [parameter('on', { ...dateOnly, const: '2026-01-01' })],
        operationName: 'listEvents',
        context: contextWith({
          date: { type: 'string', encode: 'formatDate' },
        }),
      }),
    ).toBeUndefined();

    const recursiveContext = createTestContextSpec({
      target: 'core-test',
      workspace: '/tmp',
      spec: {
        components: {
          schemas: {
            Node: {
              type: 'object',
              properties: {
                birthday: dateOnly,
                parent: { $ref: '#/components/schemas/Node' },
              },
            },
          },
        },
      },
      override: {
        useDates: true,
        useDatesTransform: true,
        formatType: { date: { type: 'string', encode: 'formatDate' } },
      },
    });
    expect(
      getQueryParamsFormatTypeEncoding({
        parameters: [
          parameter('filter', {
            type: 'object',
            allOf: [{ $ref: '#/components/schemas/Node' }],
            properties: {
              birthday: dateOnly,
            },
          }),
        ],
        operationName: 'listEvents',
        context: recursiveContext,
      }),
    ).toEqual({
      statements: [
        'if (encodedParams.filter != null) {',
        '  encodedParams.filter = { ...encodedParams.filter };',
        '  if (encodedParams.filter.birthday != null) {',
        "    encodedParams.filter.birthday = typeof encodedParams.filter.birthday === 'string' ? formatDate(encodedParams.filter.birthday) : encodedParams.filter.birthday;",
        '  }',
        '}',
      ],
      warnings: [],
    });
  });
});

describe('recursive schemas', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
  const instant: OpenApiSchemaObject = { type: 'string', format: 'date-time' };
  const node: OpenApiSchemaObject = {
    type: 'object',
    required: ['createdAt', 'createdOn'],
    properties: {
      createdAt: instant,
      createdOn: day,
      children: { type: 'array', items: ref('Node') },
    },
  };
  const report: OpenApiSchemaObject = {
    type: 'object',
    required: ['at'],
    properties: { at: instant, root: ref('Node') },
  };
  const reportResponse = () =>
    makeResponse({
      definition: { success: 'Report', errors: 'unknown' },
      successTypes: [{ originalSchema: report, value: 'Report' }],
    });

  /** Runs a generated helper, its local converters included. */
  const run = (
    { name, implementation }: { name: string; implementation: string },
    globals: Record<string, unknown> = {},
  ) => {
    const js = implementation
      .replaceAll(/^\s*type \w+ = .*;$/gm, '')
      .replaceAll(/\(data: .*?\): .*? =>/g, '(data) =>')
      .replaceAll(/ as unknown as [\w<>[\] |.]+/g, '')
      .replaceAll(/ as typeof \w+/g, '')
      .replaceAll(']!', ']');
    const names = Object.keys(globals);
    return (
      vm.runInThisContext(
        `((${names.join(', ')}) => {\n${js}\nreturn ${name};\n})`,
      ) as (...values: unknown[]) => (data: unknown) => unknown
    )(...Object.values(globals));
  };

  it('converts every level of a recursive response schema', () => {
    const result = generateResponseDateDeserializer({
      operationName: 'getReport',
      response: reportResponse(),
      context: makeContext({ Node: node }),
    });

    expect(result?.implementation).toBe(
      `const deserializeGetReportResponse = (data: Report): Report => {
  if (data == null) return data;
  type Node = NonNullable<NonNullable<Report>["root"]>;
  const convertNode = (data: Node): Node => {
    data.createdAt = typeof data.createdAt === 'string' ? new Date(data.createdAt) : data.createdAt;
    data.createdOn = typeof data.createdOn === 'string' ? new Date(data.createdOn) : data.createdOn;
    if (data.children != null) {
      for (let i0 = 0; i0 < data.children.length; i0++) {
        const item0 = data.children[i0]!;
        convertNode(item0);
      }
    }
    return data;
  };
  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;
  if (data.root != null) {
    convertNode(data.root);
  }
  return data;
};
`,
    );
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const output = run(result!)({
      at: '2026-07-01T09:30:00.000Z',
      root: {
        createdAt: '2026-07-01T09:30:00.000Z',
        createdOn: '2026-07-01',
        children: [
          {
            createdAt: '2026-07-02T09:30:00.000Z',
            createdOn: '2026-07-02',
            children: [
              {
                createdAt: '2026-07-03T09:30:00.000Z',
                createdOn: '2026-07-03',
              },
            ],
          },
        ],
      },
    }) as { root: { children: { children: { createdOn: Date }[] }[] } };
    expect(output.root.children[0].children[0].createdOn).toEqual(
      new Date('2026-07-03'),
    );
  });

  it('serializes every level of a recursive request body without touching it', () => {
    const body = makeJsonBody(ref('Node') as OpenApiSchemaObject, 'Node');
    body.imports = [{ name: 'Node' }];
    const result = generateRequestDateSerializer({
      operationName: 'putNode',
      body,
      context: makeContext({ Node: node }),
    });

    expect(result?.implementation).toBe(
      `const serializePutNodeRequest = (data: Node): Node => {
  if (data == null) return data;
  const convertNode = (data: Node): Node => {
    const copy = { ...data };
    copy.createdOn = copy.createdOn instanceof Date ? (copy.createdOn.toISOString().slice(0, 10) as unknown as Date) : copy.createdOn;
    if (copy.children != null) {
      copy.children = copy.children.map(convertNode);
    }
    return copy;
  };
  let copy = data;
  copy = convertNode(copy);
  return copy;
};
`,
    );
    const input = {
      createdOn: new Date('2026-07-01'),
      children: [{ createdOn: new Date('2026-07-02'), children: [] }],
    };
    // oxlint-disable-next-line typescript/no-non-null-assertion
    expect(JSON.stringify(run(result!)(input))).toBe(
      '{"createdOn":"2026-07-01","children":[{"createdOn":"2026-07-02","children":[]}]}',
    );
    expect(input.children[0].createdOn).toBeInstanceOf(Date);
  });

  it('calls each distinct recursive converter that reaches the same value', () => {
    const schemas = {
      A: { type: 'object', properties: { a: day, next: ref('A') } },
      B: { type: 'object', properties: { b: day, next: ref('B') } },
    } satisfies Record<string, OpenApiSchemaObject>;
    const context = makeContext(schemas);
    const both = { allOf: [ref('A'), ref('B')] } as OpenApiSchemaObject;
    const imports = [{ name: 'A' }, { name: 'B' }];

    const response = generateResponseDateDeserializer({
      operationName: 'getBoth',
      response: makeResponse({
        successTypes: [{ originalSchema: both, isRef: false, imports }],
      }),
      context,
    });
    if (!response) throw new Error('Expected a response deserializer');
    expect(run(response)({ a: '2026-07-01', b: '2026-07-02' })).toEqual({
      a: new Date('2026-07-01'),
      b: new Date('2026-07-02'),
    });

    const body = makeJsonBody(both, 'Both');
    body.imports = imports;
    const request = generateRequestDateSerializer({
      operationName: 'putBoth',
      body,
      context,
    });
    if (!request) throw new Error('Expected a request serializer');
    expect(
      JSON.stringify(
        run(request)({
          a: new Date('2026-07-01'),
          b: new Date('2026-07-02'),
        }),
      ),
    ).toBe('{"a":"2026-07-01","b":"2026-07-02"}');
  });

  it('decodes a field once when a converter and an inline tuple position both reach it', () => {
    const context = makeContext({
      Node: {
        type: 'object',
        properties: { at: day, child: ref('Node') },
      },
    });
    context.output.override.formatType = {
      date: { type: 'string', decode: 'normalizeDate' },
    };
    const result = generateResponseDateDeserializer({
      operationName: 'listNodes',
      response: makeResponse({
        successTypes: [
          {
            originalSchema: {
              type: 'array',
              allOf: [
                { items: ref('Node') },
                {
                  prefixItems: [{ type: 'object', properties: { at: day } }],
                },
              ],
            } as OpenApiSchemaObject,
            isRef: false,
            imports: [{ name: 'Node' }],
          },
        ],
      }),
      context,
    });
    if (!result) throw new Error('Expected a response deserializer');
    expect(
      run(result, { normalizeDate: (x: string) => `${x}!` })([
        { at: '2026-01-01', child: { at: '2026-01-02' } },
        { at: '2026-01-03' },
      ]),
    ).toEqual([
      { at: '2026-01-01!', child: { at: '2026-01-02!' } },
      { at: '2026-01-03!' },
    ]);
  });

  it('keeps the null check of nullable items handed to a converter', () => {
    const body = makeJsonBody(
      {
        type: 'array',
        items: { anyOf: [ref('Node'), { type: 'null' }] },
      },
      'Node[]',
    );
    body.imports = [{ name: 'Node' }];
    const result = generateRequestDateSerializer({
      operationName: 'putNodes',
      body,
      context: makeContext({ Node: node }),
    });

    expect(result?.implementation).toContain(
      `  copy = copy.map((item0) => {
    if (item0 == null) return item0;
    let value0 = item0;
    value0 = convertNode(value0);
    return value0;
  });`,
    );
  });

  it('calls a mutually recursive schema found to convert after it was assumed not to', () => {
    // Folder converts nothing itself, so while it is being built, Owner sees
    // it as empty. Once Folder turns out to convert Owner's date, the walk
    // runs again and Owner calls Folder back.
    const result = generateResponseDateDeserializer({
      operationName: 'getShare',
      response: makeResponse({
        definition: { success: 'Share', errors: 'unknown' },
        successTypes: [
          {
            originalSchema: {
              type: 'object',
              properties: { folder: ref('Folder') },
            },
          },
        ],
      }),
      context: makeContext({
        Folder: { type: 'object', properties: { owner: ref('Owner') } },
        Owner: {
          type: 'object',
          properties: { since: instant, home: ref('Folder') },
        },
      }),
    });

    expect(result?.implementation).toContain(
      `  type Folder = NonNullable<NonNullable<Share>["folder"]>;
  type Owner = NonNullable<NonNullable<Folder>["owner"]>;
  const convertFolder = (data: Folder): Folder => {
    if (data.owner != null) {
      convertOwner(data.owner);
    }
    return data;
  };
  const convertOwner = (data: Owner): Owner => {
    if (data.since != null) {
      data.since = typeof data.since === 'string' ? new Date(data.since) : data.since;
    }
    if (data.home != null) {
      convertFolder(data.home);
    }
    return data;
  };`,
    );
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const output = run(result!)({
      folder: { owner: { home: { owner: { since: '2026-07-01' } } } },
    }) as { folder: { owner: { home: { owner: { since: Date } } } } };
    expect(output.folder.owner.home.owner.since).toBeInstanceOf(Date);
  });

  it('generates nothing for a recursive schema without dates', () => {
    expect(
      generateResponseDateDeserializer({
        operationName: 'getTree',
        response: makeResponse({
          successTypes: [
            {
              originalSchema: {
                type: 'object',
                properties: { root: ref('Tree') },
              },
            },
          ],
        }),
        context: makeContext({
          Tree: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              children: { type: 'array', items: ref('Tree') },
            },
          },
        }),
      }),
    ).toBeUndefined();
  });

  it('leaves a recursive schema alone under Zod types and warns once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const context = makeContext({ Node: node });
    context.output.schemas = {
      path: './model',
      type: 'zod',
      splitByTags: false,
    };
    const generate = () =>
      generateResponseDateDeserializer({
        operationName: 'getReport',
        response: reportResponse(),
        context,
      });

    expect(generate()?.implementation).toBe(
      `const deserializeGetReportResponse = (data: Report): Report => {
  if (data == null) return data;
  data.at = typeof data.at === 'string' ? new Date(data.at) : data.at;
  return data;
};
`,
    );
    generate();
    expect(warn.mock.calls).toEqual([
      [
        'operation `getReport`: `useDatesTransform` leaves the dates of recursive schema `Node` as strings',
      ],
    ]);
    warn.mockRestore();
  });

  it('warns about a recursive schema it can only reach through a union', () => {
    // Under the union `Cat` has no type to declare a converter with, so it is
    // expanded in place, as before, and dropped where its cycle closes.
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateResponseDateDeserializer({
      operationName: 'getPet',
      response: makeResponse({
        successTypes: [{ originalSchema: { anyOf: [ref('Cat'), ref('Dog')] } }],
      }),
      context: makeContext({
        Cat: {
          type: 'object',
          required: ['bornAt'],
          properties: {
            bornAt: instant,
            kittens: { type: 'array', items: ref('Cat') },
          },
        },
        Dog: {
          type: 'object',
          required: ['bornAt'],
          properties: { bornAt: instant },
        },
      }),
    });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      'operation `getPet`: `useDatesTransform` leaves the dates of recursive schema `Cat` as strings',
    );
    warn.mockRestore();
  });

  it.each<[string, (item: OpenApiSchemaObject) => OpenApiSchemaObject]>([
    ['a tagged', (item) => item],
    [
      'a nullable',
      () => ({ anyOf: [ref('Box'), ref('Lid'), { type: 'null' }] }),
    ],
    [
      'an array and object',
      () => ({ anyOf: [{ type: 'array', items: ref('Box') }, ref('Lid')] }),
    ],
  ])(
    'keeps the dates outside %s union whose recursive converters have no type',
    (_, makeUnion) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const text: OpenApiSchemaObject = { type: 'string' };
      const makeItem = (
        kind: string,
        properties: OpenApiNonBooleanSchemaObject['properties'],
      ): OpenApiSchemaObject => ({
        type: 'object',
        required: ['kind'],
        properties: { kind: { const: kind }, ...properties },
      });
      const result = generateResponseDateDeserializer({
        operationName: 'getShelf',
        response: makeResponse({
          successTypes: [
            {
              originalSchema: {
                allOf: [
                  { type: 'object', properties: { id: text } },
                  { type: 'object', properties: { box: ref('Box') } },
                ],
              },
            },
          ],
        }),
        context: makeContext({
          Box: {
            type: 'object',
            required: ['packedAt'],
            properties: { packedAt: instant, item: ref('Item') },
          },
          Lid: { type: 'object', properties: { id: text } },
          Item: makeUnion({
            oneOf: [
              makeItem('loan', { due: instant, from: ref('Box') }),
              makeItem('gift', { due: text, from: text }),
            ],
          }),
        }),
      });

      expect(result?.implementation).toContain('data.box.packedAt = ');
      expect(result?.implementation).not.toContain('switch');
      warn.mockRestore();
    },
  );

  it.each<[string, OpenApiSchemaObject[]]>([
    ['an array', [{ type: 'array', items: ref('Node') }, ref('Note')]],
    ['a null', [ref('Node'), ref('Note'), { type: 'null' }]],
    ['a nullable', [ref('NullableNode'), ref('Note')]],
  ])(
    'keeps the switch of a union beside one with %s variant it cannot convert',
    (_, anyOf) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const text: OpenApiSchemaObject = { type: 'string' };
      const makeEntry = (
        kind: string,
        at: OpenApiSchemaObject,
        type: OpenApiNonBooleanSchemaObject['type'] = 'object',
      ): OpenApiSchemaObject => ({
        type,
        required: ['kind', 'at'],
        properties: { kind: { const: kind }, at },
      });
      const nodes: OpenApiSchemaObject = { type: 'array', items: ref('Node') };
      const result = generateResponseDateDeserializer({
        operationName: 'getShelf',
        response: makeResponse({
          successTypes: [
            {
              originalSchema: {
                type: 'object',
                properties: {
                  tagged: {
                    oneOf: [makeEntry('due', instant), makeEntry('note', text)],
                  },
                  other: { anyOf },
                },
              },
            },
          ],
        }),
        context: makeContext({
          Node: {
            type: 'object',
            required: ['at'],
            properties: { at: instant, children: nodes },
          },
          NullableNode: makeEntry('node', nodes, ['object', 'null']),
          Note: makeEntry('note', text),
        }),
      });

      expect(result?.implementation).toContain('switch (data.tagged.kind)');
      warn.mockRestore();
    },
  );
});

describe('recursive schemas — review fixes', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const day: OpenApiSchemaObject = { type: 'string', format: 'date' };
  const instant: OpenApiSchemaObject = { type: 'string', format: 'date-time' };

  const run = (
    { name, implementation }: { name: string; implementation: string },
    globals: Record<string, unknown> = {},
  ) => {
    const js = implementation
      .replaceAll(/^\s*type \w+ = .*;$/gm, '')
      .replaceAll(/\(data: .*?\): .*? =>/g, '(data) =>')
      .replaceAll(/ as unknown as [\w<>[\] |.]+/g, '')
      .replaceAll(/ as typeof [\w$.]+/g, '')
      .replaceAll(']!', ']');
    const names = Object.keys(globals);
    return (
      vm.runInThisContext(
        `((${names.join(', ')}) => {\n${js}\nreturn ${name};\n})`,
      ) as (...values: unknown[]) => (data: unknown) => unknown
    )(...Object.values(globals));
  };

  it('declares a converter that is only passed to `.map`', () => {
    const body = makeJsonBody({ type: 'array', items: ref('Node') }, 'Node[]');
    body.imports = [{ name: 'Node' }];
    const result = generateRequestDateSerializer({
      operationName: 'putNodes',
      body,
      context: makeContext({
        Node: {
          type: 'object',
          required: ['on'],
          properties: {
            on: day,
            children: { type: 'array', items: ref('Node') },
          },
        },
      }),
    });

    expect(result?.implementation).toContain(
      '  const convertNode = (data: Node): Node => {',
    );
    expect(result?.implementation).toContain(
      `  let copy = data;
  copy = copy.map(convertNode);`,
    );
    // oxlint-disable-next-line typescript/no-non-null-assertion
    expect(JSON.stringify(run(result!)([{ on: new Date('2026-07-01') }]))).toBe(
      '[{"on":"2026-07-01"}]',
    );
  });

  it('names a local alias apart from the types it refers to', () => {
    const result = generateResponseDateDeserializer({
      operationName: 'getReport',
      response: makeResponse({
        definition: { success: 'Report', errors: 'unknown' },
        successTypes: [
          {
            originalSchema: {
              type: 'object',
              properties: { root: ref('NonNullable') },
            },
          },
        ],
      }),
      context: makeContext({
        NonNullable: {
          type: 'object',
          required: ['at'],
          properties: { at: instant, next: ref('NonNullable') },
        },
      }),
    });

    expect(result?.implementation).toContain(
      `  type NonNullable2 = NonNullable<NonNullable<Report>["root"]>;
  const convertNonNullable = (data: NonNullable2): NonNullable2 => {`,
    );
  });

  describe('a recursive schema composed with `allOf` below itself', () => {
    const context = (format: OpenApiSchemaObject) =>
      makeContext({
        Node: {
          type: 'object',
          required: ['at'],
          properties: {
            at: format,
            child: {
              allOf: [
                ref('Node'),
                { type: 'object', properties: { label: { type: 'string' } } },
              ],
            },
          },
        },
      });

    it('converts the response at every level', () => {
      const result = generateResponseDateDeserializer({
        operationName: 'getNode',
        response: makeResponse({
          definition: { success: 'Node', errors: 'unknown' },
          successTypes: [
            { originalSchema: ref('Node') as OpenApiSchemaObject },
          ],
          imports: [{ name: 'Node' }],
        }),
        context: context(instant),
      });

      expect(result?.implementation).toContain(
        `    if (data.child != null) {
      convertNode(data.child);
    }`,
      );
      // oxlint-disable-next-line typescript/no-non-null-assertion
      const output = run(result!)({
        at: '2026-07-01T00:00:00.000Z',
        child: { at: '2026-07-02T00:00:00.000Z', label: 'a' },
      }) as { child: { at: Date; label: string } };
      expect(output.child.at).toBeInstanceOf(Date);
      expect(output.child.label).toBe('a');
    });

    it('keeps the sibling fields on the request copy and leaves the input alone', () => {
      const body = makeJsonBody(ref('Node') as OpenApiSchemaObject, 'Node');
      body.imports = [{ name: 'Node' }];
      const result = generateRequestDateSerializer({
        operationName: 'putNode',
        body,
        context: context(day),
      });

      expect(result?.implementation).toContain(
        '      copy.child = convertNode(copy.child) as typeof copy.child;',
      );
      const input = {
        at: new Date('2026-07-01'),
        child: { at: new Date('2026-07-02'), label: 'a' },
      };
      // oxlint-disable-next-line typescript/no-non-null-assertion
      expect(JSON.stringify(run(result!)(input))).toBe(
        '{"at":"2026-07-01","child":{"at":"2026-07-02","label":"a"}}',
      );
      expect(input.child.at).toBeInstanceOf(Date);
    });

    it('compiles and serializes recursive intersections through readonly properties', () => {
      const child: OpenApiSchemaObject = {
        allOf: [
          ref('Node'),
          {
            type: 'object',
            required: ['tag'],
            properties: { tag: { type: 'string' } },
          },
        ],
      };
      const schemas = {
        Node: {
          type: 'object',
          required: ['day'],
          properties: {
            day,
            child,
            'node-details': {
              type: ['object', 'null'],
              properties: { child },
            },
          },
        },
      } satisfies Record<string, OpenApiSchemaObject>;
      const readonlyContext = createTestContextSpec({
        spec: { components: { schemas } },
        override: {
          useDates: true,
          useDatesTransform: true,
          useReadonly: true,
        },
      });
      const body = makeJsonBody(ref('Node') as OpenApiSchemaObject, 'Node');
      body.imports = [{ name: 'Node' }];
      const result = generateRequestDateSerializer({
        operationName: 'putNode',
        body,
        context: readonlyContext,
      });
      if (!result) throw new Error('Expected a recursive request serializer');

      const models = generateSchemasDefinition(schemas, readonlyContext, '');
      const source = [
        ...models.map(({ model }) => model),
        result.implementation,
      ].join('\n');
      expect(
        typeCheck(
          { 'serializer.ts': source },
          {
            compilerOptions: {
              strict: true,
              noUncheckedIndexedAccess: true,
              types: [],
            },
          },
        ),
      ).toEqual([]);

      const serialize = vm.runInThisContext(
        `(() => {\n${toScript(source)}\nreturn ${result.name};\n})()`,
      ) as (data: unknown) => unknown;
      const date = new Date('2026-07-01');
      const input = Object.freeze({
        day: date,
        child: Object.freeze({
          day: date,
          tag: 'direct',
          'node-details': null,
        }),
        'node-details': Object.freeze({
          child: Object.freeze({ day: date, tag: 'nested' }),
        }),
      });
      expect(serialize(input)).toEqual({
        day: '2026-07-01',
        child: { day: '2026-07-01', tag: 'direct', 'node-details': null },
        'node-details': { child: { day: '2026-07-01', tag: 'nested' } },
      });
      expect(input['node-details'].child.day).toBe(date);
    });

    it('casts through a single-branch `allOf` nested in a shared one', () => {
      const body = makeJsonBody(ref('Node') as OpenApiSchemaObject, 'Node');
      body.imports = [{ name: 'Node' }];
      const result = generateRequestDateSerializer({
        operationName: 'putNode',
        body,
        context: makeContext({
          Node: {
            type: 'object',
            required: ['at'],
            properties: {
              at: day,
              child: {
                allOf: [
                  { allOf: [ref('Node')] },
                  { type: 'object', properties: { tag: { type: 'string' } } },
                ],
              },
            },
          },
        }),
      });

      expect(result?.implementation).toContain(
        'copy.child = convertNode(copy.child) as typeof copy.child;',
      );
    });
  });

  it('finds the cycle of a recursive variant in a union it only walks for cycles', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateResponseDateDeserializer({
      operationName: 'getCat',
      response: makeResponse({
        successTypes: [
          { originalSchema: { anyOf: [ref('Cat'), { type: 'string' }] } },
        ],
      }),
      context: makeContext({
        Cat: {
          type: 'object',
          required: ['bornAt'],
          properties: { bornAt: instant, kitten: ref('Cat') },
        },
      }),
    });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      'operation `getCat`: `useDatesTransform` leaves the dates of recursive schema `Cat` as strings',
    );
    warn.mockRestore();
  });
});

describe('recursive schemas — aliases spelled from others', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

  it('declares the alias another refers to when its converter is dropped', () => {
    // `B` is dropped (its union with a string can't be converted), but `A`'s
    // alias was spelled from `B`'s while `B` was being built.
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = generateResponseDateDeserializer({
      operationName: 'getReport',
      response: makeResponse({
        definition: { success: 'Report', errors: 'unknown' },
        successTypes: [
          {
            originalSchema: {
              type: 'object',
              properties: { bad: ref('B'), good: ref('A') },
            },
          },
        ],
      }),
      context: makeContext({
        A: {
          type: 'object',
          required: ['at'],
          properties: {
            at: { type: 'string', format: 'date-time' },
            children: { type: 'array', items: ref('A') },
          },
        },
        B: {
          type: 'object',
          properties: {
            a: ref('A'),
            next: { anyOf: [ref('B'), { type: 'string' }] },
          },
        },
      }),
    });
    warn.mockRestore();

    const implementation = result?.implementation ?? '';
    const aliases = [...implementation.matchAll(/^ {2}type (\w+) = /gm)].map(
      ([, name]) => name,
    );
    const referenced = [...implementation.matchAll(/NonNullable<(\w+)>/g)].map(
      ([, name]) => name,
    );
    expect(implementation).toContain('const convertA = ');
    expect(
      referenced.filter((name) => name !== 'Report' && !aliases.includes(name)),
    ).toEqual([]);
  });
});
