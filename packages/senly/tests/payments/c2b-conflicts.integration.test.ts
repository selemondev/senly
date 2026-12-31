import { setDefaultTimeout } from "bun:test";

import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Durable Paybill confirmation conflicts",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each(["invoice", "amount", "time"] as const)(
			"a changed %s quarantines the original receipt through replay, verification and operator assignment",
			async (field) => {
				const { kit, ledger, post, receive, invoice, counts, credit } =
					fixture();
				const target = await invoice();
				const other = await invoice("INV-000002");
				const body = paybill("QKCONF0001", target.number);
				ledger.set(body.TransID, body);
				const { row, verify } = await receive(body);
				const change =
					field === "invoice"
						? { BillRefNumber: other.number }
						: field === "amount"
							? { TransAmount: "120" }
							: {};
				await Promise.all(
					Array.from({ length: 6 }, () =>
						post(
							{ ...body, ...change },
							"c2bConfirmation",
							409,
							field === "time" ? "20260101120000" : undefined,
						),
					),
				);
				await post(body);
				expect(await verify()).toEqual({ status: "unchanged" });
				for (const action of ["credit", "resolve"] as const) {
					expect(await credit(row.id, target.customerId, action)).toMatchObject(
						{
							status: 409,
							body: {
								error: {
									code:
										action === "credit"
											? "PAYMENT_RECEIPT_CONFLICTING"
											: "PAYMENT_RECEIPT_UNVERIFIED",
								},
							},
						},
					);
				}
				const saved = await kit.internalAdapter.findPaymentReceiptById(row.id);
				expect(saved).toMatchObject({
					status: "NEEDS_REVIEW",
					review_reason: "conflicting_confirmations",
					payment_reference: target.number,
					payment_intent_id: null,
					amount: 10000,
					raw: { verification: { status: "conflicting" } },
				});
				expect(JSON.stringify(saved?.raw)).not.toContain(body.MSISDN);
				expect(await counts()).toEqual({
					receipts: 1,
					paid: 0,
					intents: 0,
					credits: 0,
					transactions: 0,
				});
			},
		);
		test("a conflicting confirmation cannot move a payment between invoices after settlement", async () => {
			const { kit, post, settle, invoice, counts } = fixture();
			const target = await invoice();
			const other = await invoice("INV-000002");
			const body = paybill("QKCONF0002", target.number);
			const paid = await settle(body);
			expect(paid?.status).toBe("SETTLED");
			await post(
				{ ...body, BillRefNumber: other.number },
				"c2bConfirmation",
				409,
			);
			await post(body);
			expect(
				await kit.internalAdapter.findPaymentReceiptById(paid!.id),
			).toMatchObject({
				payment_intent_id: paid!.payment_intent_id,
				matched_invoice_id: paid!.matched_invoice_id,
				status: "SETTLED",
			});
			expect(
				(await kit.internalAdapter.findInvoiceByNumber(other.number))?.status,
			).toBe("OPEN");
			expect(await counts()).toEqual({
				receipts: 1,
				intents: 1,
				paid: 1,
				credits: 1,
				transactions: 1,
			});
		});
	},
);
