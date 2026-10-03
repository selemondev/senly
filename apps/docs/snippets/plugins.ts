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
			clientId: process.env.GITHUB_CLIENT_ID!,
			clientSecret: process.env.GITHUB_CLIENT_SECRET!,
			token: process.env.GITHUB_TOKEN!,
		}),
		discord({
			clientId: process.env.DISCORD_CLIENT_ID!,
			clientSecret: process.env.DISCORD_CLIENT_SECRET!,
			botToken: process.env.DISCORD_BOT_TOKEN!,
		}),
		slack({ botToken: process.env.SLACK_BOT_TOKEN! }),
		cloudflare(),
	],
});
