import fs from 'node:fs';
import path from 'node:path';

import {
  readGeneratedFile,
  trackInputFile,
  writeGeneratedFile,
} from '@orval/core';

const RE_EXPORT_LINE =
  /^\s*export\s+(?:type\s+)?\*\s+from\s*['"]([^'"]+)['"]\s*;?\s*$/;

export function readReExportSpecifiers(content: string): Set<string> {
  const specifiers = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(RE_EXPORT_LINE)?.[1];
    if (m) specifiers.add(m);
  }
  return specifiers;
}

// Bare specifiers (no leading `.`) are assumed resolvable; the workspace
// barrel only emits relative paths, so node_modules probing is out of scope.
export async function reExportSpecifierExists(
  indexFile: string,
  specifier: string,
  fileExtension: string,
  importExtension: string,
): Promise<boolean> {
  if (!specifier.startsWith('.')) return true;

  const resolved = path.resolve(path.dirname(indexFile), specifier);
  const candidates = new Set<string>([resolved]);
  if (importExtension && specifier.endsWith(importExtension)) {
    candidates.add(resolved.slice(0, -importExtension.length) + fileExtension);
  }
  candidates.add(`${resolved}${fileExtension}`);
  candidates.add(path.join(resolved, `index${fileExtension}`));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      // Removing the file prunes its export, also when another project wrote it.
      trackInputFile(candidate);
      return true;
    }
  }
  return false;
}

// Workspace barrel: line-preserving, prune stale exports on disk state,
// written through the writer, which skips identical content (#3675, #3756,
// #3763). `excluded` specifiers are dropped from existing content even when
// they still resolve, so exports filtered out by `workspaceExports` (#2044)
// don't survive from a previous run.
// `typeOnly` specifiers are written as `export type *`, for modules with no
// runtime values such as the spec under `contentMapper.schemas`.
export async function reconcileWorkspaceBarrel(
  filePath: string,
  specifiers: string[],
  fileExtension: string,
  importExtension: string,
  excluded: ReadonlySet<string> = new Set(),
  typeOnly: ReadonlySet<string> = new Set(),
): Promise<void> {
  const formatExport = (s: string) =>
    `export ${typeOnly.has(s) ? 'type ' : ''}* from '${s}';`;
  const existingContent = await readGeneratedFile(filePath);
  if (existingContent === undefined) {
    await writeGeneratedFile(
      filePath,
      specifiers.map(formatExport).join('\n') + '\n',
    );
    return;
  }
  const declared = [...readReExportSpecifiers(existingContent)];
  const resolvable = await Promise.all(
    declared.map((s) =>
      reExportSpecifierExists(filePath, s, fileExtension, importExtension),
    ),
  );
  const generated = new Set<string>(specifiers);
  const desired = new Set<string>(specifiers);
  declared.forEach((s, i) => {
    if (resolvable[i] && !excluded.has(s)) desired.add(s);
  });

  const seen = new Set<string>();
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const retained: string[] = [];
  for (const line of existingContent.split(/\r?\n/)) {
    const m = line.match(RE_EXPORT_LINE)?.[1];
    if (!m) {
      retained.push(line);
    } else if (desired.has(m) && !seen.has(m)) {
      // A type-only specifier rewrites an earlier `export *` of it, and a
      // generated value specifier an earlier `export type *`.
      retained.push(
        typeOnly.has(m) ||
          (generated.has(m) && /^\s*export\s+type\s/.test(line))
          ? formatExport(m)
          : line,
      );
      seen.add(m);
      desired.delete(m);
    }
  }

  const retainedContent = retained.join(eol).trimEnd();
  const appended = [...desired].map(formatExport).join(eol);
  const nextContent =
    [retainedContent, appended].filter(Boolean).join(eol) + eol;

  // Always handed to the writer: it skips unchanged content itself, and a
  // check records the barrel so it is compared rather than reported obsolete.
  await writeGeneratedFile(filePath, nextContent);
}

// Zod schemas barrel: header-prefixed, sorted.
export async function reconcileZodBarrel(
  filePath: string,
  specifiers: string[],
  header: string,
  mergeExisting: boolean,
): Promise<void> {
  const existingContent = (await readGeneratedFile(filePath)) ?? '';
  const existing = mergeExisting
    ? readReExportSpecifiers(existingContent)
    : new Set<string>();
  const body = [...new Set([...existing, ...specifiers])]
    .sort()
    .map((s) => `export * from '${s}';`)
    .join('\n');
  const nextContent = `${header}\n${body}\n`;
  // Always handed to the writer: it skips unchanged content itself, and a
  // check records the barrel so it is compared rather than reported obsolete.
  await writeGeneratedFile(filePath, nextContent);
}
