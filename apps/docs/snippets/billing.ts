import { createSenly } from "@senlys/core";
import { betterAuth } from "@senlys/core/plugins";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { auth } from "./auth";
import { pool, redis } from "./db";

export const billing = createSenly({
	version: "2026-12-27",
	appName: "Acme",
	trustedIpHeaders: ["x-forwarded-for"],
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	plugins: [betterAuth({ auth })],
});
