import { PGlite } from "@electric-sql/pglite";
import { column, defineTable } from "@senly/schema";
import { buildSchema } from "@senly/schema/engine";

const runtimeChecks = defineTable("runtime_checks", {
	id: column.uuid("id").primaryKey(),
});

const db = new PGlite();
const query = (sql: string, params?: unknown[]) => db.query(sql, params);

export const billing = {
	$schema: buildSchema({ tables: { runtimeChecks } }),
	options: {
		basePath: Bun.env.SENLY_BASE_PATH ?? "/api/billing",
		database: {
			options: { connectionString: "postgres://localhost/runtime" },
			query,
			connect: async () => ({ query, release: () => undefined }),
			end: () => db.close(),
		},
	},
};
