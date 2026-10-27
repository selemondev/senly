import { describe, expect, test } from "vitest";

import { resolveQueueConnection } from "@/core/redis/queue-connection";

describe("resolveQueueConnection", () => {
	test("derives a BullMQ connection from an ioredis raw client", () => {
		const raw = {
			options: {
				host: "127.0.0.1",
				port: 6379,
				password: "secret",
				tls: undefined,
			},
		};

		expect(resolveQueueConnection(raw)).toEqual({
			host: "127.0.0.1",
			port: 6379,
			password: "secret",
			tls: undefined,
			maxRetriesPerRequest: null,
			enableReadyCheck: false,
		});
	});

	// Two apps on one Redis split by db index must not share queues, or their workers take each other's jobs.
	test("keeps the database index and ACL username of the app's client", () => {
		const raw = {
			options: { host: "127.0.0.1", port: 6379, db: 1, username: "billing" },
		};

		expect(resolveQueueConnection(raw)).toMatchObject({
			db: 1,
			username: "billing",
		});
	});

	test("returns the explicit connection verbatim when provided", () => {
		const explicit = { host: "10.0.0.1", port: 6380 };
		expect(
			resolveQueueConnection({ options: { host: "x", port: 1 } }, explicit),
		).toBe(explicit);
	});

	test("returns null for a REST-only adapter (no host/port)", () => {
		// Upstash REST clients expose no top-level `options`.
		expect(resolveQueueConnection({})).toBeNull();
		expect(resolveQueueConnection({ options: {} })).toBeNull();
		expect(resolveQueueConnection({ options: { host: "x" } })).toBeNull();
		expect(resolveQueueConnection({ options: { port: 6379 } })).toBeNull();
	});

	test("never falls back to a default localhost connection", () => {
		// An explicit connection must win; otherwise there is no connection at all.
		expect(resolveQueueConnection(undefined as never)).toBeNull();
		expect(resolveQueueConnection(null as never)).toBeNull();
	});
});
