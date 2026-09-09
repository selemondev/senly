import { describe, expect, it } from "vitest";

import { ioRedisAdapter } from "../src/ioredis-adapter.js";
import { upstashAdapter } from "../src/upstash-adapter.js";

describe("ioRedisAdapter", () => {
	it("normalizes ioredis storage and atomic operations", async () => {
		const setCalls: unknown[][] = [];
		const delCalls: string[][] = [];
		const evalCalls: unknown[][] = [];
		const rawClient = {
			async get(key: string) {
				expect(key).toBe("app:item");
				return JSON.stringify({ active: true });
			},
			async set(...args: unknown[]) {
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
		} as unknown as Parameters<typeof ioRedisAdapter>[0]["client"];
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
			"60000",
			"5",
			expect.any(String),
		]);
		expect(redis.getRawClient()).toBe(rawClient);
	});
});

describe("upstashAdapter", () => {
	it("normalizes Upstash storage and atomic operations", async () => {
		const setCalls: unknown[][] = [];
		const delCalls: string[][] = [];
		const evalCalls: unknown[][] = [];
		const rawClient = {
			async get(key: string) {
				expect(key).toBe("senly:item");
				return { active: true };
			},
			async set(...args: unknown[]) {
				setCalls.push(args);
				return "OK" as const;
			},
			async del(...keys: string[]) {
				delCalls.push(keys);
				return keys.length;
			},
			async eval(script: string, keys: string[], args: unknown[]) {
				evalCalls.push([script, keys, args]);
				return script.includes("ZREMRANGEBYSCORE") ? [1, 2, 3, 4_000] : 1;
			},
		} as unknown as Parameters<typeof upstashAdapter>[0]["client"];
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
			[expect.any(Number), 60_000, 5, expect.any(String)],
		]);
		expect(redis.getRawClient()).toBe(rawClient);
	});
});
