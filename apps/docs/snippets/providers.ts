import { createSenly } from "@senlys/core";
import { daraja } from "@senlys/provider/daraja";
import { paystack } from "@senlys/provider/paystack";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";

export const billing = createSenly({
	version: "2026-12-27",
	baseURL: "https://shop.example.com",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	mode: "test",
	providers: {
		daraja: daraja(),
		paystack: paystack({ channel: "card" }),
	},
});
