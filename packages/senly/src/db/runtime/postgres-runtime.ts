import type { SchemaInput } from "@senly/schema/engine";
import type { Pool } from "pg";

import type { DatabaseRuntime } from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { createDrizzleRuntime } from "./drizzle-runtime";

export interface PostgresRuntimeOptions {
	/** A precompiled Drizzle schema, usually the one the Senly CLI generates. */
	schema?: Record<string, unknown>;

	/** A Portable Schema (DSL input, Schema IR or Drizzle IR), compiled when the runtime is built. */
	portableSchema?: SchemaIR | SchemaInput;
}

/** Builds a runtime from a native `pg` pool; the driver loads lazily so apps without PostgreSQL don't pay for it. */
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
