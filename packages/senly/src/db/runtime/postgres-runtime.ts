import type { SchemaInput } from "@senly/schema/engine";
import type * as DrizzleNodePostgres from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

import {
	importOptionalPackage,
	importPeer,
} from "../../utils/optional-package";
import type { DatabaseRuntime, DrizzleSchemaSource } from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { createDrizzleRuntime } from "./drizzle-runtime";

export interface PostgresRuntimeOptions {
	schema?: DrizzleSchemaSource;

	portableSchema?: SchemaIR | SchemaInput;
}

export const createPostgresRuntime = async (
	pool: Pool,
	options: PostgresRuntimeOptions = {},
): Promise<DatabaseRuntime> => {
	const { drizzle } = await importOptionalPackage(
		"pg",
		"The Postgres database runtime",
		() => importPeer<typeof DrizzleNodePostgres>("drizzle-orm/node-postgres"),
	);
	return createDrizzleRuntime(drizzle(pool), {
		provider: "pg",
		schema: options.schema,
		portableSchema: options.portableSchema,
	});
};
