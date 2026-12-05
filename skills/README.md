# Orval AI Agent Skills

Official AI agent skill for generating type-safe API clients, hooks, validation schemas, mocks, and server handlers from OpenAPI specs using [Orval](https://orval.dev).

Skills are automatically discovered and used by the agent based on context — they don't appear in slash-command menus.

## Installation

### Claude Code

```bash
/plugin marketplace add orval-labs/orval
```

### Cursor

Add a remote GitHub rule pointing to this repository.

### Any agent (skills.sh)

```bash
npx skills add orval-labs/orval
```

## What's Included

The `orval` skill covers:

- All clients: React/Vue/Svelte/Solid/Angular Query, Pinia Colada, SolidStart, SWR, Angular, Fetch, Axios, Hono, MCP
- Schema generation and runtime validation: Zod (v4/v3/mini), Valibot, Effect
- MSW + Faker mock generation with test setup patterns
- Custom HTTP mutators and authentication patterns
- Hono server handlers with smart reconciliation and response validation
- NDJSON streaming, MCP servers, programmatic ESM API, and advanced configuration

## Structure

```
skills/orval/
├── SKILL.md               # Core skill (always loaded)
├── tanstack-query.md      # React/Vue/Svelte/Solid Query, Pinia Colada, SWR
├── angular.md             # Angular Query, HttpClient, and httpResource
├── solid-start.md         # SolidStart query/action primitives
├── hono.md                # Hono server handlers
├── custom-http-clients.md # Custom mutators, Fetch options, auth patterns
├── zod-validation.md      # Zod, Valibot, and Effect schema validation
├── mocking-msw.md         # MSW + Faker mocks and test setup
├── advanced-config.md     # Type generation, overrides, enums, manifests
└── tooling-workflow.md    # MCP, NDJSON, transformers, hooks, programmatic API
```

Reference files are loaded on demand when the user's question matches the topic.
