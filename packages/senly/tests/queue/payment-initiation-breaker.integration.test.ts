import { describe, expect, test } from "vitest";

import { ProviderRegistry } from "@/core/payments/provider-registry";
import { UNRESOLVABLE_NETWORK_DELAY_MS } from "@/core/queue/constant";
import { handleAttemptSend } from "@/core/queue/workers/neutral-payment-jobs";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

import {
	callbackFixture,
	expectNoCapture,
} from "../payments/attempt-dual-write/callback-fixture";

describe.skipIf(refundUnavailable !== null)(
	"configured prompt delivery during an outage",
	() => {
		const merchant = callbackFixture();
		const phone = "+254712345678";
		test("the worker delays an unresolved provider before claiming the job and sends once on recovery", async () => {
			const h = merchant();
			const id = await h.createIntent(phone);
			await h.confirm(id);
			const data = await h.sendJob(id);
			const unavailable = new ProviderRegistry();
			const delays: number[] = [];
			const before = Date.now();
			try {
				await expect(
					handleAttemptSend(data, {
						...h.deps,
						context: { ...h.context, paymentRegistry: unavailable },
						job: {
							name: "attempt_send",
							queueName: "payment",
							id: "job",
							moveToDelayed: async (at) => {
								delays.push(at);
							},
						},
					}),
				).rejects.toThrow();
			} finally {
				unavailable.shutdown();
			}
			expect(delays).toHaveLength(1);
			expect(delays[0]).toBeGreaterThanOrEqual(
				before + UNRESOLVABLE_NETWORK_DELAY_MS,
			);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "STARTED", sent_at: null, last_error: null },
			]);
			expect(h.sends).toHaveLength(0);
			h.pushPlans.push({ kind: "accept", checkoutRequestId: "ws_CO_RESUMED" });
			expect(await handleAttemptSend(data, h.deps)).toMatchObject({
				status: "started",
			});
			expect(await handleAttemptSend(data, h.deps)).toMatchObject({
				status: "already_sent",
			});
			expect(h.sends).toHaveLength(1);
		});
		test.each([
			["refuse", "FAILED", "REQUIRES_CONFIRMATION"],
			["hang_up", "OUTCOME_UNKNOWN", "PROCESSING"],
		] as const)(
			"the %s response never causes an automatic second prompt",
			async (kind, status, expected) => {
				const h = merchant();
				const id = await h.createIntent(phone);
				await h.confirm(id);
				const data = await h.sendJob(id);
				h.pushPlans.push({ kind });
				await handleAttemptSend(data, h.deps);
				await handleAttemptSend(data, h.deps);
				expect(await h.attemptsOf(id)).toMatchObject([{ status }]);
				expect((await h.intentOf(id)).status).toBe(expected);
				expect(h.sends).toHaveLength(1);
				await expectNoCapture(h, id);
			},
		);
		test("a retried refusal for a superseded confirmation cannot affect a new prompt", async () => {
			const h = merchant();
			const id = await h.createIntent(phone);
			await h.confirm(id);
			const old = await h.sendJob(id);
			h.pushPlans.push({ kind: "refuse" });
			await handleAttemptSend(old, h.deps);
			await h.confirm(id);
			const fresh = await h.sendJob(id);
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: "ws_CO_RECOVERED",
			});
			await handleAttemptSend(fresh, h.deps);
			await handleAttemptSend(old, h.deps);
			expect(h.sends).toHaveLength(2);
			expect((await h.intentOf(id)).status).toBe("PROCESSING");
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "FAILED" },
				{ status: "PENDING", provider_reference: "ws_CO_RECOVERED" },
			]);
		});
	},
);
describe.skipIf(refundUnavailable !== null)(
	"configured reversal delivery during an outage",
	() => {
		const pay = darajaRefundFixture();
		test("an unavailable account leaves the original refund unsent and a retry reverses the original receipt once", async () => {
			const sale = await pay(1000);
			const { id } = await sale.create();
			await sale.billing.refunds.process({ id });
			const ctx = sale.ctx;
			const store = ctx.internalAdapter;
			const previous = await store.findRefundSendState(id);
			const unavailable = new ProviderRegistry();
			const deps = {
				context: ctx,
				adapter: ctx.adapter,
				internalAdapter: store,
				apiVersion: DEFAULT_VERSION,
			} as const;
			try {
				await expect(
					handleRefundSend(
						{ refund_id: id },
						{ ...deps, context: { ...ctx, paymentRegistry: unavailable } },
					),
				).rejects.toMatchObject({
					errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
				});
			} finally {
				unavailable.shutdown();
			}
			expect(await store.findRefundSendState(id)).toEqual(previous);
			expect(sale.calls).toHaveLength(0);
			await sale.send(id);
			await handleRefundSend({ refund_id: id }, deps);
			expect(sale.calls).toMatchObject([
				{ TransactionID: sale.receipt, Amount: 10 },
			]);
			expect((await sale.answer(id, true)).status).toBe("SUCCEEDED");
		});
	},
);
