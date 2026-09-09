import type { SchemaInput } from "@senly/schema/engine";
import type { Pool } from "pg";

import type { DatabaseRuntime } from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { createDrizzleRuntime } from "./drizzle-runtime";

export interface PostgresRuntimeOptions {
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
 * Create a {@link DatabaseRuntime} from a native `pg` pool.
 *
 * Developers bring their own PostgreSQL connection; the runtime adapts it to
 * the contract the Query Layer consumes. SQL composition is powered by
 * Senly's internal engine (drizzle-orm's builder) while execution goes
 * through the caller's pool — no Drizzle knowledge is required to use it.
 *
 * The driver module is loaded lazily so applications that never construct a
 * PostgreSQL runtime do not pay for it.
 */
export const createPostgresRuntime = async (
	pool: Pool,
	options: PostgresRuntimeOptions = {},
): Promise<DatabaseRuntime> => {
	const { drizzle } = await import("drizzle-orm/node-postgres");
	return createDrizzleRuntime(drizzle(pool), {
		provider: "pg",
		schema: options.schema,
		portableSchema: options.portableSchema,
	});
};
