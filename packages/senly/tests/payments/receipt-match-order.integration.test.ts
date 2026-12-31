import { setDefaultTimeout } from "bun:test";

import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Reference ownership for verified Paybill receipts",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each(["invoice", "customer", "unknown"] as const)(
			"settles only the owner of a verified %s reference",
			async (kind) => {
				const { invoice, settle, counts, kit } = fixture();
				const target = await invoice("INV-000001", 150000);
				const reference =
					kind === "invoice"
						? target.number
						: kind === "customer"
							? target.reference
							: "UNASSIGNED";
				const row = await settle(paybill("QKMATCH001", reference, "1500"));
				const posted = kind === "unknown" ? 0 : 1;
				expect(await counts()).toEqual({
					receipts: 1,
					transactions: posted,
					credits: posted,
					intents: posted,
					paid: kind === "invoice" ? 1 : 0,
				});
				expect(row?.status).toBe(posted ? "SETTLED" : "NEEDS_REVIEW");
				expect(
					row?.matched_invoice_id ? stripPrefix(row.matched_invoice_id) : null,
				).toBe(kind === "invoice" ? target.id : null);
				if (row?.payment_intent_id) {
					const intent = await kit.internalAdapter.findPaymentIntentById(
						row.payment_intent_id,
					);
					expect(stripPrefix(intent!.customer_id!)).toBe(target.customerId);
				} else
					expect(row?.raw).toMatchObject({
						verification: { status: "pending" },
						transaction: "QKMATCH001",
					});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);
		test("a reference shared by an invoice and a different customer cannot be auto-matched or assigned", async () => {
			const { customer, invoice, settle, counts, credit } = fixture();
			const owner = await customer();
			const target = await invoice(owner.account_reference!);
			const row = await settle(paybill("QKMATCH002", target.number));
			expect(row).toMatchObject({
				status: "NEEDS_REVIEW",
				payment_intent_id: null,
				matched_invoice_id: null,
			});
			for (const id of [owner.id, target.customerId])
				expect((await credit(row!.id, id)).status).toBe(409);
			expect(await counts()).toEqual({
				receipts: 1,
				intents: 0,
				credits: 0,
				paid: 0,
				transactions: 0,
			});
		});
		test("a second transfer to a paid invoice stays separate, including a replay", async () => {
			const { invoice, settle, counts, post, credit, kit } = fixture();
			const target = await invoice();
			const paid = await settle(paybill("QKMATCH003", target.number));
			const duplicate = paybill("QKMATCH004", target.number);
			const row = await settle(duplicate);
			await post(duplicate);
			expect((await credit(row!.id, target.customerId)).status).toBe(409);
			expect(row).toMatchObject({
				status: "NEEDS_REVIEW",
				payment_intent_id: null,
			});
			expect(paid?.status).toBe("SETTLED");
			expect(await counts()).toEqual({
				receipts: 2,
				paid: 1,
				credits: 1,
				transactions: 1,
				intents: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});
	},
);
