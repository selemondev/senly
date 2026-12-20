import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { signCallbackToken } from "@/core/providers/daraja/callback-token";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const callbackSecret = "test-stk-callback-secret";

describe.skipIf(skip !== null)(
	"Safaricom calls in a test-clock app (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp({
				env: { DARAJA_CALLBACK_TOKEN_SECRET: callbackSecret },
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		it("counts a live STK push for a test-clock customer as a Safaricom call", async () => {
			const clock = await app.clock("live leak");
			const customer = await app.customer(clock.id, "254708000150");
			const live = app.context.paymentRegistry.adapter("DARAJA");
			app.context.tunnelURL = "https://abc.trycloudflare.com";
			const paymentIntentId = `pi_${randomUUID()}`;
			const now = new Date();

			await live.collect?.send?.(
				{
					paymentIntentId,
					reference: customer.id,
					idempotencyKey: randomUUID(),
					network: "mpesa",
					assetId: "KES",
					payer: "254708000150",
					amount: 10_000n,
					now,
				},
				new AbortController().signal,
			);

			expect(app.safaricomCalls().map(([input]) => String(input))).toEqual([
				expect.stringContaining("/mpesa/stkpush/v1/processrequest"),
			]);
			const token = signCallbackToken(paymentIntentId, callbackSecret, now);
			expect(app.safaricomCalls()[0]?.[1]).toMatchObject({
				body: expect.stringContaining(`/payment_intents/callback?t=${token}`),
			});
		}, 120_000);
	},
);
