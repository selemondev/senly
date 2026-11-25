import { ApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	assertInboundSourceNotBlocked,
	inboundSource,
	recordInboundFailure,
} from "@/core/payments/inbound/failure-limit";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { partialFake } from "@/test-support/partial-fake";

const FORGER_IP = "203.0.113.7";
const OTHER_IP = "203.0.113.8";

const createMemoryRedis = () => {
	const values = new Map<string, { value: number; expiresAt: number | null }>();
	const hits = new Map<string, number[]>();
	return partialFake<RedisClient>({
		async get(key: string) {
			const entry = values.get(key);
			if (
				!entry ||
				(entry.expiresAt !== null && entry.expiresAt <= Date.now())
			) {
				return null;
			}
			return entry.value;
		},
		async set<T>(key: string, value: T, ttlMs?: number) {
			values.set(key, {
				value: Number(value),
				expiresAt: ttlMs ? Date.now() + ttlMs : null,
			});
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
	});
};

type LimitOptions = Pick<SenlyOptions, "redis" | "rateLimit">;

const blockedBy = async (
	options: LimitOptions,
	provider: string,
	ip: string | null,
) => {
	try {
		await assertInboundSourceNotBlocked(
			options,
			inboundSource(provider, ip),
			null,
		);
		return null;
	} catch (error) {
		if (error instanceof ApiError) return error;
		throw error;
	}
};

const fail = async (
	options: LimitOptions,
	provider: string,
	ip: string | null,
	times: number,
) => {
	for (let i = 0; i < times; i += 1) {
		await recordInboundFailure(options, inboundSource(provider, ip));
	}
};

describe("inbound callback failure limit", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-10-26T08:00:00Z"));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("admits nine failures and blocks the source once the tenth lands", async () => {
		const options = { redis: createMemoryRedis() };

		await fail(options, "DARAJA", FORGER_IP, 9);
		expect(await blockedBy(options, "DARAJA", FORGER_IP)).toBeNull();

		await fail(options, "DARAJA", FORGER_IP, 1);
		const error = await blockedBy(options, "DARAJA", FORGER_IP);
		expect(error?.statusCode).toBe(429);
		expect(error?.errorCode).toBe("CALLBACK_RATE_LIMITED");
		expect(error?.headers).toEqual({ "Retry-After": "600" });
	});

	it("counts each provider and source apart", async () => {
		const options = { redis: createMemoryRedis() };
		await fail(options, "DARAJA", FORGER_IP, 10);

		expect(await blockedBy(options, "DARAJA", OTHER_IP)).toBeNull();
		expect(await blockedBy(options, "PAYSTACK", FORGER_IP)).toBeNull();
	});

	it("lifts the block once the failure window passes", async () => {
		const options = { redis: createMemoryRedis() };
		await fail(options, "DARAJA", FORGER_IP, 10);

		vi.setSystemTime(new Date("2026-10-26T08:09:59Z"));
		expect(await blockedBy(options, "DARAJA", FORGER_IP)).not.toBeNull();

		vi.setSystemTime(new Date("2026-10-26T08:10:01Z"));
		expect(await blockedBy(options, "DARAJA", FORGER_IP)).toBeNull();
	});

	it("shares one bucket for callbacks with no resolvable source IP", async () => {
		const options = { redis: createMemoryRedis() };
		await fail(options, "DARAJA", null, 10);

		expect((await blockedBy(options, "DARAJA", null))?.statusCode).toBe(429);
		expect(await blockedBy(options, "DARAJA", FORGER_IP)).toBeNull();
	});

	it("does nothing when rate limiting is disabled", async () => {
		const options = {
			redis: createMemoryRedis(),
			rateLimit: { enabled: false },
		};
		await fail(options, "DARAJA", FORGER_IP, 10);

		expect(await blockedBy(options, "DARAJA", FORGER_IP)).toBeNull();
	});

	it("lets callbacks through when Redis fails", async () => {
		const down = async () => {
			throw new Error("redis down");
		};
		const options = {
			redis: partialFake<RedisClient>({ get: down, consume: down }),
		};

		await expect(
			recordInboundFailure(options, inboundSource("DARAJA", FORGER_IP)),
		).resolves.toBeUndefined();
		expect(await blockedBy(options, "DARAJA", FORGER_IP)).toBeNull();
	});
});
