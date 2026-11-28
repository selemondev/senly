import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { initSenly } from "@/core/init/base";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { markSimulatorRequest } from "@/core/providers/daraja/simulator";
import { initializeRedis, resetRedis } from "@/core/redis";
import { createRateLimiters } from "@/core/redis/rate-limit";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";

const installCountingRedis = () => {
	const counts = new Map<string, number>();
	// SAFETY: the limiter calls only `consume` on the Redis client.
	const client = {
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
	} as unknown as RedisClient;
	initializeRedis(client);
};

const startSenly = () => {
	// SAFETY: init never runs here; the handler only reads these fields of the options.
	const options = {
		database: {},
		redis: {},
		trustedIpHeaders: [],
		rateLimit: { limits: { create: { maxRequests: 1, windowSeconds: 60 } } },
	} as unknown as SenlyOptions;
	const pluginNamespaces = {
		probe: {
			probe: createPaymentEndpoint(
				"/probe",
				{
					method: "POST",
					use: [createRateLimiters(options).create],
					metadata: { public: true },
				},
				async () => ({ ok: true }),
			),
		},
	};
	// SAFETY: the probe route reads only the options, logger and request id from the context.
	const context = {
		appName: "Senly",
		options: {
			...options,
			baseURL: "http://localhost",
			version: DEFAULT_VERSION,
		},
		baseURL: "http://localhost/api/billing",
		pluginNamespaces,
		paymentRegistry: new ProviderRegistry(),
		adapter: {},
		logger: { logWarning() {} },
		runtimeEvents: { emit() {}, subscribe() {} },
	} as unknown as PaymentContext;
	return initSenly(options, async () => context);
};

const probeRequest = () =>
	new Request("http://localhost/api/billing/probe", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: "{}",
	});

describe("rate limiting for simulator callbacks", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		vi.stubEnv(
			"SENLY_WEBHOOK_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);
		installCountingRedis();
	});

	afterEach(() => {
		resetRedis();
		vi.unstubAllEnvs();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("never limits a burst of simulator requests, while IP-less callers still share one bucket", async () => {
		const senly = startSenly();

		const simulated = await Promise.all(
			Array.from({ length: 200 }, () =>
				senly.handler(markSimulatorRequest(probeRequest())),
			),
		);
		expect(simulated.map((response) => response.status)).toEqual(
			Array.from({ length: 200 }, () => 200),
		);

		expect((await senly.handler(probeRequest())).status).toBe(200);
		expect((await senly.handler(probeRequest())).status).toBe(429);
	});
});
