# Schema verification harness

The schema verification harness checks that compiled schemas preserve the same behavior on PostgreSQL and MySQL.

It is for contributors who change schema builders, validation, SQL generation, or portability rules.

## Why it exists

Valid SQL does not guarantee portable behavior. Defaults, constraints, indexes, foreign keys, and triggers can differ between database engines.

The harness detects these differences before release. It also keeps known failures reproducible as committed regression data.

## What it does

The harness combines four verification methods:

- Property generation creates deterministic schema shapes from named hazard axes.
- Structural invariants inspect compiled IR and generated artifacts.
- Metamorphic relations compare outputs after safe schema transformations.
- Live oracles apply DDL and write sequences to PostgreSQL and MySQL.

The `tests/` directory contains all harness tests. The `corpus/` directory contains committed regression inputs.

## How it works

A generated `SchemaSpec` is materialized through the real schema builders and compiler. Invariant checks classify the result before SQL generation.

Write-sequence planning creates operations that attack declared constraints. The live oracle applies those operations to both database engines and compares outcomes.

The differential conformance suite adds an independent in-memory semantic model. Agreement requires the plan, model, PostgreSQL, and MySQL to report the same result.

## Running the harness

Run all tests from the repository root:

```bash
bun run test
```

Run only harness tests:

```bash
bunx vitest run packages/schema/src/harness/tests
```

Run lint and schema type checking:

```bash
bun run lint
bunx tsc --noEmit -p packages/schema/tsconfig.json
```

## Configuration

| Variable              | Default                                             | Effect                                                      |
| --------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| `SENLY_SCHEMA_ORACLE` | enabled when Docker is available                    | Set to `0` to skip live PostgreSQL and MySQL tests.         |
| `SENLY_SCHEMA_RUNS`   | `200` for properties and `300` for compound fuzzing | Sets the generated case count.                              |
| `SENLY_SCHEMA_SEED`   | `1584463873`                                        | Sets the deterministic seed from an unsigned decimal value. |

Live tests use `postgres:18-alpine` and `mysql:9.7`. The harness starts temporary containers with the Docker CLI and removes them after each suite.

## Design decisions

- Random generation uses stable seeds so every failure is reproducible.
- The corpus remains committed so fixed and regressed behavior stays visible.
- The semantic oracle does not call the SQL generators. This separation exposes shared generator mistakes.
- Tests live in one directory so test discovery and ownership remain explicit.
- Docker access is optional. The suite reports why live tests were skipped.

## Scope and test environment

- The semantic oracle models the constraint subset used by differential cases. Live tests cover trigger and engine-specific behavior.
- Live database tests run when Docker is available and `SENLY_SCHEMA_ORACLE` is not `0`.
- Generated cases supplement explicit regression cases. They do not replace them.

## Related documentation

- [`conformance/README.md`](conformance/README.md) describes the differential model and its boundaries.
- [`../../README.md`](../../README.md) describes the schema package.
