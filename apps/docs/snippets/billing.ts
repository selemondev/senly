import { createSenly } from "@senly/core";
import { betterAuth } from "@senly/core/plugins";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { auth } from "./auth";
import { pool, redis } from "./db";

export const billing = createSenly({
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	plugins: [betterAuth({ auth })],
});
