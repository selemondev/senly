import { createSenly } from "@senlys/core";
import { createDrain } from "@senlys/core/logger";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";

const logService = createDrain(async (records) => {
	const response = await fetch("https://logs.acme.com/ingest", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(records.map((record) => record.event)),
	});
	if (!response.ok) throw new Error(`Log service answered ${response.status}`);
});

export const billing = createSenly({
	version: "2026-12-27",
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	logger: {
		drain: logService,
		pipeline: {
			batch: { size: 50, intervalMs: 5_000 },
			retry: { maxAttempts: 5, backoff: "exponential", maxDelayMs: 30_000 },
			maxBufferSize: 2_000,
		},
		drains: [
			(event) => {
				if (event.level === "error") console.error(JSON.stringify(event));
			},
		],
		onDrainError: (error, droppedCount) => {
			console.warn(`Dropped ${droppedCount} log records`, error?.message);
		},
	},
});
