import { CreditNoteOutcome, CreditNoteReason } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"Daraja refund amounts with PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		async function credit(amount: number) {
			const sale = await pay(1000);
			const { intent, database } = sale;
			await sale.billing.creditNotes.create(
				{
					invoice_id: intent.invoice_id!,
					amount,
					outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					reason: CreditNoteReason.PRODUCT_UNSATISFACTORY,
				},
				{ idempotencyKey: "credit" },
			);
			const customer = await database.internalAdapter.findCustomerById(
				intent.customer_id,
			);
			expect(Number(customer?.balances.KES)).toBe(amount);
			return sale;
		}
		test("a whole-shilling balance credit and reversal return exactly the amount collected", async () => {
			const { create, billing, calls, send } = await credit(300);
			const refund = await create();
			expect(refund).toMatchObject({ amount: 700, currency: "KES" });
			await billing.refunds.process({ id: refund.id });
			await send(refund.id);
			expect(calls).toMatchObject([{ Amount: 7, TransactionID: "ABC1234567" }]);
		}, 60000);
		test("a fractional balance credit never causes an upward rounding of the refund", async () => {
			const { database, create, calls } = await credit(350);
			await expect(create()).rejects.toMatchObject({
				errorCode: "REFUND_AMOUNT_OFF_STEP",
				statusCode: 400,
			});
			expect(
				(await database.pool.query("select id from refunds")).rowCount,
			).toBe(0);
			expect(calls).toEqual([]);
		}, 60000);
		test("rejects a fractional partial refund before reserving the payment", async () => {
			const { database, create, calls } = await pay(1000);
			await expect(create(334)).rejects.toMatchObject({
				errorCode: "REFUND_AMOUNT_OFF_STEP",
				statusCode: 400,
			});
			expect(
				(await database.pool.query("select id from refunds")).rowCount,
			).toBe(0);
			expect(calls).toEqual([]);
		}, 60000);
	},
);
