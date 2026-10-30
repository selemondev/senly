import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Pool, type QueryResultRow } from "pg";

import { POSTGRES_URL } from "./containers";

const SCHEMA_SQL_PATH = fileURLToPath(
	new URL(
		"../../../packages/senly/tests/support/schema.pg.sql",
		import.meta.url,
	),
);

export const pool = new Pool({
	connectionString: process.env.DATABASE_URL ?? POSTGRES_URL,
	max: 10,
});

export interface Queryable {
	query<Row extends QueryResultRow = QueryResultRow>(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Row[] }>;
}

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
