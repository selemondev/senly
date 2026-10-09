import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Pool, type QueryResultRow } from "pg";

import { POSTGRES_URL } from "./containers";

/** DDL the Senly test suite generates from the compiled schema: the same tables, enums, checks and keys a real deployment gets. */
const SCHEMA_SQL_PATH = fileURLToPath(
	new URL(
		"../../../packages/senly/tests/support/schema.pg.sql",
		import.meta.url,
	),
);

/** Shared by the seed script and the Senly instance; `DATABASE_URL` overrides the fixture container. */
export const pool = new Pool({
	connectionString: process.env.DATABASE_URL ?? POSTGRES_URL,
	max: 10,
});

/** The slice of `pg.Pool` the schema and seed use, so an in-process Postgres such as PGlite can stand in. */
export interface Queryable {
	query<Row extends QueryResultRow = QueryResultRow>(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Row[] }>;
}

/** The DDL is not idempotent, so an existing `customers` table marks it applied; returns whether this call created it. */
export const applySchema = async (
	client: Queryable = pool,
): Promise<boolean> => {
	const probe = await client.query<{ applied: boolean }>(
		`select exists (
			select 1 from information_schema.tables
			where table_schema = 'public' and table_name = 'customers'
		) as applied`,
	);
	if (probe.rows[0]?.applied === true) {
		return false;
	}
	await client.query(readFileSync(SCHEMA_SQL_PATH, "utf8"));
	return true;
};
