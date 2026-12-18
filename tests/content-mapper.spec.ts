import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vite-plus/test';

const run = promisify(execFile);

const SPEC = `openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths:
  /pets/{id}:
    get:
      operationId: getPet
      parameters:
        - { name: id, in: path, required: true, schema: { type: integer } }
      responses:
        '200':
          description: A pet
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Pet' }
components:
  schemas:
    Pet:
      type: object
      required: [id, name]
      properties:
        id: { type: integer }
        name: { type: string }
        tag: { $ref: './tag.yaml' }
`;

const scratchDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    scratchDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

// What a failed `tsc` run wrote to stdout, where it reports its errors.
const stdoutOf = (error: unknown): string =>
  typeof error === 'object' &&
  error !== null &&
  'stdout' in error &&
  typeof error.stdout === 'string'
    ? error.stdout
    : '';

/**
 * Write a project whose tsconfig registers Orval's content mapper, and whose
 * `main.ts` imports the types of `pets.openapi.yaml`. `orval` resolves to the
 * built package from this directory.
 */
const createProject = async ({
  main,
  output = { target: './gen/api.ts' },
  spec = SPEC,
}: {
  main: string;
  output?: Record<string, unknown>;
  spec?: string;
}): Promise<string> => {
  const dir = await mkdtemp(
    path.join(import.meta.dirname, '.tmp-content-mapper-'),
  );
  scratchDirs.push(dir);
  await writeFile(path.join(dir, 'pets.openapi.yaml'), spec);
  await writeFile(
    path.join(dir, 'tag.yaml'),
    'type: string\nenum: [cat, dog]\n',
  );
  await writeFile(
    path.join(dir, 'orval.config.mjs'),
    `export default ${JSON.stringify({
      pets: {
        input: {
          target: './pets.openapi.yaml',
          parserOptions: { externalRefs: { allow: ['./tag.yaml'] } },
        },
        output: { tsconfig: './tsconfig.json', ...output },
      },
    })};\n`,
  );
  await writeFile(
    path.join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022', 'dom'],
        types: [],
      },
      contentMappers: [{ package: 'orval' }],
      include: ['main.ts', 'gen/**/*.ts'],
    }),
  );
  await writeFile(path.join(dir, 'main.ts'), main);
  return dir;
};

const typecheck = async (
  dir: string,
): Promise<{ ok: boolean; output: string }> => {
  try {
    await run('bunx', ['tsc', '--project', dir, '--runExternalCode'], {
      cwd: dir,
    });
    return { ok: true, output: '' };
  } catch (error) {
    return { ok: false, output: stdoutOf(error) };
  }
};

describe('content mapper', () => {
  it('resolves the types imported from a spec', async () => {
    const dir = await createProject({
      main: `import type { Pet } from './pets.openapi.yaml';
export const pet: Pet = { id: 1, name: 'Rex', tag: 'dog' };
// @ts-expect-error A tag outside the enum is rejected.
export const bird: Pet = { id: 2, name: 'Tweety', tag: 'bird' };
`,
    });

    expect(await typecheck(dir)).toEqual({ ok: true, output: '' });
  });

  it('reports an error of the spec at its position', async () => {
    const dir = await createProject({
      main: `import type { Pet } from './pets.openapi.yaml';
export type { Pet };
`,
      spec: 'openapi: 3.1.0\ninfo: [\n  a: b: c\n',
    });

    const result = await typecheck(dir);

    expect(result.ok).toBe(false);
    expect(result.output).toContain(
      'pets.openapi.yaml(3,7): error orval1003: missed comma between flow collection entries',
    );
  });

  it('type checks a client that imports its models from the spec', async () => {
    const dir = await createProject({
      main: `import type { Pet } from './pets.openapi.yaml';
import { getPet } from './gen/api';
export const getName = async (): Promise<Pet['name']> =>
  (await getPet(1)).data.name;
`,
      output: {
        target: './gen/api.ts',
        client: 'fetch',
        contentMapper: { schemas: true },
      },
    });
    await run(
      'node',
      [
        path.join(import.meta.dirname, 'node_modules/orval/dist/bin/orval.mjs'),
        '--config',
        './orval.config.mjs',
      ],
      { cwd: dir },
    );

    expect(await typecheck(dir)).toEqual({ ok: true, output: '' });
  });
});
