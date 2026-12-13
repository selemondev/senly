import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { initSenly } from "@/core/init/base";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type {
	SenlyPluginEndpointMap,
	SenlyPluginEndpointTree,
} from "@/core/plugins/types";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

const pluginTree = (
	endpoints: SenlyPluginEndpointMap,
): SenlyPluginEndpointTree =>
	// SAFETY: better-call endpoints are contravariant in options; runtime routing reads them as SenlyPluginEndpointTree.
	endpoints as SenlyPluginEndpointTree;

describe("instance request handler", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		vi.stubEnv(
			"SENLY_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	test("keeps concurrent requests on their own request id", async () => {
		const gate = Promise.withResolvers<void>();
		let arrived = 0;
		const holdUntilBothArrive = createPaymentMiddleware(async () => {
			arrived += 1;
			if (arrived === 2) gate.resolve();
			await gate.promise;
		});
		const probe = createPaymentEndpoint(
			"/probe",
			{
				method: "POST",
				use: [requestIdMiddleware, holdUntilBothArrive],
				metadata: { public: true },
			},
			async (ctx) => ({ requestId: ctx.context.requestId }),
		);
		const options = partialFake<SenlyOptions>({
			version: "2026-11-26",
			database: {},
			redis: {},
		});
		const context = partialFake<PaymentContext>({
			options: partialFake<SenlyOptions>({
				...options,
				baseURL: "http://localhost",
			}),
			baseURL: "http://localhost/api/billing",
			pluginNamespaces: { probe: pluginTree({ probe }) },
			paymentRegistry: new ProviderRegistry(),
			adapter: {},
		});
		const senly = initSenly(options, async () => context);

		const send = async () => {
			const response = await senly.handler(
				new Request("http://localhost/api/billing/probe", { method: "POST" }),
			);
			// SAFETY: the probe endpoint defined above returns { requestId: string }.
			const body = (await response.json()) as { requestId: string };
			return {
				header: response.headers.get("x-request-id"),
				body: body.requestId,
			};
		};
		const [first, second] = await Promise.all([send(), send()]);

		expect(first.header).not.toBe(second.header);
		expect(first.body).toBe(first.header);
		expect(second.body).toBe(second.header);
		expect(await senly.$context).not.toHaveProperty("requestId");
	});
});
