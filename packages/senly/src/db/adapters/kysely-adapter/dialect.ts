import { SenlyError } from "@senly/errors";
import type { Dialect } from "kysely";
import { Kysely, MysqlDialect, PostgresDialect } from "kysely";
import type { Pool } from "pg";

import type { KyselyDatabaseType } from "@/core/types/db/adapter";
import type { DBRecord } from "@/core/types/db/db.interface";
import type { RuntimeDatabaseClient, SenlyOptions } from "@/core/types/init";

type DynamicKyselySchema = Record<string, DBRecord>;

interface KyselyWithExecutor {
	getExecutor(): { adapter: { supportsReturning: boolean } };
}

interface DialectWithAdapter {
	createAdapter(): { supportsReturning: boolean };
}

const hasKyselyExecutor = (
	value: RuntimeDatabaseClient,
): value is RuntimeDatabaseClient & KyselyWithExecutor =>
	"getExecutor" in value && value.getExecutor instanceof Function;

const hasCreateAdapter = (
	value: NonNullable<SenlyOptions["database"]>,
): value is NonNullable<SenlyOptions["database"]> & DialectWithAdapter =>
	"createAdapter" in value && value.createAdapter instanceof Function;

const isPostgresPool = (
	value: NonNullable<SenlyOptions["database"]>,
): value is NonNullable<SenlyOptions["database"]> & Pool =>
	!(value instanceof Function) && "connect" in value;

export const getKyselyDatabaseType = (
	db: SenlyOptions["database"],
): KyselyDatabaseType | null => {
	if (!db) {
		return null;
	}
	if ("dialect" in db) {
		return getKyselyDatabaseType(db.dialect);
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
		return (
			hasKyselyExecutor(db.db) &&
			db.db.getExecutor().adapter.supportsReturning === false
		);
	}
	const dialect = "dialect" in db ? db.dialect : db;
	if (dialect instanceof MysqlDialect) return true;
	return (
		hasCreateAdapter(dialect) &&
		dialect.createAdapter().supportsReturning === false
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
		// SAFETY: RuntimeDatabaseDialect is the structural contract for a Kysely Dialect.
		const kyselyDialect = db.dialect as Dialect;
		return {
			kysely: new Kysely<DynamicKyselySchema>({
				dialect: kyselyDialect,
			}),
			databaseType: db.type,
			transaction: db.transaction,
		};
	}

	let dialect: Dialect | undefined;

	const databaseType = getKyselyDatabaseType(db);

	if ("createDriver" in db) {
		// SAFETY: a database option with createDriver is a Kysely Dialect.
		dialect = db as Dialect;
	}

	if (isPostgresPool(db)) {
		dialect = new PostgresDialect({
			pool: db,
		});
	}

	return {
		kysely: dialect ? new Kysely<DynamicKyselySchema>({ dialect }) : null,
		databaseType,
		transaction: undefined,
	};
};
