import { describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../test-utils/typescript';
import { getOrvalGeneratedTypes } from './types';

describe('getOrvalGeneratedTypes', () => {
  // [useReadonlyArrays, strict]
  const modes = [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ];

  // A multipart body with a readOnly field, as an upload schema often has
  const uploadSource = (
    useReadonlyArrays: boolean,
  ) => `${getOrvalGeneratedTypes(useReadonlyArrays)}
export interface Upload {
  readonly id?: number;
  file: Blob | File;
}

export const toFormData = (upload: NonReadonly<Upload>) => {
  const formData = new FormData();
  formData.append('file', upload.file);
  return formData;
};
`;

  it.each(modes)(
    'keeps a Blob or File value of a NonReadonly body (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      expect(
        typeCheck(
          { 'index.ts': uploadSource(useReadonlyArrays) },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );
  it.each(modes)(
    'keeps array methods and item types on a NonReadonly body (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const arrayType = useReadonlyArrays ? 'readonly Blob[]' : 'Blob[]';
      const tagArrayType = useReadonlyArrays ? 'readonly string[]' : 'string[]';
      const itemArrayType = useReadonlyArrays ? 'readonly Item[]' : 'Item[]';
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export interface Item {
  readonly id: number;
  label: string;
}

export interface Upload {
  readonly id?: number;
  files: ${arrayType};
  tags: ${tagArrayType};
  items: ${itemArrayType};
}

export const toFormData = (upload: NonReadonly<Upload>) => {
  const formData = new FormData();
  upload.files.forEach((file) => formData.append('files', file));
  upload.tags.forEach((tag) => formData.append('tags', tag));
  const labels: string[] = upload.items.map((item) => item.label);
  return { formData, labels };
};

export const validUpload: NonReadonly<Upload> = {
  files: [new Blob(['a'])],
  tags: ['photo'],
  items: [{ label: 'cover' }],
};
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);

      const readonlyRejectedSource = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export interface Item {
  readonly id: number;
  label: string;
}

export interface Upload {
  readonly id: number;
  items: ${itemArrayType};
}

export const invalidTopLevel: NonReadonly<Upload> = {
  // @ts-expect-error readOnly top-level property must be stripped
  id: 1,
  items: [{ label: 'cover' }],
};

export const invalidNestedItem: NonReadonly<Upload> = {
  items: [
    {
      // @ts-expect-error readOnly property inside array item must be stripped
      id: 2,
      label: 'cover',
    },
  ],
};
`;
      expect(
        typeCheck(
          { 'index.ts': readonlyRejectedSource },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );

  it.each(modes)(
    'preserves recursive arrays and tuples in NonReadonly without TS2589 (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const recursiveDecl = useReadonlyArrays
        ? 'type RecursiveArray = readonly RecursiveArray[];'
        : 'type RecursiveArray = RecursiveArray[];';
      const fixedTuple = useReadonlyArrays
        ? 'readonly [string, Item]'
        : '[string, Item]';
      const openTuple = useReadonlyArrays
        ? 'readonly [string, ...Item[]]'
        : '[string, ...Item[]]';
      const optionalOpenTuple = useReadonlyArrays
        ? 'readonly [Item?, ...string[]]'
        : '[Item?, ...string[]]';
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
${recursiveDecl}
export interface Item {
  readonly id: number;
  label: string;
}

export interface Upload {
  readonly id: number;
  nested: RecursiveArray;
  fixed: ${fixedTuple};
  open: ${openTuple};
  optionalOpen: ${optionalOpenTuple};
}

export const inspect = (body: NonReadonly<Upload>) => {
  const first = body.nested[0];
  const head: string = body.fixed[0];
  const label: string = body.fixed[1].label;
  const openHead: string = body.open[0];
  const openRest: { label: string } | undefined = body.open[1];
  const optHead: { label: string } | undefined = body.optionalOpen[0];
  const optRest: string | undefined = body.optionalOpen[1];
  return { first, head, label, openHead, openRest, optHead, optRest };
};

export const badOpenTuple: NonReadonly<Upload>['open'] = [
  // @ts-expect-error open tuple keeps its leading string slot
  { label: 'not-a-string' },
];

export const badOptionalOpenTuple: NonReadonly<Upload>['optionalOpen'] = [
  // @ts-expect-error optional leading tuple slot stays typed as Item | undefined
  'wrong-head',
];
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );

  it.each(modes)(
    'keeps Blob intact inside NonReadonly unions (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export interface Meta {
  readonly id: number;
  url: string;
}

export const handlePayload = (payload: NonReadonly<Blob | Meta>) => {
  if (payload instanceof Blob) {
    const size: number = payload.size;
    return size;
  }
  const url: string = payload.url;
  return url;
};
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );
  it.each(modes)(
    'strips readOnly properties behind optional and nullable properties (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const boardArrayType = useReadonlyArrays ? 'readonly Board[]' : 'Board[]';
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export interface Board {
  id: number;
  readonly deleted: boolean;
}

export interface Alert {
  boards?: ${boardArrayType};
  owner?: Board;
  fallback: Board | null;
}

export const valid: NonReadonly<Alert> = {
  boards: [{ id: 1 }],
  owner: { id: 2 },
  fallback: null,
};

export const omitted: NonReadonly<Alert> = { fallback: { id: 3 } };

export const invalid: NonReadonly<Alert> = {
  // @ts-expect-error readOnly property behind an optional object must be stripped
  owner: { id: 2, deleted: false },
  fallback: null,
};
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );

  it.each(modes)(
    'keeps unknown and any values in a NonReadonly body (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const mapArrayType = useReadonlyArrays
        ? 'readonly FreeForm[]'
        : 'FreeForm[]';
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export type FreeForm = { [key: string]: unknown };

export interface Board {
  readonly deleted: boolean;
  meta: { value: unknown };
}

export interface Payload {
  readonly id?: number;
  items?: ${mapArrayType};
  required: FreeForm;
  optional?: FreeForm;
  nullable: FreeForm | null;
  plain: unknown;
  maybe?: unknown;
  loose: any;
  board?: Board;
}

export const toBody = (payload: Payload): NonReadonly<Payload> => payload;

export const fromBody = (body: NonReadonly<Payload>) => {
  const items: Payload['items'] = body.items;
  const required: Payload['required'] = body.required;
  const optional: Payload['optional'] = body.optional;
  const nullable: Payload['nullable'] = body.nullable;
  const maybe: Payload['maybe'] = body.maybe;
  const meta: Board['meta'] | undefined = body.board?.meta;
  return {
    items,
    required,
    optional,
    nullable,
    maybe,
    meta,
  };
};

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
export const exact: [
  Equal<NonReadonly<Payload>['loose'], Payload['loose']>,
  Equal<NonReadonly<Payload>['plain'], Payload['plain']>,
] = [true, true];

export const invalid: NonReadonly<Payload>['board'] = {
  // @ts-expect-error readOnly property behind an optional object must be stripped
  deleted: false,
  meta: { value: 1 },
};
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );

  it.each(modes)(
    'strips readOnly properties behind optional-only interfaces (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export interface Board {
  readonly id: number;
  name: string;
}

export interface Child {
  board?: Board;
}

export interface Parent {
  child: Child;
}

export interface OptionalParent {
  child?: Child;
}

export const body: NonReadonly<Parent> = { child: { board: { name: 'new' } } };
export const optionalBody: NonReadonly<OptionalParent> = {
  child: { board: { name: 'new' } },
};

export const invalid: NonReadonly<Parent> = {
  child: {
    board: {
      // @ts-expect-error readOnly property behind an optional-only interface must be stripped
      id: 1,
      name: 'new',
    },
  },
};

export const invalidOptional: NonReadonly<OptionalParent> = {
  child: {
    board: {
      // @ts-expect-error readOnly property behind an optional-only interface must be stripped
      id: 1,
      name: 'new',
    },
  },
};
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );

  it.each(modes)(
    'strips readOnly properties from mixed unions in NonReadonly (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const boardArrayType = useReadonlyArrays ? 'readonly Board[]' : 'Board[]';
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export interface Board {
  readonly id: number;
  name: string;
}

export interface Payload {
  plain: string | Board;
  optional?: string | Board;
  nullable: string | Board | null;
  optionalNullable?: string | Board | null;
  list: string | ${boardArrayType};
  file: Blob | Board;
  flag: boolean | Board;
}

export const toBody = (payload: Payload): NonReadonly<Payload> => payload;

export const objects: NonReadonly<Payload> = {
  plain: { name: 'a' },
  optional: { name: 'a' },
  nullable: { name: 'a' },
  optionalNullable: { name: 'a' },
  list: [{ name: 'a' }],
  file: { name: 'a' },
  flag: { name: 'a' },
};

export const others: NonReadonly<Payload> = {
  plain: 'a',
  optional: 'a',
  nullable: null,
  optionalNullable: null,
  list: 'a',
  file: new Blob(['a']),
  flag: true,
};

export const invalid: NonReadonly<Payload> = {
  plain: {
    // @ts-expect-error readOnly property in a mixed union must be stripped
    id: 1,
    name: 'a',
  },
  optional: {
    // @ts-expect-error readOnly property in an optional mixed union must be stripped
    id: 1,
    name: 'a',
  },
  nullable: {
    // @ts-expect-error readOnly property in a nullable mixed union must be stripped
    id: 1,
    name: 'a',
  },
  optionalNullable: {
    // @ts-expect-error readOnly property in an optional nullable mixed union must be stripped
    id: 1,
    name: 'a',
  },
  list: [
    {
      // @ts-expect-error readOnly property in an array union member must be stripped
      id: 1,
      name: 'a',
    },
  ],
  file: {
    // @ts-expect-error readOnly property in a Blob union must be stripped
    id: 1,
    name: 'a',
  },
  flag: {
    // @ts-expect-error readOnly property in a boolean union must be stripped
    id: 1,
    name: 'a',
  },
};
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );

  it.each(modes)(
    'handles recursive types in NonReadonly without TS2589 (useReadonlyArrays: %s, strict: %s)',
    (useReadonlyArrays, strict) => {
      const jsonArrayType = useReadonlyArrays ? 'readonly Json[]' : 'Json[]';
      const treeArrayType = useReadonlyArrays ? 'readonly Tree[]' : 'Tree[]';
      const source = `${getOrvalGeneratedTypes(useReadonlyArrays)}
export type Json =
  | string
  | number
  | boolean
  | null
  | ${jsonArrayType}
  | { [k: string]: Json };

export interface Tree {
  readonly id: number;
  parent?: Tree | string | null;
  kids?: ${treeArrayType};
  json: Json;
}

export const toBody = (tree: Tree): NonReadonly<Tree> => tree;
export const toJson = (body: NonReadonly<Tree>): Json => body.json;

export const body: NonReadonly<Tree> = {
  json: { a: [1, { b: null }] },
  parent: { json: 1 },
  kids: [{ json: 'a', parent: 'root' }],
};
`;
      expect(
        typeCheck(
          { 'index.ts': source },
          {
            compilerOptions: {
              strict,
              target: 'es2022',
              lib: ['es2022', 'dom'],
              skipLibCheck: true,
            },
          },
        ),
      ).toEqual([]);
    },
  );
});
