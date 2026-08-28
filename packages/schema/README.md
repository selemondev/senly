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
- A property, regression, and live-database conformance harness.

It does not provide migrations, runtime queries, or an ORM.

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
      .when(
        and(table.deleted.eq(false), table.externalReference.isNotNull()),
      ),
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
import {
  accessReviews,
  documents,
  members,
  workspaces,
} from "./schema.js";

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

Both artifact groups start with the required session configuration. The package generates SQL but does not connect to a database or run migrations.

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

The suite measures compilation, PostgreSQL and MySQL generation, mutation-guard generation, and the complete pipeline.

It uses deterministic fixtures with 25, 50, 100, 200, 400, 800, and 1,600 tables. Fixture construction and precompilation happen outside the timed generator cases.

Vitest reports throughput, mean duration, percentiles, sample count, and relative margin of error. The scaling analysis reports the empirical power and normalized model error.

The JSON report is local and ignored by Git.

Benchmarks report a baseline only. They do not run during `bun run test` and do not fail CI on timing thresholds.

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

| Variable | Default | Effect |
| --- | --- | --- |
| `SENLY_SCHEMA_ORACLE` | enabled when Docker is available | Set to `0` to skip live database tests. |
| `SENLY_SCHEMA_RUNS` | `200` or `300`, depending on the suite | Sets the number of generated cases. |
| `SENLY_SCHEMA_SEED` | `1584463873` | Sets the deterministic seed from an unsigned decimal value. |

## Design decisions

- Validation rejects non-portable shapes instead of emitting SQL with different behavior on each database.
- The IR is immutable so generators and validators observe the same schema state.
- MySQL emulation rules are shared by validation and generation to prevent drift.
- The manifest omits `sideEffects` because Bun 1.3.14 emits an invalid engine barrel when automatic barrel optimization is enabled. Re-add it only after both entry-point smoke tests pass with an upgraded Bun.
- Bun code splitting keeps both entry points on one builder module. Separate bundles duplicate the private column-builder symbol and break plugin callbacks that use root builders.
- The `dev-source` condition gives TypeScript direct source navigation. Runtime resolution still uses `dist`, and the source allowlist excludes the harness.
- The conformance harness keeps regression inputs as committed data.

## Limitations

- The published package is ESM-only and requires Node.js 24 or later.
- Compiler, IR, and generator exports are available only from `@senly/schema/engine`.
- Live test execution requires Docker and uses configured PostgreSQL and MySQL release lines.

## Related documentation

- [`src/harness/README.md`](src/harness/README.md) describes the complete verification harness.
- [`src/harness/conformance/README.md`](src/harness/conformance/README.md) describes the differential conformance model.
