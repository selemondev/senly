<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Schema</h1>

<p align="center">
  TypeScript table definitions for PostgreSQL and MySQL.
</p>

<p align="center">
  <a href="https://senly.dev/docs/schema">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/schema">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Schema generates SQL and TypeScript types from the same table definitions.

## Features

- **[Table design](https://senly.dev/docs/schema/tables/define-table)** · Choose column types, primary keys, and default values.
- **[Row types](https://senly.dev/docs/schema/columns)** · See which fields you must provide when you add a row.
- **[Constraints](https://senly.dev/docs/schema/tables/define-table)** · Prevent duplicate values in a column.
- **[Migrations](https://senly.dev/docs/database/migrations)** · Compare table definitions with an existing database and plan the changes.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun.

```sh
npm install @senlys/schema@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/schema@next`
- Yarn · `yarn add @senlys/schema@next`
- Bun · `bun add @senlys/schema@next`

</details>

### Basic Usage

`src/schema.ts`

```ts
import { column, defineTable } from "@senlys/schema";

export const plans = defineTable("plans", {
	id: column.uuid("id").primaryKey(),
	name: column.string("name", { length: 80 }).notNull(),
});
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
