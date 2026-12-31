import { setDefaultTimeout } from "bun:test";

import { formatDarajaPullWindowDate } from "@senly/provider/daraja/protocol";
import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Configured Pull proof for Paybill invoices",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each(["callback", "pull"] as const)(
			"settles one receipt when %s arrives first",
			async (first) => {
				const { ledger, invoice, receive, post, counts } = fixture();
				const body = paybill("QKPULL0001", (await invoice()).number);
				if (first === "pull") ledger.set(body.TransID, body);
				const { verify } = await receive(body);
				if (first === "callback") {
					await expect(verify()).rejects.toThrow();
					expect(await counts()).toMatchObject({
						receipts: 1,
						paid: 0,
						transactions: 0,
					});
					ledger.set(body.TransID, body);
				}
				expect(await verify()).toEqual({ status: "credited" });
				await post(body);
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(await counts()).toEqual({
					receipts: 1,
					intents: 1,
					paid: 1,
					transactions: 1,
					credits: 1,
				});
			},
		);
		test.each(["amount", "reference"] as const)(
			"a forged %s cannot redirect an existing receipt",
			async (field) => {
				const { ledger, invoice, receive, counts, kit } = fixture();
				const target = await invoice();
				const other = await invoice("INV-000002");
				const body = paybill("QKPULL0002", target.number);
				ledger.set(
					body.TransID,
					field === "amount"
						? { ...body, TransAmount: "200" }
						: { ...body, BillRefNumber: other.number },
				);
				const { verify, row } = await receive(body);
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(
					await kit.internalAdapter.findPaymentReceiptById(row.id),
				).toMatchObject({ status: "NEEDS_REVIEW", payment_intent_id: null });
				expect(await counts()).toEqual({
					receipts: 1,
					intents: 0,
					paid: 0,
					transactions: 0,
					credits: 0,
				});
			},
		);
		test.each(["complete", "duplicate", "failure"] as const)(
			"reads past page 31 and requires a complete, unique proof on %s",
			async (end) => {
				const { invoice, receive, pull, time, counts } = fixture();
				const body = paybill("QKPULL0003", (await invoice()).number);
				const { verify } = await receive(body);
				pull.respond = (offset) => {
					if (offset === 31 && end === "failure")
						return Response.json({
							ResponseCode: "1005",
							ResponseMessage: "Unavailable",
						});
					if (offset >= 32 || (offset === 31 && end === "complete"))
						return undefined;
					const match = offset >= 30;
					return Response.json({
						ResponseCode: "1000",
						ResponseMessage: "Success",
						Response: [
							[
								{
									transactionId: match
										? body.TransID
										: "QK" + String(offset).padStart(8, "0"),
									billreference: body.BillRefNumber,
									amount: body.TransAmount,
									trxDate: time.toISOString(),
									transactiontype: "c2b-pay-bill-debit",
								},
							],
						],
					});
				};
				if (end === "failure") await expect(verify()).rejects.toThrow();
				else
					expect(await verify()).toEqual({
						status: end === "complete" ? "credited" : "unchanged",
					});
				expect(pull.requests.map((r) => r.OffSetValue)).toEqual(
					Array.from({ length: 32 }, (_, i) => String(i)),
				);
				expect(pull.requests[0]!.StartDate).toBe(
					formatDarajaPullWindowDate(time.getTime() - 600000),
				);
				const paid = end === "complete" ? 1 : 0;
				expect(await counts()).toEqual({
					receipts: 1,
					transactions: paid,
					intents: paid,
					paid,
					credits: paid,
				});
			},
		);
	},
);
