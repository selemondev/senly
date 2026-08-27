# Differential conformance suite

The differential conformance suite checks that one schema has the same observable behavior in PostgreSQL, MySQL, and an independent semantic model.

It is for contributors who change portable constraints or database-specific lowering.

## Why it exists

Two database engines can accept the same generated SQL and still disagree with the declared schema intent. Generated SQL alone cannot detect that shared mistake.

The suite adds an implementation that reads only schema IR. It does not use SQL generation code or database metadata.

## What it does

Each differential case defines:

- Setup statements that create the required database state.
- One operation that attacks a schema rule.
- The expected accept or reject result.

Four observers evaluate the operation:

1. The declared case expectation.
2. The in-memory semantic oracle.
3. PostgreSQL.
4. MySQL.

A case passes only when all available observers agree.

## How it works

The tenant-payment fixture combines tenant-scoped foreign keys, positive checks, and conditional unique constraints. It exercises rules that can interact across layers.

The compound-schema generator varies these rules with deterministic seeds. The compound fuzz test compares planner expectations with semantic-oracle decisions.

The live runner creates a fresh database state for each case. It reports the DDL, setup statements, and failed operation when outcomes differ.

## Running the suite

Run the complete repository suite from the repository root:

```bash
bun run test
```

Run only conformance tests:

```bash
bunx vitest run \
  packages/schema/src/harness/tests/tenant-payments.test.ts \
  packages/schema/src/harness/tests/tenant-payments.integration.test.ts \
  packages/schema/src/harness/tests/differential-oracle.test.ts \
  packages/schema/src/harness/tests/differential-oracle.integration.test.ts \
  packages/schema/src/harness/tests/compound-fuzz.test.ts \
  packages/schema/src/harness/tests/feature-manifest.test.ts
```

Live cases require Docker. Set `SENLY_SCHEMA_ORACLE=0` to run only offline tests.

## Boundaries

The semantic oracle models:

- Nullability and primary-key uniqueness.
- Unique and conditional unique constraints.
- Check expressions with SQL three-valued logic.
- Single-column and compound foreign keys.

It does not model every mutation guard or database-specific JSON equality rule. Live tests cover behavior that requires database triggers or engine-specific semantics.

## Related documentation

- [`../README.md`](../README.md) describes the complete harness.
- [`../tests/`](../tests/) contains every harness test.
