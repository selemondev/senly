# `@senly/schema`

`@senly/schema` defines portable database schemas for PostgreSQL and MySQL. It compiles typed builder input into immutable IR and generates dialect-specific DDL.

## Why it exists

A schema can be valid on one database and unsafe or unsupported on another. This package rejects known incompatibilities before SQL reaches either database.

The package is for Senly contributors who build the shared schema layer. It is private and available as a workspace package.

## What it does

The package currently provides:

- Builders for columns, tables, expressions, constraints, and plugins.
- Schema compilation with plugin ordering and foreign-key resolution.
- Structural, naming, portability, and dialect-limit validation.
- PostgreSQL and MySQL SQL generation.
- Trigger generation for mutation guards and MySQL emulation.
- A property, regression, and live-database conformance harness.

It does not provide migrations, runtime queries, an ORM, or a published package API.

## How it works

Builder objects expose immutable IR snapshots. `buildSchema` composes tables and plugins, resolves deferred references, validates the schema, and returns schema IR.

The SQL generators consume schema IR. They emit PostgreSQL or MySQL DDL and lower behavior that MySQL cannot represent directly.

The harness generates adversarial schemas and write sequences. It compares expected behavior with generated artifacts and live database results.

## Usage

Import the authoring surface from the workspace package:

```ts
import { column, defineTable, unique } from "@senly/schema";

export const accounts = defineTable(
  "accounts",
  {
    id: column.id(),
    email: column.string("email", { length: 320 }).notNull(),
  },
  (table) => [unique("accounts_email_key").on(table.email)],
);
```

## Development

Run these commands from the repository root:

```bash
bun install
bun run lint
bunx tsc --noEmit -p packages/schema/tsconfig.json
bun run test
```

Format the repository:

```bash
bun run format
```

The full test command uses Docker when it is available. Set `SENLY_SCHEMA_ORACLE=0` to skip live PostgreSQL and MySQL tests.

## Configuration

The harness accepts these environment variables:

| Variable | Default | Effect |
| --- | --- | --- |
| `SENLY_SCHEMA_ORACLE` | enabled when Docker is available | Set to `0` to skip live database tests. |
| `SENLY_SCHEMA_RUNS` | `200` or `300`, depending on the suite | Sets the number of generated cases. |
| `SENLY_SCHEMA_SEED` | `1584463873` | Sets the deterministic seed from an unsigned decimal value. |

## Design decisions

- Validation rejects non-portable shapes instead of emitting SQL with different behavior on each database.
- The IR is immutable so generators and validators observe the same schema state.
- MySQL emulation rules are shared by validation and generation to prevent drift.
- The conformance harness keeps regression inputs as committed data.

## Limitations

- The package entry point exposes authoring builders and types. Compiler, IR, and generator modules remain internal.
- The package is private and cannot be installed as a supported dependency.
- Live test execution requires Docker and uses configured PostgreSQL and MySQL release lines.

## Related documentation

- [`src/harness/README.md`](src/harness/README.md) describes the complete verification harness.
- [`src/harness/conformance/README.md`](src/harness/conformance/README.md) describes the differential conformance model.
