import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { initSenly } from "@/core/init/base";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";

describe("instance request handler", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		// Skips boot-time environment validation, which this handler test does not exercise.
		process.env.SENLY_STUDIO = "1";
	});

	afterEach(() => {
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	test("keeps concurrent requests on their own request id", async () => {
		// Both requests are held after the request-id middleware until both have
		// run it, so each handler runs after the other request assigned its id.
		const gate = Promise.withResolvers<void>();
		let arrived = 0;
		const holdUntilBothArrive = createPaymentMiddleware(async () => {
			arrived += 1;
			if (arrived === 2) gate.resolve();
			await gate.promise;
		});
		const probe = createPaymentEndpoint(
			"/probe",
			{ method: "POST", use: [requestIdMiddleware, holdUntilBothArrive] },
			async (ctx) => ({ requestId: ctx.context.requestId }),
		);
		const options = {
			database: {},
			redis: {},
			secret: "whsec_test",
		} as unknown as SenlyOptions;
		const context = {
			options: { ...options, baseURL: "http://localhost" },
			baseURL: "http://localhost/api/billing",
			pluginNamespaces: { probe: { probe } },
			adapter: {},
		} as unknown as PaymentContext;
		const senly = initSenly(options, async () => context);

		const send = async () => {
			const response = await senly.handler(
				new Request("http://localhost/api/billing/probe", { method: "POST" }),
			);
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
