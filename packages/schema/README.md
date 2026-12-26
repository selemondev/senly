<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Schema</h1>

<p align="center">
  A type-safe, extensible database schema compiler for TypeScript.
</p>

<p align="center">
  <a href="https://senly.dev/docs/schema">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/schema">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Schema is an open-source, declarative database schema
definition and compilation toolkit for TypeScript.

Define your data model once and compile it into PostgreSQL or
MySQL, with inferred TypeScript types, database constraints,
indexes, relationships, and migration plans derived from the
same schema definitions.

Its extensible architecture allows developers to introduce
new tables, extend existing schemas, and compose data models
through plugins without modifying the underlying definitions.

Although Schema provides the database foundation for Senly's
billing infrastructure, it can be used independently to define
and manage data models for other applications, libraries,
and frameworks.

## Why Senly Schema?

A database schema represents more than a collection of tables
and columns. It defines the structure, relationships, constraints,
and invariants of an application's data.

Senly Schema makes these definitions programmable and composable
while separating schema authoring from database-specific
SQL generation.

Developers can describe their intended data model in TypeScript,
extend it through independently developed plugins, and compile
it against a supported database dialect.

## Features

- **Declarative schema definitions** — Define tables, columns,
  relationships, constraints, and indexes in TypeScript.
- **Type inference** — Derive select and insert types directly
  from schema definitions.
- **Dialect-independent authoring** — Describe data models
  independently of PostgreSQL and MySQL SQL syntax.
- **Dialect-specific compilation** — Generate SQL appropriate
  for the selected database engine.
- **Schema composition** — Combine independently defined
  tables and schema modules.
- **Plugin architecture** — Introduce new tables and extend
  existing data models without modifying their original definitions.
- **Constraints and indexes** — Define primary keys, foreign keys,
  unique constraints, and indexes.
- **Default values** — Define database-generated and
  runtime-generated defaults.
- **Schema validation** — Detect invalid or incompatible schema
  definitions before applying them to a database.
- **Mutation guards** — Express supported data mutation
  constraints within schema definitions.
- **Database introspection** — Inspect existing database structures.
- **Schema diffing** — Identify differences between intended
  and existing database schemas.
- **Migration generation** — Generate migration plans from
  detected schema changes.
- **Independent usage** — Use Schema without initializing
  Senly's billing engine.

## Architecture

Senly Schema separates schema authoring, composition, validation,
and dialect-specific compilation.

```mermaid
graph TD
    A[Table Definitions] --> D[Schema Builder]
    B[Plugins and Extensions] --> D
    C[Constraints and Relationships] --> D

    D --> E[Composed Schema]

    E --> F[TypeScript Type Inference]
    E --> G[Schema Engine]

    G --> H[Schema Validation]
    H --> I[Dialect Compilation]

    I --> J[PostgreSQL SQL]
    I --> K[MySQL SQL]

    L[Existing Database] --> M[Database Introspection]
    M --> N[Schema Diff]
    E --> N

    N --> O[Migration Plan]
```

Schema definitions describe the intended data model.
The schema engine translates those definitions into
database-specific representations.

SQL generation does not require an active database connection.

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

```sh
npm install @senlys/schema
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/schema

# Yarn
yarn add @senlys/schema

# Bun
bun add @senlys/schema
```

</details>

### Define a Table

Declare a table using the schema builder.

`src/schema.ts`

```ts
import {
	column,
	defineTable,
	unique,
	type InferInsert,
	type InferSelect,
} from "@senlys/schema";

export const workspaces = defineTable(
	"workspaces",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),

		slug: column.string("slug", { length: 80 }).notNull(),

		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [unique("workspaces_slug_key").on(table.slug)],
);

export type Workspace = InferSelect<typeof workspaces>;
export type NewWorkspace = InferInsert<typeof workspaces>;
```

The schema definition establishes the table's structure,
constraints, default values, and corresponding TypeScript types.

### Type Inference

Select and insert types are derived from the schema rather
than maintained as separate interfaces.

The preceding definition produces types equivalent to:

```ts
type Workspace = {
	id: string;
	slug: string;
	createdAt: Date;
};

type NewWorkspace = {
	id?: string;
	slug: string;
	createdAt?: Date;
};
```

Nullability, required fields, and default values are reflected
in the inferred types.

### Compile to SQL

Build a schema and generate SQL for PostgreSQL and MySQL
from the same table definitions.

`src/generate-sql.ts`

```ts
import { buildSchema, generateSQL } from "@senlys/schema/engine";

import { workspaces } from "./schema";

const schema = buildSchema({
	tables: { workspaces },
});

const postgres = generateSQL({
	dialect: "postgres",
	schema,
});

const mysql = generateSQL({
	dialect: "mysql",
	schema,
});

console.log(postgres.sql.join("\n"));
console.log(mysql.sql.join("\n"));
```

The schema engine generates dialect-specific SQL while
preserving the semantics of the original definitions within
the capabilities of each supported database.

## Schema Composition

Applications and frameworks frequently need to extend their
data models as new functionality is introduced.

Senly Schema provides a plugin-based architecture for composing
and extending schemas without requiring developers to modify
the original table definitions.

Plugins can contribute tables, extend existing models, and
introduce additional constraints and indexes.

```mermaid
graph TD
    A[Base Schema] --> E[Schema Composition]
    B[Plugin A] --> E
    C[Plugin B] --> E
    D[Application Extensions] --> E

    E --> F[Composed Schema]
    F --> G[Schema Validation]
    G --> H[Dialect Compilation]
```

This allows frameworks, libraries, and independently developed
packages to define their own data requirements while
participating in a shared schema.

For example, a commerce framework can define its customer
and product models, while independently developed plugins
introduce additional tables, relationships, and fields.

The resulting schema is composed and compiled as a single
data model.

See the [schema documentation](https://senly.dev/docs/schema)
for plugin definitions, composition, and extension mechanisms.

## Database Portability

Senly Schema provides a common schema authoring interface
for PostgreSQL and MySQL.

| Capability             | PostgreSQL | MySQL     |
| ---------------------- | ---------- | --------- |
| Table definitions      | Supported  | Supported |
| Column definitions     | Supported  | Supported |
| Primary keys           | Supported  | Supported |
| Foreign keys           | Supported  | Supported |
| Unique constraints     | Supported  | Supported |
| Indexes                | Supported  | Supported |
| SQL generation         | Supported  | Supported |
| Database introspection | Supported  | Supported |
| Schema diffing         | Supported  | Supported |
| Migration generation   | Supported  | Supported |

Database portability does not imply that every database
supports identical capabilities or semantics.

The schema engine accounts for dialect-specific restrictions
and representations when validating and compiling definitions.

## Schema Lifecycle

Senly Schema supports the lifecycle of a database schema,
from initial definition to subsequent structural changes.

```mermaid
graph LR
    A[Define] --> B[Compose]
    B --> C[Validate]
    C --> D[Compile]
    D --> E[Deploy]
    E --> F[Introspect]
    F --> G[Diff]
    G --> H[Migration Plan]
    H --> E
```

Database introspection and schema diffing allow developers
to compare their intended schema against an existing database
and generate migration plans.

Developers retain control over when and how generated SQL
is applied to their databases.

Review generated SQL and migration plans before applying
structural changes to production databases.

See the [migration documentation](https://senly.dev/docs/database/migrations)
for supported migration operations and workflows.

## Package Entry Points

Senly Schema separates schema authoring from compilation
and database inspection.

| Entry point             | Responsibility                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `@senlys/schema`        | Schema definitions, column builders, constraints, expressions, plugins, mutation guards, and type inference. |
| `@senlys/schema/engine` | Schema composition, validation, SQL generation, trigger generation, introspection, and schema diffing.       |

### Schema Authoring

| Export                | Description                              |
| --------------------- | ---------------------------------------- |
| `column`              | Typed column definitions.                |
| `defineTable`         | Declarative table definitions.           |
| `definePlugin`        | Composable schema extensions.            |
| `InferSelect`         | Infer selected row types.                |
| `InferInsert`         | Infer insertion types.                   |
| `InferPhysicalSelect` | Infer physical database selection types. |
| `InferPhysicalInsert` | Infer physical database insertion types. |

### Schema Engine

| Export             | Description                                 |
| ------------------ | ------------------------------------------- |
| `buildSchema`      | Compose table definitions into a schema.    |
| `defineSchema`     | Define a schema through the schema engine.  |
| `generateSQL`      | Compile a schema into dialect-specific SQL. |
| `generateTriggers` | Generate database triggers.                 |
| `introspect`       | Inspect an existing database structure.     |
| `diffSchema`       | Compare database schema representations.    |
| `registrySQL`      | Generate schema registry SQL.               |
| `SchemaError`      | Represent schema-related failures.          |
| `RenameError`      | Represent schema rename failures.           |

## Design Principles

### Single Source of Truth

Database definitions and their corresponding TypeScript types
originate from the same schema.

### Explicit Data Contracts

Column types, relationships, constraints, nullability, and
default values are declared as part of the data model.

### Dialect Independence

Schema definitions describe the intended data model without
requiring developers to author database-specific SQL directly.

### Composability

Schemas can be assembled from independently defined modules
and plugins, allowing applications and frameworks to extend
their data models without duplicating definitions.

### Separation of Concerns

Schema authoring, SQL compilation, database introspection,
and migration planning are distinct responsibilities.

### Infrastructure Ownership

Developers retain ownership of their database, schema definitions,
generated SQL, and migration workflows.

## Use Cases

Senly Schema can serve as the database foundation for:

- Extensible application frameworks.
- Billing and financial infrastructure.
- Commerce platforms.
- Authentication and authorization frameworks.
- Plugin-driven applications.
- Database development tooling.
- Applications targeting multiple database dialects.
- Shared data models across independently developed packages.

Its applicability is not limited to billing-related data models.

## Related Packages

| Package                       | Description                                                          |
| ----------------------------- | -------------------------------------------------------------------- |
| [Core](../senly)              | Programmable billing infrastructure built on extensible data models. |
| [CLI](../cli)                 | Schema generation, database migrations, and project tooling.         |
| [Shared](../shared)           | Common contracts, resource types, and utilities.                     |
| [State Machines](../machines) | Financial resource lifecycle and transition rules.                   |
| [Studio](../studio)           | Inspection and administration of billing infrastructure.             |

## Documentation

- [Schema Overview](https://senly.dev/docs/schema)
- [Quickstart](https://senly.dev/docs/schema/quickstart)
- [Column Definitions](https://senly.dev/docs/schema/columns)
- [Tables and Constraints](https://senly.dev/docs/schema/tables/define-table)
- [Schema Engine](https://senly.dev/docs/schema/engine)
- [Project Structure](https://senly.dev/docs/schema/project-structure)
- [Database Migrations](https://senly.dev/docs/database/migrations)

## Contributing

Senly Schema is free and open-source software.

Contributions to schema definitions, compilation, database
dialects, validation, migration tooling, and documentation
are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
