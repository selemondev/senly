import { createSenly } from "@senlys/core";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";

export const billing = createSenly({
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	telemetry: { enabled: false },
});
