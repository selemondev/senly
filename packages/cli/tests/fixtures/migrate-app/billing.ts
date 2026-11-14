import { PGlite } from "@electric-sql/pglite";

import { schema } from "./schema";

const db = new PGlite(process.env.SENLY_FIXTURE_DATA_DIR);
const query = (sql: string, params?: unknown[]) => db.query(sql, params);

export const billing = {
	$schema: schema,
	options: {
		database: {
			options: { connectionString: process.env.SENLY_FIXTURE_DATABASE_URL },
			query,
			connect: async () => ({ query, release: () => undefined }),
			end: async () => {
				await db.close();
				if (process.env.SENLY_FIXTURE_CLOSE_FAILS)
					throw new Error("close failed");
			},
		},
		plugins: process.env.SENLY_FIXTURE_BETTER_AUTH
			? [{ id: "better-auth" }]
			: [],
	},
};
