import type { SchemaInput } from "@senly/schema/engine";

import type { DatabaseRuntime } from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { createDrizzleRuntime } from "./drizzle-runtime";

/** STRUCTURAL: a native `mysql2` pool typed by shape, so `mysql2` is needed only when a MySQL runtime is built. */
export interface MySqlPool {
	getConnection: (...args: never[]) => unknown;
	end: (...args: never[]) => unknown;
}

export interface MySqlRuntimeOptions {
	/** A precompiled Drizzle schema, usually the one the Senly CLI generates. */
	schema?: Record<string, unknown>;

	/** A Portable Schema (DSL input, Schema IR or Drizzle IR), compiled when the runtime is built. */
	portableSchema?: SchemaIR | SchemaInput;
}

/** Builds a runtime from a native `mysql2` pool; the driver loads only when this runs. */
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
