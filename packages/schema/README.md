<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Schema</h1>

<p align="center">
  Define typed portable database tables and generate SQL migrations for PostgreSQL and MySQL.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/schema"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/schema">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Schema supports Node.js 24 or later and Bun. Deno is not supported.

| Package manager | Install                           |
| --------------- | --------------------------------- |
| `npm`           | `npm install @senlys/schema@next` |
| `pnpm`          | `pnpm add @senlys/schema@next`    |
| `Yarn`          | `yarn add @senlys/schema@next`    |
| `Bun`           | `bun add @senlys/schema@next`     |

## Define a portable table

Declare a `workspaces` table with `defineTable` and infer its TypeScript row type.

`schema.ts`

```ts
import { column, defineTable, unique, type InferSelect } from "@senlys/schema";

export const workspaces = defineTable(
	"workspaces",
	{
		id: column.uuid("id").primaryKey(),
		slug: column.string("slug", { length: 80 }).notNull(),
	},
	(table) => [unique("workspaces_slug_key").on(table.slug)],
);

export type Workspace = InferSelect<typeof workspaces>;
```

`defineTable` defines the table structure and TypeScript row type. Call `buildSchema` and `generateSQL` to produce SQL statements.

## Generate SQL

```ts
import { buildSchema, generateSQL } from "@senlys/schema/engine";

import { workspaces } from "./schema.js";

const schema = buildSchema({ tables: { workspaces } });
const postgres = generateSQL({ dialect: "postgres", schema });
const mysql = generateSQL({ dialect: "mysql", schema });

console.log(postgres.sql, mysql.sql);
```

Declare keys, unique constraints, and column types in the definition. Inspect generated SQL diffs before applying migrations.

## Row types

| Type                                     | Field names                           |
| ---------------------------------------- | ------------------------------------- |
| `InferSelect<typeof workspaces>`         | TypeScript properties on a stored row |
| `InferInsert<typeof workspaces>`         | TypeScript properties for a new row   |
| `InferPhysicalSelect<typeof workspaces>` | Physical database column names        |

## Documentation

- [Schema quick start](https://beta.senly.dev/docs/schema/quickstart)
- [Organize tables](https://beta.senly.dev/docs/schema/project-structure)
- [Database migrations](https://beta.senly.dev/docs/database/migrations)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/schema/LICENSE). © 2026 Senly.
