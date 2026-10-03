import { env } from "node:process";

import { createSenly } from "@senly/core";
import {
	betterAuth,
	cloudflare,
	discord,
	github,
	slack,
} from "@senly/core/plugins";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { auth } from "./auth";
import { pool, redis } from "./db";

export const billing = createSenly({
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	plugins: [
		betterAuth({ auth }),
		github({
			clientId: env.GITHUB_ID!,
			clientSecret: env.GITHUB_SECRET!,
			token: env.GITHUB_TOKEN!,
		}),
		discord({
			clientId: env.DISCORD_ID!,
			clientSecret: env.DISCORD_SECRET!,
			botToken: env.DISCORD_TOKEN!,
		}),
		slack({ botToken: env.SLACK_TOKEN! }),
		cloudflare(),
	],
});
