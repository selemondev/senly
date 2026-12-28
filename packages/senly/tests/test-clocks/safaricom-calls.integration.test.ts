import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

describe.skipIf(skip !== null)(
	"Safaricom calls in a test-clock app (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		it("counts a live STK push for a test-clock customer as a Safaricom call", async () => {
			const clock = await app.clock("live leak");
			const customer = await app.customer(clock.id, "254708000150");
			const configured = app.context.paymentRegistry.configured!;
			const payment = {
				sessionId: randomUUID(),
				money: { amount: 10000, currency: "KES" as const },
			};
			const [option] = configured.payments.options(payment);
			const plan = await configured.payments.prepare({
				...payment,
				optionId: option!.id,
				reference: customer.id,
				idempotencyKey: randomUUID(),
				payer: { phone: "254708000150" },
			});
			if (plan.kind !== "ready") throw Error("No prompt available");
			const dispatched = await configured.payments.collect(
				plan.attempt,
				new AbortController().signal,
			);
			expect(dispatched.kind).toBe("outcome_unknown");
			expect(app.safaricomCalls().map(([input]) => String(input))).toEqual([
				expect.stringContaining("/mpesa/stkpush/v1/processrequest"),
			]);
			const options = z
				.object({ body: z.string() })
				.parse(app.safaricomCalls()[0]?.[1]);
			const { CallBackURL } = z
				.object({ CallBackURL: z.string().url() })
				.parse(JSON.parse(options.body));
			const callback = new URL(CallBackURL);
			const destination = configured.callbacks.find(
				(route) =>
					route.registration === "mobile" && route.url.endsWith("/stk"),
			);
			expect(callback.origin + callback.pathname).toBe(destination?.url);
			expect(callback.searchParams.get("t")).toBeTruthy();
		}, 120_000);
	},
);
