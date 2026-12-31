import { setDefaultTimeout } from "bun:test";

import { vi } from "vitest";
import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Daraja C2B confirmation intake",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each([
			{ BusinessShortCode: "600001" },
			{ TransactionType: "Buy Goods" },
			{ TransID: "invalid" },
			{ MSISDN: "" },
		])(
			"rejects malformed or misdirected transfers before storage",
			async (patch) => {
				const { post, counts, pull } = fixture();
				const body = { ...paybill("QKROUTE001", "INV-000001"), ...patch };
				await post(body, "c2bConfirmation", 403);
				expect(await counts()).toMatchObject({ receipts: 0, transactions: 0 });
				expect(pull.requests).toEqual([]);
			},
		);
		test("a storage failure remains retryable and a replay completes the same durable event", async () => {
			const { context, post, invoice, counts, settle, kit } = fixture();
			const body = paybill("QKROUTE002", (await invoice()).number);
			const failed = vi
				.spyOn(context.internalAdapter, "createPaymentReceipt")
				.mockRejectedValueOnce(new Error("storage unavailable"));
			try {
				await post(body, "c2bConfirmation", 503);
				expect(failed).toHaveBeenCalledTimes(1);
			} finally {
				failed.mockRestore();
			}
			expect(await counts()).toMatchObject({ receipts: 0, transactions: 0 });
			const events = async () =>
				(
					await kit.pool.query(
						"select status from provider_event_records where event_type='provider.callback'",
					)
				).rows;
			expect(await events()).toEqual([{ status: "processing" }]);
			expect(await settle(body)).toMatchObject({ status: "SETTLED" });
			await post(body);
			expect(await events()).toEqual([{ status: "processed" }]);
			expect(await counts()).toEqual({
				receipts: 1,
				intents: 1,
				transactions: 1,
				credits: 1,
				paid: 1,
			});
		});
		test.each([true, false])(
			"requires independent proof regardless of prior validation (%s)",
			async (validated) => {
				const { post, invoice, receive, counts, ledger, kit } = fixture();
				const target = await invoice();
				const body = paybill("QKROUTE003", target.number);
				if (validated)
					expect(await post(body, "c2bValidation")).toMatchObject({
						ResultCode: "0",
					});
				const { row, verify } = await receive(body);
				expect(row).toMatchObject({
					status: "NEEDS_REVIEW",
					matched_invoice_id: null,
					payment_intent_id: null,
					review_reason: "unverified",
				});
				await post({ ...body, MSISDN: "254711333444" });
				expect(await counts()).toMatchObject({ receipts: 1, transactions: 0 });
				ledger.set(body.TransID, body);
				expect(await verify()).toEqual({ status: "credited" });
				expect(
					(await kit.internalAdapter.findInvoiceByNumber(target.number))
						?.status,
				).toBe("PAID");
			},
		);
		test.each(["amount", "invoice"] as const)(
			"a validation cannot authorize a changed %s in place of proof",
			async (field) => {
				const { post, invoice, receive, ledger, counts } = fixture();
				const validated = paybill("QKROUTE004", (await invoice()).number);
				await post(validated, "c2bValidation");
				ledger.set(validated.TransID, validated);
				const other = await invoice("INV-000002");
				const { verify } = await receive(
					field === "amount"
						? { ...validated, TransAmount: "90" }
						: { ...validated, BillRefNumber: other.number },
				);
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(await counts()).toEqual({
					receipts: 1,
					intents: 0,
					paid: 0,
					transactions: 0,
					credits: 0,
				});
			},
		);
	},
);
