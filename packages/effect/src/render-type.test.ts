import { describe, expect, it } from 'vite-plus/test';

import type { EffectValidationSchemaDefinition } from '.';
import { renderEffectType } from './render-type';

type Definition = EffectValidationSchemaDefinition;
type RenderTypeOptions = Parameters<typeof renderEffectType>[1];

const def = (...functions: [string, unknown][]): Definition => ({
  functions,
  consts: [],
});

const options: RenderTypeOptions = {
  direction: 'type',
  exactOptional: false,
  isEffectV4: true,
  declared: new Map([['Node', 'NodeEncoded']]),
};

const render = (
  definition: Definition,
  overrides: Partial<RenderTypeOptions> = {},
) => renderEffectType(definition, { ...options, ...overrides });

describe('renderEffectType', () => {
  it('reads a declared constant by name and another off its constant', () => {
    const node = def(['ref', 'Node']);
    const leaf = def(['ref', 'Leaf']);
    expect(render(node)).toBe('Node');
    expect(render(node, { direction: 'encoded' })).toBe('NodeEncoded');
    expect(render(leaf)).toBe('S.Schema.Type<typeof Leaf>');
    expect(render(leaf, { direction: 'encoded' })).toBe(
      'S.Codec.Encoded<typeof Leaf>',
    );
    expect(render(leaf, { direction: 'encoded', isEffectV4: false })).toBe(
      'S.Schema.Encoded<typeof Leaf>',
    );
  });

  it('reads a formatSchema expression off its constant, or as unknown', () => {
    expect(render(def(['formatSchema', 'Mod.Dayjs']))).toBe(
      'S.Schema.Type<typeof Mod.Dayjs>',
    );
    expect(render(def(['formatSchema', 'make()']))).toBe('unknown');
  });

  it('types a date by direction', () => {
    expect(render(def(['date', undefined]))).toBe('Date');
    expect(render(def(['date', undefined]), { direction: 'encoded' })).toBe(
      'string',
    );
  });

  it('types unions, intersections and open objects', () => {
    const a = def(['string', undefined]);
    const b = def(['null', undefined]);
    expect(render(def(['oneOf', [a, b]]))).toBe('string | null');
    expect(
      render(def(['allOf', [def(['oneOf', [a, b]]), def(['oneOf', [a, b]])]]), {
        isEffectV4: false,
      }),
    ).toBe('(string | null) & (string | null)');
    expect(render(def(['looseObject', {}]))).toBe(
      '{} & { readonly [x: string]: unknown }',
    );
    expect(render(def(['oneOf', []]))).toBe('never');
  });

  it('lets a later allOf member replace a key of an earlier one on Effect 4', () => {
    const member = (type: string) =>
      def(['object', { tag: def([type, undefined]) }]);
    const members = [member('string'), member('null')];
    expect(render(def(['allOf', members]))).toBe('{ readonly "tag": null }');
    expect(render(def(['allOf', members]), { isEffectV4: false })).toBe(
      '{ readonly "tag": string } & { readonly "tag": null }',
    );
  });

  it('lets a later allOf member replace a key of an earlier one when Effect 3 merges members', () => {
    const member = (type: string) =>
      def(['object', { tag: def([type, undefined]) }]);
    expect(
      render(def(['allOf', [member('string'), member('null')]]), {
        isEffectV4: false,
        mergesMembers: true,
      }),
    ).toBe('{ readonly "tag": null }');
  });

  it('merges each alternative of an allOf union', () => {
    const object = (key: string) =>
      def(['object', { [key]: def(['string', undefined]) }]);
    const union = def(['oneOf', [object('a'), object('b')]]);
    expect(render(def(['allOf', [union, object('c')]]))).toBe(
      '{ readonly "a": string; readonly "c": string } | { readonly "b": string; readonly "c": string }',
    );
  });

  it('leaves an allOf member that constrains nothing out of the type', () => {
    const nullable = def(['object', {}], ['nullable', undefined]);
    const members = [nullable, def(['unknown', undefined])];
    for (const isEffectV4 of [true, false]) {
      expect(render(def(['allOf', members]), { isEffectV4 })).toBe('{} | null');
    }
  });

  it('types no null for an allOf with a member that checks a string const', () => {
    const nullable = def(['object', {}], ['nullable', undefined]);
    const constant = def(
      ['allOf', [def(['unknown', undefined])]],
      ['check', { keys: false, code: () => 'true', assertion: 'const' }],
    );
    const union = def([
      'anyOf',
      [constant, def(['object', { b: def(['string', undefined]) }])],
    ]);
    expect(render(def(['allOf', [nullable, union]]))).not.toContain('null');
  });

  it('types no null for an allOf once any member rejects it', () => {
    const string = def(['string', undefined]);
    const nullable = def(['string', undefined], ['nullable', undefined]);
    const union = def(['oneOf', [string, def(['null', undefined])]]);
    const constant = def([
      'check',
      { keys: false, code: () => 'true', assertion: 'const' },
    ]);
    for (const members of [
      [nullable, constant],
      [union, string],
      [def(['allOf', [nullable, constant]]), nullable],
    ]) {
      for (const isEffectV4 of [true, false]) {
        expect(render(def(['allOf', members]), { isEffectV4 })).not.toContain(
          'null',
        );
      }
    }
  });

  describe('an allOf that merges open and nullable members on Effect 4', () => {
    const field = (type = 'string') => def([type, undefined]);
    const object = (fields: Record<string, Definition>) =>
      def(['object', fields]);
    const loose = (fields: Record<string, Definition> = {}) =>
      def(['looseObject', fields]);
    const open = '{ readonly [x: string]: unknown }';

    it('keeps the keys of the members before an open one', () => {
      const pure = def(['additionalProperties', def(['unknown', undefined])]);
      for (const member of [loose(), pure]) {
        expect(render(def(['allOf', [object({ a: field() }), member]]))).toBe(
          `{ readonly "a": string } & ${open}`,
        );
      }
    });

    it('keeps the keys of an open member that others follow', () => {
      expect(
        render(
          def(['allOf', [loose({ a: field() }), object({ kids: field() })]]),
        ),
      ).toBe(`{ readonly "a": string; readonly "kids": string } & ${open}`);
    });

    it('adds the open signature once', () => {
      expect(
        render(def(['allOf', [loose({ a: field() }), loose({ b: field() })]])),
      ).toBe(`{ readonly "a": string; readonly "b": string } & ${open}`);
    });

    it('leaves out the null of a member unless every member admits it', () => {
      const nullable = (fields: Record<string, Definition>) =>
        def(['object', fields], ['nullable', undefined]);
      expect(
        render(
          def([
            'allOf',
            [nullable({ id: field() }), object({ kids: field() })],
          ]),
        ),
      ).toBe('{ readonly "id": string; readonly "kids": string }');
      expect(
        render(
          def([
            'allOf',
            [nullable({ id: field() }), nullable({ kids: field() })],
          ]),
        ),
      ).toBe('{ readonly "id": string; readonly "kids": string } | null');
    });
  });

  it('types an array of never as the empty tuple', () => {
    expect(render(def(['array', def(['never', undefined])]))).toBe(
      'readonly []',
    );
    expect(render(def(['array', def(['enum', '[]'])]))).toBe(
      'ReadonlyArray<never>',
    );
  });

  it('types a default and an optional key by direction', () => {
    const fields = {
      size: def(['number', undefined], ['default', 'sizeDefault']),
      tag: def(['string', undefined], ['optional', undefined]),
      note: def(['string', undefined], ['nullish', undefined]),
    };
    expect(render(def(['object', fields]))).toBe(
      '{ readonly "size": number; readonly "tag"?: string | undefined; readonly "note"?: string | null | undefined }',
    );
    expect(render(def(['object', fields]), { direction: 'encoded' })).toBe(
      '{ readonly "size"?: number | undefined; readonly "tag"?: string | undefined; readonly "note"?: string | null | undefined }',
    );
    expect(render(def(['object', fields]), { exactOptional: true })).toContain(
      'readonly "tag"?: string;',
    );
  });

  it('types an optional item with undefined', () => {
    expect(
      render(
        def(['array', def(['string', undefined], ['optional', undefined])]),
      ),
    ).toBe('ReadonlyArray<string | undefined>');
  });
});
