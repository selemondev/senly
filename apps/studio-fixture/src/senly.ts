import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import { REDIS_URL } from "./containers";
import { applySchema, pool } from "./database";
import { DEFAULT_SIGNING_SECRET } from "./signing";

process.env.NODE_ENV ??= "development";

const readingSchemaOnly = process.env.SENLY_INTROSPECT === "1";

if (!readingSchemaOnly) await applySchema();

export const senly = createSenly({
	appName: "Acme Payments",
	testClocks: true,
	baseURL: process.env.SENLY_BASE_URL ?? "http://127.0.0.1:3000",
	secret:
		process.env.SENLY_WEBHOOK_SECRET === undefined
			? (process.env.SENLY_FIXTURE_SECRET ?? DEFAULT_SIGNING_SECRET)
			: undefined,
	database: pool,
	redis: ioRedisAdapter({
		client: new Redis(process.env.REDIS_URL ?? REDIS_URL),
	}),
	email: {
		async send(params) {
			return { provider: "studio-fixture", accepted: [params.to].flat() };
		},
	},
});

if (!readingSchemaOnly) await senly.$context;
