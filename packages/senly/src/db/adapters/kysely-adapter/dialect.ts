import { SenlyError } from "@senly/errors";
import type { Dialect } from "kysely";
import { Kysely, MysqlDialect, PostgresDialect } from "kysely";
import type { Pool } from "pg";

import type { KyselyDatabaseType } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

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

const runsOnMysql = (db: NonNullable<SenlyOptions["database"]>): boolean => {
	if ("type" in db && String(db.type) === "mysql") return true;
	if ("db" in db) {
		// SAFETY: the `db` option holds a Kysely instance, whose executor exposes its dialect adapter.
		const kysely = db.db as unknown as Partial<
			Pick<Kysely<DynamicKyselySchema>, "getExecutor">
		>;
		return kysely.getExecutor?.().adapter.supportsReturning === false;
	}
	const dialect = "dialect" in db ? db.dialect : db;
	if (dialect instanceof MysqlDialect) return true;
	return (
		"createAdapter" in dialect &&
		typeof dialect.createAdapter === "function" &&
		(dialect as Dialect).createAdapter().supportsReturning === false
	);
};

export const createKyselyAdapter = async (config: SenlyOptions) => {
	const db = config.database;

	if (db && runsOnMysql(db)) {
		throw new SenlyError(
			"Senly does not support the Kysely adapter on MySQL. Pass the mysql2 pool itself as the database option to run on MySQL, or use Kysely with PostgreSQL.",
		);
	}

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
