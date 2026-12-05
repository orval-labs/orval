import { SupportedFormatter } from '@orval/core';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const PARALLELISM = 4;

const { MockExecaError } = vi.hoisted(() => ({
  MockExecaError: class MockExecaError extends Error {
    code?: string;
    stderr?: string;
    shortMessage = 'formatter failed';
    constructor(message: string) {
      super(message);
      this.name = 'ExecaError';
    }
  },
}));

vi.mock('execa', () => ({
  execa: vi.fn(),
  ExecaError: MockExecaError,
}));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import('node:os') }>();
  return {
    default: { ...actual.default, availableParallelism: () => PARALLELISM },
  };
});

import { execa } from 'execa';

import {
  createStdinFormatterTransform,
  getStdinFormatterArgs,
} from './external';

const mockedExeca = vi.mocked(execa);

const FILE_PATH = '/tmp/api/pets.ts';
const RAW = 'export const pet={name:"rex"}\n';
const FORMATTED = 'export const pet = { name: "rex" };\n';

const createError = (fields: { code?: string; stderr?: string }) =>
  Object.assign(new MockExecaError('formatter failed'), fields);

describe('getStdinFormatterArgs', () => {
  it('runs biome check with the file path for stdin', () => {
    expect(getStdinFormatterArgs(SupportedFormatter.BIOME, FILE_PATH)).toEqual([
      'check',
      '--write',
      `--stdin-file-path=${FILE_PATH}`,
    ]);
  });

  it('runs oxfmt with the file path for stdin', () => {
    expect(getStdinFormatterArgs(SupportedFormatter.OXFMT, FILE_PATH)).toEqual([
      `--stdin-filepath=${FILE_PATH}`,
    ]);
  });
});

describe('createStdinFormatterTransform', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([SupportedFormatter.BIOME, SupportedFormatter.OXFMT] as const)(
    'pipes the content through %s and returns its output',
    async (formatter) => {
      mockedExeca.mockResolvedValueOnce({
        stdout: FORMATTED,
        stderr: '',
      } as never);

      const result = await createStdinFormatterTransform(formatter)(
        FILE_PATH,
        RAW,
      );

      expect(result).toBe(FORMATTED);
      expect(mockedExeca).toHaveBeenCalledWith(
        formatter,
        getStdinFormatterArgs(formatter, FILE_PATH),
        { input: RAW, stripFinalNewline: false },
      );
    },
  );

  it('keeps the content of a file type biome does not handle', async () => {
    mockedExeca.mockResolvedValueOnce({
      stdout: '',
      stderr:
        'Biome could not determine the language for the file extension txt',
    } as never);

    const result = await createStdinFormatterTransform(
      SupportedFormatter.BIOME,
    )('/tmp/api/notes.txt', RAW);

    expect(result).toBe(RAW);
  });

  it('fails when the formatter prints nothing for a file it handles', async () => {
    mockedExeca.mockResolvedValueOnce({ stdout: '', stderr: '' } as never);

    await expect(
      createStdinFormatterTransform(SupportedFormatter.BIOME)(FILE_PATH, RAW),
    ).rejects.toThrow(
      new Error(`biome could not format ${FILE_PATH}: it printed no output`),
    );
  });

  it('accepts an empty result for whitespace-only content', async () => {
    mockedExeca.mockResolvedValueOnce({ stdout: '', stderr: '' } as never);

    const result = await createStdinFormatterTransform(
      SupportedFormatter.OXFMT,
    )(FILE_PATH, '\n');

    expect(result).toBe('');
  });

  it('keeps the content of a file type oxfmt does not support', async () => {
    mockedExeca.mockRejectedValueOnce(
      createError({ stderr: 'Unsupported file type for stdin-filepath' }),
    );

    const result = await createStdinFormatterTransform(
      SupportedFormatter.OXFMT,
    )('/tmp/api/notes.txt', RAW);

    expect(result).toBe(RAW);
  });

  it('fails when the formatter is not installed', async () => {
    mockedExeca.mockRejectedValueOnce(createError({ code: 'ENOENT' }));

    await expect(
      createStdinFormatterTransform(SupportedFormatter.OXFMT)(FILE_PATH, RAW),
    ).rejects.toThrow('oxfmt not found');
  });

  it('fails with the formatter output when formatting fails', async () => {
    mockedExeca.mockRejectedValueOnce(
      createError({ stderr: 'Expected `}` but found `EOF`' }),
    );

    await expect(
      createStdinFormatterTransform(SupportedFormatter.OXFMT)(FILE_PATH, RAW),
    ).rejects.toThrow('Expected `}` but found `EOF`');
  });

  it('stops formatting queued files after the first failure', async () => {
    mockedExeca.mockRejectedValueOnce(createError({ stderr: 'boom' }));
    const transform = createStdinFormatterTransform(SupportedFormatter.OXFMT);

    await expect(transform(FILE_PATH, RAW)).rejects.toThrow('boom');
    await expect(transform('/tmp/api/users.ts', RAW)).rejects.toThrow('boom');

    expect(mockedExeca).toHaveBeenCalledTimes(1);
  });

  it('runs at most one formatter process per available CPU', async () => {
    let running = 0;
    let peak = 0;
    mockedExeca.mockImplementation((async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      return { stdout: FORMATTED };
    }) as never);
    const transform = createStdinFormatterTransform(SupportedFormatter.OXFMT);

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        transform(`/tmp/api/file-${index}.ts`, RAW),
      ),
    );

    expect(results).toHaveLength(50);
    expect(mockedExeca).toHaveBeenCalledTimes(50);
    expect(peak).toBe(PARALLELISM);
  });
});
