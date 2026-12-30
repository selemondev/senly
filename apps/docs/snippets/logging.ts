import { createSenly } from "@senlys/core";
import { createConsoleDrain, createEnricher } from "@senlys/core/logger";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";

export const billing = createSenly({
	version: "2026-12-27",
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
