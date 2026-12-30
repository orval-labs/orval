import { describe, expect, it } from 'vite-plus/test';

import { dropUnusedExports } from './unused-exports';

describe('dropUnusedExports', () => {
  it('looks for an aliased export by its alias', () => {
    const response = { name: 'HttpResponse', alias: 'AngularHttpResponse' };
    const dependencies = [
      { exports: [response, { name: 'HttpEvent' }], dependency: 'http' },
    ];

    expect(
      dropUnusedExports(dependencies, 'let a: AngularHttpResponse<string>;'),
    ).toEqual([{ exports: [response], dependency: 'http' }]);
    expect(dropUnusedExports(dependencies, 'let a: HttpResponse;')).toEqual([
      { exports: [], dependency: 'http' },
    ]);
  });
});
