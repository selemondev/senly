import { Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";
describe.skipIf(testClockUnavailable() !== null)(
	"test clock workers with an isolated mobile registration",
	() => {
		let app: TestClockApp;
		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120000);
		afterAll(async () => {
			const calls = app?.safaricomCalls();
			await app?.teardown();
			expect(calls).toEqual([]);
		}, 60000);
		async function attempt(phone: string, delayed = false) {
			const clock = await app.clock("isolated");
			const customer = await app.customer(clock.id, phone);
			const store = app.context.internalAdapter;
			const method = await store.createPaymentMethod({
				customer_id: customer.id,
				provider: "mobile",
				payer: { type: "phone", value: phone },
			});
			const intent = await app.senly.paymentIntents.create(
				{ customer_id: customer.id, currency: Currency.KES, amount: 10000 },
				{ idempotencyKey: crypto.randomUUID() },
			);
			await app.senly.paymentIntents.confirm(
				{ id: intent.id, payment_method: { id: method.id } },
				{ idempotencyKey: crypto.randomUUID() },
			);
			if (delayed) {
				const pending = await app.waitFor(
					() => store.findPaymentIntentById(intent.id),
					(row) => row?.latest_attempt?.status === "PENDING",
				);
				expect(pending?.status).toBe("PROCESSING");
				const dueAt = new Date((clock.frozen_time + 5 * 60) * 1000);
				const attemptId = pending!.latest_attempt!.id;
				const check = () =>
					handleAttemptCheck(
						{ attempt_id: attemptId, network: "mpesa" },
						{
							context: app.context,
							adapter: app.context.adapter,
							internalAdapter: store,
							apiVersion: DEFAULT_VERSION,
						},
					);
				expect(await check()).toMatchObject({ status: "pending" });
				expect(
					await store.findNextTestClockEvent(clock.id, dueAt),
				).toMatchObject({
					type: "payment_status_check",
					attempt_id: attemptId,
					at: dueAt,
				});
				expect(
					await store.findNextTestClockEvent(
						(await app.clock("unrelated")).id,
						dueAt,
					),
				).toBeNull();
				await app.advance(clock.id, dueAt);
				expect(await check()).toMatchObject({
					status: "closed",
					attemptStatus: "FAILED",
				});
			}
			const final = await app.waitFor(
				() => store.findPaymentIntentById(intent.id),
				(row) =>
					["SUCCEEDED", "FAILED"].includes(row?.latest_attempt?.status ?? ""),
			);
			const saved = await store.findPaymentAttempt(final!.latest_attempt!.id);
			expect(saved?.provider_reference).toMatch(/^sim_/);
			expect(
				await store.findSimulatedResult(
					(await app.clock("other")).id,
					saved!.provider_reference!,
				),
			).toBeNull();
			return { clock, store, intent, final };
		}
		test.each([
			["002", "1"],
			["003", "1037"],
			["004", "1032"],
			["005", "2001"],
		])(
			"a clocked phone ending in %s returns only its own refusal",
			async (suffix, code) => {
				const { final } = await attempt(
					"+254708000" + suffix,
					suffix === "003",
				);
				expect(final?.latest_attempt).toMatchObject({
					status: "FAILED",
					last_error: { provider_code: code },
				});
				expect(final?.amount_received).toBe(0);
			},
			60000,
		);
		test("replayed refund jobs use one outcome and cannot consume a payment or another refund", async () => {
			const { clock, store, intent, final } = await attempt("+254708000001");
			expect(final?.status).toBe("SUCCEEDED");
			await store.pushTestClockOutcomes(clock.id, [
				{ kind: "payment", network: "mpesa", outcome: "cancelled" },
				{ kind: "refund", network: "mpesa", outcome: "wrong_pin" },
				{ kind: "refund", network: "mpesa", outcome: "success" },
			]);
			const { id } = await app.senly.refunds.create(
				{ payment_intent_id: intent.id },
				{ idempotencyKey: crypto.randomUUID() },
			);
			await app.senly.refunds.process({ id });
			const send = () =>
				handleRefundSend(
					{ refund_id: id },
					{
						context: app.context,
						adapter: app.context.adapter,
						internalAdapter: store,
						apiVersion: DEFAULT_VERSION,
					},
				);
			await Promise.all([send(), send()]);
			const failed = await app.waitFor(
				() => store.findRefundById(id),
				(row) => row?.status === "FAILED",
			);
			expect(failed?.last_error).toMatchObject({ provider_code: "2001" });
			await send();
			expect(
				await store.takeTestClockOutcome(clock.id, "refund", "mpesa"),
			).toBe("success");
			expect(
				await store.takeTestClockOutcome(clock.id, "payment", "mpesa"),
			).toBe("cancelled");
			expect(await app.ledgerBalanced()).toBe(true);
		}, 60000);
	},
);
