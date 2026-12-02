import { describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../test-utils/typescript';
import { getOrvalGeneratedTypes } from './types';

describe('getOrvalGeneratedTypes', () => {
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

  it.each([false, true])(
    'keeps a Blob or File value of a NonReadonly body (useReadonlyArrays: %s)',
    (useReadonlyArrays) => {
      expect(
        typeCheck(
          { 'index.ts': uploadSource(useReadonlyArrays) },
          {
            compilerOptions: {
              strict: true,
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
