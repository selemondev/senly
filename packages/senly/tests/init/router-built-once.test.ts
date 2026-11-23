import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { initSenly } from "@/core/init/base";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { initializeRedis, resetRedis } from "@/core/redis";
import { createRateLimiters } from "@/core/redis/rate-limit";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";

const CLIENT = "203.0.113.1";

const installCountingRedis = () => {
	const counts = new Map<string, number>();
	initializeRedis({
		async consume(key: string, maxRequests: number, windowSeconds: number) {
			const count = (counts.get(key) ?? 0) + 1;
			counts.set(key, count);
			return {
				admitted: count <= maxRequests,
				count: Math.min(count, maxRequests),
				remaining: Math.max(0, maxRequests - count),
				reset: Date.now() + windowSeconds * 1000,
			};
		},
	} as unknown as RedisClient);
};

describe("router construction", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		installCountingRedis();
	});

	afterEach(() => {
		resetRedis();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("builds endpoints and rate limiters once, not on every request", async () => {
		const options = {
			database: {},
			redis: {},
			secret:
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: { limits: { create: { maxRequests: 2, windowSeconds: 60 } } },
		} as unknown as SenlyOptions;
		const limiters = createRateLimiters(options);
		let routerBuilds = 0;
		const context = {
			appName: "Senly",
			options: {
				...options,
				baseURL: "http://localhost",
				version: DEFAULT_VERSION,
			},
			baseURL: "http://localhost/api/billing",
			paymentRegistry: new ProviderRegistry(),
			pluginNamespaces: {
				get probe() {
					routerBuilds += 1;
					return {
						probe: createPaymentEndpoint(
							"/probe",
							{
								method: "POST",
								use: [limiters.create],
								metadata: { public: true },
							},
							async () => ({ ok: true }),
						),
					};
				},
			},
			adapter: {},
			logger: { logWarning() {}, error() {} },
			runtimeEvents: { emit() {}, subscribe() {} },
		} as unknown as PaymentContext;
		const senly = initSenly(options, async () => context);
		const post = () =>
			senly.handler(
				new Request("http://localhost/api/billing/probe", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": CLIENT,
					},
					body: "{}",
				}),
			);

		expect((await post()).status).toBe(200);

		expect((await post()).status).toBe(200);
		expect((await post()).status).toBe(429);
		expect((await post()).status).toBe(429);

		expect(routerBuilds).toBe(1);
	});

	it("gives each concurrent request its own context", async () => {
		const options = {
			database: {},
			redis: {},
			secret:
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			trustedIpHeaders: ["x-real-ip"],
		} as unknown as SenlyOptions;
		const bothInside = Promise.withResolvers<void>();
		let inside = 0;
		const context = {
			appName: "Senly",
			options: {
				...options,
				baseURL: "http://localhost",
				version: DEFAULT_VERSION,
			},
			baseURL: "http://localhost/api/billing",
			paymentRegistry: new ProviderRegistry(),
			pluginNamespaces: {
				slow: {
					slow: createPaymentEndpoint(
						"/slow",
						{
							method: "POST",
							use: [requestIdMiddleware],
							metadata: { public: true },
						},
						async (ctx) => {
							inside += 1;
							if (inside === 2) bothInside.resolve();
							await bothInside.promise;
							return { seen: ctx.context.requestId };
						},
					),
				},
			},
			adapter: {},
			logger: { logWarning() {}, error() {} },
			runtimeEvents: { emit() {}, subscribe() {} },
		} as unknown as PaymentContext;
		const senly = initSenly(options, async () => context);
		const post = () =>
			senly.handler(
				new Request("http://localhost/api/billing/slow", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": CLIENT,
					},
					body: "{}",
				}),
			);

		const responses = await Promise.all([post(), post()]);

		for (const response of responses) {
			const { seen } = await response.json();
			expect(seen).toBe(response.headers.get("X-Request-Id"));
		}
		expect(responses[0]?.headers.get("X-Request-Id")).not.toBe(
			responses[1]?.headers.get("X-Request-Id"),
		);
	});

	it("shows context changes made after the first request to later requests", async () => {
		const options = {
			database: {},
			redis: {},
			secret:
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			trustedIpHeaders: ["x-real-ip"],
		} as unknown as SenlyOptions;
		const context = {
			appName: "Senly",
			options: {
				...options,
				baseURL: "http://localhost",
				version: DEFAULT_VERSION,
			},
			baseURL: "http://localhost/api/billing",
			paymentRegistry: new ProviderRegistry(),
			tunnelURL: "",
			pluginNamespaces: {
				tunnel: {
					tunnel: createPaymentEndpoint(
						"/tunnel",
						{ method: "POST", metadata: { public: true } },
						async (ctx) => ({ url: ctx.context.tunnelURL }),
					),
				},
			},
			adapter: {},
			logger: { logWarning() {}, error() {} },
			runtimeEvents: { emit() {}, subscribe() {} },
		} as unknown as PaymentContext;
		const senly = initSenly(options, async () => context);
		const post = async () =>
			(
				await senly.handler(
					new Request("http://localhost/api/billing/tunnel", {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-real-ip": CLIENT,
						},
						body: "{}",
					}),
				)
			).json();

		expect(await post()).toEqual({ url: "" });
		context.tunnelURL = "https://abc.trycloudflare.com";
		expect(await post()).toEqual({ url: "https://abc.trycloudflare.com" });
	});
});
