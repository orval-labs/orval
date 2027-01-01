import path from 'node:path';

import { describe, expect, it, vi } from 'vite-plus/test';

import type {
  GeneratorImport,
  GeneratorMutator,
  GeneratorSchema,
} from '../types';
import { escapeRegExp } from '../utils/string';
import type { TargetMutators } from './implementation-parts';
import {
  filterImportsUsedInImplementation,
  generateInlineModelImports,
  generateTargetMutatorImports,
  rebaseRelativeImportPaths,
} from './implementation-parts';

describe('filterImportsUsedInImplementation', () => {
  it('matches names at word boundaries, and non-word names at identifier boundaries', () => {
    const imports: GeneratorImport[] = [
      { name: 'Pet' },
      { name: 'Pets' },
      { name: 'missing', alias: 'Alias' },
      { name: 'Name', alias: 'absent' },
      { name: 'member' },
      { name: 'comment' },
      { name: 'string' },
      { name: 'foo$bar' },
      { name: '$start' },
      { name: 'éclair' },
      { name: 'a.b' },
      { name: 'a+b' },
      { name: 'line\n' },
      { name: '' },
    ];
    const implementations = [
      'Pets Alias Name obj.member // comment\n"string" foo$bar x$start éclair a.b a+b line\nx',
      'PetSuffix _Pet Pet_ Pet2 2Pet $Pet éPet Peté',
      '$start éclair .a.b. aab aaab',
      '',
    ];

    for (const implementation of implementations) {
      const expected = imports.filter((imp) => {
        return [imp.alias, imp.name]
          .filter((part): part is string => Boolean(part?.length))
          .some((part) =>
            new RegExp(
              /\W/.test(part)
                ? String.raw`(?<![\w$])${escapeRegExp(part)}(?![\w$])`
                : String.raw`\b${escapeRegExp(part)}\b`,
            ).test(implementation),
          );
      });
      expect(
        filterImportsUsedInImplementation(imports, implementation),
      ).toEqual(expected);
    }
  });

  it('matches names that start or end with `$` (#4739)', () => {
    const imports: GeneratorImport[] = [
      { name: 'DateTime$' },
      { name: '$DateTime' },
      { name: 'Foo$' },
    ];
    expect(
      filterImportsUsedInImplementation(
        imports,
        'a: DateTime$;\nb: string | $DateTime;\nc: Foo$Bar;',
      ),
    ).toEqual([{ name: 'DateTime$' }, { name: '$DateTime' }]);
  });

  it('retains input order, duplicates and object references', () => {
    const first = { name: 'First' };
    const second = { name: 'Second', alias: 'Other' };
    const result = filterImportsUsedInImplementation(
      [second, { name: 'Unused' }, first, second],
      'First Other',
    );
    expect(result).toEqual([second, first, second]);
    expect(result[0]).toBe(second);
    expect(result[1]).toBe(first);
    expect(result[2]).toBe(second);
  });

  it('indexes the implementation once for many ASCII candidates and skips empty candidates', () => {
    const match = vi.spyOn(String.prototype, 'match');
    const test = vi.spyOn(RegExp.prototype, 'test');
    try {
      const imports = Array.from({ length: 1000 }, (_, i) => ({
        name: `Candidate${i}`,
      }));
      expect(
        filterImportsUsedInImplementation(imports, 'Candidate999;'),
      ).toEqual([imports[999]]);
      expect(match).toHaveBeenCalledTimes(1);
      expect(
        test.mock.calls.filter(([value]) => value === 'Candidate999;'),
      ).toHaveLength(0);
      filterImportsUsedInImplementation([], 'anything');
      filterImportsUsedInImplementation([{ name: '', alias: '' }], 'anything');
      expect(match).toHaveBeenCalledTimes(1);
    } finally {
      match.mockRestore();
      test.mockRestore();
    }
  });
});

const makeMutator = (name: string): GeneratorMutator => ({
  name,
  path: `../mutators/${name}`,
  default: false,
  hasErrorType: false,
  errorTypeName: 'ErrorType',
  hasSecondArg: false,
  hasThirdArg: false,
  isHook: false,
});

describe('generateTargetMutatorImports', () => {
  // A configured mutator of any kind is attached to every operation whether
  // or not the operation's code calls it, so each kind must follow usage.
  const kinds: (keyof TargetMutators)[] = [
    'mutators',
    'formData',
    'formUrlEncoded',
    'paramsSerializer',
    'paramsFilter',
    'fetchReviver',
  ];

  it.each(kinds)(
    'imports a %s mutator only when the implementation references it',
    (kind) => {
      const target: TargetMutators = { [kind]: [makeMutator('customFn')] };

      expect(
        generateTargetMutatorImports(
          target,
          'export const listPets = () => customFn(url);',
        ),
      ).toBe("import { customFn } from '../mutators/customFn';\n");
      expect(
        generateTargetMutatorImports(
          target,
          'export const listPets = () => fetch(url);',
        ),
      ).toBe('');
    },
  );

  it('keeps the used kinds in declaration order and drops the rest', () => {
    const target: TargetMutators = {
      mutators: [makeMutator('customInstance')],
      formData: [makeMutator('customFormData')],
      paramsSerializer: [makeMutator('customSerializer')],
      fetchReviver: [makeMutator('customReviver')],
    };
    const implementation = `
      export const createPet = (body) =>
        customInstance({ data: customFormData(body) });
      export const getPet = (text) => JSON.parse(text, customReviver);
    `;

    expect(generateTargetMutatorImports(target, implementation)).toBe(
      "import { customInstance } from '../mutators/customInstance';\n" +
        "import { customFormData } from '../mutators/customFormData';\n" +
        "import { customReviver } from '../mutators/customReviver';\n",
    );
  });

  it('imports a function configured for two kinds once', () => {
    const serialize = makeMutator('serialize');
    const target: TargetMutators = {
      paramsSerializer: [serialize],
      paramsFilter: [serialize],
    };

    expect(generateTargetMutatorImports(target, 'serialize(params);')).toBe(
      "import { serialize } from '../mutators/serialize';\n",
    );
  });

  it('prepends ../ to a relative path when oneMore is set', () => {
    expect(
      generateTargetMutatorImports(
        { paramsSerializer: [makeMutator('serialize')] },
        'serialize(params);',
        true,
      ),
    ).toBe("import { serialize } from '../../mutators/serialize';\n");
  });

  it('always imports client mutators', () => {
    // A client may call them from code outside `implementation`: the zod
    // client's params mutator is called from inline component schemas.
    expect(
      generateTargetMutatorImports(
        { clientMutators: [makeMutator('zodParams')] },
        'export const listPets = () => fetch(url);',
      ),
    ).toBe("import { zodParams } from '../mutators/zodParams';\n");
  });

  it('deduplicates a shared default import across clientMutators and optional mutators (#5154)', () => {
    const sharedDefault = {
      ...makeMutator('paramsFilterMutator'),
      path: './identity',
      default: true,
    };

    expect(
      generateTargetMutatorImports(
        {
          clientMutators: [sharedDefault],
          paramsFilter: [sharedDefault],
        },
        'export const listPets = (params: unknown) => paramsFilterMutator(params);',
      ),
    ).toBe("import paramsFilterMutator from './identity';\n");
  });
});

describe('rebaseRelativeImportPaths', () => {
  it('rebases relative specifiers and keeps their own suffix', () => {
    const dirname = path.resolve('/project/out');
    const importerPath = path.join(dirname, 'items', 'get-item.schemas.gen.ts');
    expect(
      rebaseRelativeImportPaths(
        [
          { name: 'DateTime', importPath: './datetime' },
          { name: 'parseDateTime', importPath: './datetime.js' },
          { name: 'execute', importPath: './runtime.gen' },
          { name: 'Shared', importPath: '../shared/types' },
          { name: 'z', importPath: 'zod' },
          { name: 'Pet' },
        ],
        { dirname, importerPath },
      ),
    ).toEqual([
      { name: 'DateTime', importPath: '../datetime' },
      { name: 'parseDateTime', importPath: '../datetime.js' },
      { name: 'execute', importPath: '../runtime.gen' },
      { name: 'Shared', importPath: '../../shared/types' },
      { name: 'z', importPath: 'zod' },
      { name: 'Pet' },
    ]);
  });
});

describe('generateInlineModelImports', () => {
  const schemas = [
    {
      name: 'Model',
      model: '',
      imports: [{ name: 'DateTime', importPath: './datetime' }],
    },
  ] as GeneratorSchema[];
  const imports = (models: string) =>
    generateInlineModelImports(schemas, models).trim();

  it('ignores the name in comments, strings and property keys (#4739)', () => {
    expect(
      imports(
        [
          '/** Shown as a DateTime */',
          'export interface Owner {',
          '  // DateTime',
          '  DateTime?: "DateTime";',
          "  readonly DateTime: 'a // DateTime';",
          '}',
          'export const Birthday = { DateTime: 1, b: 2 } as const;',
        ].join('\n'),
      ),
    ).toBe('');
  });

  it('keeps the name where it is referenced', () => {
    const expected = "import type { DateTime } from './datetime';";
    for (const models of [
      'export interface Item { createdAt: DateTime }',
      'export type Item = { a?: string; createdAt?: DateTime | null };',
      'export type Pick = Flag extends true ? DateTime : string;',
      'export type Key = `at-${DateTime}`;',
    ]) {
      expect(imports(models), models).toBe(expected);
    }
  });
});
