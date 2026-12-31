import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
describe.skipIf(refundUnavailable !== null)("stale transaction updates", () => {
	const pay = darajaRefundFixture();
	test("a transaction write failure rolls the receipt, capture and success event back together", async () => {
		const sale = await pay(1000);
		const snapshot = async () =>
			(
				await sale.database.pool.query(`select
(select count(*)::int from events where type in ('transaction.created','payment_intent.succeeded')) as events,
(select count(*)::int from transactions) as transactions,
(select count(*)::int from payment_receipts) as receipts,
(select count(*)::int from payment_intents where status='SUCCEEDED') as paid,
(select count(*)::int from ledger_entries where transaction_id is not null) as entries`)
			).rows[0];
		const before = await snapshot();
		const transaction = vi
			.spyOn(sale.ctx.internalAdapter, "createTransaction")
			.mockRejectedValueOnce(new Error("transaction write failed"));
		try {
			await expect(sale.purchase(2000)).rejects.toThrow(
				"transaction write failed",
			);
		} finally {
			transaction.mockRestore();
		}
		expect(await snapshot()).toEqual(before);
	});
	test.each([true, false])(
		"an unrelated result cannot rewrite a settled payment after reversal=%s",
		async (reversed) => {
			const {
				database,
				intent,
				ctx,
				callback,
				callbackBody,
				billing,
				receipt,
				ids,
			} = await pay(1000);
			const store = ctx.internalAdapter;
			if (reversed)
				await recordExternalReversal(
					store,
					ctx.adapter,
					{ paymentIntentId: intent.id, providerReference: "EXT1234567" },
					{ apiVersion: DEFAULT_VERSION, paymentRegistry: ctx.paymentRegistry },
				);
			const post = (body: string) =>
				billing.handler(new Request(callback, { method: "POST", body }), {
					remoteAddress: "196.201.214.200",
				});
			const before = await store.findTransactionsByPaymentIntent(
				stripPrefix(intent.id),
			);
			expect(before.map((t) => t.status)).toContain(
				reversed ? "REVERSED" : "COMPLETED",
			);
			for (const status of ["Completed", "Declined", "Reversed"]) {
				const result = await post(
					JSON.stringify({
						Result: {
							TransactionID: receipt,
							ResultType: 0,
							ResultCode: 0,
							ResultDesc: status,
							OriginatorConversationID: ids.MerchantRequestID,
							ConversationID: ids.CheckoutRequestID,
						},
					}),
				);
				expect(result.status).toBe(403);
			}
			expect((await post(callbackBody)).status).toBe(200);
			expect(
				await ctx.internalAdapter.findTransactionsByPaymentIntent(intent.id),
			).toHaveLength(1);
			expect(
				(
					await database.pool.query(
						"select id from events where type='transaction.created' and object_id=$1",
						[stripPrefix(before[0]!.id)],
					)
				).rowCount,
			).toBe(1);
			expect(
				(
					await database.pool.query(
						"select id from ledger_entries where transaction_id=$1",
						[stripPrefix(before[0]!.id)],
					)
				).rowCount,
			).toBeGreaterThan(0);
			expect(
				await store.findTransactionsByPaymentIntent(stripPrefix(intent.id)),
			).toEqual(before);
		},
	);
});
