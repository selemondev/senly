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

The examples below form one portable billing schema. The root entry point defines schemas. The engine entry point compiles and renders them.

### Define tables, constraints, and row types

The object key is the TypeScript property name. The string passed to each column builder is the physical database name.

```ts
// schema.ts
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

export const organizations = defineTable(
  "organizations",
  {
    id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
    slug: column.string("slug", { length: 80 }).notNull(),
    name: column.string("name", { length: 160 }).notNull(),
    createdAt: column.timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [unique("organizations_slug_key").on(table.slug)],
);

export const customers = defineTable(
  "customers",
  {
    id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
    organizationId: column.uuid("organization_id").notNull(),
    email: column.string("email", { length: 320 }).notNull(),
    status: column
      .enum("status", ["active", "suspended"] as const, {
        enumName: "customer_status",
      })
      .notNull()
      .default("active"),
    displayName: column.string("display_name", { length: 120 }),
    profile: column.json("profile").$type<{ locale: string }>(),
    createdAt: column.timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey("customers_organization_fk")
      .columns(table.organizationId)
      .references((schema) => schema.organizations!.id!)
      .onDelete("restrict"),
    unique("customers_organization_id_key").on(
      table.organizationId,
      table.id,
    ),
    unique("customers_organization_email_key").on(
      table.organizationId,
      table.email,
    ),
    index("customers_organization_idx").on(table.organizationId),
  ],
);

export const paymentIntents = defineTable(
  "payment_intents",
  {
    id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
    organizationId: column.uuid("organization_id").notNull(),
    customerId: column.uuid("customer_id").notNull(),
    amountMinor: column.bigint("amount_minor").notNull(),
    currency: column
      .enum("currency", ["KES", "UGX"] as const, {
        enumName: "currency_code",
      })
      .notNull(),
    status: column
      .enum("status", ["pending", "succeeded", "failed"] as const, {
        enumName: "payment_status",
      })
      .notNull()
      .default("pending"),
    providerReference: column.string("provider_reference", { length: 128 }),
    succeededAt: column.timestamptz("succeeded_at"),
    deleted: column.boolean("deleted").notNull().default(false),
    createdAt: column.timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey("payment_intents_organization_fk")
      .columns(table.organizationId)
      .references((schema) => schema.organizations!.id!)
      .onDelete("restrict"),
    foreignKey("payment_intents_customer_fk")
      .columns(table.organizationId, table.customerId)
      .references((schema) => [
        schema.customers!.organizationId!,
        schema.customers!.id!,
      ])
      .onDelete("restrict"),
    positive("payment_intents_amount_positive", table.amountMinor),
    requiredWhen("payment_intents_success_fields", {
      when: table.status.eq("succeeded"),
      require: [table.providerReference, table.succeededAt],
    }),
    unique("payment_intents_active_provider_key")
      .on(table.organizationId, table.providerReference)
      .when(
        and(table.deleted.eq(false), table.providerReference.isNotNull()),
      ),
    index("payment_intents_customer_idx").on(table.customerId),
  ],
);

export const payouts = defineTable(
  "payouts",
  {
    id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
    organizationId: column.uuid("organization_id").notNull(),
    amountMinor: column.bigint("amount_minor").notNull(),
    status: column
      .enum("status", ["pending", "succeeded", "failed"] as const, {
        enumName: "payout_status",
      })
      .notNull()
      .default("pending"),
    createdAt: column.timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey("payouts_organization_fk")
      .columns(table.organizationId)
      .references((schema) => schema.organizations!.id!)
      .onDelete("restrict"),
    positive("payouts_amount_positive", table.amountMinor),
    freezeWhen(table.status, ["succeeded", "failed"]),
  ],
);

export type Customer = InferSelect<typeof customers>;
export type NewCustomer = InferInsert<typeof customers>;
export type StoredCustomer = InferPhysicalSelect<typeof customers>;

export const newCustomer: NewCustomer = {
  organizationId: "01965f4c-7c53-7000-8000-000000000001",
  email: "owner@example.com",
};
```

`InferSelect` and `InferInsert` use the property keys from the table definition. `InferPhysicalSelect` uses physical database names.

`runtimeDefaultUuidV7()` marks a value that an application adapter supplies. It does not create a database default.

Foreign-key resolvers run after the complete schema graph exists. The non-null assertions identify tables and columns that this schema declares.

The conditional unique constraint applies only to active rows with a provider reference. MySQL and PostgreSQL use different mechanisms but enforce the same rule.

`freezeWhen` permits the transition into a terminal status. It rejects later updates, deletes, and truncation attempts for that table.

### Create plugins

A plugin can contribute tables, extend existing tables, or do both.

```ts
// plugins.ts
import {
  column,
  definePlugin,
  foreignKey,
  immutable,
  index,
  unique,
} from "@senly/schema";

export const auditPlugin = definePlugin({
  name: "audit",
  tables: (schema) => ({
    auditEvents: schema.table(
      "audit_events",
      {
        id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
        customerId: column.uuid("customer_id").notNull(),
        action: column.string("action", { length: 80 }).notNull(),
        externalReference: column.string("external_reference", { length: 128 }),
        payload: column
          .json("payload")
          .$type<Record<string, unknown>>()
          .notNull(),
        occurredAt: column.timestamptz("occurred_at").notNull().defaultNow(),
      },
      (table) => [
        foreignKey("audit_events_customer_fk")
          .columns(table.customerId)
          .references((tables) => tables.customers!.id!)
          .onDelete("restrict"),
        index("audit_events_customer_idx").on(table.customerId),
        unique("audit_events_external_reference_key").on(
          table.externalReference,
        ),
        immutable(),
      ],
    ),
  }),
  extend: (schema) => ({
    customers: schema.extendTable("customers", {
      columns: {
        auditReference: column.string("audit_reference", { length: 64 }),
      },
    }),
  }),
});

export const auditIntegrityPlugin = definePlugin({
  name: "audit_integrity",
  dependsOn: ["audit"] as const,
  extend: (schema) => ({
    audit_events: schema.extendTable("audit_events", {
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
// compile.ts
import {
  buildSchema,
  generateSQL,
  generateTriggers,
  SchemaError,
} from "@senly/schema/engine";
import { auditIntegrityPlugin, auditPlugin } from "./plugins.js";
import {
  customers,
  organizations,
  paymentIntents,
  payouts,
} from "./schema.js";

export const schema = buildSchema({
  tables: {
    organizations,
    customers,
    paymentIntents,
    payouts,
  },
  plugins: [auditPlugin, auditIntegrityPlugin] as const,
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
      tables: { organizations, customers, paymentIntents, payouts },
      plugins: [auditPlugin, auditIntegrityPlugin] as const,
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
