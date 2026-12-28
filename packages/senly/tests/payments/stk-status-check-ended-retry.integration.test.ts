import { paymentErrorFor } from "@senly/errors";
import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import { describe, expect, test } from "vitest";

import { startInvoiceTokenPayment } from "@/core/api/routes/pay/index";
import { stripPrefix } from "@/core/db/utils";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import { expectNoCapture } from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";
import { sweepPrompts } from "./sweep-prompts";

const phone = "+254712345678";
const reference = "ws_CO_ENDED_CHECKS";
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60000);

describe.skipIf(integrationUnavailableReason() !== null)(
	"retrying invoice prompts on PostgreSQL and Redis",
	() => {
		const { merchant, poll } = sweepPrompts();
		async function prompt() {
			const h = merchant();
			const { invoiceId, methodId } = await h.openInvoice(phone);
			const id = await h.payOpenInvoice(invoiceId, methodId);
			h.pushPlans.push({ kind: "accept", checkoutRequestId: reference });
			await h.runInitiations();
			const [attempt] = await h.attemptsOf(id);
			if (attempt?.status !== "PENDING")
				throw new Error("Missing accepted prompt");
			const retry = async () => {
				const invoice = await h.db.internal.findInvoiceById(invoiceId);
				await startInvoiceTokenPayment(
					{ context: h.context },
					invoice!,
					{ provider: "daraja", phone },
					{ scope: "pay.token.initiate" },
				);
				return (await h.db.internal.findInvoiceById(invoiceId))
					?.payment_intent_id;
			};
			const age = (
				code: "payment_status_unknown" | "provider_unavailable" | null,
				errorMinutes: number,
				sentMinutes = errorMinutes + 5,
			) =>
				h.db.update(
					"payment_attempts",
					{
						sent_at: minutesAgo(sentMinutes),
						last_error:
							code &&
							paymentErrorFor(
								code,
								minutesAgo(errorMinutes),
								MPESA_ERROR_SOURCE,
							),
					},
					{ id: stripPrefix(attempt.id) },
				);
			return { h, id, invoiceId, retry, age, attempt };
		}

		test.each([
			["payment_status_unknown", 59, false],
			["payment_status_unknown", 60, true],
			["provider_unavailable", 61, true],
		] as const)(
			"a stored %s error %i minutes old allows replacement = %s",
			async (code, minutes, replace) => {
				const { h, id, age, retry } = await prompt();
				await age(code, minutes);
				const current = await retry();
				expect(current).toBeTruthy();
				expect(current !== id).toBe(replace);
				if (replace) {
					expect(await h.intentOf(id)).toMatchObject({
						status: "CANCELED",
						metadata: { cancellation_reason: "payment_superseded" },
					});
					expect(await h.attemptsOf(id)).toMatchObject([
						{ status: "SUPERSEDED" },
					]);
					expect((await h.intentOf(current!)).status).toBe("PROCESSING");
				}
			},
		);

		test.each([null, "payment_status_unknown"] as const)(
			"an open prompt with no current status error (%s) blocks another charge",
			async (code) => {
				const { h, id, retry, age } = await prompt();
				await age(code, 180, code ? 2 : 240);
				expect(await retry()).toBe(id);
				expect(await h.attemptsOf(id)).toHaveLength(1);
			},
		);

		test("a failed query leaves the payment open without sending another prompt", async () => {
			const { h, id, attempt, age, retry } = await prompt();
			await age(null, 180);
			h.queryResults.set(reference, new Error("Provider unavailable"));
			await expect(
				handleAttemptCheck(
					{ attempt_id: attempt.id, network: "mpesa" },
					h.deps,
				),
			).rejects.toThrow();
			expect(await retry()).toBe(id);
			expect(h.sends).toHaveLength(1);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "PENDING", next_check_at: expect.any(Date) },
			]);
		});

		test.each(["transaction_cancelled", "payment_initiation_failed"] as const)(
			"a previous %s error cannot replace a new confirmation",
			async (code) => {
				const { h, id, attempt, retry } = await prompt();
				h.queryResults.set(reference, "1032");
				await h.deliverStkCallback(stkCallbackBody(reference, 1032, phone));
				expect((await h.intentOf(id)).status).toBe("REQUIRES_CONFIRMATION");
				await h.db.update(
					"payment_attempts",
					{
						last_error: paymentErrorFor(
							code,
							minutesAgo(180),
							MPESA_ERROR_SOURCE,
						),
					},
					{ id: stripPrefix(attempt.id) },
				);
				await h.confirm(id);
				h.pushPlans.push({ kind: "accept", checkoutRequestId: "ws_CO_NEW" });
				await h.runInitiations();
				expect(await retry()).toBe(id);
				expect(await h.attemptsOf(id)).toMatchObject([
					{ status: "FAILED" },
					{ status: "PENDING", provider_reference: "ws_CO_NEW" },
				]);
				expect((await h.intentOf(id)).status).toBe("PROCESSING");
			},
		);

		test("a superseded prompt with a late receipt is held for review without paying the replacement invoice", async () => {
			const { h, id, invoiceId, age, retry } = await prompt();
			await age("payment_status_unknown", 90);
			const replacement = await retry();
			expect(replacement).not.toBe(id);
			await h.queues.payment.obliterate({ force: true });
			expect(await poll()).toMatchObject({ due: 1, errors: 0 });
			expect(h.queried).toEqual([reference]);
			await expectNoCapture(h, id);
			await h.deliverStkCallback(
				stkCallbackBody(reference, 0, phone, "TKREPLACE1"),
			);
			expect(
				await h.db.internal.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					"TKREPLACE1",
				),
			).toMatchObject({
				status: "NEEDS_REVIEW",
				amount: 150000,
				currency: "KES",
			});
			expect(await h.db.internal.findInvoiceById(invoiceId)).toMatchObject({
				status: "OPEN",
				payment_intent_id: replacement,
				amount_paid: 0,
			});
			expect((await h.intentOf(id)).status).toBe("CANCELED");
			await expectNoCapture(h, id);
		});
	},
);
