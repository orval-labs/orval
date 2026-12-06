import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  OutputClient,
  OutputHttpClient,
  OutputMode,
  SupportedFormatter,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills', 'orval');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const escapeRegExp = (value: string): string =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

const hasWholeToken = (text: string, token: string): boolean =>
  new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(token)}(?![A-Za-z0-9_-])`).test(
    text,
  );

const stripJsComments = (source: string): string =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/\/\/[^\n]*/g, '');

const readRepoFile = (...segments: string[]): string =>
  readFileSync(path.join(REPO_ROOT, ...segments), 'utf8');

const getSkillMarkdownFiles = (): { name: string; content: string }[] =>
  readdirSync(SKILLS_DIR)
    .filter((entry) => entry.endsWith('.md'))
    .sort()
    .map((name) => ({
      name,
      content: readFileSync(path.join(SKILLS_DIR, name), 'utf8'),
    }));

const extractFencedBlocks = (
  markdown: string,
): { lang: string; code: string }[] => {
  const blocks: { lang: string; code: string }[] = [];
  const regex = /^```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)^```/gm;
  let match = regex.exec(markdown);
  while (match !== null) {
    blocks.push({
      lang: match[1].toLowerCase(),
      code: match[2],
    });
    match = regex.exec(markdown);
  }
  return blocks;
};

describe('AI setup & repository contracts', () => {
  it('validates .claude-plugin/marketplace.json schema and plugin sources', () => {
    const raw: unknown = JSON.parse(
      readRepoFile('.claude-plugin', 'marketplace.json'),
    );
    expect(isRecord(raw)).toBe(true);
    if (!isRecord(raw)) return;

    expect(isNonEmptyString(raw.name)).toBe(true);
    expect(isRecord(raw.owner)).toBe(true);
    if (isRecord(raw.owner)) {
      expect(isNonEmptyString(raw.owner.name)).toBe(true);
    }

    expect(Array.isArray(raw.plugins)).toBe(true);
    if (!Array.isArray(raw.plugins)) return;
    expect(raw.plugins.length).toBeGreaterThan(0);

    for (const entry of raw.plugins) {
      expect(isRecord(entry)).toBe(true);
      if (!isRecord(entry)) continue;
      expect(isNonEmptyString(entry.name)).toBe(true);
      expect(isNonEmptyString(entry.description)).toBe(true);
      expect(isNonEmptyString(entry.source)).toBe(true);
      if (!isNonEmptyString(entry.source)) continue;

      const resolvedSource = path.resolve(REPO_ROOT, entry.source);
      expect(resolvedSource.startsWith(REPO_ROOT)).toBe(true);
      expect(existsSync(resolvedSource)).toBe(true);
      expect(statSync(resolvedSource).isDirectory()).toBe(true);
      const hasSkillOrPlugin =
        existsSync(path.join(resolvedSource, 'SKILL.md')) ||
        existsSync(path.join(resolvedSource, '.claude-plugin', 'plugin.json'));
      expect(hasSkillOrPlugin).toBe(true);
    }
  });

  it('keeps .devcontainer/Dockerfile vite-plus version aligned with root package.json catalog', () => {
    const pkg: unknown = JSON.parse(readRepoFile('package.json'));
    expect(isRecord(pkg)).toBe(true);
    if (!isRecord(pkg) || !isRecord(pkg.catalog)) return;

    const catalogVersion = pkg.catalog['vite-plus'];
    expect(isNonEmptyString(catalogVersion)).toBe(true);
    if (!isNonEmptyString(catalogVersion)) return;

    const dockerfile = readRepoFile('.devcontainer', 'Dockerfile');
    expect(dockerfile).toContain(`vite-plus@${catalogVersion}`);
  });

  it('keeps tests/configs, tests/package.json generate scripts, and tests/api-generation.spec.ts dirs in sync', () => {
    const configFiles = readdirSync(path.join(REPO_ROOT, 'tests', 'configs'))
      .filter((entry) => entry.endsWith('.config.ts'))
      .sort();

    const testsPkg: unknown = JSON.parse(readRepoFile('tests', 'package.json'));
    expect(isRecord(testsPkg) && isRecord(testsPkg.scripts)).toBe(true);
    if (!isRecord(testsPkg) || !isRecord(testsPkg.scripts)) return;

    const generateScripts = Object.entries(testsPkg.scripts).filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith('generate:') && typeof entry[1] === 'string',
    );

    const referencedConfigs = new Set<string>();
    const generatedDirs = new Set<string>();

    for (const [, command] of generateScripts) {
      const configMatch = /--config\s+\.\/configs\/([^\s'"]+)/.exec(command);
      if (configMatch?.[1]) {
        referencedConfigs.add(configMatch[1]);
        const configContent = readRepoFile('tests', 'configs', configMatch[1]);
        const dirRegex = /['"`]\.\.\/generated\/([^/'"`]+)/g;
        let dirMatch = dirRegex.exec(configContent);
        while (dirMatch !== null) {
          if (dirMatch[1]) generatedDirs.add(dirMatch[1]);
          dirMatch = dirRegex.exec(configContent);
        }
      } else {
        const outputMatch = /--output\s+\.\/generated\/([^/\s'"]+)/.exec(
          command,
        );
        if (outputMatch?.[1]) {
          generatedDirs.add(outputMatch[1]);
        }
      }
    }

    expect([...referencedConfigs].sort()).toEqual(configFiles);

    const specContent = stripJsComments(
      readRepoFile('tests', 'api-generation.spec.ts'),
    );
    const dirsBlockMatch = /dirs\s*:\s*\[([\s\S]*?)\]/.exec(specContent);
    expect(dirsBlockMatch).not.toBeNull();
    const dirsBlock = dirsBlockMatch?.[1] ?? '';

    const specDirs = new Set<string>();
    const specDirRegex = /generated\('([^']+)'\)/g;
    let specMatch = specDirRegex.exec(dirsBlock);
    while (specMatch !== null) {
      if (specMatch[1]) specDirs.add(specMatch[1]);
      specMatch = specDirRegex.exec(dirsBlock);
    }

    expect([...specDirs].sort()).toEqual([...generatedDirs].sort());
  });

  it('links every skill reference from skills/orval/SKILL.md with no broken relative links', () => {
    const files = getSkillMarkdownFiles();
    const skillEntry = files.find((file) => file.name === 'SKILL.md');
    expect(skillEntry).toBeDefined();
    if (!skillEntry) return;

    const nonEntryFiles = files
      .map((file) => file.name)
      .filter((name) => name !== 'SKILL.md');

    for (const refName of nonEntryFiles) {
      expect(skillEntry.content).toContain(`(${refName})`);
    }

    const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
    for (const file of files) {
      let match = linkRegex.exec(file.content);
      while (match !== null) {
        const rawTarget = match[1].trim();
        if (
          rawTarget.length > 0 &&
          !rawTarget.startsWith('http://') &&
          !rawTarget.startsWith('https://') &&
          !rawTarget.startsWith('#') &&
          !rawTarget.startsWith('mailto:')
        ) {
          const cleanTarget = rawTarget.split('#')[0];
          if (cleanTarget.length > 0) {
            const resolved = path.resolve(SKILLS_DIR, cleanTarget);
            expect(
              existsSync(resolved),
              `Broken link "${rawTarget}" in skills/orval/${file.name}`,
            ).toBe(true);
          }
        }
        match = linkRegex.exec(file.content);
      }
    }
  });

  it('documents all live clients, modes, formatters, and CLI flags without removed v7 syntax', () => {
    const files = getSkillMarkdownFiles();
    const allSkillText = files.map((file) => file.content).join('\n');

    for (const client of Object.values(OutputClient)) {
      expect(
        hasWholeToken(allSkillText, client),
        `Missing OutputClient "${client}" in skills/orval`,
      ).toBe(true);
    }
    for (const mode of Object.values(OutputMode)) {
      expect(
        hasWholeToken(allSkillText, mode),
        `Missing OutputMode "${mode}" in skills/orval`,
      ).toBe(true);
    }
    for (const httpClient of Object.values(OutputHttpClient)) {
      expect(
        hasWholeToken(allSkillText, httpClient),
        `Missing OutputHttpClient "${httpClient}" in skills/orval`,
      ).toBe(true);
    }
    for (const formatter of Object.values(SupportedFormatter)) {
      expect(
        hasWholeToken(allSkillText, formatter),
        `Missing SupportedFormatter "${formatter}" in skills/orval`,
      ).toBe(true);
    }

    const cliSource = readRepoFile(
      'packages',
      'orval',
      'src',
      'bin',
      'orval.ts',
    );
    const cliFlags = new Set<string>();
    const flagRegex = /(?:new Option|\.option)\(\s*'[^']*?(--[a-z][a-z-]*)/g;
    let flagMatch = flagRegex.exec(cliSource);
    while (flagMatch !== null) {
      if (flagMatch[1]) cliFlags.add(flagMatch[1]);
      flagMatch = flagRegex.exec(cliSource);
    }
    expect(cliFlags.size).toBeGreaterThan(10);
    for (const flag of cliFlags) {
      expect(
        hasWholeToken(allSkillText, flag),
        `Missing CLI flag "${flag}" in skills/orval`,
      ).toBe(true);
    }

    const bannedPatterns: { name: string; regex: RegExp }[] = [
      { name: 'plural output mocks:', regex: /\bmocks\s*:/ },
      { name: 'removed prettier: true', regex: /\bprettier\s*:\s*true\b/ },
      { name: 'removed biome: true', regex: /\bbiome\s*:\s*true\b/ },
      { name: 'removed --prettier flag', regex: /--prettier\b/ },
      { name: 'removed --biome flag', regex: /--biome\b/ },
      { name: 'wrong key invalidationMode', regex: /\binvalidationMode\b/ },
      { name: 'CJS require("orval")', regex: /require\(\s*['"]orval['"]\s*\)/ },
    ];

    for (const file of files) {
      for (const block of extractFencedBlocks(file.content)) {
        for (const banned of bannedPatterns) {
          expect(
            banned.regex.test(block.code),
            `Found ${banned.name} in fenced block of skills/orval/${file.name}`,
          ).toBe(false);
        }
      }
    }
  });

  it('typechecks defineConfig TypeScript snippets in skills/orval/*.md against live orval types', () => {
    const files = getSkillMarkdownFiles();
    const snippets: { fileName: string; index: number; code: string }[] = [];

    for (const file of files) {
      const blocks = extractFencedBlocks(file.content);
      let idx = 0;
      for (const block of blocks) {
        if (
          (block.lang === 'ts' || block.lang === 'typescript') &&
          block.code.includes('defineConfig(')
        ) {
          idx += 1;
          snippets.push({
            fileName: file.name,
            index: idx,
            code: block.code,
          });
        }
      }
    }

    expect(snippets.length).toBeGreaterThan(0);

    const tempDir = mkdtempSync(path.join(tmpdir(), 'orval-skill-tsc-'));
    try {
      const orvalDts = path.join(
        REPO_ROOT,
        'packages',
        'orval',
        'dist',
        'index.d.mts',
      );
      const coreDts = path.join(
        REPO_ROOT,
        'packages',
        'core',
        'dist',
        'index.d.mts',
      );
      expect(
        existsSync(orvalDts),
        'packages/orval/dist/index.d.mts must be built before typechecking skill snippets',
      ).toBe(true);

      writeFileSync(
        path.join(tempDir, 'ambient.d.ts'),
        [
          "declare module './*' { const mod: any; export default mod; export const customInstance: any; export const customClient: any; export const myTransformer: any; export const stripNill: any; }",
          "declare module '../src/*' { const mod: any; export default mod; }",
          "declare module '@faker-js/faker' { export const faker: any; }",
        ].join('\n'),
      );

      for (const snippet of snippets) {
        const safeName = `${snippet.fileName.replace(/\.md$/, '')}-${snippet.index}.ts`;
        const needsImport = !/import\s+[\s\S]*?\bdefineConfig\b/.test(
          snippet.code,
        );
        const body = needsImport
          ? `import { defineConfig } from 'orval';\n${snippet.code}`
          : snippet.code;
        writeFileSync(path.join(tempDir, safeName), body);
      }

      const tsconfigPath = path.join(tempDir, 'tsconfig.json');
      writeFileSync(
        tsconfigPath,
        JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'bundler',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              typeRoots: [path.join(REPO_ROOT, 'node_modules', '@types')],
              types: ['node'],
              paths: {
                orval: [orvalDts],
                '@orval/core': [coreDts],
              },
            },
            include: ['./*.ts', './ambient.d.ts'],
          },
          null,
          2,
        ),
      );

      const tscBin = path.join(
        REPO_ROOT,
        'node_modules',
        'typescript',
        'bin',
        'tsc',
      );

      let output = '';
      let failed = false;
      try {
        execFileSync(
          process.execPath,
          [tscBin, '--noEmit', '-p', tsconfigPath],
          {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
      } catch (error) {
        failed = true;
        if (isRecord(error)) {
          const stdout = typeof error.stdout === 'string' ? error.stdout : '';
          const stderr = typeof error.stderr === 'string' ? error.stderr : '';
          output = `${stdout}\n${stderr}`.trim();
        } else {
          output = String(error);
        }
      }

      expect(failed, `Skill defineConfig typecheck failed:\n${output}`).toBe(
        false,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
