import { createSenly } from "@senlys/core";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";
import { createDemo } from "./demo-provider";

const { demo } = createDemo();

export const billing = createSenly({
	version: "2026-12-27",
	mode: "test",
	baseURL: "https://shop.example.com",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	providers: [demo()],
});
