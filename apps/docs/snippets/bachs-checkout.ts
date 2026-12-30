import { createSenly } from "@senlys/core";
import { bachs } from "@senlys/provider/bachs";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";

export const billing = createSenly({
	version: "2026-12-27",
	baseURL: "https://shop.example.com",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	mode: "test",
	providers: [
		bachs({
			channel: ["card", "bank_transfer"],
			checkout: { experience: "provider" },
		}),
	],
});
