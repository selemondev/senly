import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import { REDIS_URL } from "./containers";
import { applySchema, pool } from "./database";

// The instance module senly-studio resolves, backed by the fixture's real Postgres and Redis; run `bun run up` and `bun run seed` first.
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
		// SAFETY: ioredis' overloaded signatures don't match the adapter's structural client type, but the client is compatible at runtime.
		client: new Redis(process.env.REDIS_URL ?? REDIS_URL) as never,
	}),
});

// Boot eagerly so a bad Redis/database configuration fails this import with a
// readable message instead of surfacing later as an unhandled rejection.
await senly.$context;
