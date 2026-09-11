import type { SchemaInput } from "@senly/schema/engine";

import type { DatabaseRuntime } from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { createDrizzleRuntime } from "./drizzle-runtime";

/**
 * A native `mysql2` pool (callback or promise flavour).
 *
 * STRUCTURAL: typed structurally so the framework does not require `mysql2` to
 * be installed unless a MySQL runtime is actually constructed, which means the
 * connection and teardown handles it returns cannot be named here.
 */
export interface MySqlPool {
	getConnection: (...args: never[]) => unknown;
	end: (...args: never[]) => unknown;
}

export interface MySqlRuntimeOptions {
	/**
	 * A precompiled Drizzle schema object — typically the schema the Senly CLI
	 * generates from the Portable Schema and the application imports at runtime.
	 */
	schema?: Record<string, unknown>;

	/**
	 * A Portable Schema (canonical DSL input / Schema IR, or an
	 * already-lowered Drizzle IR) compiled when the runtime is constructed.
	 */
	portableSchema?: SchemaIR | SchemaInput;
}

/**
 * Create a {@link DatabaseRuntime} from a native `mysql2` pool.
 *
 * Developers bring their own MySQL connection; the runtime adapts it to the
 * contract the Query Layer consumes. SQL composition is powered by Senly's
 * internal engine (drizzle-orm's builder) while execution goes through the
 * caller's pool — no Drizzle knowledge is required to use it.
 *
 * The driver module is loaded lazily: it (and `mysql2` itself) is required
 * only when a MySQL runtime is actually constructed.
 */
export const createMySqlRuntime = async (
	pool: MySqlPool,
	options: MySqlRuntimeOptions = {},
): Promise<DatabaseRuntime> => {
	const { drizzle } = await import("drizzle-orm/mysql2");
	const db = drizzle({ client: pool as never });
	return createDrizzleRuntime(db, {
		provider: "mysql",
		schema: options.schema,
		portableSchema: options.portableSchema,
	});
};
