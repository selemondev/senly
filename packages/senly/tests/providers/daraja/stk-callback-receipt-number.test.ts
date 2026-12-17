import { describe, expect, test } from "vitest";

import { parseStkCallbackBody } from "@/core/providers/daraja/contracts";

const successBody = (receipt: string | number) => ({
	Body: {
		stkCallback: {
			MerchantRequestID: "mr_1",
			CheckoutRequestID: "ws_CO_1",
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 10 },
					{ Name: "MpesaReceiptNumber", Value: receipt },
					{ Name: "TransactionDate", Value: 20261109120000 },
					{ Name: "PhoneNumber", Value: 254733000222 },
				],
			},
		},
	},
});

describe("an STK success callback's MpesaReceiptNumber", () => {
	test.each(["NLJ7RT61SV", "TK1LATE002", "1234567890"])(
		"%s is accepted",
		(receipt) => {
			expect(
				parseStkCallbackBody(successBody(receipt)).provider_receipt_number,
			).toBe(receipt);
		},
	);

	test.each([
		"TK:LATE002",
		"tk1late002",
		"TK1LATE00",
		"TK1LATE0022",
		" TK1LATE002",
		"TK1LATE00\n",
		"TK1-LATE02",
		"",
		123,
	])("%j is refused as a malformed callback", (receipt) => {
		expect(() => parseStkCallbackBody(successBody(receipt))).toThrow();
	});
});
