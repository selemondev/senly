import { describe, expect, it } from "vitest";

import { ioRedisAdapter } from "../src/ioredis-adapter.js";
import { upstashAdapter } from "../src/upstash-adapter.js";

type FakeIORedisClient = Parameters<typeof ioRedisAdapter>[0]["client"];
type FakeUpstashClient = Parameters<typeof upstashAdapter>[0]["client"];

function createFakeIORedisClient(
	overrides: Partial<FakeIORedisClient>,
): FakeIORedisClient {
	return {
		async get() {
			throw new Error("unexpected ioredis get call");
		},
		async set() {
			throw new Error("unexpected ioredis set call");
		},
		async del() {
			throw new Error("unexpected ioredis del call");
		},
		async eval() {
			throw new Error("unexpected ioredis eval call");
		},
		...overrides,
	};
}

function createFakeUpstashClient(
	overrides: Partial<FakeUpstashClient>,
): FakeUpstashClient {
	return {
		async get() {
			throw new Error("unexpected upstash get call");
		},
		async set() {
			throw new Error("unexpected upstash set call");
		},
		async del() {
			throw new Error("unexpected upstash del call");
		},
		async eval() {
			throw new Error("unexpected upstash eval call");
		},
		...overrides,
	};
}

describe("ioRedisAdapter", () => {
	it("normalizes ioredis storage and atomic operations", async () => {
		const setCalls: Array<Array<string | number>> = [];
		const delCalls: string[][] = [];
		const evalCalls: Array<Array<string | number>> = [];
		const rawClient = createFakeIORedisClient({
			async get(key: string) {
				expect(key).toBe("app:item");
				return JSON.stringify({ active: true });
			},
			async set(key: string, value: string, px?: "PX", ms?: number, nx?: "NX") {
				const args: Array<string | number> = [key, value];
				if (px !== undefined) args.push(px);
				if (ms !== undefined) args.push(ms);
				if (nx !== undefined) args.push(nx);
				setCalls.push(args);
				return "OK" as const;
			},
			async del(...keys: string[]) {
				delCalls.push(keys);
				return keys.length;
			},
			async eval(script: string, numberOfKeys: number, ...args: string[]) {
				evalCalls.push([script, numberOfKeys, ...args]);
				return script.includes("ZREMRANGEBYSCORE") ? [1, 2, 3, 4_000] : 1;
			},
		});
		const redis = ioRedisAdapter({ client: rawClient, keyPrefix: "app:" });

		await expect(redis.get("item")).resolves.toEqual({ active: true });
		await redis.set("item", { active: false }, 2_500);
		await expect(redis.setIfAbsent?.("lock", "owner", 1_000)).resolves.toBe(
			true,
		);
		await redis.del("item");
		await expect(redis.delIfValue?.("lock", "owner")).resolves.toBe(true);
		await expect(redis.consume("limit", 5, 60)).resolves.toEqual({
			admitted: true,
			count: 2,
			remaining: 3,
			reset: 4_000,
			member: expect.any(String),
		});

		expect(setCalls).toEqual([
			["app:item", JSON.stringify({ active: false }), "PX", 2_500],
			["app:lock", JSON.stringify("owner"), "PX", 1_000, "NX"],
		]);
		expect(delCalls).toEqual([["app:item"]]);
		expect(evalCalls[0]).toEqual([
			expect.stringContaining('redis.call("get", KEYS[1])'),
			1,
			"app:lock",
			JSON.stringify("owner"),
		]);
		expect(evalCalls[1]).toEqual([
			expect.stringContaining("ZREMRANGEBYSCORE"),
			1,
			"app:limit",
			expect.any(String),
			expect.any(String),
			"60000",
			"5",
		]);
		expect(redis.getRawClient()).toBe(rawClient);
	});

	it("checks every bucket in one script call and returns one result per bucket", async () => {
		const evalCalls: Array<Array<string | number>> = [];
		const rawClient = createFakeIORedisClient({
			async eval(script: string, numberOfKeys: number, ...args: string[]) {
				evalCalls.push([script, numberOfKeys, ...args]);
				return [1, 1, 4, 9_000, 0, 3, 0, 8_000];
			},
		});
		const redis = ioRedisAdapter({ client: rawClient, keyPrefix: "app:" });

		await expect(
			redis.consumeAll([
				{ key: "link", maxRequests: 5, windowSeconds: 3_600 },
				{ key: "phone", maxRequests: 3, windowSeconds: 60 },
			]),
		).resolves.toEqual([
			{ admitted: true, count: 1, remaining: 4, reset: 9_000 },
			{ admitted: false, count: 3, remaining: 0, reset: 8_000 },
		]);
		expect(evalCalls).toEqual([
			[
				expect.stringContaining("ZREMRANGEBYSCORE"),
				2,
				"app:link",
				"app:phone",
				expect.any(String),
				expect.any(String),
				"3600000",
				"5",
				"60000",
				"3",
			],
		]);
	});

	it("returns the member an admitted attempt added to every bucket and releases it from one bucket", async () => {
		const evalCalls: Array<Array<string | number>> = [];
		const rawClient = createFakeIORedisClient({
			async eval(script: string, numberOfKeys: number, ...args: string[]) {
				evalCalls.push([script, numberOfKeys, ...args]);
				return numberOfKeys === 2 ? [1, 1, 4, 9_000, 1, 2, 1, 8_000] : 1;
			},
		});
		const redis = ioRedisAdapter({ client: rawClient, keyPrefix: "app:" });

		const results = await redis.consumeAll([
			{ key: "link", maxRequests: 5, windowSeconds: 3_600 },
			{ key: "phone", maxRequests: 3, windowSeconds: 60 },
		]);
		const added = evalCalls[0]?.[5];
		await redis.release?.("link", String(added));

		expect(added).toEqual(expect.any(String));
		expect(results.map((result) => result.member)).toEqual([added, added]);
		expect(evalCalls[1]).toEqual([
			expect.stringContaining("ZREM"),
			1,
			"app:link",
			added,
		]);
	});
});

describe("upstashAdapter", () => {
	it("normalizes Upstash storage and atomic operations", async () => {
		const setCalls: unknown[][] = [];
		const delCalls: string[][] = [];
		const evalCalls: [string, string[], unknown[]][] = [];
		const rawClient = createFakeUpstashClient({
			async get<T>(key: string) {
				expect(key).toBe("senly:item");
				// SAFETY: Test stub returns the stored JSON fixture for this `redis.get` call.
				return { active: true } as T;
			},
			async set<T>(
				key: string,
				value: T,
				options?: { px?: number; ex?: number; nx?: boolean },
			) {
				setCalls.push(
					options === undefined ? [key, value] : [key, value, options],
				);
				return "OK" as const;
			},
			async del(...keys: string[]) {
				delCalls.push(keys);
				return keys.length;
			},
			async eval<T>(script: string, keys: string[], args: unknown[]) {
				evalCalls.push([script, keys, args]);
				// SAFETY: Test stub returns the Lua reply shape expected by the adapter call under test.
				return (
					script.includes("ZREMRANGEBYSCORE") ? [1, 2, 3, 4_000] : 1
				) as T;
			},
		});
		const redis = upstashAdapter({ client: rawClient });

		await expect(redis.get("item")).resolves.toEqual({ active: true });
		await redis.set("item", { active: false }, 2_500);
		await expect(redis.setIfAbsent?.("lock", "owner", 1_000)).resolves.toBe(
			true,
		);
		await redis.del("item");
		await expect(redis.delIfValue?.("lock", "owner")).resolves.toBe(true);
		await expect(redis.consume("limit", 5, 60)).resolves.toEqual({
			admitted: true,
			count: 2,
			remaining: 3,
			reset: 4_000,
			member: expect.any(String),
		});

		expect(setCalls).toEqual([
			["senly:item", { active: false }, { px: 2_500 }],
			["senly:lock", "owner", { px: 1_000, nx: true }],
		]);
		expect(delCalls).toEqual([["senly:item"]]);
		expect(evalCalls[0]).toEqual([
			expect.stringContaining('redis.call("get", KEYS[1])'),
			["senly:lock"],
			["owner"],
		]);
		expect(evalCalls[1]).toEqual([
			expect.stringContaining("ZREMRANGEBYSCORE"),
			["senly:limit"],
			[expect.any(Number), expect.any(String), 60_000, 5],
		]);
		expect(redis.getRawClient()).toBe(rawClient);
	});

	it("checks every bucket in one script call and returns one result per bucket", async () => {
		const evalCalls: [string, string[], unknown[]][] = [];
		const rawClient = createFakeUpstashClient({
			async eval<T>(script: string, keys: string[], args: unknown[]) {
				evalCalls.push([script, keys, args]);
				// SAFETY: Test stub returns the multi-bucket integer reply expected by `consumeAll`.
				return [1, 1, 4, 9_000, 0, 3, 0, 8_000] as T;
			},
		});
		const redis = upstashAdapter({ client: rawClient });

		await expect(
			redis.consumeAll([
				{ key: "link", maxRequests: 5, windowSeconds: 3_600 },
				{ key: "phone", maxRequests: 3, windowSeconds: 60 },
			]),
		).resolves.toEqual([
			{ admitted: true, count: 1, remaining: 4, reset: 9_000 },
			{ admitted: false, count: 3, remaining: 0, reset: 8_000 },
		]);
		expect(evalCalls).toEqual([
			[
				expect.stringContaining("ZREMRANGEBYSCORE"),
				["senly:link", "senly:phone"],
				[expect.any(Number), expect.any(String), 3_600_000, 5, 60_000, 3],
			],
		]);
	});

	it("returns the member an admitted attempt added to every bucket and releases it from one bucket", async () => {
		const evalCalls: [string, string[], unknown[]][] = [];
		const rawClient = createFakeUpstashClient({
			async eval<T>(script: string, keys: string[], args: unknown[]) {
				evalCalls.push([script, keys, args]);
				// SAFETY: Test stub returns the reply shape expected by `consumeAll` or `release`.
				return (keys.length === 2 ? [1, 1, 4, 9_000, 1, 2, 1, 8_000] : 1) as T;
			},
		});
		const redis = upstashAdapter({ client: rawClient });

		const results = await redis.consumeAll([
			{ key: "link", maxRequests: 5, windowSeconds: 3_600 },
			{ key: "phone", maxRequests: 3, windowSeconds: 60 },
		]);
		const added = evalCalls[0]?.[2][1];
		await redis.release?.("phone", String(added));

		expect(added).toEqual(expect.any(String));
		expect(results.map((result) => result.member)).toEqual([added, added]);
		expect(evalCalls[1]).toEqual([
			expect.stringContaining("ZREM"),
			["senly:phone"],
			[added],
		]);
	});
});
