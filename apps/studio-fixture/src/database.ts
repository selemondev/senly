import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Pool } from "pg";

import { POSTGRES_URL } from "./containers";

/**
 * The DDL the Senly test suite generates from the compiled schema — the same
 * 49 tables a real deployment gets, enums, checks and foreign keys included.
 */
const SCHEMA_SQL_PATH = fileURLToPath(
	new URL(
		"../../../packages/senly/tests/support/schema.pg.sql",
		import.meta.url,
	),
);

/**
 * One pool shared by the seed script and the Senly instance. `DATABASE_URL`
 * lets the fixture point at any Postgres; by default it is the container
 * `bun run up` started.
 */
export const pool = new Pool({
	connectionString: process.env.DATABASE_URL ?? POSTGRES_URL,
	max: 10,
});

/**
 * Apply the Senly DDL unless it is already there.
 *
 * The DDL is not idempotent (`create type` / `create table` without
 * `if not exists`), so the presence of `customers` is the marker for "already
 * applied". Returns whether this call created the schema.
 */
export const applySchema = async (): Promise<boolean> => {
	const probe = await pool.query<{ applied: boolean }>(
		`select exists (
			select 1 from information_schema.tables
			where table_schema = 'public' and table_name = 'customers'
		) as applied`,
	);
	if (probe.rows[0]?.applied === true) {
		return false;
	}
	await pool.query(readFileSync(SCHEMA_SQL_PATH, "utf8"));
	return true;
};
