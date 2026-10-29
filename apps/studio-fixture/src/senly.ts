import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import { REDIS_URL } from "./containers";
import { applySchema, pool } from "./database";

// The instance module Studio resolves, backed by the fixture's real Postgres and Redis; run `bun run up` and `bun run seed` first.
// Redis is required even in studio mode because createSenly always builds BullMQ queues.
await applySchema();

export const senly = createSenly({
	appName: "Acme Payments",
	baseURL: process.env.SENLY_BASE_URL ?? "http://127.0.0.1:3000",
	// initSenly rejects a second secret, so the env variable wins when the host already sets it.
	secret:
		process.env.SENLY_WEBHOOK_SECRET === undefined
			? (process.env.SENLY_FIXTURE_SECRET ?? "senly-studio-fixture-secret")
			: undefined,
	// A native pg pool routes getAdapter through the Postgres runtime and lets Studio's database lane read raw SQL.
	database: pool,
	redis: ioRedisAdapter({
		client: new Redis(process.env.REDIS_URL ?? REDIS_URL),
	}),
	// Creates the email queue Studio shows; Studio boots in studio mode, so no worker ever sends.
	email: {
		async send(params) {
			return { provider: "studio-fixture", accepted: [params.to].flat() };
		},
	},
});

// Boot eagerly so a bad Redis/database configuration fails this import with a
// readable message instead of surfacing later as an unhandled rejection.
await senly.$context;
