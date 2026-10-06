// A billing file whose database is PGlite behind the pg Pool shape, stored in SENLY_FIXTURE_DATA_DIR.
import { PGlite } from "@electric-sql/pglite";

import { schema } from "./schema";

const db = new PGlite(process.env.SENLY_FIXTURE_DATA_DIR);
const query = (sql: string, params?: unknown[]) => db.query(sql, params);

export const billing = {
	$schema: schema,
	options: {
		database: {
			query,
			connect: async () => ({ query, release: () => undefined }),
			end: () => db.close(),
		},
		plugins: process.env.SENLY_FIXTURE_BETTER_AUTH
			? [{ id: "better-auth" }]
			: [],
	},
};
