import { describe, expect, it, vi } from 'vite-plus/test';

import { createTestGeneratorVerbOptions } from '../test-utils';
import type { GeneratorMutator } from '../types';
import {
  addDependency,
  generateDependencyImports,
  generateImports,
  generateMutatorImports,
  generateVerbImports,
} from './imports';

const makeMutator = (path: string): GeneratorMutator => ({
  name: 'customInstance',
  path,
  default: false,
  hasErrorType: false,
  errorTypeName: 'ErrorType',
  hasSecondArg: false,
  hasThirdArg: false,
  isHook: false,
});

describe('imports generator helpers', () => {
  describe('generateImports', () => {
    it('writes default imports', () => {
      expect(
        generateImports({
          imports: [
            { name: 'dayjs', importPath: 'dayjs', default: true, values: true },
            { name: 'Big', importPath: 'big.js', default: true },
          ],
        }),
      ).toBe(
        ["import type Big from 'big.js';", "import dayjs from 'dayjs';"].join(
          '\n',
        ),
      );
    });
  });

  describe('generateVerbImports', () => {
    it('aliases a Zod schema named "Error" when it is required as a runtime value', () => {
      const verbOptions = createTestGeneratorVerbOptions({
        response: {
          imports: [{ name: 'Error', values: true }],
        },
        body: {
          imports: [],
        },
      });

      const result = generateVerbImports(verbOptions);

      expect(result).toContainEqual({ name: 'Error', values: undefined });
      expect(result).toContainEqual({
        name: 'Error',
        alias: 'ErrorSchema',
        values: true,
      });
    });

    it('uses a custom errorAlias when ErrorSchema would collide (#4975)', () => {
      const verbOptions = createTestGeneratorVerbOptions({
        response: {
          imports: [{ name: 'Error', values: true }],
        },
        body: {
          imports: [],
        },
      });

      const result = generateVerbImports(verbOptions, 'ErrorSchema2');

      expect(result).toContainEqual({ name: 'Error', values: undefined });
      expect(result).toContainEqual({
        name: 'Error',
        alias: 'ErrorSchema2',
        values: true,
      });
    });

    it('does not re-alias Error when it already has an alias or is type-only', () => {
      const verbOptions = createTestGeneratorVerbOptions({
        response: {
          imports: [
            { name: 'Error', alias: 'ApiError', values: true },
            { name: 'Error' },
          ],
        },
        body: {
          imports: [],
        },
      });

      const result = generateVerbImports(verbOptions);

      expect(result).toHaveLength(2);
      expect(result).toContainEqual({
        name: 'Error',
        alias: 'ApiError',
        values: true,
      });
      expect(result).toContainEqual({ name: 'Error' });
    });
  });

  describe('addDependency', () => {
    it('emits both value + type imports when the same symbol is imported under a different alias', () => {
      const implementation = `
const x = ErrorSchema.parse({});
export type MyError = Error;
`;

      const dep = addDependency({
        implementation,
        dependency: '../models',
        projectName: undefined,
        hasSchemaDir: true,
        isAllowSyntheticDefaultImports: true,
        exports: [
          { name: 'Error', alias: 'ErrorSchema', values: true },
          { name: 'Error' },
        ],
      });

      expect(dep).toBe(
        "import {\n  Error as ErrorSchema\n} from '../models';\n" +
          "import type {\n  Error\n} from '../models';\n",
      );
    });

    it('does not emit an empty type-only import when all types are already covered by value imports', () => {
      const implementation = 'const status = MyEnum.Active;';

      const dep = addDependency({
        implementation,
        dependency: './types',
        projectName: undefined,
        hasSchemaDir: true,
        isAllowSyntheticDefaultImports: true,
        exports: [{ name: 'MyEnum', values: true }],
      });

      expect(dep).toBe("import {\n  MyEnum\n} from './types';\n");
      expect(dep).not.toContain('import type');
    });

    it('does not emit an empty type-only import when enum $ref types are filtered out by value imports', () => {
      const implementation = 'const val = MyEnum.Foo;';

      const dep = addDependency({
        implementation,
        dependency: './types',
        projectName: undefined,
        hasSchemaDir: true,
        isAllowSyntheticDefaultImports: true,
        exports: [{ name: 'MyEnum', values: true }, { name: 'MyEnum' }],
      });

      // Should only have the value import, not an empty "import type  from './types';"
      expect(dep).toBe("import {\n  MyEnum\n} from './types';\n");
      expect(dep).not.toMatch(/import type\s+from/);
    });

    it('escapes regex metacharacters when matching referenced imports', () => {
      const dep = addDependency({
        implementation: 'const value = schema$Value.parse(data);',
        dependency: '../models',
        projectName: undefined,
        hasSchemaDir: true,
        isAllowSyntheticDefaultImports: true,
        exports: [{ name: 'schema$Value', values: true }],
      });

      expect(dep).toBe("import {\n  schema$Value\n} from '../models';\n");
    });

    it('does not add an import when the name only appears inside another identifier', () => {
      const dep = addDependency({
        implementation: 'const value = MySchemaExtra.parse(data);',
        dependency: '../models',
        projectName: undefined,
        hasSchemaDir: true,
        isAllowSyntheticDefaultImports: true,
        exports: [{ name: 'MySchema', values: true }],
      });

      expect(dep).toBeUndefined();
    });

    // Regression for #3695: an aliased import is referenced by its alias only
    // (rendered `name as alias`), so a bare occurrence of the pre-alias name in
    // generated code (e.g. a path param `z` colliding with `z as zod`) must not
    // pull the dependency in.
    it('does not add an aliased import when only its pre-alias name appears', () => {
      const dep = addDependency({
        implementation: 'export const getUrl = (z: string) => `/${z}`;',
        dependency: 'zod',
        projectName: undefined,
        hasSchemaDir: true,
        isAllowSyntheticDefaultImports: true,
        exports: [{ name: 'z', alias: 'zod', values: true }],
      });

      expect(dep).toBeUndefined();
    });

    it('adds an aliased import when its alias appears', () => {
      const dep = addDependency({
        implementation: 'const schema = zod.string();',
        dependency: 'zod',
        projectName: undefined,
        hasSchemaDir: true,
        isAllowSyntheticDefaultImports: true,
        exports: [{ name: 'z', alias: 'zod', values: true }],
      });

      expect(dep).toBe("import {\n  z as zod\n} from 'zod';\n");
    });
  });

  describe('generateDependencyImports', () => {
    it('indexes referenced identifiers once for all dependency groups', () => {
      const matchAll = vi.spyOn(String.prototype, 'matchAll');

      try {
        const result = generateDependencyImports(
          'const foo = Foo.parse(data); const bar = Bar.parse(data);',
          [
            {
              dependency: 'foo',
              exports: [{ name: 'Foo', values: true }],
            },
            {
              dependency: 'bar',
              exports: [{ name: 'Bar', values: true }],
            },
          ],
          undefined,
          true,
          true,
        );

        expect(result).toContain("{\n  Foo\n} from 'foo';");
        expect(result).toContain("{\n  Bar\n} from 'bar';");
        expect(matchAll).toHaveBeenCalledTimes(1);
      } finally {
        matchAll.mockRestore();
      }
    });

    it('writes one value and one type import per module', () => {
      const result = generateDependencyImports(
        'const a: HttpContext = c; new HttpClient(); x instanceof HttpHeaders; let r: AngularHttpResponse<T>; let p: Pet;',
        [
          {
            dependency: '@angular/common/http',
            exports: [
              { name: 'HttpClient', values: true },
              { name: 'HttpContext' },
            ],
          },
          { dependency: '../model', exports: [{ name: 'Pet' }] },
          {
            dependency: '@angular/common/http',
            exports: [
              { name: 'HttpHeaders', values: true },
              { name: 'HttpResponse', alias: 'AngularHttpResponse' },
            ],
          },
        ],
        undefined,
        true,
        true,
      );

      expect(result.match(/from '@angular\/common\/http'/g)).toHaveLength(2);
      expect(result).toContain(
        "import {\n  HttpClient,\n  HttpHeaders\n} from '@angular/common/http';\nimport type {\n  HttpContext,\n  HttpResponse as AngularHttpResponse\n} from '@angular/common/http';",
      );
    });

    it('keeps a second default import of a module in its own statement', () => {
      const result = generateDependencyImports(
        'Foo(); Bar();',
        [
          {
            dependency: 'lib',
            exports: [{ name: 'Foo', default: true, values: true }],
          },
          {
            dependency: 'lib',
            exports: [{ name: 'Bar', default: true, values: true }],
          },
        ],
        undefined,
        true,
        true,
      );

      expect(result).toContain("import Foo from 'lib';");
      expect(result).toContain("import Bar from 'lib';");
    });

    it('keeps a type-only default import apart from named type imports', () => {
      const result = generateDependencyImports(
        'let a: Foo; let b: Bar;',
        [
          { dependency: 'lib', exports: [{ name: 'Foo', default: true }] },
          { dependency: 'lib', exports: [{ name: 'Bar' }] },
        ],
        undefined,
        true,
        true,
      );

      expect(result).toContain("import type Foo from 'lib';");
      expect(result).toContain("import type {\n  Bar\n} from 'lib';");
      expect(result).not.toContain('Foo,');
    });

    it('splits a type-only default and named types from one entry', () => {
      const result = generateDependencyImports(
        'let a: Foo; let b: Bar;',
        [
          {
            dependency: 'lib',
            exports: [{ name: 'Foo', default: true }, { name: 'Bar' }],
          },
        ],
        undefined,
        true,
        true,
      );

      expect(result.trimEnd()).toBe(
        "import type Foo from 'lib';\nimport type {\n  Bar\n} from 'lib';",
      );
    });

    it('binds an aliased default import under its alias', () => {
      const result = generateDependencyImports(
        'new Client(); let b: Bar;',
        [
          {
            dependency: 'lib',
            exports: [
              { name: 'Foo', alias: 'Client', default: true, values: true },
            ],
          },
          {
            dependency: 'types-lib',
            exports: [
              { name: 'Foo', alias: 'Bar', default: true },
              { name: 'Baz' },
            ],
          },
        ],
        undefined,
        true,
        true,
      );

      expect(result).toContain("import Client from 'lib';");
      expect(result).toContain("import type Bar from 'types-lib';");
      expect(result).not.toMatch(/import (type )?Foo/);
    });

    it('does not import names that appear only in a URL, comment or string', () => {
      const result = generateDependencyImports(
        [
          '// map computed Signal',
          "export const get = () => fetch('/HttpParams/HttpContext/map');",
          'export const label = "computed Signal";',
          'export const path = `/computed/${id}`;',
        ].join('\n'),
        [
          {
            dependency: '@angular/common/http',
            exports: [{ name: 'HttpParams' }, { name: 'HttpContext' }],
          },
          { dependency: 'rxjs', exports: [{ name: 'map', values: true }] },
          {
            dependency: 'vue',
            exports: [{ name: 'computed', values: true }, { name: 'Signal' }],
          },
        ],
        undefined,
        true,
        true,
      );

      expect(result).toBe('');
    });

    it('imports a name used in a template expression', () => {
      const result = generateDependencyImports(
        'export const get = (id: string) => `/pets/${encode(id)}`;',
        [
          {
            dependency: './encode',
            exports: [{ name: 'encode', values: true }],
          },
        ],
        undefined,
        true,
        true,
      );

      expect(result).toContain("from './encode'");
    });

    it('imports a name used after a regex literal in a for-of head', () => {
      const result = generateDependencyImports(
        'for (const x of /["]/.source) { Foo(); } const re = /"/;',
        [{ dependency: './foo', exports: [{ name: 'Foo', values: true }] }],
        undefined,
        true,
        true,
      );

      expect(result).toContain("from './foo'");
    });

    it('binds a default import with an empty alias under its name', () => {
      const result = generateDependencyImports(
        'new Foo();',
        [
          {
            dependency: 'lib',
            exports: [{ name: 'Foo', alias: '', default: true, values: true }],
          },
        ],
        undefined,
        true,
        true,
      );

      expect(result).toContain("import Foo from 'lib';");
    });

    // A name after a dot is a property of the object on its left, never the
    // imported binding: code that really uses an import names it bare
    // somewhere. Reading a member name as a reference kept imports alive that
    // nothing used (#4143).
    describe('member names are not references', () => {
      const importMap = (implementation: string) =>
        generateDependencyImports(
          implementation,
          [{ dependency: 'rxjs', exports: [{ name: 'map', values: true }] }],
          undefined,
          true,
          true,
        );

      it('does not import a name used only as a method call', () => {
        expect(importMap('const out = items.map((item) => item);')).toBe('');
      });

      it('does not import a name used only through optional chaining', () => {
        expect(importMap('const out = items?.map((item) => item);')).toBe('');
      });

      it('does not import a name reached across a line break', () => {
        expect(importMap('const out = items\n  .map((item) => item);')).toBe(
          '',
        );
      });

      it('does not import a name used only as a qualified type', () => {
        expect(importMap('let value: Operators.map;')).toBe('');
      });

      it('imports a name called bare', () => {
        expect(importMap('source.pipe(map((data) => data));')).toContain(
          "from 'rxjs'",
        );
      });

      it('imports a name used in shorthand', () => {
        expect(importMap('const operators = { map };')).toContain(
          "from 'rxjs'",
        );
      });

      it('imports a name that is spread, despite the leading dots', () => {
        // `...map` is a reference; the `.` in front of it belongs to the
        // spread token, not to a member access.
        expect(importMap('const all = [...map];')).toContain("from 'rxjs'");
      });

      it('imports a name that is both spread and a member elsewhere', () => {
        expect(
          importMap('const all = [...map, ...items.map(Number)];'),
        ).toContain("from 'rxjs'");
      });

      it('does not import a name read off a numeric literal', () => {
        // `1..map` is valid: the first dot ends the numeric literal `1.` and
        // the second is the member access. Only the third dot of `...map`
        // makes a preceding dot a spread token.
        expect(importMap('const out = 1..map;')).toBe('');
      });
    });
  });

  // `oneMore` is set only by the tags-split writer (split-tags-mode.ts),
  // where generated files live one directory deeper than the output root.
  describe('generateMutatorImports', () => {
    it('prepends ../ to a relative mutator path when oneMore is set', () => {
      const imports = generateMutatorImports({
        mutators: [makeMutator('../api/mutator/custom-instance')],
        oneMore: true,
      });

      expect(imports).toBe(
        "import { customInstance } from '../../api/mutator/custom-instance';\n",
      );
    });

    it('does not prepend ../ to a scoped package mutator path when oneMore is set', () => {
      const imports = generateMutatorImports({
        mutators: [makeMutator('@scope/axios')],
        oneMore: true,
      });

      expect(imports).toBe("import { customInstance } from '@scope/axios';\n");
    });

    it('does not prepend ../ to a bare package mutator path when oneMore is set', () => {
      const imports = generateMutatorImports({
        mutators: [makeMutator('axios')],
        oneMore: true,
      });

      expect(imports).toBe("import { customInstance } from 'axios';\n");
    });

    it('leaves a package mutator path untouched when oneMore is not set', () => {
      const imports = generateMutatorImports({
        mutators: [makeMutator('@scope/axios')],
      });

      expect(imports).toBe("import { customInstance } from '@scope/axios';\n");
    });

    it('skips a mutator the implementation does not reference', () => {
      const imports = generateMutatorImports({
        mutators: [makeMutator('@scope/axios')],
        implementation: 'export const listPets = () => fetch("/pets");',
      });

      expect(imports).toBe('');
    });

    it('matches the mutator name as a whole identifier', () => {
      const mutator = { ...makeMutator('@scope/axios'), name: 'custom' };

      expect(
        generateMutatorImports({
          mutators: [mutator],
          implementation: 'export const customizePet = () => custom();',
        }),
      ).toBe("import { custom } from '@scope/axios';\n");
      expect(
        generateMutatorImports({
          mutators: [mutator],
          implementation: 'export const customizePet = () => customizePet();',
        }),
      ).toBe('');
    });

    it('matches a mutator name that contains non-ASCII letters', () => {
      const mutator = { ...makeMutator('./serializer'), name: 'sérialiser' };

      expect(
        generateMutatorImports({
          mutators: [mutator],
          implementation:
            'export const getPets = (params) => sérialiser(params);',
        }),
      ).toBe("import { sérialiser } from './serializer';\n");
      expect(
        generateMutatorImports({
          mutators: [{ ...mutator, name: 'rialiser' }],
          implementation:
            'export const getPets = (params) => sérialiser(params);',
        }),
      ).toBe('');
    });

    it('emits an aliased import and matches the alias in implementation', () => {
      const named = {
        ...makeMutator('./helpers'),
        name: 'applyOrvalRequestExtension',
        localAlias: 'applyOrvalRequestExtension2',
      };
      const defaultMutator = {
        ...makeMutator('./default-helper'),
        name: 'applyOrvalRequestExtension',
        localAlias: 'applyOrvalRequestExtension2',
        default: true,
      };

      expect(
        generateMutatorImports({
          mutators: [named],
          implementation: 'applyOrvalRequestExtension2(req);',
        }),
      ).toBe(
        "import { applyOrvalRequestExtension as applyOrvalRequestExtension2 } from './helpers';\n",
      );
      expect(
        generateMutatorImports({
          mutators: [defaultMutator],
          implementation: 'applyOrvalRequestExtension2(req);',
        }),
      ).toBe("import applyOrvalRequestExtension2 from './default-helper';\n");
      expect(
        generateMutatorImports({
          mutators: [named],
          implementation: 'applyOrvalRequestExtension(req);',
        }),
      ).toBe('');
    });

    it('keeps mutators with the same name when their paths differ (#5154)', () => {
      const first = { ...makeMutator('./m/a'), name: 'customA' };
      const second = { ...makeMutator('./m/b'), name: 'customA' };

      expect(
        generateMutatorImports({
          mutators: [first, second],
          implementation: 'customA(req);',
        }),
      ).toBe(
        "import { customA } from './m/a';\nimport { customA } from './m/b';\n",
      );
    });

    it('deduplicates identical mutators from the same path (#5154)', () => {
      const first = { ...makeMutator('./m/a'), name: 'customA' };
      const duplicate = { ...makeMutator('./m/a'), name: 'customA' };

      expect(
        generateMutatorImports({
          mutators: [first, duplicate],
          implementation: 'customA(req);',
        }),
      ).toBe("import { customA } from './m/a';\n");
    });

    it('emits exportName as name when a colliding mutator is renamed (#5154)', () => {
      const first = { ...makeMutator('./m/a'), name: 'customA' };
      const aliased = {
        ...makeMutator('./m/b'),
        name: 'customA2',
        exportName: 'customA',
      };

      expect(
        generateMutatorImports({
          mutators: [first, aliased],
          implementation: 'customA(req); customA2(req);',
        }),
      ).toBe(
        "import { customA } from './m/a';\nimport { customA as customA2 } from './m/b';\n",
      );
    });

    it('keeps operation-specific ErrorType and BodyType imports for shared default mutators (#5154)', () => {
      const first = {
        ...makeMutator('./m/default'),
        name: 'customDefault',
        default: true,
        hasErrorType: true,
        errorTypeName: 'GetPetErrorType',
        bodyTypeName: 'GetPetBodyType',
      };
      const second = {
        ...makeMutator('./m/default'),
        name: 'customDefault',
        default: true,
        hasErrorType: true,
        errorTypeName: 'CreatePetErrorType',
        bodyTypeName: 'CreatePetBodyType',
      };

      expect(
        generateMutatorImports({
          mutators: [first, second],
          implementation:
            'customDefault<GetPetBodyType, GetPetErrorType>(); customDefault<CreatePetBodyType, CreatePetErrorType>();',
        }),
      ).toBe(
        "import customDefault from './m/default';\n" +
          "import type { ErrorType as GetPetErrorType , BodyType as GetPetBodyType } from './m/default';\n" +
          "import type { ErrorType as CreatePetErrorType , BodyType as CreatePetBodyType } from './m/default';\n",
      );
    });

    it('emits named ErrorType only once across colliding mutator files (#5154)', () => {
      const first = {
        ...makeMutator('./m/a'),
        name: 'customA',
        hasErrorType: true,
        errorTypeName: 'ErrorType',
      };
      const second = {
        ...makeMutator('./m/b'),
        name: 'customA2',
        exportName: 'customA',
        hasErrorType: true,
        errorTypeName: 'ErrorType',
      };

      expect(
        generateMutatorImports({
          mutators: [first, second],
          implementation: 'customA<ErrorType>(); customA2<ErrorType>();',
        }),
      ).toBe(
        "import { customA } from './m/a';\n" +
          "import type { ErrorType } from './m/a';\n" +
          "import { customA as customA2 } from './m/b';\n",
      );
    });
  });
});
