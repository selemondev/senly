import { createSenly } from "@senly/core";
import { createConsoleDrain, createEnricher } from "@senly/core/logger";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { pool, redis } from "./db";

export const billing = createSenly({
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	logger: {
		drain: createConsoleDrain(),
		redact: { keys: ["national_id"], redactEmails: true },
		sampling: {
			rates: { debug: 0, info: 20 },
			keep: [{ domain: "payment" }],
		},
		enrichers: [
			createEnricher((event) => ({
				...event,
				region: process.env.REGION ?? "local",
			})),
		],
	},
});
