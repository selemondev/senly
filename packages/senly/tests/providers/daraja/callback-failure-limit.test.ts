import { ApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import {
	assertDarajaCallbackSourceNotBlocked,
	isRejectedDarajaCallback,
	recordDarajaCallbackFailure,
} from "@/core/providers/daraja/callback-failure-limit";
import { markSimulatorRequest } from "@/core/providers/daraja/simulator/deliver";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";

const FORGER_IP = "203.0.113.7";
const OTHER_IP = "203.0.113.8";
const SAFARICOM_IP = "196.201.214.200";

// SAFETY: the failure limit calls only get, set and consume on the Redis client.
const createMemoryRedis = () => {
	const values = new Map<
		string,
		{ value: unknown; expiresAt: number | null }
	>();
	const hits = new Map<string, number[]>();
	const live = (key: string) => {
		const entry = values.get(key);
		if (entry && entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
			values.delete(key);
			return undefined;
		}
		return entry;
	};
	return {
		async get<T>(key: string) {
			return (live(key)?.value ?? null) as T | null;
		},
		async set<T>(key: string, value: T, ttlMs?: number) {
			values.set(key, {
				value,
				expiresAt: ttlMs ? Date.now() + ttlMs : null,
			});
		},
		async del(key: string) {
			values.delete(key);
		},
		async consume(key: string, maxRequests: number, windowSeconds: number) {
			const windowStart = Date.now() - windowSeconds * 1000;
			const inWindow = (hits.get(key) ?? []).filter((at) => at > windowStart);
			const admitted = inWindow.length < maxRequests;
			if (admitted) inWindow.push(Date.now());
			hits.set(key, inWindow);
			return {
				admitted,
				count: inWindow.length,
				remaining: Math.max(0, maxRequests - inWindow.length),
				reset: (inWindow[0] ?? Date.now()) + windowSeconds * 1000,
			};
		},
	} as unknown as RedisClient;
};

type LimitContext = { options: SenlyOptions };

const contextWith = (
	redis: RedisClient,
	rateLimit?: SenlyOptions["rateLimit"],
): LimitContext => ({ options: { redis, rateLimit } as SenlyOptions });

const callbackRequest = () =>
	new Request("https://acme.test/api/billing/payment_intents/callback", {
		method: "POST",
	});

const blockedStatus = async (
	context: LimitContext,
	ip: string | null,
	request = callbackRequest(),
) => {
	try {
		await assertDarajaCallbackSourceNotBlocked(context, request, ip);
		return null;
	} catch (error) {
		return error as ApiError;
	}
};

const fail = async (
	context: LimitContext,
	ip: string | null,
	times: number,
	request = callbackRequest(),
) => {
	for (let i = 0; i < times; i += 1) {
		await recordDarajaCallbackFailure(context, request, ip);
	}
};

describe("Daraja callback failure limit", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-10-26T08:00:00Z"));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("admits ten failures and blocks the source on the eleventh", async () => {
		const context = contextWith(createMemoryRedis());

		await fail(context, FORGER_IP, 10);
		expect(await blockedStatus(context, FORGER_IP)).toBeNull();

		await fail(context, FORGER_IP, 1);
		const error = await blockedStatus(context, FORGER_IP);
		expect(error).toBeInstanceOf(ApiError);
		expect(error?.statusCode).toBe(429);
		expect(error?.errorCode).toBe("DARAJA_CALLBACK_RATE_LIMITED");
		expect(error?.headers).toEqual({ "Retry-After": "600" });
		expect(await blockedStatus(context, OTHER_IP)).toBeNull();
	});

	it("lifts the block once the failure window passes", async () => {
		const context = contextWith(createMemoryRedis());
		await fail(context, FORGER_IP, 11);

		vi.setSystemTime(new Date("2026-10-26T08:09:59Z"));
		expect(await blockedStatus(context, FORGER_IP)).not.toBeNull();

		vi.setSystemTime(new Date("2026-10-26T08:10:01Z"));
		expect(await blockedStatus(context, FORGER_IP)).toBeNull();
	});

	it("shares one bucket for callbacks with no resolvable source IP", async () => {
		const context = contextWith(createMemoryRedis());
		await fail(context, null, 11);

		expect((await blockedStatus(context, null))?.statusCode).toBe(429);
		expect(await blockedStatus(context, FORGER_IP)).toBeNull();
	});

	it("never counts or blocks simulator deliveries", async () => {
		const context = contextWith(createMemoryRedis());
		const simulated = () => markSimulatorRequest(callbackRequest());
		for (let i = 0; i < 11; i += 1) {
			await recordDarajaCallbackFailure(context, simulated(), FORGER_IP);
		}

		expect(await blockedStatus(context, FORGER_IP, simulated())).toBeNull();
		expect(await blockedStatus(context, FORGER_IP)).toBeNull();
	});

	it("never counts or blocks a Safaricom allowlisted IP", async () => {
		const redis = createMemoryRedis();
		const consume = vi.spyOn(redis, "consume");
		const context = contextWith(redis);
		await fail(context, SAFARICOM_IP, 11);

		expect(consume).not.toHaveBeenCalled();
		expect(await blockedStatus(context, SAFARICOM_IP)).toBeNull();
	});

	it("does nothing when rate limiting is disabled", async () => {
		const context = contextWith(createMemoryRedis(), { enabled: false });
		await fail(context, FORGER_IP, 11);

		expect(await blockedStatus(context, FORGER_IP)).toBeNull();
	});

	it("lets callbacks through when Redis fails", async () => {
		// SAFETY: the failure limit calls only get and consume before a set.
		const broken = {
			get: vi.fn().mockRejectedValue(new Error("redis down")),
			consume: vi.fn().mockRejectedValue(new Error("redis down")),
		} as unknown as RedisClient;
		const context = contextWith(broken);

		await expect(
			recordDarajaCallbackFailure(context, callbackRequest(), FORGER_IP),
		).resolves.toBeUndefined();
		expect(await blockedStatus(context, FORGER_IP)).toBeNull();
	});

	it("counts 4xx rejections and malformed payloads, never its own 429 or server errors", () => {
		const forbidden = new ApiError("Forbidden", "FORBIDDEN", 403);
		const limited = new ApiError(
			"Limited",
			"DARAJA_CALLBACK_RATE_LIMITED",
			429,
		);
		const crashed = new ApiError("Down", "INTERNAL", 500);
		const malformed = z.object({ Body: z.object({}) }).safeParse({}).error;

		expect(isRejectedDarajaCallback(forbidden)).toBe(true);
		expect(isRejectedDarajaCallback(malformed)).toBe(true);
		expect(isRejectedDarajaCallback(limited)).toBe(false);
		expect(isRejectedDarajaCallback(crashed)).toBe(false);
		expect(isRejectedDarajaCallback(new Error("boom"))).toBe(false);
	});
});
