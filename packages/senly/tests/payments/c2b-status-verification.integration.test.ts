import { setDefaultTimeout } from "bun:test";

import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Paybill verification state and authority",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each([
			{ TransactionStatus: "Declined" },
			{ ResultCode: 2032 },
			{ BusinessShortCode: 600001 },
			{ Currency: "USD" },
			{ transactiontype: "b2c" },
			{ trxDate: "2025-01-01T00:00:00Z" },
			{ amount: "70" },
			{ billreference: "INV-UNKNOWN" },
		])(
			"contradictory independent status %j holds the payment",
			async (contradiction) => {
				const { receive, pull, counts, invoice, time, kit } = fixture();
				const body = paybill("QKPROOF001", (await invoice()).number);
				const { row, verify } = await receive(body);
				pull.respond = (offset) =>
					offset === 0
						? Response.json({
								ResponseCode: "1000",
								ResponseMessage: "Success",
								Response: [
									[
										{
											transactionId: body.TransID,
											billreference: body.BillRefNumber,
											amount: body.TransAmount,
											trxDate: time.toISOString(),
											transactiontype: "c2b-pay-bill-debit",
											...contradiction,
										},
									],
								],
							})
						: undefined;
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(
					await kit.internalAdapter.findPaymentReceiptById(row.id),
				).toMatchObject({
					status: "NEEDS_REVIEW",
					payment_intent_id: null,
					review_reason: "unverified",
				});
				expect(await counts()).toEqual({
					receipts: 1,
					paid: 0,
					intents: 0,
					credits: 0,
					transactions: 0,
				});
			},
		);
		test("a failed verification has no side effects until the matching receipt arrives", async () => {
			const { receive, ledger, invoice, counts, kit } = fixture();
			const body = paybill(
				"QKPROOF002",
				(await invoice("INV-000001", 150000)).number,
				"1500",
			);
			const { row, verify } = await receive(body);
			for (let attempt = 0; attempt < 3; attempt++)
				await expect(verify()).rejects.toThrow();
			expect(
				(
					await kit.pool.query(
						"select id from events where type in ('payment_intent.succeeded','invoice.paid')",
					)
				).rows,
			).toEqual([]);
			ledger.set(body.TransID, body);
			expect(await verify()).toEqual({ status: "credited" });
			expect(await verify()).toEqual({ status: "unchanged" });
			expect(
				await kit.internalAdapter.findPaymentReceiptById(row.id),
			).toMatchObject({ status: "SETTLED", amount: 150000, currency: "KES" });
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
