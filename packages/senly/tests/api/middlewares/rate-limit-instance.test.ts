import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { createPaymentContext } from "@/core/context/create-payment-context";
import { initSenly } from "@/core/init/base";
import { initializeRedis, resetRedis } from "@/core/redis";
import { createRateLimiters } from "@/core/redis/rate-limit";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";

const CLIENT_A = "203.0.113.1";
// A valid create body, so the customer route reaches its limiter.
const CUSTOMER = { email: "customer@example.com" };

type Consumed = { key: string; maxRequests: number; windowSeconds: number };

const installCountingRedis = () => {
	const consumed: Consumed[] = [];
	const counts = new Map<string, number>();
	const client = {
		async consume(key: string, maxRequests: number, windowSeconds: number) {
			consumed.push({ key, maxRequests, windowSeconds });
			const count = (counts.get(key) ?? 0) + 1;
			counts.set(key, count);
			return {
				admitted: count <= maxRequests,
				count: Math.min(count, maxRequests),
				remaining: Math.max(0, maxRequests - count),
				reset: Date.now() + windowSeconds * 1000,
			};
		},
	} as unknown as RedisClient;
	initializeRedis(client);
	return consumed;
};

const baseOptions = (extra: Partial<SenlyOptions>) =>
	({
		database: {},
		redis: {},
		secret: "whsec_test",
		...extra,
	}) as unknown as SenlyOptions;

const fakeContext = (
	options: SenlyOptions,
	pluginNamespaces: Record<string, unknown> = {},
) =>
	({
		appName: "Senly",
		options: {
			...options,
			baseURL: "http://localhost",
			version: options.version ?? DEFAULT_VERSION,
		},
		baseURL: "http://localhost/api/billing",
		pluginNamespaces,
		adapter: {},
		logger: { logWarning() {} },
		runtimeEvents: { emit() {}, subscribe() {} },
	}) as unknown as PaymentContext;

const startSenly = (
	options: SenlyOptions,
	pluginNamespaces: Record<string, unknown> = {},
) => initSenly(options, async () => fakeContext(options, pluginNamespaces));

const post = (
	senly: ReturnType<typeof startSenly>,
	path: string,
	clientIp?: string,
) =>
	senly.handler(
		new Request(`http://localhost/api/billing${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(clientIp ? { "x-real-ip": clientIp } : {}),
			},
			body: JSON.stringify(CUSTOMER),
		}),
	);

const probeRoutes = (options: SenlyOptions) => ({
	probe: {
		probe: createPaymentEndpoint(
			"/probe",
			{ method: "POST", use: [createRateLimiters(options).create] },
			async () => ({ ok: true }),
		),
	},
});

const ONE_CREATE_PER_MINUTE = {
	limits: { create: { maxRequests: 1, windowSeconds: 60 } },
};

describe("instance rate limiting", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	let consumed: Consumed[];

	beforeEach(() => {
		// Skips boot-time environment validation, which these tests do not exercise.
		process.env.SENLY_STUDIO = "1";
		consumed = installCountingRedis();
	});

	afterEach(() => {
		resetRedis();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("applies configured limits to the HTTP API and keeps defaults elsewhere", async () => {
		const senly = startSenly(
			baseOptions({
				trustedIpHeaders: [],
				rateLimit: {
					limits: { create: { maxRequests: 1, windowSeconds: 30 } },
				},
			}),
		);

		await post(senly, "/customers");
		const rejected = await post(senly, "/customers");
		expect(rejected.status).toBe(429);
		expect(consumed[0]).toEqual({
			key: "rl:create",
			maxRequests: 1,
			windowSeconds: 30,
		});

		const probe = createRateLimiters(
			baseOptions({ rateLimit: ONE_CREATE_PER_MINUTE }),
		);
		const readSenly = startSenly(baseOptions({ trustedIpHeaders: [] }), {
			probe: {
				read: createPaymentEndpoint(
					"/probe-read",
					{ method: "POST", use: [probe.read] },
					async () => ({ ok: true }),
				),
			},
		});
		const read = await post(readSenly, "/probe-read");
		expect(read.headers.get("X-RateLimit-Limit")).toBe("500");
	});

	it("turns the limiter off when rateLimit.enabled is false", async () => {
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: { ...ONE_CREATE_PER_MINUTE, enabled: false },
		});
		const senly = startSenly(options, probeRoutes(options));

		for (let call = 0; call < 3; call += 1) {
			const response = await post(senly, "/probe", CLIENT_A);
			expect(response.status).toBe(200);
			expect(response.headers.get("X-RateLimit-Limit")).toBeNull();
		}
		expect(consumed).toEqual([]);
	});
});

describe("rate limit startup checks", () => {
	it.each([
		[{ maxRequests: 0, windowSeconds: 60 }, "maxRequests"],
		[{ maxRequests: 1.5, windowSeconds: 60 }, "maxRequests"],
		[{ maxRequests: 10, windowSeconds: -1 }, "windowSeconds"],
		[{ maxRequests: 10, windowSeconds: Number.NaN }, "windowSeconds"],
	])("rejects a non-positive-integer limit %o", async (limit, field) => {
		await expect(
			createPaymentContext(
				{} as never,
				baseOptions({ rateLimit: { limits: { read: limit } } }),
			),
		).rejects.toThrow(`rateLimit.limits.read.${field}`);
	});
});
