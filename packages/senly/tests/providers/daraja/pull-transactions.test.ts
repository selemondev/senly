import { describe, expect, it } from "vitest";

import {
	PULL_EMPTY_RESPONSE_CODE,
	parsePullTransactionsResponse,
} from "@/core/providers/daraja/contracts";

describe("parsePullTransactionsResponse", () => {
	it("flattens the double-nested Response array and normalizes amount to minor units", () => {
		const parsed = parsePullTransactionsResponse({
			ResponseRefID: "26178-42530161-2",
			ResponseCode: "1000",
			ResponseMessage: "Success",
			Response: [
				[
					{
						transactionId: "yzlyrEsRG1",
						trxDate: "2020-08-05T10:13:00Z",
						msisdn: 722000000,
						sender: "UAT2",
						transactiontype: "c2b-pay-bill-debit",
						billreference: "37207636392",
						amount: "168.00",
						organizationname: "Daraja Pull API Test",
					},
				],
			],
		});
		expect(parsed.empty).toBe(false);
		expect(parsed.transactions).toHaveLength(1);
		const [tx] = parsed.transactions;
		expect(tx!.transaction_id).toBe("yzlyrEsRG1");
		expect(tx!.bill_ref_number).toBe("37207636392");
		expect(tx!.amount).toBe(16800); // 168 shillings -> minor units
		expect(tx!.msisdn).toBe("722000000");
		expect(tx!.transaction_at).not.toBeNull();
	});

	it("treats ResponseCode 1001 as empty, not an error", () => {
		const parsed = parsePullTransactionsResponse({
			ResponseCode: PULL_EMPTY_RESPONSE_CODE,
			ResponseMessage: "No transactions",
			Response: "[[]]",
		});
		expect(parsed.empty).toBe(true);
		expect(parsed.transactions).toEqual([]);
	});

	it("tolerates a single-level array and a bare object row", () => {
		const single = parsePullTransactionsResponse({
			ResponseCode: "1000",
			Response: [{ transactionId: "A1", amount: "10" }],
		});
		expect(single.transactions.map((t) => t.transaction_id)).toEqual(["A1"]);
		expect(single.transactions[0]!.amount).toBe(1000);
	});

	it("drops a malformed row instead of failing the whole page", () => {
		const parsed = parsePullTransactionsResponse({
			ResponseCode: "1000",
			Response: [
				[
					{ transactionId: "GOOD", amount: "5" },
					{ nope: true }, // missing transactionId -> dropped
				],
			],
		});
		expect(parsed.transactions.map((t) => t.transaction_id)).toEqual(["GOOD"]);
		// total_returned counts the RAW rows (2), not the surviving one — this is what
		// pagination keys off so a dropped row never ends the sweep early.
		expect(parsed.total_returned).toBe(2);
	});

	it("reports empty when a well-formed page carries zero rows", () => {
		const parsed = parsePullTransactionsResponse({
			ResponseCode: "1000",
			Response: [[]],
		});
		expect(parsed.empty).toBe(true);
		expect(parsed.transactions).toEqual([]);
	});
});
