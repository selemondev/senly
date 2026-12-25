<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Schema</h1>

<p align="center">
  Define typed portable database tables and generate SQL migrations for PostgreSQL and MySQL.
</p>

<p align="center">
  <a href="https://senly.dev/docs/schema"><strong>Documentation</strong></a> · <a href="https://github.com/selemondev/senly/tree/dev/packages/schema">Source</a> · <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement      | Supported version     |
| ---------------- | --------------------- |
| Node.js          | `24` or later, or Bun |
| Database targets | PostgreSQL and MySQL  |

## Install

| Package manager | Command                           |
| --------------- | --------------------------------- |
| npm             | `npm install @senlys/schema@next` |
| pnpm            | `pnpm add @senlys/schema@next`    |
| Yarn            | `yarn add @senlys/schema@next`    |
| Bun             | `bun add @senlys/schema@next`     |

## Define a portable table

Declare a `workspaces` table in `schema.ts` with `defineTable` and infer its TypeScript row types.

`schema.ts`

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

`Workspace` resolves to `{ id: string; slug: string; createdAt: Date }`. `NewWorkspace` marks `id` and `createdAt` optional through `runtimeDefaultUuidV7()` and `defaultNow()`. Every column except `column.id()` starts nullable until the definition chains `.notNull()` or `.primaryKey()`.

## Generate SQL

Compile `workspaces` once in `generate-sql.ts` with `buildSchema` and generate DDL for PostgreSQL and MySQL.

`generate-sql.ts`

```ts
import { buildSchema, generateSQL } from "@senlys/schema/engine";

import { workspaces } from "./schema.js";

const schema = buildSchema({ tables: { workspaces } });
const postgres = generateSQL({ dialect: "postgres", schema });
const mysql = generateSQL({ dialect: "mysql", schema });

console.log(postgres.sql.join("\n"));
console.log(mysql.sql.join("\n"));
```

Executing `generate-sql.ts` prints PostgreSQL and MySQL DDL for the `workspaces` table and the `workspaces_slug_key` unique index on `slug`. Neither `buildSchema` nor `generateSQL` opens a database connection.

## Entry points

| Module                  | Exports                                                                                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@senlys/schema`        | `column`, `defineTable`, `definePlugin`, constraints, expressions, mutation guards, and row inference types (`InferSelect`, `InferInsert`, `InferPhysicalSelect`, `InferPhysicalInsert`) |
| `@senlys/schema/engine` | `buildSchema`, `defineSchema`, `generateSQL`, `generateTriggers`, `introspect`, `diffSchema`, `SchemaError`, `RenameError`, and `registrySQL`                                            |

## Documentation

- [Schema overview](https://senly.dev/docs/schema)
- [Schema quick start](https://senly.dev/docs/schema/quickstart)
- [Column types](https://senly.dev/docs/schema/columns)
- [Tables and constraints](https://senly.dev/docs/schema/tables/define-table)
- [Schema engine](https://senly.dev/docs/schema/engine)
- [Organize tables](https://senly.dev/docs/schema/project-structure)
- [Database migrations](https://senly.dev/docs/database/migrations)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/schema/LICENSE). © 2026 Senly.
