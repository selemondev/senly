import { createSenly } from "@senly/core";
import { betterAuth } from "@senly/core/plugins";
import { awsSesAdapter } from "@senly/email/aws-ses-adapter";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { auth } from "../auth";
import { pool, redis } from "../db";

export const billing = createSenly({
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	plugins: [betterAuth({ auth })],
	email: awsSesAdapter({
		region: "us-east-1",
		from: "Acme <billing@acme.dev>",
	}),
});
