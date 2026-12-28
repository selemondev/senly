import { createSenly, DEFAULT_VERSION } from "@senly/core";
import { daraja } from "@senly/provider/daraja";
import { simulator } from "@senly/provider/testing";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import { REDIS_URL } from "./containers";
import { pool } from "./database";
import { DEFAULT_SIGNING_SECRET } from "./signing";

process.env.NODE_ENV ??= "development";
process.env.SENLY_SECRET ??=
	process.env.SENLY_FIXTURE_SECRET ?? DEFAULT_SIGNING_SECRET;

const readingSchemaOnly = process.env.SENLY_INTROSPECT === "1";

export const senly = createSenly({
	version: DEFAULT_VERSION,
	appName: "Acme Payments",
	testClocks: true,
	providers: { daraja: simulator(daraja()) },
	baseURL: process.env.SENLY_BASE_URL ?? "http://127.0.0.1:3000",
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
