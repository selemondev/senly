import type { SchemaInput } from "@senly/schema/engine";

import { importOptionalPackage } from "../../utils/optional-package";
import type { DatabaseRuntime } from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { createDrizzleRuntime } from "./drizzle-runtime";

/** STRUCTURAL: a native `mysql2` pool typed by shape, so `mysql2` is needed only when a MySQL runtime is built. */
export interface MySqlPool {
	getConnection: (...args: never[]) => unknown;
	end: (...args: never[]) => unknown;
}

export interface MySqlRuntimeOptions {
	schema?: Record<string, unknown>;

	portableSchema?: SchemaIR | SchemaInput;
}

export const createMySqlRuntime = async (
	pool: MySqlPool,
	options: MySqlRuntimeOptions = {},
): Promise<DatabaseRuntime> => {
	const { drizzle } = await importOptionalPackage(
		"mysql2",
		"The MySQL database runtime",
		() => import("drizzle-orm/mysql2"),
	);
	const db = drizzle({ client: pool as never });
	return createDrizzleRuntime(db, {
		provider: "mysql",
		schema: options.schema,
		portableSchema: options.portableSchema,
	});
};
