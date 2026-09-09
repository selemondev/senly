import type { Dialect } from "kysely";
import { Kysely, PostgresDialect } from "kysely";
import type { Pool } from "pg";

import type { KyselyDatabaseType } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

// Kysely is built here for dynamic, runtime-resolved models (no generated DB
// type), so its schema is an open table→row map. Construction never exercises
// the column-level generics, so this stays clean and `any`-free.
type DynamicKyselySchema = Record<string, Record<string, unknown>>;

export const getKyselyDatabaseType = (
	db: SenlyOptions["database"],
): KyselyDatabaseType | null => {
	if (!db) {
		return null;
	}
	if ("dialect" in db) {
		return getKyselyDatabaseType(db.dialect as Dialect);
	}
	if ("createDriver" in db) {
		if (db instanceof PostgresDialect) {
			return "postgres";
		}
	}
	if ("connect" in db) {
		return "postgres";
	}
	return null;
};

export const createKyselyAdapter = async (config: SenlyOptions) => {
	const db = config.database;

	if (!db) {
		return {
			kysely: null,
			databaseType: null,
			transaction: undefined,
		};
	}

	if ("db" in db) {
		return {
			kysely: db.db,
			databaseType: db.type,
			transaction: db.transaction,
		};
	}

	if ("dialect" in db) {
		return {
			kysely: new Kysely<DynamicKyselySchema>({
				dialect: db.dialect as Dialect,
			}),
			databaseType: db.type,
			transaction: db.transaction,
		};
	}

	let dialect: Dialect | undefined;

	const databaseType = getKyselyDatabaseType(db);

	if ("createDriver" in db) {
		dialect = db as Dialect;
	}

	if ("connect" in db) {
		dialect = new PostgresDialect({
			pool: db as unknown as Pool,
		});
	}

	return {
		kysely: dialect ? new Kysely<DynamicKyselySchema>({ dialect }) : null,
		databaseType,
		transaction: undefined,
	};
};
