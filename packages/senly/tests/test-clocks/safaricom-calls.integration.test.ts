import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
			const live = app.context.paymentRegistry.adapter("DARAJA");
			app.context.tunnelURL = "https://abc.trycloudflare.com";

			await live.collect?.send?.(
				{
					reference: customer.id,
					idempotencyKey: randomUUID(),
					network: "mpesa",
					assetId: "KES",
					payer: "254708000150",
					amount: 10_000n,
					now: new Date(),
				},
				new AbortController().signal,
			);

			expect(app.safaricomCalls().map(([input]) => String(input))).toEqual([
				expect.stringContaining("/mpesa/stkpush/v1/processrequest"),
			]);
		}, 120_000);
	},
);
