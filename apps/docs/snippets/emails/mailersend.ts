import { createSenly } from "@senly/core";
import { betterAuth } from "@senly/core/plugins";
import { mailerSendAdapter } from "@senly/email/mailersend-adapter";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { auth } from "../auth";
import { pool, redis } from "../db";

export const billing = createSenly({
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	plugins: [betterAuth({ auth })],
	email: mailerSendAdapter({
		apiKey: process.env.MAILERSEND_API_KEY!,
		from: "Acme <billing@acme.dev>",
	}),
});
