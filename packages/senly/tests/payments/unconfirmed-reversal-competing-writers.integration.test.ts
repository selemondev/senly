import { CreditNoteOutcome } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { recordExternalReversal } from "@/core/payments/external-reversal";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
describe.skipIf(refundUnavailable !== null)(
	"competing claims on a verified payment",
	() => {
		const pay = darajaRefundFixture();
		async function setup(amount: number, confirmed = false) {
			const sale = await pay(1000);
			const id = await sale.start(amount);
			await sale.send(id);
			await sale.deliver(false, 1, { ResultCode: confirmed ? 1 : "R000001" });
			await sale.check(id);
			const store = sale.ctx.internalAdapter;
			expect(await sumRefundAmountHeld(store, sale.intent.id)).toBe(
				confirmed ? 0 : amount,
			);
			const reverse = (amount: number) =>
				recordExternalReversal(
					store,
					sale.ctx.adapter,
					{
						paymentIntentId: sale.intent.id,
						providerReference: "EXT1234567",
						amount,
					},
					{
						apiVersion: DEFAULT_VERSION,
						paymentRegistry: sale.ctx.paymentRegistry,
					},
				);
			const note = () =>
				sale.billing.creditNotes.create(
					{
						invoice_id: sale.invoice.id,
						outcome: CreditNoteOutcome.REFUND,
						amount: 1000,
					},
					{ idempotencyKey: crypto.randomUUID() },
				);
			return {
				reverse,
				note,
				refunds: () => store.findRefundsByPaymentIntent(sale.intent.id),
			};
		}
		test.each([400, 1000])(
			"an unresolved %i blocks an external reversal beyond the balance",
			async (amount) => {
				const { reverse, refunds } = await setup(amount);
				await expect(reverse(1000)).rejects.toMatchObject({
					errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				});
				expect(await refunds()).toHaveLength(1);
				if (amount < 1000)
					expect((await reverse(1000 - amount)).refund).toMatchObject({
						status: "SUCCEEDED",
						amount: 600,
						currency: "KES",
					});
			},
		);
		test("a definitive failure releases the full external reversal", async () => {
			const { reverse } = await setup(1000, true);
			expect((await reverse(1000)).refund.status).toBe("SUCCEEDED");
		});
		test("a credit note cannot double refund a payment under review", async () => {
			const { note, refunds } = await setup(1000);
			await expect(note()).rejects.toMatchObject({
				errorCode: "CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
			});
			expect(await refunds()).toHaveLength(1);
		});
		test("a verified refusal releases the credit note refund", async () => {
			const { note, refunds } = await setup(1000, true);
			await note();
			expect((await refunds()).map((r) => [r.status, r.amount]).sort()).toEqual(
				[
					["FAILED", 1000],
					["PENDING", 1000],
				],
			);
		});
	},
);
