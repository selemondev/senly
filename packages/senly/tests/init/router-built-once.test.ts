import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { initSenly } from "@/core/init/base";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type {
	SenlyPluginEndpointMap,
	SenlyPluginEndpointTree,
} from "@/core/plugins/types";
import { initializeRedis, resetRedis } from "@/core/redis";
import { createRateLimiters } from "@/core/redis/rate-limit";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";

const CLIENT = "203.0.113.1";

const pluginTree = (
	endpoints: SenlyPluginEndpointMap,
): SenlyPluginEndpointTree =>
	// SAFETY: better-call endpoints are contravariant in options; runtime routing reads them as SenlyPluginEndpointTree.
	endpoints as SenlyPluginEndpointTree;

const installCountingRedis = () => {
	const counts = new Map<string, number>();
	initializeRedis(
		partialFake<RedisClient>({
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
		}),
	);
};

describe("router construction", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		vi.stubEnv(
			"SENLY_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);
		installCountingRedis();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		resetRedis();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("builds endpoints and rate limiters once, not on every request", async () => {
		const options = partialFake<SenlyOptions>({
			version: DEFAULT_VERSION,
			database: {},
			redis: {},
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: { limits: { create: { maxRequests: 2, windowSeconds: 60 } } },
		});
		const limiters = createRateLimiters(options);
		let routerBuilds = 0;
		const context = partialFake<PaymentContext>({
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
					return pluginTree({
						probe: createPaymentEndpoint(
							"/probe",
							{
								method: "POST",
								use: [limiters.create],
								metadata: { public: true },
							},
							async () => ({ ok: true }),
						),
					});
				},
			},
			adapter: {},
			logger: { logWarning() {}, error() {} },
			runtimeEvents: createRuntimeEvents(),
		});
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
		const options = partialFake<SenlyOptions>({
			version: DEFAULT_VERSION,
			database: {},
			redis: {},
			trustedIpHeaders: ["x-real-ip"],
		});
		const bothInside = Promise.withResolvers<void>();
		let inside = 0;
		const context = partialFake<PaymentContext>({
			appName: "Senly",
			options: {
				...options,
				baseURL: "http://localhost",
				version: DEFAULT_VERSION,
			},
			baseURL: "http://localhost/api/billing",
			paymentRegistry: new ProviderRegistry(),
			pluginNamespaces: {
				slow: pluginTree({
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
				}),
			},
			adapter: {},
			logger: { logWarning() {}, error() {} },
			runtimeEvents: createRuntimeEvents(),
		});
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
		const options = partialFake<SenlyOptions>({
			version: DEFAULT_VERSION,
			database: {},
			redis: {},
			trustedIpHeaders: ["x-real-ip"],
		});
		const context = partialFake<PaymentContext>({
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
				tunnel: pluginTree({
					tunnel: createPaymentEndpoint(
						"/tunnel",
						{ method: "POST", metadata: { public: true } },
						async (ctx) => ({ url: ctx.context.tunnelURL }),
					),
				}),
			},
			adapter: {},
			logger: { logWarning() {}, error() {} },
			runtimeEvents: createRuntimeEvents(),
		});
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
