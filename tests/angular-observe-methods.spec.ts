import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { generate, type Options } from 'orval';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

const run = promisify(execFile);
const compile = async (config: string, ...args: string[]) => {
  try {
    await run(
      'bunx',
      ['tsc', '--project', path.join(scratch, config), ...args],
      { cwd: workspace },
    );
  } catch (error) {
    if (error && typeof error === 'object' && 'stdout' in error) {
      throw new Error(String(error.stdout), { cause: error });
    }
    throw error;
  }
};
const workspace = import.meta.dirname;
let scratch: string;

const angularOptions = {
  input: { target: './specifications/petstore.yaml' },
  output: {
    client: 'angular',
    headers: true,
    urlEncodeParameters: true,
    override: {
      angular: { observeMode: 'separate', observeOverloads: false },
      tags: { pets: { angular: { provideIn: 'root' } } },
      operations: {
        deletePetById: { angular: { observeMode: 'body' } },
        healthCheck: { requestOptions: false },
      },
    },
  },
} satisfies Options;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(workspace, '.tmp-model-checks-'));
  await generate(
    {
      ...angularOptions,
      output: {
        ...angularOptions.output,
        target: path.join(scratch, 'endpoints.ts'),
      },
    },
    workspace,
  );
  await generate(
    {
      ...angularOptions,
      output: {
        ...angularOptions.output,
        target: path.join(scratch, 'overloads.ts'),
        override: { angular: { observeMode: 'overloads' } },
      },
    },
    workspace,
  );
  await generate(
    {
      input: './specifications/form-data-optional-request.yaml',
      output: {
        client: 'angular',
        target: path.join(scratch, 'multipart.ts'),
        override: { angular: { observeMode: 'separate' } },
      },
    },
    workspace,
  );
  await generate(
    {
      input: './specifications/angular-zod-inline-array.yaml',
      output: {
        client: 'angular',
        target: path.join(scratch, 'validated.ts'),
        schemas: { path: path.join(scratch, 'models'), type: 'zod' },
        override: {
          angular: { observeMode: 'separate', runtimeValidation: true },
        },
      },
    },
    workspace,
  );
  await writeFile(
    path.join(scratch, 'runtime.tsconfig.json'),
    JSON.stringify({
      extends: '../tsconfig.json',
      include: [],
      files: ['endpoints.ts', 'multipart.ts', 'validated.ts'],
      compilerOptions: {
        outDir: './runtime',
        exactOptionalPropertyTypes: true,
      },
    }),
  );
  await compile('runtime.tsconfig.json');
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn<(...args: unknown[]) => void>(),
  delete: vi.fn(),
}));

vi.mock('@angular/core', () => ({
  Injectable:
    () =>
    <T>(target: T) =>
      target,
  inject: () => http,
}));

vi.mock('@angular/common/http', () => ({
  HttpClient: class {},
  HttpHeaders: class {},
}));

// The runtime tests load the compiled fixture from a temporary path. The type
// regression below separately checks the actual public method signatures.
const loadService = async (file: string) => {
  const generated: unknown = await import(path.join(scratch, 'runtime', file));
  if (
    !generated ||
    typeof generated !== 'object' ||
    !('SwaggerPetstoreService' in generated) ||
    typeof generated.SwaggerPetstoreService !== 'function'
  )
    throw new Error(`Generated service is missing from ${file}`);

  const service: unknown = Reflect.construct(
    generated.SwaggerPetstoreService,
    [],
  );
  if (!service || typeof service !== 'object')
    throw new Error('Expected an Angular service instance');
  return service;
};

const invoke = (service: object, name: string, ...args: unknown[]) => {
  const method: unknown = Reflect.get(service, name);
  if (typeof method !== 'function')
    throw new Error(`Generated method is missing: ${name}`);
  Reflect.apply(method, service, args);
};

describe('separate Angular observe methods', () => {
  it('typechecks mocks and independently typed observe methods', async () => {
    await writeFile(
      path.join(scratch, 'types.ts'),
      `import type { HttpEvent, HttpResponse } from '@angular/common/http';
import { type Observable, of } from 'rxjs';
import { expectTypeOf, vi } from 'vite-plus/test';

import type { Pet, SwaggerPetstoreService } from './endpoints';
import type { SwaggerPetstoreService as OverloadedService } from './overloads';

export function checkObserveMethodTypes(service: SwaggerPetstoreService, pet: Pet) {
  expectTypeOf<ReturnType<OverloadedService['showPetById']>>().toEqualTypeOf<
    Observable<HttpResponse<unknown>>
  >();
  vi.spyOn(service, 'showPetById').mockReturnValue(of(pet));
  expectTypeOf(service.showPetById('123')).toEqualTypeOf<Observable<Pet>>();
  expectTypeOf(service.showPetByIdEvent('123', { reportProgress: true })).toEqualTypeOf<
    Observable<HttpEvent<Pet>>
  >();
  expectTypeOf(service.showPetByIdResponse<{ owner: string }>('123')).toEqualTypeOf<
    Observable<HttpResponse<{ owner: string }>>
  >();
  expectTypeOf<{ observe: 'response' }>().not.toExtend<
    NonNullable<Parameters<typeof service.showPetByIdEvent>[1]>
  >();
}
`,
    );
    await writeFile(
      path.join(scratch, 'tsconfig.json'),
      JSON.stringify({
        extends: '../tsconfig.json',
        include: [],
        files: ['types.ts'],
        compilerOptions: { exactOptionalPropertyTypes: true },
      }),
    );
    await compile('tsconfig.json', '--noEmit');
  });

  it('pins the observe mode after caller options and encodes path parameters', async () => {
    const service = await loadService('endpoints.js');
    const expected = [
      ['body', 'showPetById'],
      ['events', 'showPetByIdEvent'],
      ['response', 'showPetByIdResponse'],
    ] as const;

    for (const [observe, method] of expected) {
      // A structurally compatible object can carry extra fields at runtime.
      const options = { reportProgress: true };
      Reflect.set(options, 'observe', 'unexpected');
      invoke(service, method, 'a/b', options);
      expect(http.get).toHaveBeenLastCalledWith(
        expect.stringContaining('/pets/a%2Fb'),
        { reportProgress: true, observe },
      );
    }
  });

  it('preserves body, query, header and credential options', async () => {
    const service = await loadService('endpoints.js');
    const body = { name: 'Fido', tag: 'dog' };

    invoke(
      service,
      'createPetsResponse',
      body,
      { sort: 'name', limit: '7' },
      { 'X-EXAMPLE': 'ONE' },
      {
        params: { extra: true },
        headers: { 'X-Token': 'test' },
        withCredentials: true,
      },
    );

    expect(http.post).toHaveBeenLastCalledWith(
      expect.stringContaining('/pets'),
      body,
      {
        observe: 'response',
        params: { sort: 'name', limit: '7', extra: true },
        headers: { 'X-EXAMPLE': 'ONE', 'X-Token': 'test' },
        withCredentials: true,
      },
    );
  });

  it('serializes an optional multipart body for the event and response methods', async () => {
    const service = await loadService('multipart.js');

    invoke(service, 'createPetsEvent', { name: 'Fido' });
    expect(http.post).toHaveBeenLastCalledWith('/pets', expect.any(FormData), {
      observe: 'events',
    });
    const [, body] = http.post.mock.lastCall ?? [];
    expect(body instanceof FormData && body.get('name')).toBe('Fido');

    invoke(service, 'createPetsResponse');
    expect(http.post).toHaveBeenLastCalledWith('/pets', undefined, {
      observe: 'response',
    });
  });

  it('handles text without request options and a body-only operation override', async () => {
    const service = await loadService('endpoints.js');
    invoke(service, 'healthCheckEvent');
    expect(http.get).toHaveBeenLastCalledWith(
      expect.stringContaining('/health'),
      {
        observe: 'events',
        responseType: 'text',
      },
    );

    invoke(service, 'deletePetById', '1');
    expect(http.delete).toHaveBeenLastCalledWith(
      expect.stringContaining('/pets/1'),
      {
        observe: 'body',
      },
    );
    expect(service).not.toHaveProperty('deletePetByIdResponse');
  });
});
