import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  noopReporter,
  type OpenApiDocument,
  type OutputOptions,
  withReporter,
} from '@orval/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateContentMapperOutput } from './content-mapper/generate';
import { generate } from './generate';
import { normalizeOptions } from './utils';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (schema: object) => ({ 'application/json': { schema } });
const operation = (operationId: string, schema: object) => ({
  post: {
    operationId,
    requestBody: { required: true, content: content(schema) },
    responses: { 200: { description: 'ok', content: content(schema) } },
  },
});

// Binds the type parameters of `FolderTemplate`.
const folderTypes = {
  folderType: { $dynamicAnchor: 'folderType', ...ref('bound-folder') },
  resourceType: { $dynamicAnchor: 'resourceType', ...ref('Resource') },
};

const spec = {
  openapi: '3.1.0',
  info: { title: 'Recursive', version: '1.0.0' },
  paths: {
    '/node': operation('saveNode', ref('Node')),
    '/nodes': operation('saveNodes', { type: 'array', items: ref('Node') }),
    '/mutual': operation('saveMutual', ref('A')),
    '/untyped': operation('saveUntyped', ref('Untyped')),
    '/endless-default': operation('saveEndlessDefault', ref('EndlessDefault')),
    '/nullable': operation('saveNullable', ref('Linked')),
    '/empty-defaults': operation('saveEmptyDefaults', ref('EmptyDefaults')),
    '/empty-list': operation('saveEmptyList', ref('EmptyList')),
    '/bound-defaults': operation('saveBoundDefaults', ref('BoundNode')),
    '/undeclared': operation('saveUndeclared', ref('Undeclared')),
    '/undeclared-only': operation('saveUndeclaredOnly', ref('UndeclaredOnly')),
    '/nested-undeclared-only': operation(
      'saveNestedUndeclaredOnly',
      ref('NestedUndeclaredOnly'),
    ),
    '/inline-undeclared': operation(
      'saveInlineUndeclared',
      ref('InlineUndeclared'),
    ),
    '/composed-defaults': operation('saveComposedDefaults', ref('Composed')),
    '/all-of-tuple': operation('saveAllOfTuple', ref('AllOfTuple')),
    '/required-tree': operation('saveRequiredTree', ref('RequiredTree')),
    '/required-default': operation(
      'saveRequiredDefault',
      ref('RequiredDefault'),
    ),
    '/default-node': operation('saveDefaultNode', ref('DefaultNode')),
    '/map-node': operation('saveMapNode', ref('MapNode')),
    '/root-record': operation('saveRootRecord', ref('RootRecord')),
    '/rest-tuple-node': operation('saveRestTupleNode', ref('RestTupleNode')),
    '/inline-array-node': operation(
      'saveInlineArrayNode',
      ref('InlineArrayNode'),
    ),
    '/const-mismatch-default': operation(
      'saveConstMismatchDefault',
      ref('ConstMismatchDefault'),
    ),
    '/mixed-array-string': operation('saveMixedArrayString', {
      type: 'object',
      required: ['value'],
      properties: { value: ref('MixedArrayString') },
    }),
    '/union-with-sibling': operation(
      'saveUnionWithSibling',
      ref('UnionWithSibling'),
    ),
    '/all-of-union-shared': operation(
      'saveAllOfUnionShared',
      ref('AllOfUnionShared'),
    ),
    '/multi-type-enum': operation('saveMultiTypeEnum', ref('MultiTypeEnum')),
    '/union-additional-no-props': operation('saveUnionAdditionalNoProps', {
      type: 'object',
      required: ['value'],
      properties: { value: ref('UnionAdditionalNoProps') },
    }),
    '/union-sibling-binary': operation(
      'saveUnionSiblingBinary',
      ref('UnionSiblingBinary'),
    ),
    '/distributive-omit': operation(
      'saveDistributiveOmit',
      ref('DistributiveOmit'),
    ),
    '/all-of-union-default': operation(
      'saveAllOfUnionDefault',
      ref('AllOfUnionDefault'),
    ),
    '/never-branch': operation('saveNeverBranch', ref('NeverBranch')),
    '/scalar-all-of-branch': operation('saveScalarAllOfBranch', {
      type: 'object',
      required: ['value'],
      properties: { value: ref('ScalarAllOfBranch') },
    }),
    '/omit': operation('saveOmit', ref('Omit')),
    '/optional-first': operation('saveOptionalFirst', ref('OptionalFirst')),
    '/two-unions': operation('saveTwoUnions', ref('TwoUnions')),
    '/open-extra': operation('saveOpenExtra', ref('OpenExtra')),
    '/strict-union-required': operation(
      'saveStrictUnionRequired',
      ref('StrictUnionRequired'),
    ),
    '/union-own-required': operation(
      'saveUnionOwnRequired',
      ref('UnionOwnRequired'),
    ),
    '/union-required-default': operation(
      'saveUnionRequiredDefault',
      ref('UnionRequiredDefault'),
    ),
    '/required-variant': operation(
      'saveRequiredVariant',
      ref('RequiredVariant'),
    ),
    '/required-in-union': operation(
      'saveRequiredInUnion',
      ref('RequiredInUnion'),
    ),
    '/required-sibling': operation(
      'saveRequiredSibling',
      ref('RequiredSibling'),
    ),
    '/required-item-default': operation(
      'saveRequiredItemDefault',
      ref('RequiredItemDefault'),
    ),
    '/sibling-part': operation('saveSiblingPart', ref('SiblingPart')),
    '/extended': operation('saveExtended', ref('Extended')),
    '/json': operation('saveJson', ref('Json')),
    '/folder': operation('saveFolder', ref('Folder')),
    '/required': operation('saveRequired', ref('Chain')),
    '/marked': operation('saveMarked', ref('Marked')),
    // The names of these two would join to the same one.
    '/save': operation('save', ref('FooBodyBar')),
    '/save-foo': operation('saveBodyFoo', ref('Bar')),
    '/child-required': operation('saveChildRequired', ref('ChildRequired')),
    '/child-default': operation('saveChildDefault', ref('ChildDefault')),
    '/child-renamed': operation('saveChildRenamed', ref('ChildRenamed')),
    '/child-renamed-default': operation(
      'saveChildRenamedDefault',
      ref('ChildRenamedDefault'),
    ),
    '/tree': operation('saveTree', {
      allOf: [
        ref('Tree'),
        { type: 'object', properties: { note: { type: 'string' } } },
      ],
    }),
    '/child-label-default': operation(
      'saveChildLabelDefault',
      ref('ChildLabelDefault'),
    ),
    '/child-optional-label': operation(
      'saveChildOptionalLabel',
      ref('ChildOptionalLabel'),
    ),
    '/child-union-label': operation(
      'saveChildUnionLabel',
      ref('ChildUnionLabel'),
    ),
    '/child-required-default': operation(
      'saveChildRequiredDefault',
      ref('ChildRequiredDefault'),
    ),
    '/child-label': operation('saveChildLabel', ref('ChildLabel')),
    '/child-read-only': operation('saveChildReadOnly', ref('ChildReadOnly')),
    '/localized': operation('saveLocalized', ref('LocalizedCategory')),
    '/dated': operation('saveDated', ref('DatedCategory')),
    '/featuring': operation('saveFeaturing', ref('Featuring')),
    '/tagged': operation('saveTagged', ref('Tagged')),
    '/category-link': operation('saveCategoryLink', ref('CategoryLink')),
    '/bound-folder': operation('saveBoundFolder', ref('bound-folder')),
    '/resource': operation('saveResource', ref('Resource')),
    '/folder-page': operation('saveFolderPage', ref('FolderPage')),
    '/search': {
      get: {
        operationId: 'search',
        parameters: [
          {
            name: 'filter',
            in: 'query',
            style: 'deepObject',
            explode: true,
            schema: ref('Filter'),
          },
        ],
        responses: { 204: { description: 'ok' } },
      },
    },
  },
  components: {
    schemas: {
      Node: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string' },
          parent: ref('Node'),
          children: { type: 'array', items: ref('Node') },
        },
      },
      A: { type: 'object', properties: { b: ref('B') } },
      B: {
        type: 'object',
        required: ['list'],
        properties: { list: { type: 'array', items: ref('A') } },
      },
      Linked: {
        type: 'object',
        required: ['next'],
        properties: { next: { oneOf: [ref('Linked'), { type: 'null' }] } },
      },
      Extended: {
        allOf: [
          ref('Node'),
          { type: 'object', properties: { next: ref('Extended') } },
        ],
      },
      Json: {
        oneOf: [
          { type: 'string' },
          { type: 'array', items: ref('Json') },
          { type: 'object', additionalProperties: ref('Json') },
        ],
      },
      Folder: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'string', readOnly: true },
          name: { type: 'string' },
          folders: { type: 'array', items: ref('Folder') },
        },
      },
      Chain: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          next: {
            allOf: [ref('Chain'), { type: 'object', required: ['name'] }],
          },
        },
      },
      Marked: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['__REF_Marked__', 'b'] },
          next: ref('Marked'),
        },
      },
      FooBodyBar: { type: 'object', properties: { next: ref('FooBodyBar') } },
      Bar: { type: 'object', properties: { next: ref('Bar') } },
      Link: {
        type: 'object',
        properties: { name: { type: 'string' }, next: ref('Link') },
      },
      ChildRequired: {
        type: 'object',
        properties: { child: { ...ref('Link'), required: ['name'] } },
      },
      ChildDefault: {
        type: 'object',
        properties: { child: { ...ref('Link'), default: { name: 'new' } } },
      },
      ChildLabel: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            properties: { label: { type: 'string' } },
            required: ['label'],
          },
        },
      },
      // In camelCase the two names would be the same, so both stay as they are.
      Renamed: {
        type: 'object',
        properties: {
          'foo-bar': { type: 'string' },
          fooBar: { type: 'string' },
          next: ref('Renamed'),
        },
      },
      ChildRenamed: {
        type: 'object',
        properties: {
          child: { allOf: [ref('Renamed')], required: ['foo-bar'] },
        },
      },
      Item: {
        type: 'object',
        properties: {
          'item-name': { type: 'string' },
          'foo-bar': { type: 'string' },
          fooBar: { type: 'string' },
          'sub-items': { type: 'array', items: ref('Item') },
          'next-item': ref('Item'),
        },
      },
      ChildRenamedDefault: {
        type: 'object',
        properties: {
          child: {
            ...ref('Item'),
            default: {
              'item-name': 'a',
              'foo-bar': 'b',
              'other-key': 'c',
              'next-item': { 'item-name': 'd' },
              'sub-items': [{ 'item-name': 'e' }],
            },
          },
          list: {
            type: 'array',
            items: ref('Item'),
            default: [{ 'item-name': 'f', 'next-item': { 'item-name': 'g' } }],
          },
        },
      },
      Tree: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', readOnly: true },
          'sub-tree': {
            allOf: [
              ref('Tree'),
              {
                type: 'object',
                required: ['size'],
                properties: { size: { type: 'number' } },
              },
            ],
          },
        },
      },
      ChildLabelDefault: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            properties: {
              name: { type: 'string' },
              label: { type: 'string' },
            },
            required: ['label'],
            default: { label: 'new' },
          },
        },
      },
      ChildOptionalLabel: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            type: ['object', 'null'],
            properties: { label: { type: 'string' } },
            default: { label: 'new' },
          },
        },
      },
      LinkOrText: {
        oneOf: [
          { type: 'object', properties: { next: ref('LinkOrText') } },
          { type: 'string' },
        ],
      },
      ChildUnionLabel: {
        type: 'object',
        properties: {
          child: {
            ...ref('LinkOrText'),
            properties: { label: { type: 'string' } },
            default: { label: 'new' },
          },
        },
      },
      ChildRequiredDefault: {
        type: 'object',
        properties: {
          child: {
            ...ref('Link'),
            required: ['name'],
            default: { name: 'new' },
          },
        },
      },
      ChildReadOnly: {
        type: 'object',
        required: ['child'],
        properties: { child: { ...ref('Link'), readOnly: true } },
      },
      BaseCategory: {
        $dynamicAnchor: 'category',
        type: 'object',
        required: ['label', 'children'],
        properties: {
          label: { type: 'string' },
          children: { type: 'array', items: { $dynamicRef: '#category' } },
        },
      },
      LocalizedCategory: {
        $dynamicAnchor: 'category',
        allOf: [
          ref('BaseCategory'),
          {
            type: 'object',
            required: ['locale'],
            properties: { locale: { type: 'string' } },
          },
        ],
      },
      DatedCategory: {
        $dynamicAnchor: 'category',
        allOf: [
          ref('LocalizedCategory'),
          {
            type: 'object',
            required: ['date'],
            properties: { date: { type: 'string' } },
          },
        ],
      },
      // A component that refers to the one that extends it.
      Featuring: {
        $dynamicAnchor: 'featuring',
        type: 'object',
        required: ['label'],
        properties: {
          label: { type: 'string' },
          next: { $dynamicRef: '#featuring' },
          featured: ref('Featured'),
        },
      },
      Featured: {
        $dynamicAnchor: 'featuring',
        allOf: [
          ref('Featuring'),
          {
            type: 'object',
            required: ['badge'],
            properties: { badge: { type: 'string' } },
          },
        ],
      },
      Tag: {
        type: 'object',
        required: ['key'],
        properties: { key: { type: 'string' } },
      },
      ValueTag: {
        type: 'object',
        required: ['key', 'value'],
        properties: { key: { type: 'string' }, value: { type: 'number' } },
      },
      BaseTagged: {
        $defs: { tag: { $dynamicAnchor: 'tag', ...ref('Tag') } },
        $dynamicAnchor: 'tagged',
        type: 'object',
        required: ['tag'],
        properties: {
          tag: { $dynamicRef: '#tag' },
          next: { $dynamicRef: '#tagged' },
        },
      },
      Tagged: {
        $defs: { tag: { $dynamicAnchor: 'tag', ...ref('ValueTag') } },
        $dynamicAnchor: 'tagged',
        allOf: [
          ref('BaseTagged'),
          { type: 'object', properties: { extra: { type: 'boolean' } } },
        ],
      },
      CategoryLink: {
        $dynamicAnchor: 'link',
        type: 'object',
        properties: {
          label: { type: 'string' },
          next: { $dynamicRef: '#link', required: ['label'] },
        },
      },
      Document: {
        type: 'object',
        required: ['title'],
        properties: { title: { type: 'string' } },
      },
      FolderTemplate: {
        $defs: {
          folderType: { $dynamicAnchor: 'folderType', not: {} },
          resourceType: { $dynamicAnchor: 'resourceType', not: {} },
        },
        type: 'object',
        required: ['name', 'children'],
        properties: {
          name: { type: 'string' },
          children: {
            type: 'array',
            items: { oneOf: [ref('Document'), { $dynamicRef: '#folderType' }] },
          },
          shortcuts: { type: 'array', items: { $dynamicRef: '#resourceType' } },
        },
      },
      'bound-folder': {
        allOf: [
          { $defs: folderTypes, ...ref('FolderTemplate') },
          {
            type: 'object',
            required: ['access'],
            properties: { access: { type: 'string', enum: ['a', 'b'] } },
          },
        ],
      },
      Resource: {
        type: 'object',
        oneOf: [ref('Document'), ref('bound-folder')],
      },
      FolderPage: {
        allOf: [
          { $defs: folderTypes, ...ref('FolderTemplate') },
          { type: 'object', properties: { page: { type: 'number' } } },
        ],
      },
      EmptyDefaults: {
        type: 'object',
        properties: {
          tags: { type: 'array', items: { type: 'string' }, default: [] },
          children: { type: 'array', items: ref('EmptyDefaults'), default: [] },
          rows: {
            type: 'array',
            items: { type: 'array', items: { type: 'string' } },
            default: [[]],
          },
          nested: {
            type: 'object',
            properties: { tags: { type: 'array', items: { type: 'string' } } },
            default: { tags: [] },
          },
          next: { ...ref('EmptyDefaults'), default: { tags: [] } },
        },
      },
      EmptyList: { type: 'array', items: ref('EmptyList'), default: [] },
      KindAnchor: {
        $dynamicAnchor: 'kind',
        type: 'string',
        enum: ['a', 'b'],
      },
      PairAnchor: {
        $dynamicAnchor: 'pair',
        type: 'array',
        prefixItems: [{ type: 'string' }, { type: 'number' }],
      },
      BaseNode: {
        $dynamicAnchor: 'self',
        type: 'object',
        properties: {
          kind: { $dynamicRef: '#kind' },
          flag: { type: 'boolean', const: true },
          pair: { $dynamicRef: '#pair' },
          list: {
            type: 'array',
            items: { $dynamicRef: '#self' },
            default: [{ kind: 'a', flag: true }],
          },
          pairs: {
            type: 'array',
            items: { $dynamicRef: '#self' },
            default: [{ kind: 'a', flag: true, pair: ['b', 1], extra: 1 }],
          },
        },
      },
      BoundNode: { $dynamicAnchor: 'self', allOf: [ref('BaseNode')] },
      // Its defaults set keys that no schema declares.
      Undeclared: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['a', 'b'] },
          flag: { type: 'boolean', const: true },
          pair: {
            type: 'array',
            prefixItems: [{ type: 'string' }, { type: 'number' }],
          },
          config: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              next: ref('Undeclared'),
            },
            default: { label: 'x', next: { flag: true }, extra: 1 },
          },
          nested: {
            type: 'object',
            properties: { next: ref('Undeclared') },
            default: {
              next: {
                kind: 'a',
                flag: true,
                pair: ['b', 1],
                extra: { more: [1] },
              },
              extra: 1,
            },
          },
          next: {
            ...ref('Undeclared'),
            default: { kind: 'a', flag: true, nested: { next: {}, extra: 1 } },
          },
          list: {
            type: 'array',
            items: ref('Undeclared'),
            // The first item sets no key of the component.
            default: [{ extra: 1 }, { kind: 'a', flag: true, extra: 1 }],
          },
          pairs: {
            type: 'array',
            items: ref('Undeclared'),
            default: [{ kind: 'a', flag: true, pair: ['b', 1], extra: 1 }],
          },
        },
      },
      // Reaches the recursive ref through `oneOf`, `anyOf`, and `allOf`.
      Composed: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['a', 'b'] },
          flag: { type: 'boolean', const: true },
          oneOfList: {
            type: 'array',
            items: { oneOf: [ref('Composed'), { type: 'string' }] },
            default: [
              {
                kind: 'a',
                flag: true,
                oneOfList: [],
                anyOfList: [],
                allOfList: [],
              },
            ],
          },
          anyOfList: {
            type: 'array',
            items: { anyOf: [ref('Composed'), { type: 'null' }] },
            default: [
              {
                kind: 'a',
                flag: true,
                oneOfList: [],
                anyOfList: [],
                allOfList: [],
              },
            ],
          },
          allOfList: {
            type: 'array',
            items: {
              allOf: [
                ref('Composed'),
                { type: 'object', properties: { tag: { type: 'string' } } },
              ],
            },
            default: [
              {
                kind: 'a',
                flag: true,
                tag: 'x',
                oneOfList: [],
                anyOfList: [],
                allOfList: [],
              },
            ],
          },
        },
      },
      // Single-item list and sibling defaults whose objects set only undeclared keys.
      UndeclaredOnly: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['a', 'b'] },
          list: {
            type: 'array',
            items: ref('UndeclaredOnly'),
            default: [{ extra: 1 }],
          },
          next: {
            ...ref('UndeclaredOnly'),
            default: { extra: 1 },
          },
        },
      },
      // Undeclared-only defaults (top-level and nested inline) behind nested anyOf/oneOf.
      NestedUndeclaredOnly: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['a', 'b'] },
          child: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['a', 'b'] },
            },
          },
          list: {
            type: 'array',
            items: {
              anyOf: [
                { oneOf: [ref('NestedUndeclaredOnly'), { type: 'string' }] },
                { type: 'null' },
              ],
            },
            default: [{ extra: 1 }],
          },
          inlineList: {
            type: 'array',
            items: {
              anyOf: [
                { oneOf: [ref('NestedUndeclaredOnly'), { type: 'string' }] },
                { type: 'null' },
              ],
            },
            default: [{ child: { extra: 1 } }],
          },
        },
      },
      // Undeclared-only default inside a nested inline object property.
      InlineUndeclared: {
        type: 'object',
        properties: {
          child: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['a', 'b'] },
            },
          },
          list: {
            type: 'array',
            items: ref('InlineUndeclared'),
            default: [{ child: { extra: 1 } }],
          },
        },
      },
      // Tuple behind `allOf` with `items` before `prefixItems`, and vice versa.
      AllOfTuple: {
        type: 'object',
        properties: {
          first: {
            allOf: [
              { type: 'array', items: {} },
              {
                type: 'array',
                prefixItems: [{ type: 'string' }, { type: 'number' }],
              },
            ],
          },
          second: {
            allOf: [
              {
                type: 'array',
                prefixItems: [{ type: 'string' }, { type: 'number' }],
              },
              { type: 'array', items: {} },
            ],
          },
          list: {
            type: 'array',
            items: ref('AllOfTuple'),
            default: [{ first: ['a', 1], second: ['b', 2] }],
          },
        },
      },
      // Recursive component without defaults (verifies Zod 3 input stays strict).
      RequiredTree: {
        type: 'object',
        required: ['name', 'next'],
        properties: {
          name: { type: 'string' },
          next: ref('RequiredTree'),
        },
      },
      // Required enum property with a default alongside a required property without one.
      RequiredDefault: {
        type: 'object',
        required: ['id', 'label'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string', enum: ['a', 'b'], default: 'a' },
          next: ref('RequiredDefault'),
        },
      },
      // Component-level default with a required property.
      DefaultNode: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string' },
          children: { type: 'array', items: ref('DefaultNode') },
        },
        default: { id: 'root' },
      },
      // Component-level default referenced through `additionalProperties`.
      MapNode: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string' },
          children: { type: 'object', additionalProperties: ref('MapNode') },
        },
        default: { id: 'root' },
      },
      // Self-referencing root record with a default.
      RootRecord: {
        type: 'object',
        additionalProperties: ref('RootRecord'),
        default: { child: {} },
      },
      // Tuple with a defaulted prefix item and a rest `items` schema.
      RestTupleNode: {
        type: 'object',
        properties: {
          tuple: {
            type: 'array',
            prefixItems: [{ type: 'string', default: 'a' }],
            items: { type: 'string' },
          },
          next: ref('RestTupleNode'),
        },
      },
      // Array of inline objects mixing required and defaulted properties.
      InlineArrayNode: {
        type: 'object',
        properties: {
          children: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'label'],
              properties: {
                id: { type: 'string' },
                label: { type: 'string', default: 'x' },
              },
            },
          },
          next: ref('InlineArrayNode'),
        },
      },
      // Required string `const` whose conflicting default is dropped during generation.
      ConstMismatchDefault: {
        type: 'object',
        required: ['label'],
        properties: {
          label: { type: 'string', const: 'fixed', default: 'wrong' },
          next: ref('ConstMismatchDefault'),
        },
      },
      // Multi-type recursive schema combining `array` and `string`.
      MixedArrayString: {
        type: ['array', 'string'],
        items: {
          oneOf: [{ default: 'x' }, ref('MixedArrayString')],
        },
      },
      // `oneOf` branches combined with required sibling properties.
      UnionWithSibling: {
        required: ['id'],
        properties: {
          id: { type: 'string' },
          list: {
            type: 'array',
            items: { type: 'string', default: 'x' },
          },
          next: ref('UnionWithSibling'),
        },
        oneOf: [
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'number' } },
          },
        ],
      },
      // `allOf` combining a discriminated union with shared properties and a defaulted list item.
      AllOfUnionShared: {
        allOf: [
          {
            oneOf: [
              {
                type: 'object',
                required: ['kind', 'a'],
                properties: {
                  kind: { type: 'string', const: 'a' },
                  a: { type: 'string' },
                },
              },
              {
                type: 'object',
                required: ['kind', 'b'],
                properties: {
                  kind: { type: 'string', const: 'b' },
                  b: { type: 'string' },
                },
              },
            ],
          },
          {
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'string' },
              list: {
                type: 'array',
                items: { type: 'string', default: 'x' },
              },
              next: ref('AllOfUnionShared'),
            },
          },
        ],
      },
      // Multi-type enum with a default on a required property.
      MultiTypeEnum: {
        type: 'object',
        required: ['value'],
        properties: {
          value: { type: ['string', 'number'], enum: ['a', 1], default: 'a' },
          next: ref('MultiTypeEnum'),
        },
      },
      // Union with sibling `additionalProperties` and no sibling `properties`.
      UnionAdditionalNoProps: {
        additionalProperties: { type: 'string' },
        oneOf: [
          { type: 'string' },
          {
            type: 'object',
            properties: {
              list: { type: 'array', items: { type: 'string', default: 'x' } },
              next: ref('UnionAdditionalNoProps'),
            },
          },
        ],
      },
      // Union with a binary sibling property and a defaulted list item.
      UnionSiblingBinary: {
        properties: {
          file: { type: 'string', format: 'binary' },
          list: { type: 'array', items: { type: 'string', default: 'x' } },
          next: ref('UnionSiblingBinary'),
        },
        oneOf: [
          {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'string' } },
          },
          {
            type: 'object',
            required: ['b'],
            properties: { b: { type: 'number' } },
          },
        ],
      },
      // Recursive model named `DistributiveOmit` must not be shadowed by the local helper.
      DistributiveOmit: {
        type: 'object',
        required: ['id', 'label'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string', default: 'x' },
          next: ref('DistributiveOmit'),
        },
      },
      // A default inside a union that is a member of an `allOf`.
      AllOfUnionDefault: {
        allOf: [
          {
            oneOf: [
              {
                type: 'object',
                required: ['kind'],
                properties: { kind: { type: 'string', default: 'x' } },
              },
              {
                type: 'object',
                required: ['id'],
                properties: { id: { type: 'string' } },
              },
            ],
          },
          {
            type: 'object',
            properties: { next: ref('AllOfUnionDefault') },
          },
        ],
      },
      // A union branch that admits no value.
      NeverBranch: {
        anyOf: [
          { not: {} },
          {
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'string' },
              list: { type: 'array', items: { type: 'string', default: 'x' } },
              next: ref('NeverBranch'),
            },
          },
        ],
      },
      // A union branch that is an `allOf` of a scalar.
      ScalarAllOfBranch: {
        oneOf: [
          { allOf: [{ type: 'string', enum: ['a', 'b'] }] },
          {
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'string' },
              list: { type: 'array', items: { type: 'string', default: 'x' } },
              next: ref('ScalarAllOfBranch'),
            },
          },
        ],
      },
      // A model with the name of the built-in type the local helper uses.
      Omit: {
        type: 'object',
        properties: {
          list: { type: 'array', items: { type: 'string', default: 'x' } },
          next: ref('Omit'),
        },
      },
      // A defaulted schema that is optional in one property and required in the next.
      DefaultedOrNull: {
        anyOf: [{ type: 'string', default: 'x' }, { type: 'null' }],
      },
      OptionalFirst: {
        type: 'object',
        required: ['b'],
        properties: {
          a: ref('DefaultedOrNull'),
          b: ref('DefaultedOrNull'),
          next: ref('OptionalFirst'),
        },
      },
      // Two unions in an \`allOf\`, of which one has a default.
      TwoUnions: {
        allOf: [
          {
            oneOf: [
              {
                type: 'object',
                required: ['kind'],
                properties: { kind: { type: 'string', default: 'x' } },
              },
              {
                type: 'object',
                required: ['id'],
                properties: { id: { type: 'string' } },
              },
            ],
          },
          {
            oneOf: [
              {
                type: 'object',
                required: ['a'],
                properties: { a: { type: 'string' } },
              },
              {
                type: 'object',
                required: ['b'],
                properties: { b: { type: 'string' } },
              },
            ],
          },
          { type: 'object', properties: { next: ref('TwoUnions') } },
        ],
      },
      // A rebuilt object that allows any extra key.
      OpenExtra: {
        allOf: [
          {
            oneOf: [
              {
                type: 'object',
                properties: {
                  kind: { type: 'string' },
                  list: { type: 'array', items: { default: 'x' } },
                },
              },
              {
                type: 'object',
                required: ['id'],
                properties: { id: { type: 'string' } },
              },
            ],
          },
          {
            type: 'object',
            additionalProperties: true,
            properties: { next: ref('OpenExtra') },
          },
        ],
      },
      // A union beside properties that requires a key of its branches.
      StrictUnionRequired: {
        type: 'object',
        required: ['code'],
        properties: {
          list: { type: 'array', items: { default: 'x' } },
          next: ref('StrictUnionRequired'),
        },
        oneOf: [
          {
            type: 'object',
            required: ['a'],
            properties: { code: { type: 'string' }, a: { type: 'string' } },
          },
          {
            type: 'object',
            required: ['b'],
            properties: { code: { type: 'string' }, b: { type: 'string' } },
          },
        ],
      },
      // A union that requires a key itself, which its branches do not.
      UnionOwnRequired: {
        required: ['code'],
        anyOf: [
          {
            type: 'object',
            properties: {
              code: { type: 'string' },
              list: { type: 'array', items: { default: 'x' } },
              next: ref('UnionOwnRequired'),
            },
          },
          {
            type: 'object',
            properties: {
              code: { type: 'string' },
              other: { type: 'string' },
            },
          },
        ],
      },
      // The union requires a key that has a default in its members.
      DefaultIdNode: {
        type: 'object',
        properties: {
          id: { type: 'string', default: 'x' },
          next: ref('UnionRequiredDefault'),
        },
      },
      UnionRequiredDefault: {
        required: ['id'],
        oneOf: [
          ref('DefaultIdNode'),
          {
            type: 'object',
            properties: { id: { type: 'number', default: 1 } },
          },
        ],
      },
      // A recursive ref that is used both with and without a required key.
      RequiredVariant: {
        type: 'object',
        required: ['label'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string', default: 'x' },
          plain: ref('RequiredVariant'),
          union: {
            required: ['id'],
            anyOf: [
              { oneOf: [ref('RequiredVariant'), { type: 'number' }] },
              { type: 'boolean' },
            ],
          },
          merged: {
            required: ['id', 'label'],
            allOf: [ref('RequiredVariant')],
          },
        },
      },
      // A key that the root requires and only the union branches declare.
      RequiredInUnion: {
        required: ['code'],
        allOf: [
          {
            oneOf: [
              {
                type: 'object',
                required: ['a'],
                properties: {
                  code: { type: 'string' },
                  a: { type: 'string' },
                  list: { type: 'array', items: { default: 'x' } },
                },
              },
              {
                type: 'object',
                required: ['b'],
                properties: {
                  code: { type: 'string' },
                  b: { type: 'string' },
                },
              },
            ],
          },
          { type: 'object', properties: { next: ref('RequiredInUnion') } },
        ],
      },
      // A key that one member declares and another requires.
      RequiredSibling: {
        type: 'object',
        properties: {
          list: { type: 'array', items: { default: 'x' } },
          next: {
            allOf: [
              ref('RequiredSibling'),
              { type: 'object', properties: { code: { type: 'string' } } },
              { type: 'object', required: ['code'] },
            ],
          },
        },
      },
      // A key that the reference requires, beside an item default.
      RequiredItemDefault: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          list: { type: 'array', items: { default: 'x' } },
          next: {
            allOf: [
              ref('RequiredItemDefault'),
              { type: 'object', required: ['name'] },
            ],
          },
        },
      },
      Untyped: {
        type: 'object',
        required: ['any'],
        properties: { any: { description: 'x' }, next: ref('Untyped') },
      },
      EndlessDefault: {
        type: 'object',
        required: ['kind'],
        properties: {
          kind: { type: 'string', enum: ['a', 'b'], default: 'a' },
          name: { type: 'string' },
          child: { allOf: [ref('EndlessDefault')], default: {} },
          list: {
            type: 'array',
            items: ref('EndlessDefault'),
            default: [{ name: 'a' }],
          },
        },
      },
      SiblingPart: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          next: {
            ...ref('SiblingPart'),
            allOf: [ref('Parts/properties/meta')],
          },
        },
      },
      Parts: {
        type: 'object',
        properties: {
          meta: {
            type: 'object',
            required: ['tag'],
            properties: { tag: { type: 'string' } },
          },
        },
      },
      Filter: {
        type: 'object',
        properties: { field: { type: 'string' }, not: ref('Filter') },
      },
    },
  },
} as unknown as OpenApiDocument;

interface JsonSchema {
  $ref?: string;
  $defs?: Record<string, JsonSchema | undefined>;
  properties?: Record<string, JsonSchema | undefined>;
  items?: JsonSchema;
}
interface Reply {
  id?: number;
  error?: { message: string };
  result?: {
    tools?: {
      name: string;
      inputSchema: JsonSchema;
      outputSchema?: JsonSchema;
    }[];
    content?: { type: 'text'; text: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
}
type Request = (method: string, params: object) => Promise<Reply>;
interface Transport {
  onmessage?: (message: Reply) => void;
  start: () => Promise<void>;
  send: (message: object) => Promise<void>;
}

describe('mcp recursive schemas (#5004)', () => {
  let root: string;

  beforeAll(async () => {
    // Under `tests/`, so the generated code resolves the MCP SDK and Zod.
    root = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-mcp-recursive-'),
    );
  });

  beforeAll(async () => {
    // Mutators that have the names the generated code picks for its own.
    await writeFile(
      path.join(root, 'names.ts'),
      `export const models = (_context: unknown) => ({ error: 'invalid' });
export const NodeSchema = models;
`,
    );
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const generateServer = async (
    name: string,
    output: OutputOptions,
    target: Record<string, unknown> = spec,
  ) => {
    await mkdir(path.join(root, name));
    await withReporter(noopReporter, () =>
      generate(
        {
          input: { target },
          output: {
            target: `./${name}/handlers.ts`,
            client: 'mcp',
            baseUrl: 'http://localhost',
            ...output,
          },
        },
        root,
        { throwOnError: true },
      ),
    );
  };

  const check = (files: string[], zod = 'zod') =>
    typeCheck(Object.fromEntries(files.map((file) => [file, undefined])), {
      cwd: root,
      compilerOptions: {
        strict: true,
        skipLibCheck: true,
        noUncheckedIndexedAccess: true,
        types: ['node'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
        lib: ['ES2022', 'DOM'],
        // The SDK nests its own Zod.
        paths: { zod: [`../node_modules/${zod}`] },
      },
    });

  it.each<[string, OutputOptions]>([
    ['default', {}],
    ['schemas', { schemas: './schemas/models' }],
    [
      'strict',
      { override: { zod: { strict: { body: true, response: true } } } },
    ],
    [
      'camel-case',
      { override: { namingConvention: { properties: 'camelCase' } } },
    ],
    [
      'strict-camel-case',
      {
        override: {
          namingConvention: { properties: 'camelCase' },
          zod: { strict: { body: true, response: true } },
        },
      },
    ],
    ['readonly-arrays', { override: { useReadonlyArrays: true } }],
    [
      'models-import',
      { override: { zod: { params: { path: './names.ts', name: 'models' } } } },
    ],
    [
      'schema-import',
      {
        override: {
          zod: { params: { path: './names.ts', name: 'NodeSchema' } },
        },
      },
    ],
  ])('compiles with %s', async (name, output) => {
    await generateServer(name, output);
    const files = await readdir(path.join(root, name), { recursive: true });

    expect(
      check(
        files
          .filter((file) => file.endsWith('.ts'))
          .map((file) => `${name}/${file}`),
      ),
    ).toEqual([]);
  });

  it.each<[string, OutputOptions]>([
    ['without schemas', {}],
    ['with schemas', { schemas: './two-tags-with-schemas/models' }],
  ])('compiles two tags that share a schema %s', async (title, output) => {
    const name = `two-tags-${title.replace(' ', '-')}`;
    const tagged = (tag: string, operationId: string) => ({
      post: { ...operation(operationId, ref('Node')).post, tags: [tag] },
    });
    await generateServer(
      name,
      { mode: 'single', ...output },
      {
        ...spec,
        paths: {
          '/pets': tagged('pets', 'savePet'),
          '/files': tagged('files', 'saveFile'),
        },
      },
    );
    const files = await readdir(path.join(root, name), { recursive: true });

    expect(
      check(
        files
          .filter((file) => file.endsWith('.ts'))
          .map((file) => `${name}/${file}`),
      ),
    ).toEqual([]);
  });

  // The MCP SDK does not take these schemas, so only their own module compiles.
  it.each<[string, OutputOptions['override'], string]>([
    ['zod-3', { zod: { version: 3 } }, 'zod/v3'],
    [
      'zod-3-strict',
      { zod: { version: 3, strict: { body: true, response: true } } },
      'zod/v3',
    ],
    ['zod-mini', { zod: { version: 4, variant: 'mini' } }, 'zod'],
  ])('compiles the schemas of %s', async (name, override, zod) => {
    const output = { override, schemas: `./${name}/models` };
    await generateServer(name, output);

    expect(check([`${name}/tool-schemas.zod.ts`], zod)).toEqual([]);
  });

  it.each<[string, OutputOptions['override']]>([
    ['classic', { zod: { version: 4 } }],
    ['mini', { zod: { version: 4, variant: 'mini' } }],
  ])(
    'compiles a recursive default with a binary string in Zod 4 %s',
    async (variant, override) => {
      const name = `binary-default-${variant}`;
      await generateServer(
        name,
        { override, schemas: `./${name}/models` },
        {
          ...spec,
          paths: { '/tree': operation('saveTree', ref('Tree')) },
          components: {
            schemas: {
              Tree: {
                type: 'object',
                properties: {
                  file: { type: 'string', format: 'binary' },
                  child: { ...ref('Tree'), default: { file: 'AQ==' } },
                },
              },
            },
          },
        },
      );

      expect(check([`${name}/tool-schemas.zod.ts`])).toEqual([]);
    },
  );

  it.each<[string, OutputOptions['override']]>([
    ['classic', { useDates: true, zod: { version: 4 } }],
    ['mini', { useDates: true, zod: { version: 4, variant: 'mini' } }],
  ])(
    'sets the dates of a recursive default in Zod 4 %s',
    async (variant, override) => {
      const name = `date-default-${variant}`;
      const day = '2024-01-02T00:00:00Z';
      const date = { type: 'string', format: 'date-time' };
      await generateServer(
        name,
        { override, schemas: `./${name}/models` },
        {
          ...spec,
          paths: { '/tree': operation('saveTree', ref('Tree')) },
          components: {
            schemas: {
              Tree: {
                type: 'object',
                properties: {
                  at: { ...date, default: day },
                  until: date,
                  fixed: { ...date, const: day, default: day },
                  never: {
                    anyOf: [date, { type: 'string', enum: ['never'] }],
                  },
                  text: { anyOf: [date, { type: 'string' }] },
                  config: {
                    allOf: [
                      {
                        anyOf: [
                          {
                            type: 'object',
                            properties: { at: { ...date, default: day } },
                          },
                        ],
                      },
                    ],
                  },
                  child: {
                    ...ref('Tree'),
                    default: { until: day, never: day, text: day, config: {} },
                  },
                },
              },
            },
          },
        },
      );

      expect(check([`${name}/tool-schemas.zod.ts`])).toEqual([]);
      const { SaveTreeBody } = (await import(
        /* @vite-ignore */ pathToFileURL(
          path.join(root, name, 'tool-schemas.zod.ts'),
        ).href
      )) as { SaveTreeBody: { parse: (data: unknown) => unknown } };
      const at = new Date(day);
      expect(SaveTreeBody.parse({})).toEqual({
        at,
        fixed: day,
        child: {
          at,
          until: at,
          never: at,
          text: at,
          fixed: day,
          config: { at },
        },
      });
    },
  );

  it('requires the keys of a union beside properties in strict Zod 3 input types', async () => {
    await generateServer('type-assertions-v3-strict', {
      override: {
        zod: { version: 3, strict: { body: true, response: true } },
      },
      schemas: './type-assertions-v3-strict/models',
    });
    await writeFile(
      path.join(root, 'type-assertions-v3-strict/check.ts'),
      `import type * as zod from 'zod';
import { SaveStrictUnionRequiredBody } from './tool-schemas.zod';

type Input = zod.input<typeof SaveStrictUnionRequiredBody>;
const valid: Input = { code: 'c', a: 'a', next: { code: 'c', a: 'a' } };
const bad: Input = {
  code: 'c',
  a: 'a',
  // @ts-expect-error \`next\` requires \`code\`
  next: { a: 'a' },
};
void [valid, bad];
`,
    );

    expect(
      check(
        [
          'type-assertions-v3-strict/tool-schemas.zod.ts',
          'type-assertions-v3-strict/check.ts',
        ],
        'zod/v3',
      ),
    ).toEqual([]);
  });

  it('keeps declared-property validation on undeclared-only defaults and strict Zod 3 input types', async () => {
    await generateServer('type-assertions-v3', {
      override: { zod: { version: 3 } },
      schemas: './type-assertions-v3/models',
    });
    await writeFile(
      path.join(root, 'type-assertions-v3/check.ts'),
      `import type * as zod from 'zod';
import {
  SaveAllOfUnionDefaultBody,
  SaveAllOfUnionSharedBody,
  SaveConstMismatchDefaultBody,
  SaveDefaultNodeBody,
  SaveDistributiveOmitBody,
  SaveEmptyListBody,
  SaveInlineArrayNodeBody,
  SaveInlineUndeclaredBody,
  SaveMapNodeBody,
  SaveMixedArrayStringBody,
  SaveMultiTypeEnumBody,
  SaveNestedUndeclaredOnlyBody,
  SaveNeverBranchBody,
  SaveOmitBody,
  SaveOptionalFirstBody,
  SaveRequiredDefaultBody,
  SaveRequiredTreeBody,
  SaveRestTupleNodeBody,
  SaveRootRecordBody,
  SaveScalarAllOfBranchBody,
  SaveTwoUnionsBody,
  SaveUnionOwnRequiredBody,
  SaveRequiredVariantBody,
  SaveOpenExtraBody,
  SaveRequiredInUnionBody,
  SaveRequiredItemDefaultBody,
  SaveRequiredSiblingBody,
  SaveUndeclaredOnlyBody,
  SaveUnionAdditionalNoPropsBody,
  SaveUnionSiblingBinaryBody,
  SaveUnionWithSiblingBody,
} from './tool-schemas.zod';

type UndeclaredOnlyInput = zod.input<typeof SaveUndeclaredOnlyBody>;
const validUndeclared: UndeclaredOnlyInput = { list: [{ kind: 'a' }] };
// @ts-expect-error declared property \`kind\` must still reject invalid values
const badUndeclared: UndeclaredOnlyInput = { list: [{ kind: 'wrong' }] };

type NestedUndeclaredOnlyInput = zod.input<typeof SaveNestedUndeclaredOnlyBody>;
const validNestedUndeclared: NestedUndeclaredOnlyInput = {
  list: [{ kind: 'a' }, 'text', null],
  inlineList: [{ child: { kind: 'b' } }],
};
// @ts-expect-error declared property \`kind\` must still reject invalid values
const badNestedUndeclared: NestedUndeclaredOnlyInput = { list: [{ kind: 'wrong' }] };
// @ts-expect-error nested inline property \`child.kind\` must still reject invalid values
const badNestedInlineUndeclared: NestedUndeclaredOnlyInput = { inlineList: [{ child: { kind: 'wrong' } }] };

type InlineUndeclaredInput = zod.input<typeof SaveInlineUndeclaredBody>;
const validInlineUndeclared: InlineUndeclaredInput = {
  list: [{ child: { kind: 'a' } }],
};
// @ts-expect-error declared property \`child.kind\` must still reject invalid values
const badInlineUndeclared: InlineUndeclaredInput = { list: [{ child: { kind: 'wrong' } }] };

type RequiredTreeInput = zod.input<typeof SaveRequiredTreeBody>;
// @ts-expect-error \`next\` is required on RequiredTree
const missingNext: RequiredTreeInput = { name: 'x' };
// @ts-expect-error nested \`next\` requires \`name\` and \`next\`
const emptyNext: RequiredTreeInput = { name: 'x', next: {} };

type RequiredDefaultInput = zod.input<typeof SaveRequiredDefaultBody>;
const omittedDefault: RequiredDefaultInput = { id: '1', next: { id: '2' } };
const validEnumDefault: RequiredDefaultInput = {
  id: '1',
  label: 'b',
  next: { id: '2', label: 'a' },
};
// @ts-expect-error \`id\` stays required
const missingId: RequiredDefaultInput = {};
// @ts-expect-error nested \`id\` stays required
const missingNestedId: RequiredDefaultInput = { id: '1', next: {} };
// @ts-expect-error defaulted enum \`label\` must reject values outside the enum
const badEnumDefault: RequiredDefaultInput = { id: '1', next: { id: '2', label: 'bad' } };
// @ts-expect-error component has no top-level default
const undefinedRequiredDefault: RequiredDefaultInput = undefined;

type DefaultNodeInput = zod.input<typeof SaveDefaultNodeBody>;
const defaultNodeUndefined: DefaultNodeInput = undefined;
const defaultNodeValid: DefaultNodeInput = {
  id: '1',
  children: [undefined, { id: '2' }],
};
// @ts-expect-error \`id\` stays required when an object is given
const defaultNodeMissingId: DefaultNodeInput = {};
// @ts-expect-error nested \`id\` stays required when an object is given
const defaultNodeMissingNestedId: DefaultNodeInput = { id: '1', children: [{}] };

type MapNodeInput = zod.input<typeof SaveMapNodeBody>;
const mapNodeValid: MapNodeInput = {
  id: '1',
  children: { a: undefined, b: { id: '2' } },
};
// @ts-expect-error map value object must still satisfy required \`id\`
const mapNodeMissingId: MapNodeInput = { id: '1', children: { a: {} } };

type RootRecordInput = zod.input<typeof SaveRootRecordBody>;
const rootRecordUndefined: RootRecordInput = undefined;
const rootRecordValid: RootRecordInput = { a: undefined, b: { c: {} } };
// @ts-expect-error root record must reject non-record values
const rootRecordBad: RootRecordInput = 'nope';

type RestTupleNodeInput = zod.input<typeof SaveRestTupleNodeBody>;
const restTupleValid: RestTupleNodeInput = {
  next: { tuple: [undefined, 'b', 'c'] },
};
// @ts-expect-error tuple rest element must be a string
const restTupleBad: RestTupleNodeInput = { next: { tuple: [undefined, 123] } };

type InlineArrayNodeInput = zod.input<typeof SaveInlineArrayNodeBody>;
const inlineArrayValid: InlineArrayNodeInput = {
  next: { children: [{ id: '1' }] },
};
// @ts-expect-error inline array item must keep required \`id\`
const inlineArrayMissingId: InlineArrayNodeInput = { next: { children: [{}] } };

type ConstMismatchInput = zod.input<typeof SaveConstMismatchDefaultBody>;
const constMismatchValid: ConstMismatchInput = {
  label: 'fixed',
  next: { label: 'fixed' },
};
// @ts-expect-error conflicting default on string const is dropped so \`label\` stays required
const constMismatchMissing: ConstMismatchInput = { label: 'fixed', next: {} };

type MixedArrayStringInput = zod.input<typeof SaveMixedArrayStringBody>;
const mixedStr: MixedArrayStringInput = { value: 'hello' };
const mixedArr: MixedArrayStringInput = { value: [undefined, 'hello', []] };
// @ts-expect-error non-string non-array value is rejected
const mixedBad: MixedArrayStringInput = { value: 123 };

type UnionWithSiblingInput = zod.input<typeof SaveUnionWithSiblingBody>;
const unionSiblingValid: UnionWithSiblingInput = {
  a: 'ok',
  id: '1',
  next: { b: 2, id: '2', list: [undefined] },
};
// @ts-expect-error sibling required \`id\` must stay required on nested \`next\`
const unionSiblingMissingId: UnionWithSiblingInput = { a: 'ok', id: '1', next: { b: 2 } };

type AllOfUnionSharedInput = zod.input<typeof SaveAllOfUnionSharedBody>;
const allOfUnionValid: AllOfUnionSharedInput = {
  kind: 'a',
  a: 'ok',
  id: '1',
  next: { kind: 'b', b: 'ok', id: '2', list: [undefined] },
};
// @ts-expect-error branch-specific required \`a\` must survive distributive omit
const allOfUnionMissingBranchProp: AllOfUnionSharedInput = { kind: 'a', a: 'ok', id: '1', next: { kind: 'a', id: '2' } };

type MultiTypeEnumInput = zod.input<typeof SaveMultiTypeEnumBody>;
const multiTypeEnumValid: MultiTypeEnumInput = {
  value: 'a',
  next: { value: 1, next: {} },
};
// @ts-expect-error multi-type enum must reject values outside the enum in \`next\`
const multiTypeEnumBad: MultiTypeEnumInput = { value: 'a', next: { value: 'wrong' } };

type AllOfUnionDefaultInput = zod.input<typeof SaveAllOfUnionDefaultBody>;
const allOfUnionDefaultValid: AllOfUnionDefaultInput = { next: { id: '1', next: {} } };
// @ts-expect-error \`kind\` must be a string in \`next\`
const allOfUnionDefaultBad: AllOfUnionDefaultInput = { next: { kind: 1 } };

type NeverBranchInput = zod.input<typeof SaveNeverBranchBody>;
const neverBranchValid: NeverBranchInput = { id: '1', next: { id: '2', list: [undefined] } };
// @ts-expect-error the empty \`not\` branch admits no value in \`next\`
const neverBranchBad: NeverBranchInput = { id: '1', next: 42 };

type ScalarAllOfBranchInput = zod.input<typeof SaveScalarAllOfBranchBody>;
const scalarAllOfBranchValid: ScalarAllOfBranchInput = { value: { id: '1', next: 'a' } };
// @ts-expect-error the scalar branch keeps its enum in \`next\`
const scalarAllOfBranchBad: ScalarAllOfBranchInput = { value: { id: '1', next: 'wrong' } };

type OmitInput = zod.input<typeof SaveOmitBody>;
const omitValid: OmitInput = { next: { list: [undefined] } };
// @ts-expect-error \`list\` items are strings in \`next\`
const omitBad: OmitInput = { next: { list: [1] } };

type OptionalFirstInput = zod.input<typeof SaveOptionalFirstBody>;
const optionalFirstValid: OptionalFirstInput = { next: { b: null } };
// @ts-expect-error \`b\` is a string or null in \`next\`
const optionalFirstBad: OptionalFirstInput = { next: { b: 1 } };

type TwoUnionsInput = zod.input<typeof SaveTwoUnionsBody>;
const twoUnionsValid: TwoUnionsInput = { a: 'ok', next: { kind: 'x', a: 'ok' } };
// @ts-expect-error the second union needs \`a\` or \`b\` in \`next\`
const twoUnionsBad: TwoUnionsInput = { a: 'ok', next: { kind: 'x' } };

type OpenExtraInput = zod.input<typeof SaveOpenExtraBody>;
const openExtraValid: OpenExtraInput = { next: { kind: 'x', extra: 1 } };
// @ts-expect-error \`kind\` is a string in \`next\`
const openExtraBad: OpenExtraInput = { next: { kind: 1 } };

type RequiredItemDefaultInput = zod.input<typeof SaveRequiredItemDefaultBody>;
const requiredItemDefaultValid: RequiredItemDefaultInput = { next: { name: 'a' } };
// @ts-expect-error \`next\` requires \`name\`
const requiredItemDefaultBad: RequiredItemDefaultInput = { next: {} };

void [optionalFirstValid, optionalFirstBad, twoUnionsValid, twoUnionsBad];
type RequiredInUnionInput = zod.input<typeof SaveRequiredInUnionBody>;
const requiredInUnionValid: RequiredInUnionInput = {
  code: 'c',
  a: 'a',
  next: { code: 'c', a: 'a' },
};
const requiredInUnionBad: RequiredInUnionInput = {
  code: 'c',
  a: 'a',
  // @ts-expect-error \`next\` requires \`code\`
  next: { a: 'a' },
};
void [requiredInUnionValid, requiredInUnionBad];

type RequiredVariantInput = zod.input<typeof SaveRequiredVariantBody>;
const requiredVariantValid: RequiredVariantInput = {
  plain: { plain: {}, union: { id: '1' }, merged: { id: '1' } },
};
// @ts-expect-error a member of \`union\` requires \`id\`
const requiredVariantUnion: RequiredVariantInput = { plain: { union: {} } };
// @ts-expect-error \`merged\` requires \`id\`
const requiredVariantMerged: RequiredVariantInput = { plain: { merged: {} } };
void [requiredVariantValid, requiredVariantUnion, requiredVariantMerged];

type UnionOwnRequiredInput = zod.input<typeof SaveUnionOwnRequiredBody>;
const unionOwnRequiredValid: UnionOwnRequiredInput = {
  code: 'c',
  next: { code: 'c', other: 'o' },
};
// @ts-expect-error \`code\` is a string in \`next\`
const unionOwnRequiredBad: UnionOwnRequiredInput = { code: 'c', next: { code: 1 } };
// @ts-expect-error \`next\` requires \`code\`
const unionOwnRequiredMissing: UnionOwnRequiredInput = { code: 'c', next: { other: 'o' } };
void [unionOwnRequiredValid, unionOwnRequiredBad, unionOwnRequiredMissing];

type RequiredSiblingInput = zod.input<typeof SaveRequiredSiblingBody>;
const requiredSiblingValid: RequiredSiblingInput = { next: { code: 'a' } };
// @ts-expect-error \`next\` requires \`code\`
const requiredSiblingBad: RequiredSiblingInput = { next: {} };
void [requiredSiblingValid, requiredSiblingBad];

void [openExtraValid, openExtraBad, requiredItemDefaultValid, requiredItemDefaultBad];
void [allOfUnionDefaultValid, allOfUnionDefaultBad, neverBranchValid, neverBranchBad, scalarAllOfBranchValid, scalarAllOfBranchBad, omitValid, omitBad];

type UnionAdditionalNoPropsInput = zod.input<
  typeof SaveUnionAdditionalNoPropsBody
>;
const unionAdditionalStr: UnionAdditionalNoPropsInput = { value: 'text' };
const unionAdditionalObj: UnionAdditionalNoPropsInput = {
  value: { list: [undefined], next: 'text' },
};

type UnionSiblingBinaryInput = zod.input<typeof SaveUnionSiblingBinaryBody>;
const unionSiblingBinaryValid: UnionSiblingBinaryInput = {
  a: 'ok',
  file: new Blob(),
  next: { b: 2, file: new Blob(), list: [undefined] },
};
// @ts-expect-error binary sibling property must reject strings
const unionSiblingBinaryBad: UnionSiblingBinaryInput = { a: 'ok', next: { b: 2, file: 'not-a-blob' } };

type DistributiveOmitInput = zod.input<typeof SaveDistributiveOmitBody>;
const distributiveOmitValid: DistributiveOmitInput = {
  id: '1',
  next: { id: '2' },
};
// @ts-expect-error required \`id\` stays required on DistributiveOmit model
const distributiveOmitMissingId: DistributiveOmitInput = { id: '1', next: {} };

type EmptyListInput = zod.input<typeof SaveEmptyListBody>;
const emptyListOk: EmptyListInput = [undefined, [[]]];
// @ts-expect-error non-array input is rejected
const emptyListBad: EmptyListInput = 'nope';

void [
  validUndeclared,
  badUndeclared,
  validNestedUndeclared,
  badNestedUndeclared,
  badNestedInlineUndeclared,
  validInlineUndeclared,
  badInlineUndeclared,
  missingNext,
  emptyNext,
  omittedDefault,
  validEnumDefault,
  missingId,
  missingNestedId,
  badEnumDefault,
  undefinedRequiredDefault,
  defaultNodeUndefined,
  defaultNodeValid,
  defaultNodeMissingId,
  defaultNodeMissingNestedId,
  mapNodeValid,
  mapNodeMissingId,
  rootRecordUndefined,
  rootRecordValid,
  rootRecordBad,
  restTupleValid,
  restTupleBad,
  inlineArrayValid,
  inlineArrayMissingId,
  constMismatchValid,
  constMismatchMissing,
  mixedStr,
  mixedArr,
  mixedBad,
  unionSiblingValid,
  unionSiblingMissingId,
  allOfUnionValid,
  allOfUnionMissingBranchProp,
  multiTypeEnumValid,
  multiTypeEnumBad,
  unionAdditionalStr,
  unionAdditionalObj,
  unionSiblingBinaryValid,
  unionSiblingBinaryBad,
  distributiveOmitValid,
  distributiveOmitMissingId,
  emptyListOk,
  emptyListBad,
];
`,
    );

    expect(
      check(
        [
          'type-assertions-v3/tool-schemas.zod.ts',
          'type-assertions-v3/check.ts',
        ],
        'zod/v3',
      ),
    ).toEqual([]);

    await generateServer('type-assertions-v4', {
      schemas: './type-assertions-v4/models',
    });
    await writeFile(
      path.join(root, 'type-assertions-v4/check.ts'),
      `import type * as zod from 'zod';
import {
  SaveInlineUndeclaredBody,
  SaveNestedUndeclaredOnlyBody,
  SaveUndeclaredOnlyBody,
} from './tool-schemas.zod';

type UndeclaredOnlyOutput = zod.infer<typeof SaveUndeclaredOnlyBody>;
const validList: UndeclaredOnlyOutput = { list: [{ kind: 'a' }], next: { kind: 'b' } };
// @ts-expect-error declared property \`kind\` must still reject invalid values in list
const badList: UndeclaredOnlyOutput = { list: [{ kind: 'wrong' }], next: {} };
// @ts-expect-error declared property \`kind\` must still reject invalid values in next
const badNext: UndeclaredOnlyOutput = { list: [], next: { kind: 'wrong' } };

type NestedUndeclaredOnlyOutput = zod.infer<typeof SaveNestedUndeclaredOnlyBody>;
const validNestedList: NestedUndeclaredOnlyOutput = {
  list: [{ kind: 'a' }, 'text', null],
  inlineList: [{ child: { kind: 'b' } }],
};
// @ts-expect-error declared property \`kind\` must still reject invalid values in nested union
const badNestedList: NestedUndeclaredOnlyOutput = { list: [{ kind: 'wrong' }], inlineList: [] };
// @ts-expect-error declared property \`child.kind\` must still reject invalid values in nested union
const badNestedInlineList: NestedUndeclaredOnlyOutput = { list: [], inlineList: [{ child: { kind: 'wrong' } }] };

type InlineUndeclaredOutput = zod.infer<typeof SaveInlineUndeclaredBody>;
const validInlineList: InlineUndeclaredOutput = { list: [{ child: { kind: 'a' } }] };
// @ts-expect-error declared property \`child.kind\` must still reject invalid values
const badInlineList: InlineUndeclaredOutput = { list: [{ child: { kind: 'wrong' } }] };

void [validList, badList, badNext, validNestedList, badNestedList, badNestedInlineList, validInlineList, badInlineList];
`,
    );

    expect(
      check([
        'type-assertions-v4/tool-schemas.zod.ts',
        'type-assertions-v4/check.ts',
      ]),
    ).toEqual([]);
  });

  it.each<[string, OutputOptions]>([
    ['default', {}],
    [
      'an import that has the name of a schema',
      {
        override: {
          zod: { params: { path: './names.ts', name: 'NodeSchema' } },
        },
      },
    ],
  ])('compiles as the module of a spec with %s', async (_, output) => {
    const specFile = path.join(root, 'spec.json');
    await writeFile(specFile, JSON.stringify(spec));
    const options = await normalizeOptions(
      {
        input: { target: specFile },
        output: {
          target: './module.ts',
          client: 'mcp',
          contentMapper: { schemas: true, client: true },
          ...output,
        },
      },
      root,
    );
    const source = await generateContentMapperOutput(root, options);
    await writeFile(path.join(root, 'module.ts'), source);

    expect(source).toContain('createMcpServer');
    expect(source).toContain('zod.lazy(');
    expect(check(['module.ts'])).toEqual([]);
  });

  describe('a running server', () => {
    let request: Request;
    const fetchMock = vi.fn<typeof fetch>();

    const startServer = async (name: string, output: OutputOptions = {}) => {
      await generateServer(name, output);
      const directory = path.join(root, name);
      const { createMcpServer } = (await import(
        /* @vite-ignore */ pathToFileURL(path.join(directory, 'mcp-server.ts'))
          .href
      )) as {
        createMcpServer: () => {
          server: { connect: (transport: Transport) => Promise<void> };
        };
      };
      const { InMemoryTransport } = (await import(
        /* @vite-ignore */ pathToFileURL(
          path.resolve(
            root,
            '../node_modules/@modelcontextprotocol/server/dist/index.mjs',
          ),
        ).href
      )) as {
        InMemoryTransport: { createLinkedPair: () => [Transport, Transport] };
      };

      const [client, server] = InMemoryTransport.createLinkedPair();
      const pending = new Map<number, (reply: Reply) => void>();
      client.onmessage = (reply) => {
        if (reply.id !== undefined) pending.get(reply.id)?.(reply);
      };
      await createMcpServer().server.connect(server);
      await client.start();

      let id = 0;
      const request: Request = (method, params) =>
        new Promise((resolve, reject) => {
          pending.set(++id, resolve);
          client.send({ jsonrpc: '2.0', id, method, params }).catch(reject);
        });
      await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      });
      await client.send({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      return request;
    };

    beforeAll(async () => {
      request = await startServer('running');
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      fetchMock.mockReset();
    });

    afterAll(() => {
      vi.unstubAllGlobals();
    });

    const call = async (
      name: string,
      body: unknown,
      answer = body,
      send = request,
    ) => {
      fetchMock.mockImplementation(() =>
        Promise.resolve(Response.json(answer)),
      );
      return send('tools/call', { name, arguments: { bodyParams: body } });
    };
    const sent = () => fetchMock.mock.calls[0]?.[1]?.body;

    it('lists the recursion in the JSON Schemas', async () => {
      const { result } = await request('tools/list', {});
      const tool = result?.tools?.find(({ name }) => name === 'saveNode');

      const input = tool?.inputSchema;
      const child = input?.properties?.bodyParams?.properties?.children?.items;
      expect(child?.$ref).toMatch(/^#\/(\$defs|definitions)\//);
      const key = child?.$ref?.split('/').at(-1) ?? '';
      expect(input?.$defs?.[key]?.properties).toMatchObject({
        name: { type: 'string' },
        parent: { $ref: child?.$ref },
        children: { type: 'array', items: { $ref: child?.$ref } },
      });
      expect(JSON.stringify(tool?.outputSchema)).toContain('"$ref"');
    });

    it.each([
      [
        'saveNode',
        { name: 'a', children: [{ name: 'b', parent: { name: 'c' } }] },
        { name: 'a', children: [{ name: 'b', parent: { name: 1 } }] },
      ],
      [
        'saveNodes',
        [{ name: 'a', children: [{ name: 'b' }] }],
        [{ name: 'a', children: [{ name: 'b', children: [{}] }] }],
      ],
      [
        'saveMutual',
        { b: { list: [{ b: { list: [] } }] } },
        { b: { list: [{ b: {} }] } },
      ],
      [
        'saveNullable',
        { next: { next: { next: null } } },
        { next: { next: {} } },
      ],
      [
        'saveExtended',
        { name: 'a', next: { name: 'b', next: { name: 'c' } } },
        { name: 'a', next: { name: 'b', next: {} } },
      ],
      [
        'saveSiblingPart',
        { label: 'a', next: { tag: 'x' } },
        { label: 'a', next: { label: 'b' } },
      ],
      [
        'saveRequired',
        { next: { name: 'a', next: { name: 'b' } } },
        { next: { name: 'a', next: { name: 'b', next: {} } } },
      ],
      [
        'saveMarked',
        { next: { next: { kind: '__REF_Marked__' } } },
        { next: { next: { kind: 'NodeSchema' } } },
      ],
      [
        'saveRequiredInUnion',
        { code: 'c', a: 'a', next: { code: 'c', a: 'a' } },
        { code: 'c', a: 'a', next: { a: 'a' } },
      ],
      ['saveJson', { a: [{ b: ['c'] }] }, { a: [{ b: [1] }] }],
    ])('checks the nested input of %s', async (name, valid, invalid) => {
      const accepted = await call(name, valid);
      expect(accepted.result?.isError).toBeUndefined();
      expect(accepted.result?.content).toEqual([
        { type: 'text', text: JSON.stringify(valid) },
      ]);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(valid));

      fetchMock.mockClear();
      const rejected = await call(name, invalid);
      expect(JSON.stringify(rejected)).toContain('Input validation error');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('keywords next to a circular ref', () => {
      it.each([
        ['required', 'saveChildRequired', { child: { name: 'a' } }],
        ['properties', 'saveChildLabel', { child: { label: 'a' } }],
      ])('checks `%s` in both directions', async (_, name, valid) => {
        const invalid = { child: {} };

        const accepted = await call(name, valid);
        expect(sent()).toBe(JSON.stringify(valid));
        expect(accepted.result?.structuredContent).toEqual(valid);

        fetchMock.mockClear();
        const rejected = await call(name, invalid);
        expect(JSON.stringify(rejected)).toContain('Input validation error');
        expect(fetchMock).not.toHaveBeenCalled();

        const reply = await call(name, valid, invalid);
        expect(reply.result?.structuredContent).toBeUndefined();
        expect(reply.result?.isError).toBe(true);
      });

      it.each([
        ['alone', 'saveChildDefault', { name: 'new' }],
        ['with `required`', 'saveChildRequiredDefault', { name: 'new' }],
        ['of an added property', 'saveChildLabelDefault', { label: 'new' }],
        [
          'of an added property that is optional',
          'saveChildOptionalLabel',
          { label: 'new' },
        ],
      ])('applies `default` %s in both directions', async (_, name, child) => {
        const { result } = await call(name, {});

        expect(sent()).toBe(JSON.stringify({ child }));
        expect(result?.structuredContent).toEqual({ child });
      });

      it('renames the keys of a default at every level', async () => {
        const name = 'running-camel-case';
        const send = await startServer(name, {
          override: { namingConvention: { properties: 'camelCase' } },
        });
        const value = {
          child: {
            itemName: 'a',
            'foo-bar': 'b',
            'other-key': 'c',
            nextItem: { itemName: 'd' },
            subItems: [{ itemName: 'e' }],
          },
          list: [{ itemName: 'f', nextItem: { itemName: 'g' } }],
        };

        await call('saveChildRenamedDefault', {}, {}, send);
        expect(sent()).toBe(JSON.stringify(value));

        // A tool with renamed keys has no structured content to look at.
        const { SaveChildRenamedDefaultResponse } = (await import(
          /* @vite-ignore */ pathToFileURL(
            path.join(root, name, 'tool-schemas.zod.ts'),
          ).href
        )) as {
          SaveChildRenamedDefaultResponse: {
            parse: (data: unknown) => unknown;
          };
        };
        expect(SaveChildRenamedDefaultResponse.parse({})).toEqual(value);
      });

      it('applies `readOnly` to the request only', async () => {
        const answer = { child: { name: 'a' } };

        const { result } = await call('saveChildReadOnly', answer);
        expect(sent()).toBe('{}');
        expect(result?.structuredContent).toEqual(answer);

        fetchMock.mockClear();
        const reply = await call('saveChildReadOnly', {});
        expect(sent()).toBe('{}');
        expect(reply.result?.isError).toBe(true);
      });
    });

    describe('$dynamicRef', () => {
      const base = { label: 'c', children: [] };
      const localized = { ...base, locale: 'nl' };
      const dated = { ...localized, date: 'today' };
      const folder = { name: 'f', children: [], access: 'a' };
      const { access: _access, ...page } = folder;

      it.each([
        ['saveLocalized', localized, localized, base],
        ['saveDated', dated, dated, localized],
        ['saveBoundFolder', folder, folder, page],
        ['saveResource', folder, folder, page],
        ['saveFolderPage', page, folder, page],
      ])('checks each level of %s', async (name, root, valid, invalid) => {
        const nest = (value: object) => ({
          ...root,
          children: [{ ...valid, children: [{ ...valid, children: [value] }] }],
        });

        await call(name, nest(valid));
        expect(sent()).toBe(JSON.stringify(nest(valid)));

        fetchMock.mockClear();
        const rejected = await call(name, nest(invalid));
        expect(JSON.stringify(rejected)).toContain('Input validation error');
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it.each([
        [
          'a component that extends the one around it',
          'saveFeaturing',
          (last: object) => ({
            label: 'a',
            featured: { label: 'b', next: last, badge: 'c' },
          }),
          { label: 'd', badge: 'e' },
          { label: 'd' },
        ],
        [
          'an anchor in the `$defs` of the extending component',
          'saveTagged',
          (last: object) => ({
            tag: { key: 'a', value: 1 },
            next: { tag: { key: 'b', value: 2 }, next: { tag: last } },
          }),
          { key: 'c', value: 3 },
          { key: 'c' },
        ],
      ])('checks %s', async (_, name, nest, valid, invalid) => {
        await call(name, nest(valid));
        expect(sent()).toBe(JSON.stringify(nest(valid)));

        fetchMock.mockClear();
        const rejected = await call(name, nest(invalid));
        expect(JSON.stringify(rejected)).toContain('Input validation error');
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('checks the keywords next to one', async () => {
        const nest = (value: object) => ({
          next: { label: 'a', next: { label: 'b', next: value } },
        });

        await call('saveCategoryLink', nest({ label: 'c' }));
        expect(fetchMock).toHaveBeenCalledOnce();

        fetchMock.mockClear();
        await call('saveCategoryLink', nest({}));
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('checks the second type parameter', async () => {
        const send = (shortcut: object) =>
          call(
            'saveBoundFolder',
            { ...folder, shortcuts: [{ ...folder, shortcuts: [shortcut] }] },
            folder,
          );

        await send({ title: 'd' });
        expect(fetchMock).toHaveBeenCalledOnce();

        fetchMock.mockClear();
        await send(page);
        expect(fetchMock).not.toHaveBeenCalled();
      });
    });

    it('expects a nested readOnly property in the response only', async () => {
      const { result } = await call(
        'saveFolder',
        { name: 'a', folders: [{ name: 'b' }] },
        { id: '1', name: 'a', folders: [{ id: '2', name: 'b' }] },
      );
      expect(result?.structuredContent).toEqual({
        id: '1',
        name: 'a',
        folders: [{ id: '2', name: 'b' }],
      });
    });

    it('does not pass on a response that is invalid deep down', async () => {
      const reply = await call(
        'saveNode',
        { name: 'a' },
        { name: 'a', children: [{ name: 'b', children: [{ name: 1 }] }] },
      );
      expect(reply.result?.structuredContent).toBeUndefined();
      expect(reply.result?.isError).toBe(true);
    });
  });
});
