import { PGlite } from "@electric-sql/pglite";

import { schema } from "../migrate-app/schema";

const db = new PGlite();
const query = (sql: string, params?: unknown[]) => db.query(sql, params);

export const billing = {
	$schema: schema,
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
