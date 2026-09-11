import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import { REDIS_URL } from "./containers";
import { applySchema, pool } from "./database";

/**
 * The instance module `senly-studio` resolves: it exports a real `createSenly`
 * instance backed by the fixture's Postgres and Redis containers, so the
 * Studio connector and its database explorer run against genuine SQL — real
 * enums, real foreign keys, real `information_schema`.
 *
 * Run `bun run up` then `bun run seed` first. Redis is required even in studio
 * mode: `createSenly` builds BullMQ queues regardless; workers and repeatable
 * schedulers are what studio mode skips.
 */
await applySchema();

export const senly = createSenly({
	appName: "Acme Payments",
	baseURL: process.env.SENLY_BASE_URL ?? "http://127.0.0.1:3000",
	// `initSenly` rejects configuring the secret twice, so the env variable
	// wins whenever the host environment already provides it.
	secret:
		process.env.SENLY_WEBHOOK_SECRET === undefined
			? (process.env.SENLY_FIXTURE_SECRET ?? "senly-studio-fixture-secret")
			: undefined,
	// A native `pg` pool: the shape `getAdapter` routes through the Postgres
	// runtime, and the shape Studio's database lane can read raw SQL from.
	database: pool,
	redis: ioRedisAdapter({
		// SAFETY: bridge ioredis' overloaded method signatures onto the adapter's
		// structural client surface (the core test suites do the same); the
		// underlying client is fully compatible at runtime.
		client: new Redis(process.env.REDIS_URL ?? REDIS_URL) as never,
	}),
});

// Boot eagerly so a bad Redis/database configuration fails this import with a
// readable message instead of surfacing later as an unhandled rejection.
await senly.$context;
