# Senly

Senly is a Bun and TypeScript monorepo for portable PostgreSQL and MySQL schema tooling.

## Why it exists

PostgreSQL and MySQL accept different schema features and can assign different behavior to similar SQL. Senly identifies these differences before deployment.

The project gives contributors one typed schema model, one validation path, and dialect-specific SQL generators.

## What it does

The current `@senly/schema` package provides:

- Typed builders for columns, tables, constraints, expressions, and plugins.
- A compiler that produces immutable schema IR.
- Validation for malformed or non-portable schema shapes.
- PostgreSQL and MySQL DDL generation.
- Trigger generation for mutation guards and emulated referential actions.
- A conformance harness that compares declared behavior with both databases.

## How it works

Schema builders produce input for the compiler. The compiler resolves plugins and foreign keys, then validates the resulting IR.

The SQL generators consume schema IR. The conformance harness compares declared behavior, generated SQL, and live PostgreSQL and MySQL behavior.

## Getting started

Requirements:

- Bun 1.3.14
- Node.js 24 or later
- Docker for live PostgreSQL and MySQL tests

Install dependencies from the repository root:

```bash
bun install
```

## Development

Run repository validation:

```bash
bun run lint
bunx tsc --noEmit -p packages/schema/tsconfig.json
bun run test
```

The test command skips the live database oracle when Docker is unavailable. Set `SENLY_SCHEMA_ORACLE=0` to disable it explicitly.

Format the repository:

```bash
bun run format
```

## Current limitations

- `@senly/schema` is private and has no supported package entry point.
- The repository contains only the schema package.
- Live conformance execution requires Docker and uses configured database release lines.

## Security

Do not report security vulnerabilities in public issues. Use [GitHub Security Advisories](https://github.com/selemondev/senly/security/advisories/new).

## Related documentation

- [`packages/schema/README.md`](packages/schema/README.md) describes the schema package.
- [`packages/schema/src/harness/README.md`](packages/schema/src/harness/README.md) describes the conformance harness.
