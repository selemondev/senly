import { SenlyError } from "@senly/errors";
import { buildSchema } from "@senly/schema/engine";
import { sql as drizzleSql } from "drizzle-orm";
import type * as DrizzleMySql from "drizzle-orm/mysql2";
import type * as DrizzleNodePostgres from "drizzle-orm/node-postgres";
import { type Kysely, sql as kyselySql } from "kysely";
import type { Pool } from "pg";

import type { MySqlPool, RuntimeClient } from "@/core/db/runtime";
import {
	SENLY_TABLES_VERSION,
	senlySchema,
	senlyTables,
} from "@/core/db/schema";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { importPeer } from "@/core/utils/optional-package";

import { getBaseAdapter } from "./get-base-adapter";

type DynamicKyselyDatabase = Kysely<Record<string, Record<string, unknown>>>;

export type SqlRow = Record<string, unknown>;

export interface SqlReader {
	dialect: "postgres" | "mysql";
	rows(statement: string): Promise<SqlRow[]>;
}

export interface OpenedDatabase {
	adapter: DBAdapter<SenlyOptions>;
	reader: SqlReader | null;
}

const rowsOf = (result: unknown): SqlRow[] => {
	const rows = Array.isArray(result)
		? result[0]
		: typeof result === "object" && result !== null && "rows" in result
			? result.rows
			: undefined;
	// SAFETY: pg and Kysely resolve to { rows } and mysql2 to [rows, fields]; each row is a plain column-to-value object.
	return Array.isArray(rows) ? (rows as SqlRow[]) : [];
};

const drizzleReader = (
	dialect: SqlReader["dialect"],
	client: Pick<RuntimeClient, "execute">,
): SqlReader => ({
	dialect,
	rows: async (statement) =>
		rowsOf(await client.execute(drizzleSql.raw(statement))),
});

export const openPoolReader = async (
	database: SenlyOptions["database"],
): Promise<SqlReader | null> => {
	if ("db" in database || "dialect" in database) return null;
	if ("connect" in database) {
		const { drizzle } = await importPeer<typeof DrizzleNodePostgres>(
			"drizzle-orm/node-postgres",
		);
		// SAFETY: a database option with connect and no Kysely keys is the pg Pool getAdapter hands to the Postgres runtime.
		return drizzleReader("postgres", drizzle(database as never));
	}
	if ("getConnection" in database) {
		const { drizzle } =
			await importPeer<typeof DrizzleMySql>("drizzle-orm/mysql2");
		// SAFETY: a database option with getConnection is the mysql2 pool getAdapter hands to the MySQL runtime, which passes it to drizzle the same way.
		return drizzleReader("mysql", drizzle({ client: database as never }));
	}
	return null;
};

const runtimeSchema = (options: SenlyOptions) => {
	const plugins = pluginSchemasToSchemaPlugins(options.plugins ?? []);
	return plugins.length === 0
		? senlySchema
		: buildSchema({
				schemaVersion: SENLY_TABLES_VERSION,
				tables: senlyTables,
				plugins,
			});
};

export const getAdapter = async (
	options: SenlyOptions,
): Promise<OpenedDatabase> => {
	let reader: SqlReader | null = null;
	const adapter = await getBaseAdapter(options, async (opts) => {
		const db = opts.database;
		if (!db) {
			throw new SenlyError("Failed to initialize database adapter");
		}

		if ("db" in db || "dialect" in db || "createDriver" in db) {
			const { createKyselyAdapter, kyselyAdapter } =
				await import("./kysely-adapter");
			const { kysely, transaction } = await createKyselyAdapter(opts);
			if (!kysely) {
				throw new SenlyError("Failed to initialize database adapter");
			}
			// SAFETY: createKyselyAdapter returns a Kysely instance for every input this branch accepts; its table map is the dynamic one.
			const dynamic = kysely as unknown as DynamicKyselyDatabase;
			reader = {
				dialect: "postgres",
				rows: async (statement) =>
					rowsOf(await kyselySql.raw(statement).execute(dynamic)),
			};
			return kyselyAdapter(dynamic, {
				transaction,
			})(opts);
		}

		const { drizzleAdapter } = await import("./drizzle-adapter");

		if ("connect" in db) {
			const { createPostgresRuntime } = await import("@/core/db/runtime");
			const runtime = await createPostgresRuntime(db as unknown as Pool, {
				portableSchema: runtimeSchema(opts),
			});
			reader = drizzleReader("postgres", runtime.client);
			return drizzleAdapter(runtime)(opts);
		}

		if ("getConnection" in db) {
			const { createMySqlRuntime } = await import("@/core/db/runtime");
			const runtime = await createMySqlRuntime(db as unknown as MySqlPool, {
				portableSchema: runtimeSchema(opts),
			});
			reader = drizzleReader("mysql", runtime.client);
			return drizzleAdapter(runtime)(opts);
		}

		throw new SenlyError(
			"Failed to initialize database adapter: unrecognized database connection. " +
				"Pass an adapter factory, a Kysely dialect, or a native pg/mysql2 pool.",
		);
	});
	return { adapter, reader };
};
