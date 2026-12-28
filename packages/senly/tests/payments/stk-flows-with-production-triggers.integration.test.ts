import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleAttemptSend } from "@/core/queue/workers/neutral-payment-jobs";
import { prompt } from "@/test-support/configured-stk";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { AMOUNT } from "./attempt-dual-write/configured-stk";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"STK with production database triggers",
	() => {
		const merchant = callbackFixture();
		test.each([
			["original", "254712345678"],
			["upper", "254712345678"],
			["masked", "25471***678"],
			["hashed", "f".repeat(64)],
		] as const)(
			"a Paybill receipt with %s details cannot stand in for the STK callback",
			async (kind, payer) => {
				const h = merchant();
				const receipt = "TK" + kind.toUpperCase().padEnd(8, "0");
				const charge = await prompt(h, receipt);
				const attempt = charge.attempt;
				const other = await h.db.internal.createPaymentReceipt({
					provider: attempt.provider,
					network: attempt.network,
					account: attempt.account,
					provider_transaction_id: "PB" + receipt.slice(2),
					payment_reference:
						kind === "upper"
							? attempt.reference!.toUpperCase()
							: attempt.reference!,
					asset_id: attempt.asset_id,
					asset_amount: String(AMOUNT),
					amount: AMOUNT,
					currency: "KES",
					provider_transaction_time: "20261120090000",
					occurred_at: Math.floor(Date.now() / 1000),
					payer_phone_number: payer,
					payer_is_masked: kind === "masked" || kind === "hashed",
					raw: {},
				});
				await charge.check();
				await expectNoCapture(h, charge.id);
				expect(await charge.receipts()).toHaveLength(0);
				await charge.accept();
				await charge.check();
				await charge.verifyCapture();
				expect(
					(await h.db.internal.findPaymentReceiptById(other.id))
						?.payment_intent_id,
				).toBeNull();
			},
		);
		test("a delayed acknowledgment remains attached to the canceled attempt and cannot issue another prompt", async () => {
			const h = merchant();
			const phone = "+254711234567";
			const id = await h.createIntent(phone);
			await h.confirm(id);
			const job = await h.sendJob(id);
			const reference = "ws_CO_INFLIGHT";
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: reference,
				beforeAnswer: async () => {
					await h.cancel(id);
				},
			});
			await handleAttemptSend(job, h.deps);
			await handleAttemptSend(job, h.deps);
			expect(h.sends).toHaveLength(1);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "SUPERSEDED", provider_reference: reference },
			]);
			await h.deliverStkCallback(
				stkCallbackBody(reference, 0, phone, "TKCANCEL01"),
			);
			expect(
				await h.db.select("payment_receipts", {
					payment_intent_id: stripPrefix(id),
				}),
			).toMatchObject([{ status: "NEEDS_REVIEW" }]);
			await expectNoCapture(h, id);
		});
		test("a stale confirmation and a new phone cannot revive a canceled intent", async () => {
			const h = merchant();
			const id = await h.createIntent("+254711345678");
			await h.confirm(id);
			const job = await h.sendJob(id);
			await h.cancel(id);
			await expect(
				h.patch(id, { phone_number: "+254711000022" }),
			).rejects.toThrow();
			await expect(h.confirm(id)).rejects.toThrow();
			await handleAttemptSend(job, h.deps);
			expect((await h.intentOf(id)).status).toBe("CANCELED");
			expect(h.sends).toHaveLength(0);
			await expectNoCapture(h, id);
		});
	},
);
