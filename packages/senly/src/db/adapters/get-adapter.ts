import { SenlyError } from "@senly/errors";
import type { Kysely } from "kysely";
import type { Pool } from "pg";

import type { MySqlPool } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

import { getBaseAdapter } from "./get-base-adapter";

// The runtime model/field set is resolved dynamically, so the Kysely instance
// is treated as an open table→row schema rather than a generated DB type.
type DynamicKyselyDatabase = Kysely<Record<string, Record<string, unknown>>>;

/**
 * Resolve the {@link DBAdapter} for `options.database`.
 *
 * Routing, in order:
 * 1. An adapter factory (e.g. `drizzleAdapter(...)`) — used as-is.
 * 2. Kysely shapes (`{ db }`, `{ dialect }`, or a raw Kysely `Dialect`) — the
 *    legacy Kysely query layer, kept for compatibility with existing setups.
 * 3. A native `pg` or `mysql2` pool — adapted through the Runtime Layer
 *    (`createPostgresRuntime` / `createMySqlRuntime`) and served by the
 *    runtime-backed Query Layer, with the Portable Schema compiled for the
 *    detected dialect.
 */
export const getAdapter = async (
	options: SenlyOptions,
): Promise<DBAdapter<SenlyOptions>> => {
	return getBaseAdapter(options, async (opts) => {
		const db = opts.database;
		if (!db) {
			throw new SenlyError("Failed to initialize database adapter");
		}

		// Kysely shapes — legacy compatibility path.
		if ("db" in db || "dialect" in db || "createDriver" in db) {
			const { createKyselyAdapter, kyselyAdapter } =
				await import("./kysely-adapter");
			const { kysely, transaction } = await createKyselyAdapter(opts);
			if (!kysely) {
				throw new SenlyError("Failed to initialize database adapter");
			}
			return kyselyAdapter(kysely as unknown as DynamicKyselyDatabase, {
				transaction,
			})(opts);
		}

		const { drizzleAdapter } = await import("./drizzle-adapter");

		// Native pg pool → PostgresRuntime → runtime-backed Query Layer.
		if ("connect" in db) {
			const { createPostgresRuntime } = await import("@/core/db/runtime");
			const runtime = await createPostgresRuntime(db as unknown as Pool, {
				portableSchema: senlySchema,
			});
			return drizzleAdapter(runtime)(opts);
		}

		// Native mysql2 pool → MySqlRuntime → runtime-backed Query Layer.
		if ("getConnection" in db) {
			const { createMySqlRuntime } = await import("@/core/db/runtime");
			const runtime = await createMySqlRuntime(db as unknown as MySqlPool, {
				portableSchema: senlySchema,
			});
			return drizzleAdapter(runtime)(opts);
		}

		throw new SenlyError(
			"Failed to initialize database adapter: unrecognized database connection. " +
				"Pass an adapter factory, a Kysely dialect, or a native pg/mysql2 pool.",
		);
	});
};
