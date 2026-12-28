import { describe, expect, test } from "vitest";

import { startInvoiceTokenPayment } from "@/core/api/routes/pay/index";
import { stripPrefix } from "@/core/db/utils";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"pending invoice prompts",
	() => {
		const merchant = callbackFixture();
		test("a payer can replace a prompt after a day of pending status checks without charging twice", async () => {
			const h = merchant();
			const phone = "+254712300011";
			const { invoiceId, methodId } = await h.openInvoice(phone);
			const id = await h.payOpenInvoice(invoiceId, methodId);
			const reference = "ws_CO_PENDING_24H";
			h.pushPlans.push({ kind: "accept", checkoutRequestId: reference });
			await h.runInitiations();
			const attempt = (await h.attemptsOf(id))[0]!;
			h.queryResults.set(reference, "1001");
			const retry = async () => {
				const current = await h.db.internal.findInvoiceById(invoiceId);
				await startInvoiceTokenPayment(
					{ context: h.context },
					current!,
					{ provider: "daraja", phone },
					{ scope: "pay.token.initiate" },
				);
				return (await h.db.internal.findInvoiceById(invoiceId))
					?.payment_intent_id;
			};
			for (const hours of [1, 4, 23, 24]) {
				const sent = new Date(Date.now() - hours * 3600000);
				await h.db.update(
					"payment_attempts",
					{
						created_at: sent,
						sent_at: sent,
						expires_at: new Date(sent.getTime() + 120000),
					},
					{ id: stripPrefix(attempt.id) },
				);
				await handleAttemptCheck(
					{ attempt_id: attempt.id, network: "mpesa" },
					h.deps,
				);
				expect(await retry()).toBe(id);
			}
			expect(h.sends).toHaveLength(1);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "PENDING", reconciliation_required_at: expect.any(Date) },
			]);
			await h.cancel(id);
			const replacement = await retry();
			expect(replacement).toBeTruthy();
			expect(replacement).not.toBe(id);
			expect(await h.attemptsOf(id)).toMatchObject([{ status: "SUPERSEDED" }]);
			expect((await h.intentOf(replacement!)).status).toBe("PROCESSING");
			h.queryResults.set(reference, "0");
			await h.deliverStkCallback(
				stkCallbackBody(reference, 0, phone, "TKPENDING1"),
			);
			await expectNoCapture(h, id);
			expect(
				await h.db.select("payment_receipts", {
					payment_intent_id: stripPrefix(id),
				}),
			).toMatchObject([{ status: "NEEDS_REVIEW" }]);
			expect(
				(await h.db.internal.findInvoiceById(invoiceId))?.payment_intent_id,
			).toBe(replacement);
		});
	},
);
