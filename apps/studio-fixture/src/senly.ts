import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import { REDIS_URL } from "./containers";
import { applySchema, pool } from "./database";

process.env.NODE_ENV ??= "development";

const readingSchemaOnly = process.env.SENLY_INTROSPECT === "1";

if (!readingSchemaOnly) await applySchema();

export const senly = createSenly({
	appName: "Acme Payments",
	baseURL: process.env.SENLY_BASE_URL ?? "http://127.0.0.1:3000",
	secret:
		process.env.SENLY_WEBHOOK_SECRET === undefined
			? (process.env.SENLY_FIXTURE_SECRET ??
				"whsec_c2VubHktc3R1ZGlvLWZpeHR1cmUtc2lnbmluZy1rZXk=")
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
