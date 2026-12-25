<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Schema</h1>

<p align="center">
  Write portable TypeScript schemas for PostgreSQL and MySQL.
</p>

<p align="center">
  <a href="https://senly.dev/docs/schema">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/schema">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Schema models database tables in TypeScript for PostgreSQL and MySQL. You declare columns and constraints once, infer select and insert types, and generate SQL migrations.

## Features

- **[Table definitions](https://senly.dev/docs/schema/tables/define-table)** · Define columns, keys, and constraints for a table.
- **[Typed columns](https://senly.dev/docs/schema/columns)** · Infer select and insert row types from your column definitions.
- **[SQL generation](https://senly.dev/docs/schema/engine)** · Generate SQL for PostgreSQL or MySQL without connecting to a database.
- **[Database migrations](https://senly.dev/docs/database/migrations)** · Compare the current database with the new table definitions to plan a migration.

## Getting Started

Use Node.js 24 or later, or Bun. Senly Schema targets PostgreSQL and MySQL.

```sh
npm install @senlys/schema@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/schema@next`
- Yarn · `yarn add @senlys/schema@next`
- Bun · `bun add @senlys/schema@next`

</details>

Follow the [Schema quick start](https://senly.dev/docs/schema/quickstart) to define a table and print the SQL to create it.

<details>
<summary>Define a portable table</summary>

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

</details>

<details>
<summary>Generate SQL</summary>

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

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
