import { createSenly } from "@senly/core";
import { betterAuth } from "@senly/core/plugins";
import { nodemailerAdapter } from "@senly/email/nodemailer-adapter";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { auth } from "../auth";
import { pool, redis } from "../db";

export const billing = createSenly({
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	plugins: [betterAuth({ auth })],
	email: nodemailerAdapter({
		host: process.env.SMTP_HOST!,
		port: 587,
		auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASS! },
		from: "Acme <billing@acme.dev>",
	}),
});
