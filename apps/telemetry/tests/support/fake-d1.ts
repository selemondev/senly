import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import type {
	D1Database,
	D1PreparedStatement,
	D1Result,
	D1Value,
} from "../../src/d1";

const migrationsDir = new URL("../../migrations/", import.meta.url);
const migrations = readdirSync(migrationsDir)
	.filter((name) => name.endsWith(".sql"))
	.sort()
	.map((name) => readFileSync(new URL(name, migrationsDir), "utf8"));

// The subset of the D1 binding the Worker uses, backed by a real in-memory SQLite database so
// the migrations and every query run as written.
export function createFakeD1() {
	const sqlite = new DatabaseSync(":memory:");
	for (const migration of migrations) sqlite.exec(migration);

	const statement = (
		query: string,
		params: D1Value[],
	): D1PreparedStatement => ({
		bind: (...values) => statement(query, values),
		run: async () => {
			sqlite.prepare(query).run(...params);
			return { results: [] };
		},
		all: async <T>() => {
			// SAFETY: callers name the row shape their SELECT produces, as with the real binding.
			const results = sqlite.prepare(query).all(...params) as T[];
			return { results };
		},
	});

	const db: D1Database = {
		prepare: (query) => statement(query, []),
		batch: async (statements) => {
			sqlite.exec("BEGIN");
			try {
				const results: D1Result<never>[] = [];
				for (const item of statements) results.push(await item.run());
				sqlite.exec("COMMIT");
				return results;
			} catch (error) {
				sqlite.exec("ROLLBACK");
				throw error;
			}
		},
	};

	return { db, sqlite };
}
