import { existsSync } from 'node:fs';
import {
  appendFile,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { execa } from 'execa';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vite-plus/test';

import pkg from '../../package.json';

const CLI = path.resolve(import.meta.dirname, '../..', pkg.bin.orval);

// The Windows runner in CI is many times slower than a laptop.
const RUN_TIMEOUT = 60_000;

const CONFIG = 'orval.config.mjs';
const CLIENT = path.join('src', 'api', 'pets.ts');
const MODEL = path.join('src', 'model', 'pet.ts');
const STALE = path.join('src', 'model', 'stale.ts');

const SPEC = {
  openapi: '3.2.0',
  info: { title: 'Pets', version: '1.0.0' },
  paths: {
    '/pets': {
      get: {
        operationId: 'listPets',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Pet' },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: { type: 'object', properties: { id: { type: 'string' } } },
    },
  },
};

const UNSUPPORTED_SPEC = {
  ...SPEC,
  paths: {
    '/pets': {
      get: {
        ...SPEC.paths['/pets'].get,
        parameters: [
          { name: 'session', in: 'cookie', schema: { type: 'string' } },
          {
            name: 'filter',
            in: 'querystring',
            content: {
              'application/x-www-form-urlencoded': {
                schema: { type: 'object' },
              },
            },
          },
        ],
      },
      additionalOperations: {
        COPY: {
          operationId: 'copyPets',
          responses: { '204': { description: 'Copied' } },
        },
      },
    },
  },
};

const project = (input: string) => ({
  input,
  output: {
    target: './src/api/pets.ts',
    schemas: './src/model',
    client: 'fetch',
  },
});

describe('built CLI', () => {
  let workspace: string;

  beforeAll(() => {
    if (!existsSync(CLI)) {
      throw new Error(
        `${CLI} does not exist. Run \`vp run -w build:release\` first.`,
      );
    }
  });

  beforeEach(async () => {
    workspace = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'orval-cli-')),
    );
    await writeJson('spec.json', SPEC);
    await writeConfig(CONFIG, { pets: project('./spec.json') });
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5 });
  });

  const writeJson = (file: string, value: unknown) =>
    writeFile(path.join(workspace, file), JSON.stringify(value));

  // A plain object: `orval` cannot be imported from the temp directory.
  const writeConfig = (file: string, config: unknown) =>
    writeFile(
      path.join(workspace, file),
      `export default ${JSON.stringify(config)};`,
    );

  const runCli = async (...args: string[]) => {
    const result = await execa(process.execPath, [CLI, ...args], {
      cwd: workspace,
      env: { NO_COLOR: '1', FORCE_COLOR: undefined, CI: undefined },
      stdin: 'ignore',
      reject: false,
      timeout: RUN_TIMEOUT,
    });
    // A run that timed out or was killed has no exit code.
    if (result.exitCode === undefined) throw result;
    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  };

  /** Every path in the workspace, with the content and mtime of each file. */
  const snapshot = async () => {
    const entries = await readdir(workspace, {
      recursive: true,
      withFileTypes: true,
    });
    return Object.fromEntries(
      await Promise.all(
        entries.map(async (entry) => {
          const file = path.join(entry.parentPath, entry.name);
          return [
            path.relative(workspace, file),
            entry.isDirectory()
              ? 'directory'
              : {
                  content: await readFile(file, 'utf8'),
                  mtime: (await stat(file)).mtimeMs,
                },
          ] as const;
        }),
      ),
    );
  };

  // The workspace has a valid config, so a run that ignores the bad option
  // generates files and fails the snapshot comparison.
  it.each([
    {
      name: 'an unknown option',
      args: ['--nope'],
      message: "unknown option '--nope'",
      beforeBanner: true,
    },
    {
      name: 'an unknown client',
      args: ['--client', 'nope'],
      message: /--client.*'nope' is invalid.*\bfetch\b/,
      beforeBanner: true,
    },
    {
      name: 'an unknown mode',
      args: ['--mode', 'nope'],
      message: /--mode.*'nope' is invalid.*\btags-split\b/,
      beforeBanner: true,
    },
    {
      name: '--config with --input',
      args: ['--config', CONFIG, '--input', 'spec.json'],
      message: /--input.*cannot be used with.*--config/,
      beforeBanner: true,
    },
    {
      name: '--outdated with --watch',
      args: ['--outdated', '--watch'],
      message: /--outdated.*cannot be used with.*--watch/,
      beforeBanner: true,
    },
    {
      name: 'an unknown project',
      args: ['--project', 'pets', 'nope'],
      message: /^🛑 Project not found in config: nope$/m,
      beforeBanner: false,
    },
    {
      name: 'a missing config file',
      args: ['--config', 'nope.config.mjs'],
      message: /^🛑 Config file nope\.config\.mjs does not exist$/,
      beforeBanner: true,
    },
    {
      name: 'a missing spec in --input',
      args: ['--input', 'nope.yaml', '--output', CLIENT],
      message: /^🛑 ENOENT:.*nope\.yaml/m,
      beforeBanner: false,
    },
    {
      name: 'an invalid spec in --input',
      args: ['--input', 'invalid.json', '--output', CLIENT],
      message: 'OpenAPI spec validation failed',
      beforeBanner: false,
    },
    {
      name: 'an invalid spec in the config',
      args: ['--config', 'invalid.config.mjs'],
      message: 'OpenAPI spec validation failed',
      beforeBanner: false,
    },
    ...['split', 'tags', 'tags-split'].map((mode) => ({
      name: `the mcp client with --mode ${mode}`,
      args: [
        '--input',
        'spec.json',
        '--output',
        CLIENT,
        '--client',
        'mcp',
        '--mode',
        mode,
      ],
      message: `\`client: 'mcp'\` only supports \`mode: 'single'\` (got \`${mode}\`)`,
      beforeBanner: false,
    })),
  ])(
    'exits with 1, reports on stderr and writes nothing for $name',
    { timeout: 2 * RUN_TIMEOUT },
    async ({ args, message, beforeBanner }) => {
      await writeJson('invalid.json', { info: SPEC.info });
      await writeConfig('invalid.config.mjs', {
        pets: project('./invalid.json'),
      });
      const before = await snapshot();

      const { exitCode, stdout, stderr } = await runCli(...args);

      expect(stderr).toMatch(message);
      expect(stderr).not.toMatch(/^\s+at\s+/m);
      if (beforeBanner) {
        expect(stdout).toBe('');
      } else {
        expect(stdout).toMatch(/^🍻 orval /);
        expect(stdout).not.toMatch(/🛑|^error:/m);
      }
      expect(exitCode).toBe(1);
      expect(await snapshot()).toEqual(before);
    },
  );

  it(
    'prints a single error line on stderr without a stack trace when no config file exists',
    { timeout: 2 * RUN_TIMEOUT },
    async () => {
      await rm(path.join(workspace, CONFIG));
      const before = await snapshot();

      const { exitCode, stdout, stderr } = await runCli();

      expect(stderr).toBe(`🛑 No config file found in ${workspace}`);
      expect(stdout).toBe('');
      expect(exitCode).toBe(1);
      expect(await snapshot()).toEqual(before);
    },
  );

  // `generate-spec.test.ts` checks that these warnings alone do not fail a run.
  it.each([
    { name: '--fail-on-warnings', args: ['--fail-on-warnings'], config: {} },
    {
      name: 'failOnWarnings in the config',
      args: [],
      config: { failOnWarnings: true },
    },
  ])(
    'exits with 1 for unsupported features with $name',
    { timeout: 2 * RUN_TIMEOUT },
    async ({ args, config }) => {
      await writeJson('spec.json', UNSUPPORTED_SPEC);
      await writeConfig(CONFIG, { ...config, pets: project('./spec.json') });

      const { exitCode, stdout, stderr } = await runCli(...args);

      expect(stdout).toContain('in: cookie');
      expect(stdout).toContain('in: querystring');
      expect(stdout).toContain('additionalOperations');
      expect(stdout).not.toContain('🛑');
      expect(stderr).toContain('3 warning(s) due to failOnWarnings');
      expect(exitCode).toBe(1);
    },
  );

  it(
    '--outdated reports changed, missing and obsolete files and writes nothing',
    { timeout: 6 * RUN_TIMEOUT },
    async () => {
      const check = async (...args: string[]) => {
        const before = await snapshot();
        const result = await runCli('--outdated', ...args);
        expect(await snapshot()).toEqual(before);
        return result;
      };

      const generated = await runCli();
      expect(generated.exitCode).toBe(0);
      expect(generated.stderr).toBe('');

      const current = await check('--clean');
      expect(current.stdout).toContain('All generated files are up to date');
      expect(current.stderr).toBe('');
      expect(current.exitCode).toBe(0);

      // Only `clean` would remove the stale file, so only `clean` reports it.
      await writeFile(path.join(workspace, STALE), '// stale\n');
      const withoutClean = await check();
      expect(withoutClean.stdout).toContain(
        'All generated files are up to date',
      );
      expect(withoutClean.stderr).toBe('');
      expect(withoutClean.exitCode).toBe(0);

      const obsolete = await check('--clean');
      expect(obsolete.stderr).toContain(`obsolete: ${STALE}`);
      expect(obsolete.stderr).not.toMatch(/outdated: |missing: /);
      expect(obsolete.stdout).not.toContain('🛑');
      expect(obsolete.exitCode).toBe(1);

      await appendFile(path.join(workspace, CLIENT), '// edited\n');
      await rm(path.join(workspace, MODEL));
      const { exitCode, stdout, stderr } = await check('--clean');

      expect(stderr).toContain(`outdated: ${CLIENT}`);
      expect(stderr).toContain(`missing: ${MODEL}`);
      expect(stderr).toContain(`obsolete: ${STALE}`);
      expect(stderr).toContain('3 outdated generated file(s)');
      expect(stdout).not.toContain('🛑');
      expect(exitCode).toBe(1);
    },
  );
});
