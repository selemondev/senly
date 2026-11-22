import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SENLY_SCHEMA_VERSION } from "@senly/core";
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

const recordSchemaVersion = async (client: Queryable): Promise<void> => {
	if (SENLY_SCHEMA_VERSION === null) return;
	await client.query(
		"create table if not exists senly_migrations (id varchar(64) primary key, applied_at timestamp(6) with time zone not null default now())",
	);
	await client.query(
		"insert into senly_migrations (id) values ($1) on conflict (id) do nothing",
		[SENLY_SCHEMA_VERSION],
	);
};

export const applySchema = async (
	client: Queryable = pool,
): Promise<boolean> => {
	const probe = await client.query<{ applied: boolean }>(
		`select exists (
			select 1 from information_schema.tables
			where table_schema = 'public' and table_name = 'customers'
		) as applied`,
	);
	if (probe.rows[0]?.applied !== true) {
		await client.query(readFileSync(SCHEMA_SQL_PATH, "utf8"));
	}
	await recordSchemaVersion(client);
	return probe.rows[0]?.applied !== true;
};
