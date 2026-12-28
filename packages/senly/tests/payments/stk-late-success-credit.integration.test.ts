import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { prompt } from "@/test-support/configured-stk";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { AMOUNT } from "./attempt-dual-write/configured-stk";

describe.skipIf(integrationUnavailableReason() !== null)(
	"late prompt reconciliation",
	() => {
		const merchant = callbackFixture();
		test.each([false, true])(
			"a late receipt stays available for review once without crediting the balance, customer deleted = %s",
			async (deleted) => {
				const h = merchant();
				const charge = await prompt(h, deleted ? "TKDELETED1" : "TKACTIVE01");
				const customer = stripPrefix((await h.intentOf(charge.id)).customer_id);
				await h.cancel(charge.id);
				if (deleted)
					await h.db.update("customers", { deleted: true }, { id: customer });
				await charge.accept();
				await charge.check();
				await charge.accept();
				await charge.check();
				expect(await charge.attempts()).toMatchObject([
					{
						status: "SUPERSEDED",
						reconciliation_required_at: expect.any(Date),
						next_check_at: null,
						receipt_id: expect.any(String),
					},
				]);
				const receipts = await charge.receipts();
				expect(receipts).toMatchObject([
					{
						status: "NEEDS_REVIEW",
						currency: "KES",
						provider_transaction_id: charge.receipt,
					},
				]);
				expect(Number(receipts[0]!.amount)).toBe(AMOUNT);
				expect(
					await h.db.select("customer_balance_transactions", {
						customer_id: customer,
						currency: "KES",
					}),
				).toEqual([]);
				await expectNoCapture(h, charge.id);
				expect(await checkLedgerConservation(h.db.adapter)).toEqual([]);
			},
		);
		test("an already settled receipt cannot fund a second payment or a second customer credit", async () => {
			const h = merchant();
			const holder = await prompt(h, "TKFIRST001");
			await holder.accept();
			await holder.check();
			const later = await prompt(h, "TKLATER001");
			const body = later.success();
			body.Body.stkCallback.CallbackMetadata!.Item.find(
				(item) => item.Name === "MpesaReceiptNumber",
			)!.Value = holder.receipt;
			await later.accept(body);
			await expect(later.check()).rejects.toMatchObject({
				errorCode: "INVALID_STATUS_TRANSITION",
			});
			expect(await later.attempts()).toMatchObject([
				{ reconciliation_required_at: expect.any(Date), receipt_id: null },
			]);
			expect(await later.receipts()).toEqual([]);
			expect(
				await h.db.select("customer_balance_transactions", {
					payment_intent_id: stripPrefix(later.id),
				}),
			).toEqual([]);
			await expectNoCapture(h, later.id);
			await holder.verifyCapture();
		});
	},
);
