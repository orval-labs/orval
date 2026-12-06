# Orval

Monorepo for `orval` (OpenAPI → TypeScript clients, schemas, mocks, Hono, and MCP). Managed with Bun (`bun@1.4.4`) and Vite+ (`vp`, wrapping Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task).

## Setup & Commands

Use root workspace scripts (`vp run -w <script>`), not bare `vp test` or `vp check`:

- `vp install && vp run prepare` — install deps, link workspace bins (`scripts/link-workspace-bins.mjs`), and configure `.vite-hooks` (`pre-commit` + `commit-msg`).
- `vp run -w build:release` — build all `packages/*` (`test` and `typecheck` depend on `dist/`).
- `vp run -w typecheck` — typecheck all `packages/*`.
- `vp run -w lint:all` — Oxlint across `packages`, `samples`, and `tests`.
- `vp fmt --check` / `vp fmt --write` — Oxfmt formatting check/fix.
- `vp run -w test` — unit tests across `packages/*` (includes `packages/orval/src/ai-setup.test.ts`).
- `vp run -w test:snapshots` — rebuild packages, regenerate all samples and `tests/`, and verify snapshots. Use `vp run -w test:snapshots:update` after intentional generator changes.
- `vp run -w test:samples` — runtime and typecheck suites for generated sample apps (run after `test:snapshots` so gitignored outputs exist).
- `vp run -F orval-tests build` — verify generated test fixtures compile.

`vp <name>` runs a Vite+ built-in; `vp run <name>` runs a `package.json` script or `vite.config.ts` task. Prefer `vp run -w ...` so workspace task dependencies (`build:release`) execute as in `.github/workflows/pr-checks.yaml`.

## Repo Traps

- **`docs/` is a separate toolchain:** excluded from root `workspaces` and `vite.config.ts`; it uses Bun + Biome + Vite 7 (`docs/package.json`).
- **Oxfmt vs `.prettierrc.json`:** repository source is formatted with Oxfmt (`vite.config.ts`). Root `.prettierrc.json` is kept intentionally for Orval's runtime `formatter: 'prettier'` option exercised by generated tests and samples — do not delete it.
- **`packages/core` blast radius:** every generator imports `@orval/core`. After changes there or in `packages/query/src/frameworks/index.ts`, run `vp run -w test:snapshots` and `vp run -w test:samples`.
- **Snapshot test coverage:** every new `tests/configs/*.config.ts` needs a `generate:*` script in `tests/package.json` and a `dirs` entry in `tests/api-generation.spec.ts` (enforced by `packages/orval/src/ai-setup.test.ts`).
- **Shipped user skill (`skills/orval/`):** verified by `packages/orval/src/ai-setup.test.ts` (live client/mode/formatter/CLI coverage, link integrity, and `tsc` on `defineConfig` snippets). Update `skills/orval/` whenever adding a client, mode, formatter, or CLI flag.

## Key References

- Architecture & intentional `getters/`↔`resolvers/` cycle: [ARCHITECTURE.md](./ARCHITECTURE.md)
- `@orval/query` `FrameworkAdapter` & Solid Query invariants: [packages/query/DEVELOPMENT.md](./packages/query/DEVELOPMENT.md)
- Debugging & IDE launch configs: [DEBUGGING.md](./DEBUGGING.md)
- AI contribution & PR bar (small focused PRs, human-reviewed docs, conventional commits): [CONTRIBUTING.md](./CONTRIBUTING.md)
