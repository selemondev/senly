import { describe, expect, it } from "bun:test";

import { createStorage } from "unstorage";
import memoryDriver from "unstorage/drivers/memory";
import redisDriver from "unstorage/drivers/redis";

import {
	createTestRedis,
	createTestTlsRedis,
	redisUnavailableReason,
} from "../../senly/tests/support/redis-harness";
import { requireRedis, resolveRedis } from "../src/runtime/server/redis";

describe("Nitro Redis storage", () => {
	it("owns only the default mount it creates and scopes storage operations", async () => {
		const previous = process.env.REDIS_URL;
		process.env.REDIS_URL = "redis://127.0.0.1:6379";
		const storage = createStorage();
		try {
			const managed = resolveRedis(storage);
			requireRedis(managed.client);
			expect(storage.getMount("senly").driver.options?.base).toBe("senly:kv");
			const reused = resolveRedis(storage);
			expect(reused.client).toBe(managed.client);
			expect(reused.release).toBeUndefined();
			await managed.release?.();
			expect(storage.getMount("senly").base).toBe("");
		} finally {
			if (previous === undefined) delete process.env.REDIS_URL;
			else process.env.REDIS_URL = previous;
			await storage.dispose();
		}
	});

	it("requires the exact Redis mount and leaves its lifecycle to the app", async () => {
		const storage = createStorage();
		const driver = redisDriver({ lazyConnect: true });
		storage.mount("cache", driver);
		storage.mount("senly", memoryDriver());
		try {
			expect(resolveRedis(storage, "cache")).toEqual({
				client: driver.getInstance?.(),
			});
			expect(() => resolveRedis(storage, "cache:payments")).toThrow(
				"cache:payments",
			);
			expect(() => resolveRedis(storage, "missing")).toThrow("missing");
			expect(() => resolveRedis(storage)).toThrow("senly");
		} finally {
			await storage.dispose();
		}
	});

	it("rejects an ioredis keyPrefix that would change the queue keys", async () => {
		const storage = createStorage();
		storage.mount(
			"billing",
			redisDriver({ lazyConnect: true, keyPrefix: "prefix:" }),
		);
		try {
			expect(() =>
				requireRedis(resolveRedis(storage, "billing").client),
			).toThrow("keyPrefix");
		} finally {
			await storage.dispose();
		}
	});
});

describe.skipIf(redisUnavailableReason() !== null)("Nitro shutdown", () => {
	for (const [name, start, offline] of [
		[
			"keeps a borrowed TCP connection usable without blocking exit",
			createTestRedis,
			false,
		],
		[
			"keeps a borrowed TLS connection usable without blocking exit",
			createTestTlsRedis,
			false,
		],
		[
			"cancels pending retries on shutdown when Redis is offline",
			createTestRedis,
			true,
		],
	] as const) {
		it(
			name,
			async () => {
				const redis = await start();
				try {
					const script = `
					import { createStorage } from "unstorage";
					import redisDriver from "unstorage/drivers/redis";
					import { resolveRedis } from "../src/runtime/server/redis";

					Bun.plugin({
						name: "billing-settings",
						setup(build) {
							build.module("#senly/settings", () => ({
								loader: "object",
								exports: {
									basePath: "/api/billing",
									definition: { kind: "senly.config", start: () => ({ async close() {} }) },
								},
							}));
						},
					});
					const { startBilling } = await import("../src/runtime/server/billing");
					const storage = createStorage();
					storage.mount("cache", redisDriver({ ...${JSON.stringify(redis.connection)}, retryStrategy: () => 30_000 }));
					const mount = resolveRedis(storage, "cache");
					const shutdown = startBilling(mount);
					const id = await mount.client.client("ID");
					const timeout = setTimeout(() => { throw new Error("Shutdown timed out"); }, 5000);
					if (${offline}) {
						const retry = new Promise(resolve => mount.client.once("reconnecting", resolve));
						mount.client.disconnect(true);
						await retry;
					}
					await shutdown();
					if (!${offline}) {
						const shared = resolveRedis(storage, "cache").client;
						if (await shared.client("ID") !== id) throw new Error("Redis connection changed");
					}
					clearTimeout(timeout);
					console.log("closed");
				`;
					const child = Bun.spawnSync([process.execPath, "--eval", script], {
						cwd: import.meta.dir,
						timeout: 10_000,
					});
					expect(child.exitCode, child.stderr.toString()).toBe(0);
					expect(child.stdout.toString().trim()).toBe("closed");
				} finally {
					await redis.teardown();
				}
			},
			60_000,
		);
	}
});
