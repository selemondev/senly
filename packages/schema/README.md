# `@senly/schema`

`@senly/schema` defines portable database schemas for PostgreSQL and MySQL. It compiles typed builder input into immutable IR and generates dialect-specific DDL.

## Why it exists

A schema can be valid on one database and unsafe or unsupported on another. This package rejects known incompatibilities before SQL reaches either database.

The package is for TypeScript applications that define schemas for both supported databases. Its root export contains the schema-authoring API.

## What it does

The package currently provides:

- Builders for columns, tables, expressions, constraints, and plugins.
- Schema compilation with plugin ordering and foreign-key resolution.
- Structural, naming, portability, and dialect-limit validation.
- PostgreSQL and MySQL SQL generation.
- Trigger generation for mutation guards and MySQL emulation.
- Migration planning from a live PostgreSQL or MySQL database, with refusals and the `senly_tables` record.
- A property, regression, and live-database conformance harness.

It does not provide runtime queries or an ORM. It plans migrations and never runs them.

## How it works

Builder objects expose immutable IR snapshots. `buildSchema` composes tables and plugins, resolves deferred references, validates the schema, and returns schema IR.

The SQL generators consume schema IR. They emit PostgreSQL or MySQL DDL and lower behavior that MySQL cannot represent directly.

The harness generates adversarial schemas and write sequences. It compares expected behavior with generated artifacts and live database results.

## Usage

The examples below form one portable workspace schema. The root entry point defines schemas. The engine entry point compiles and renders them.

### Define tables, constraints, and row types

The object key is the TypeScript property name. The string passed to each column builder is the physical database name.

```ts
import {
	and,
	column,
	defineTable,
	foreignKey,
	freezeWhen,
	index,
	positive,
	requiredWhen,
	unique,
	type InferInsert,
	type InferPhysicalSelect,
	type InferSelect,
} from "@senly/schema";

export const workspaces = defineTable(
	"workspaces",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		slug: column.string("slug", { length: 80 }).notNull(),
		name: column.string("name", { length: 160 }).notNull(),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [unique("workspaces_slug_key").on(table.slug)],
);

export const members = defineTable(
	"members",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		workspaceId: column.uuid("workspace_id").notNull(),
		email: column.string("email", { length: 320 }).notNull(),
		role: column
			.enum("role", ["owner", "editor", "viewer"] as const, {
				enumName: "member_role",
			})
			.notNull(),
		displayName: column.string("display_name", { length: 120 }),
		preferences: column
			.json("preferences")
			.$type<{ theme: "light" | "dark" }>(),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [
		foreignKey("members_workspace_fk")
			.columns(table.workspaceId)
			.references((schema) => schema.workspaces!.id!)
			.onDelete("restrict"),
		unique("members_workspace_id_key").on(table.workspaceId, table.id),
		unique("members_workspace_email_key").on(table.workspaceId, table.email),
		index("members_workspace_idx").on(table.workspaceId),
	],
);

export const documents = defineTable(
	"documents",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		workspaceId: column.uuid("workspace_id").notNull(),
		authorId: column.uuid("author_id").notNull(),
		revision: column.integer("revision").notNull().default(1),
		title: column.string("title", { length: 200 }).notNull(),
		status: column
			.enum("status", ["draft", "published", "archived"] as const, {
				enumName: "document_status",
			})
			.notNull()
			.default("draft"),
		externalReference: column.string("external_reference", { length: 128 }),
		publishedAt: column.timestamptz("published_at"),
		deleted: column.boolean("deleted").notNull().default(false),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [
		foreignKey("documents_workspace_fk")
			.columns(table.workspaceId)
			.references((schema) => schema.workspaces!.id!)
			.onDelete("restrict"),
		foreignKey("documents_author_fk")
			.columns(table.workspaceId, table.authorId)
			.references((schema) => [
				schema.members!.workspaceId!,
				schema.members!.id!,
			])
			.onDelete("restrict"),
		positive("documents_revision_positive", table.revision),
		requiredWhen("documents_published_at_required", {
			when: table.status.ne("draft"),
			require: table.publishedAt,
		}),
		unique("documents_active_external_reference_key")
			.on(table.workspaceId, table.externalReference)
			.when(and(table.deleted.eq(false), table.externalReference.isNotNull())),
		index("documents_author_idx").on(table.authorId),
	],
);

export const accessReviews = defineTable(
	"access_reviews",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		workspaceId: column.uuid("workspace_id").notNull(),
		subjectMemberId: column.uuid("subject_member_id").notNull(),
		status: column
			.enum("status", ["pending", "approved", "rejected"] as const, {
				enumName: "access_review_status",
			})
			.notNull()
			.default("pending"),
		decidedAt: column.timestamptz("decided_at"),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [
		foreignKey("access_reviews_workspace_fk")
			.columns(table.workspaceId)
			.references((schema) => schema.workspaces!.id!)
			.onDelete("restrict"),
		foreignKey("access_reviews_subject_fk")
			.columns(table.workspaceId, table.subjectMemberId)
			.references((schema) => [
				schema.members!.workspaceId!,
				schema.members!.id!,
			])
			.onDelete("restrict"),
		requiredWhen("access_reviews_decided_at_required", {
			when: table.status.ne("pending"),
			require: table.decidedAt,
		}),
		index("access_reviews_subject_idx").on(table.subjectMemberId),
		freezeWhen(table.status, ["approved", "rejected"]),
	],
);

export type Member = InferSelect<typeof members>;
export type NewMember = InferInsert<typeof members>;
export type StoredMember = InferPhysicalSelect<typeof members>;

export const newMember: NewMember = {
	workspaceId: "01965f4c-7c53-7000-8000-000000000001",
	email: "owner@example.com",
	role: "owner",
};
```

`InferSelect` and `InferInsert` use the property keys from the table definition. `InferPhysicalSelect` uses physical database names.

`runtimeDefaultUuidV7()` marks a value that an application adapter supplies. It does not create a database default.

Foreign-key resolvers run after the complete schema graph exists. The non-null assertions identify tables and columns that this schema declares.

The conditional unique constraint applies only to active documents with an external reference. MySQL and PostgreSQL use different mechanisms but enforce the same rule.

`freezeWhen` permits an access review to enter a terminal decision. It rejects later updates, deletes, and truncation attempts for that table.

### Create plugins

A plugin can contribute tables, extend existing tables, or do both.

```ts
import {
	column,
	definePlugin,
	foreignKey,
	immutable,
	index,
	unique,
} from "@senly/schema";

export const activityPlugin = definePlugin({
	name: "activity",
	tables: (schema) => ({
		activityEvents: schema.table(
			"activity_events",
			{
				id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
				workspaceId: column.uuid("workspace_id").notNull(),
				memberId: column.uuid("member_id").notNull(),
				action: column.string("action", { length: 80 }).notNull(),
				externalReference: column.string("external_reference", { length: 128 }),
				payload: column
					.json("payload")
					.$type<Record<string, unknown>>()
					.notNull(),
				occurredAt: column.timestamptz("occurred_at").notNull().defaultNow(),
			},
			(table) => [
				foreignKey("activity_events_workspace_fk")
					.columns(table.workspaceId)
					.references((tables) => tables.workspaces!.id!)
					.onDelete("restrict"),
				foreignKey("activity_events_member_fk")
					.columns(table.workspaceId, table.memberId)
					.references((tables) => [
						tables.members!.workspaceId!,
						tables.members!.id!,
					])
					.onDelete("restrict"),
				index("activity_events_member_idx").on(table.memberId),
				unique("activity_events_external_reference_key").on(
					table.workspaceId,
					table.externalReference,
				),
				immutable(),
			],
		),
	}),
	extend: (schema) => ({
		members: schema.extendTable("members", {
			columns: {
				activityReference: column.string("activity_reference", { length: 64 }),
			},
		}),
	}),
});

export const activityIntegrityPlugin = definePlugin({
	name: "activity_integrity",
	dependsOn: ["activity"] as const,
	extend: (schema) => ({
		activity_events: schema.extendTable("activity_events", {
			columns: {
				signature: column.string("signature", { length: 128 }),
			},
		}),
	}),
});
```

Plugin names must be unique. Every dependency must exist, and dependency cycles are rejected.

The `tables` and `extend` callbacks return plain records synchronously. An extension can add columns and constraints, but it cannot redefine an existing column.

The outer key in an `extend` record names the physical target table. Mutation guards belong to the plugin that owns the table.

### Compile the schema and generate artifacts

Pass application tables and plugins to `buildSchema`. Apply schema DDL before mutation-guard DDL.

```ts
import {
	buildSchema,
	generateSQL,
	generateTriggers,
	SchemaError,
} from "@senly/schema/engine";

import { activityIntegrityPlugin, activityPlugin } from "./plugins.js";
import { accessReviews, documents, members, workspaces } from "./schema.js";

export const schema = buildSchema({
	tables: {
		workspaces,
		members,
		documents,
		accessReviews,
	},
	plugins: [activityPlugin, activityIntegrityPlugin] as const,
});

export const postgresDDL = generateSQL({
	dialect: "postgres",
	schema,
}).sql;

export const postgresGuards = generateTriggers({
	dialect: "postgres",
	schema,
}).sql;

export const mysqlDDL = generateSQL({
	dialect: "mysql",
	schema,
}).sql;

export const mysqlGuards = generateTriggers({
	dialect: "mysql",
	schema,
}).sql;

export const mysqlGuardScript = mysqlGuards.join("\n\n");

export const compileSchema = () => {
	try {
		return buildSchema({
			tables: { workspaces, members, documents, accessReviews },
			plugins: [activityPlugin, activityIntegrityPlugin] as const,
		});
	} catch (error) {
		if (error instanceof SchemaError) {
			for (const issue of error.issues) {
				console.error(issue.code, issue.table, issue.column, issue.message);
			}
		}
		throw error;
	}
};
```

`generateSQL` returns ordered SQL statements for either dialect. `generateTriggers` returns PostgreSQL statements or MySQL client-script fragments.

Apply every `generateSQL` statement first. Then apply PostgreSQL guard statements in order.

For MySQL, join the guard fragments as shown above and execute the result with the `mysql` client or another client that supports `DELIMITER`. Do not pass `delimiter $$` or `delimiter ;` to a normal driver query method.

Both artifact groups start with the required session configuration. `generateSQL` and `generateTriggers` do not connect to a database.

### Plan a migration

The engine entry point reads a live database, compares it with the compiled schema, and returns the statements to run. The package never opens a connection. The caller supplies a query function and runs the statements.

Read the live database with `introspect`. `query` runs one catalog query and returns `{ rows }`. PostgreSQL parameters use `$1`. MySQL parameters use `?`.

```ts
import { introspect } from "@senly/schema/engine";
import { Client } from "pg";

const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

export const live = await introspect({
	dialect: "postgres",
	query: (sql, params) => client.query(sql, params),
});
```

`introspect` returns the tables, columns, indexes, constraints and enums of the connection's current schema, plus the owners recorded in `senly_tables`.

Compare the result with the compiled schema using `diffSchema`.

```ts
import { diffSchema } from "@senly/schema/engine";

import { schema } from "./build.js";
import { live } from "./live.js";

export const plan = diffSchema({
	dialect: "postgres",
	schema,
	live,
	acceptDataLoss: false,
});
```

The plan has four fields:

| Field        | Content                                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `statements` | Ordered `{ sql, table, kind }` entries. Run them in order, one driver call each. `kind` is `create`, `add-column`, `add-index`, `alter`, `drop` or `registry`. |
| `refusals`   | Changes held back, each with `table`, an optional `column` and a `reason` sentence.                                                                            |
| `session`    | Session settings the statements assume. Run them first on the same connection. Empty when nothing is planned.                                                  |
| `upToDate`   | `true` when there are no statements and no refusals.                                                                                                           |

```ts
if (plan.refusals.length > 0) {
	for (const refusal of plan.refusals) {
		console.error(refusal.table, refusal.column, refusal.reason);
	}
	process.exit(1);
}

for (const setting of plan.session) await client.query(setting);
for (const statement of plan.statements) await client.query(statement.sql);
```

#### Refusals

The planner refuses a change instead of planning it in these cases:

| Refusal                                                                                                                                                          | Lifted by `acceptDataLoss: true` |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| A column in the database that the schema does not declare. Dropping it deletes its data.                                                                         | Yes                              |
| A column type change that can lose or reject values.                                                                                                             | Yes                              |
| A column that becomes `NOT NULL` while the database allows empty values.                                                                                         | Yes                              |
| A default that the planner cannot match to the schema's default.                                                                                                 | Yes                              |
| An index that becomes a stricter unique key.                                                                                                                     | Yes                              |
| A new required column without a default.                                                                                                                         | No                               |
| A table that looks renamed: the old table is gone from the schema or has the same columns as the new one, so the new table would start empty. Rename it by hand. | No                               |
| A name that another table holds: a table, index, constraint, foreign key or trigger name that a different table already uses.                                    | No                               |
| A foreign key to a table that the migration creates empty.                                                                                                       | No                               |
| Enum labels removed or reordered.                                                                                                                                | No                               |

`acceptDataLoss` lifts only the data loss refusals above. Every other refusal stays until the schema or the database changes. A column whose name starts with `senly_` is dropped without a refusal.

#### The `senly_tables` record

`registrySQL(dialect, tables)` returns the statements that create `senly_tables` and upsert one row per table. A plan carries them as `registry` statements.

```ts
import { REGISTRY_TABLE, registrySQL } from "@senly/schema/engine";

export const statements = registrySQL("postgres", schema.tables);
console.log(REGISTRY_TABLE);
```

`senly_tables` has two columns: `table_name`, the primary key, and `owner`, which holds `app` or `plugin:<name>`. The planner reads the owners to recognise a table that its owner no longer declares and to refuse a rename that looks like one.

### Compile once and reuse

`buildSchema` validates, clones, and freezes the complete graph. Call it once during application startup, build, or migration preparation.

Export the compiled schema and reuse it for every generator call. Do not compile inside request handlers or other repeated application paths.

Compiler outputs use a private weak trust cache, so generators can reuse them without another full validation pass. Frozen hand-built IR still receives full validation.

## Performance review

### What profiling found

The generators accept table definitions or compiled `SchemaIR`. They call `toSchemaIR` so untrusted input receives full validation.

Before this change, `toSchemaIR` validated an object before it checked whether the object was an immutable compiler result.

Each generator therefore repeated table validation, portability checks, issue filtering, and a complete immutability traversal.

CPU profiles showed that `toSchemaIR` and validation dominated generator time. SQL and trigger rendering used a much smaller share.

### Compilation flow before and after

#### Before: every generator repeated validation

```mermaid
sequenceDiagram
  participant App as Application
  participant Compiler
  participant Validator
  participant Generator

  App->>Compiler: buildSchema(tables, plugins)
  Compiler->>Compiler: Resolve the schema graph
  Compiler->>Validator: Validate structure and portability
  Validator-->>Compiler: Valid
  Compiler->>Compiler: Freeze SchemaIR
  Compiler-->>App: Immutable SchemaIR

  App->>Generator: Generate an artifact
  Generator->>Compiler: toSchemaIR(schema)
  Compiler->>Validator: Validate the complete graph again
  Validator-->>Compiler: Valid again
  Compiler->>Compiler: Confirm that the graph is immutable
  Compiler-->>Generator: Same SchemaIR
  Generator-->>App: Rendered artifact
```

#### After: trusted compiler output takes the fast path

```mermaid
sequenceDiagram
  participant App as Application
  participant Compiler
  participant Trust as Trust registry
  participant Validator
  participant Generator

  App->>Compiler: buildSchema(tables, plugins)
  Compiler->>Compiler: Resolve the schema graph
  Compiler->>Validator: Validate structure and portability
  Validator-->>Compiler: Valid
  Compiler->>Compiler: Freeze SchemaIR
  Compiler->>Trust: Register exact object identity
  Compiler-->>App: Trusted SchemaIR

  App->>Generator: Generate an artifact
  Generator->>Compiler: toSchemaIR(schema)
  Compiler->>Trust: Is this exact object trusted?
  alt Exact local buildSchema output
    Trust-->>Compiler: Yes
    Compiler-->>Generator: Reuse immediately
  else Any other schema object
    Trust-->>Compiler: No
    Compiler->>Validator: Run full validation
    Validator-->>Compiler: Validated SchemaIR
    Compiler-->>Generator: Validated SchemaIR
  end
  Generator-->>App: Rendered artifact
```

| Input path              | Compilation                             | Generation                                        |
| ----------------------- | --------------------------------------- | ------------------------------------------------- |
| Before this change      | Validate and freeze                     | Validate again, confirm immutability, then render |
| Trusted compiler output | Validate, freeze, and register identity | Check identity, then render                       |
| Any other schema object | Not applicable                          | Run full validation, then render                  |

The fast path trusts identity, not immutability alone. A caller can freeze invalid hand-built IR, so every unregistered object still receives full validation.

The trust registry is a `WeakSet`. It does not keep compiled schemas alive after application code releases them.

### Timing before and after

These results use the same deterministic 1,600-table fixture on an Apple M2 with Node.js 24.20.0.

| Operation           |     Before |      After |          Reduction |
| ------------------- | ---------: | ---------: | -----------------: |
| `buildSchema`       | 136.981 ms | 131.728 ms | No material change |
| PostgreSQL SQL      | 102.970 ms |  13.010 ms |          About 87% |
| MySQL SQL           | 112.725 ms |  21.488 ms |          About 81% |
| PostgreSQL triggers |  90.794 ms |   0.427 ms |        About 99.5% |
| MySQL triggers      |  90.828 ms |   0.594 ms |        About 99.3% |
| Complete pipeline   | 539.128 ms | 166.876 ms |          About 69% |

`buildSchema` remained stable because the optimization does not change compilation. The generator reductions come from removing repeated validation.

### Allocation sampling

V8 allocation sampling includes objects collected during the workload. The values are estimates, not exact byte counts.

| Operation           |    Before |   After |          Reduction |
| ------------------- | --------: | ------: | -----------------: |
| `buildSchema`       |   778 MiB | 783 MiB | No material change |
| PostgreSQL SQL      |   597 MiB |  79 MiB |          About 87% |
| MySQL SQL           |   632 MiB | 119 MiB |          About 81% |
| PostgreSQL triggers |   512 MiB | 2.7 MiB |        About 99.5% |
| MySQL triggers      |   511 MiB | 3.4 MiB |        About 99.3% |
| Complete pipeline   | 1,995 MiB | 662 MiB |          About 67% |

After garbage collection, the live 1,600-table results used 10.81 MiB for compiled IR and 3.27–6.84 MiB for generated SQL.

Trigger results used less than 0.3 MiB per dialect. Most workloads retained approximately zero heap after their results were released.

MySQL SQL retained about 2.67 MiB after release in this profile. One local observation is not enough to classify that memory as a leak.

### Safety properties

- Only the exact object returned by the local `buildSchema` enters the trust registry.
- Hand-built, frozen, cloned, deserialized, and cross-module schemas use the full validation path.
- Compiler output remains immutable.
- The trust registry uses weak references and does not create a permanent schema cache.
- The optimization does not change SQL, trigger behavior, error codes, or public API signatures.

### Remaining performance work

`cloneAndFreeze` remains the main compilation cost. Identifier checks and SQL rendering now dominate generator profiles.

The manual benchmark workflow targets a fixed self-hosted runner and uploads reports when that runner is available. Timing thresholds remain disabled until enough runs establish normal variance.

## Development

Run these commands from the repository root:

```bash
bun install
bun lint
bun --filter @senly/schema check-types
bun run test
```

Format the repository:

```bash
bun fmt
```

The full test command uses Docker when it is available. Set `SENLY_SCHEMA_ORACLE=0` to skip live PostgreSQL and MySQL tests.

## Benchmarks

Run the core schema benchmark from `packages/schema`:

```bash
bun run bench
```

Write the same report as JSON:

```bash
bun run bench:json
```

Run the benchmark and compare linear, `n log n`, quadratic, and exponential models:

```bash
bun run bench:scaling
```

Profile CPU time and allocation sampling for the 1,600-table fixture:

```bash
bun run profile:core
```

The profiler writes CPU profiles, allocation profiles, heap deltas, and a JSON summary to `benchmark-results`.

The suite times compilation, SQL generation, mutation guards, and migration planning separately for PostgreSQL and MySQL. The end-to-end case compiles once and generates SQL and guards for both dialects without migration planning. Migration planning starts from an empty catalog to measure initial creation and excludes database I/O, introspection, live upgrades, and data backfills.

| Family    | Table counts                      | Relationships                                                                                                                                |
| --------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Chain     | 25, 50, 100, 200, 400, 800, 1,600 | Every table in the chain includes conditional uniqueness, an index, and a check. Each table after the first also references its predecessor. |
| Sparse    | 25, 50, 100, 200                  | Every fourth table after the first references one earlier table chosen with seed `20261126`.                                                 |
| Dense     | 8, 16, 24, 32                     | Each table references every predecessor through separate columns, reaching 496 edges in the largest graph.                                   |
| Cycle     | 25, 50, 100, 200                  | Tables form one ring of nullable foreign keys so inserts succeed.                                                                            |
| Composite | 25, 50, 100, 200                  | Each link pairs a tenant key with the referenced ID and targets a two-column unique constraint.                                              |
| Plugins   | 25, 50, 100, 200                  | The application owns the first chain table, and each dependent plugin contributes up to ten more.                                            |

Before timing begins, the suite compiles each fixture, validates the graph, and verifies that the generated SQL and migration plans contain the expected tables, foreign keys, and update/delete guards. Introspection tests also apply representative 12-table plans to PGlite and MySQL and confirm that a second plan requires no work.

Each case requests 250 ms of warmup with at least two iterations, followed by 1,000 ms of measurement with at least five iterations. Vitest writes latency distributions and throughput to `benchmark-results/schema-core.json`, while `schema-environment.json` records the runtime, CPU, OS, architecture, memory, seed, fixture sizes, and timing settings. That memory snapshot includes all prepared fixtures and the test runner, so use the profiler for allocation data on the largest chain.

The analyzer fits median latency separately for each family and operation, reporting the sampled range, median growth, final p99, and sample count. Because small sample counts make tail estimates noisy, compare runs on the same machine and runtime under similar background load. Vitest module export getters can add overhead to hot generator calls, and the dense family increases column and constraint counts with table count. A fitted curve reflects only the observed samples and cannot establish asymptotic complexity.

The JSON and profiling reports are local and ignored by Git.

Benchmarks report a baseline only. They do not run during `bun run test` and do not fail CI on timing thresholds.

The manual `Schema benchmark` workflow targets `[self-hosted, linux, x64, schema-benchmark]`. This label must identify one fixed runner with Node.js 24.

The workflow uploads benchmark and profile reports for comparison. Add a regression threshold only after that runner has enough baseline history to establish normal variance.

## Build and package

Run these commands from `packages/schema`:

```bash
bun run build
bun run pack:dry-run
bun run publish:dry-run
```

The Bun bundler emits two Node-compatible ESM entry points and shared chunks with linked source maps. TypeScript emits the declaration tree into `dist`.

`pack:dry-run` lists the package files without creating a tarball. `publish:dry-run` runs validation and simulates publication without uploading.

## Configuration

The harness accepts these environment variables:

| Variable              | Default                                | Effect                                                      |
| --------------------- | -------------------------------------- | ----------------------------------------------------------- |
| `SENLY_SCHEMA_ORACLE` | enabled when Docker is available       | Set to `0` to skip live database tests.                     |
| `SENLY_SCHEMA_RUNS`   | `200` or `300`, depending on the suite | Sets the number of generated cases.                         |
| `SENLY_SCHEMA_SEED`   | `1584463873`                           | Sets the deterministic seed from an unsigned decimal value. |

## Design decisions

- Validation rejects non-portable shapes instead of emitting SQL with different behavior on each database.
- The IR is immutable so generators and validators observe the same schema state.
- MySQL emulation rules are shared by validation and generation to prevent drift.
- The manifest declares `sideEffects: false` because no module runs code on import. The build needs Bun 1.4.3 or later; Bun 1.3.14 emits an invalid engine barrel with this flag.
- Bun code splitting keeps both entry points on one builder module. Separate bundles duplicate the private column-builder symbol and break plugin callbacks that use root builders.
- The `dev-source` condition gives TypeScript direct source navigation. Runtime resolution still uses `dist`, and the source allowlist excludes the harness.
- The conformance harness keeps regression inputs as committed data.

## Runtime and development requirements

- Published artifacts use ESM and do not import Node.js built-ins.
- Schema authors import from `@senly/schema`. Toolchain code imports compiler, IR, and generator exports from `@senly/schema/engine`.
- Live database tests use Docker and the configured PostgreSQL and MySQL release lines.

## Related documentation

- [`src/harness/README.md`](src/harness/README.md) describes the complete verification harness.
- [`src/harness/conformance/README.md`](src/harness/conformance/README.md) describes the differential conformance model.
