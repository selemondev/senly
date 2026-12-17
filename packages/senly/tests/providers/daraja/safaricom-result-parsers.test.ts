import { describe, expect, test } from "vitest";

import {
	parseStkCallbackBody,
	parseTransactionStatusResultBody,
} from "@/core/providers/daraja/contracts";

type ResultParameterItem = { Key: string; Value?: string | number | null };

const reversalResult = (
	parameters: ResultParameterItem | ResultParameterItem[],
) => ({
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: "dad6-4c34-8787-c8cb963a496d1268232",
		ConversationID: "AG_20211114_201018edbbf9f1582eaa",
		TransactionID: "SKE52PAWR9",
		ResultParameters: { ResultParameter: parameters },
		ReferenceData: {
			ReferenceItem: {
				Key: "QueueTimeoutURL",
				Value:
					"https://internalsandbox.safaricom.co.ke/mpesa/reversalresults/v1/submit",
			},
		},
	},
});

describe("a Reversal Result with numeric ResultParameter values", () => {
	test("Safaricom's documented parameters parse to strings with the amount in minor units", () => {
		const parsed = parseTransactionStatusResultBody(
			reversalResult([
				{
					Key: "DebitAccountBalance",
					Value: "Utility Account|KES|7722179.62|7722179.62|0.00|0.00",
				},
				{ Key: "Amount", Value: 1.0 },
				{ Key: "TransCompletedTime", Value: 20211114132711 },
				{ Key: "OriginalTransactionID", Value: "SKC82PACB8" },
				{ Key: "Charge", Value: 0.0 },
			]),
		);

		expect(parsed.amount).toBe(100);
		expect(parsed.result_code).toBe(0);
		expect(parsed.result_parameters).toEqual({
			DebitAccountBalance:
				"Utility Account|KES|7722179.62|7722179.62|0.00|0.00",
			Amount: "1",
			TransCompletedTime: "20211114132711",
			OriginalTransactionID: "SKC82PACB8",
			Charge: "0",
		});
		expect(parsed.reference_data).toEqual({
			QueueTimeoutURL:
				"https://internalsandbox.safaricom.co.ke/mpesa/reversalresults/v1/submit",
		});
	});

	test.each([
		[1.5, 150],
		[250000, 25_000_000],
		[0.5, 50],
	])("a numeric Amount of %s is %s minor units", (amount, minorUnits) => {
		expect(
			parseTransactionStatusResultBody(
				reversalResult([{ Key: "Amount", Value: amount }]),
			).amount,
		).toBe(minorUnits);
	});

	test.each([[0], [-5], ["abc"], ["1e3"], [null]])(
		"an Amount of %s leaves the amount unset",
		(amount) => {
			expect(
				parseTransactionStatusResultBody(
					reversalResult([{ Key: "Amount", Value: amount }]),
				).amount,
			).toBeUndefined();
		},
	);

	test("a ResultParameter without a Value parses to an unset entry", () => {
		const parsed = parseTransactionStatusResultBody(
			reversalResult([{ Key: "Amount", Value: 1 }, { Key: "Charge" }]),
		);

		expect(parsed.result_parameters).toEqual({
			Amount: "1",
			Charge: undefined,
		});
	});

	test("a single ResultParameter object parses like a one-item list", () => {
		const parsed = parseTransactionStatusResultBody(
			reversalResult({ Key: "Amount", Value: 7 }),
		);

		expect(parsed.result_parameters).toEqual({ Amount: "7" });
		expect(parsed.amount).toBe(700);
	});

	test("a string ResultCode of digits parses to a number and a failure code stays a string", () => {
		const failed = (code: number | string) =>
			parseTransactionStatusResultBody({
				Result: {
					ResultType: 0,
					ResultCode: code,
					ResultDesc: "The initiator information is invalid.",
					OriginatorConversationID: "oc_1",
					ConversationID: "AG_1",
				},
			}).result_code;

		expect(failed("2001")).toBe(2001);
		expect(failed(2001)).toBe(2001);
		expect(failed("SFC_IC0003")).toBe("SFC_IC0003");
	});
});

describe("a successful STK callback's Balance item", () => {
	const callback = (balance: { Name: string; Value: string | number }) => ({
		Body: {
			stkCallback: {
				MerchantRequestID: "29115-34620561-1",
				CheckoutRequestID: "ws_CO_191220191020363925",
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				CallbackMetadata: {
					Item: [
						{ Name: "Amount", Value: 1 },
						{ Name: "MpesaReceiptNumber", Value: "NLJ7RT61SV" },
						balance,
						{ Name: "TransactionDate", Value: 20191219102115 },
						{ Name: "PhoneNumber", Value: 254708374149 },
					],
				},
			},
		},
	});

	test.each([
		["a string Value", { Name: "Balance", Value: "1204.50" }],
		["a numeric Value", { Name: "Balance", Value: 1204.5 }],
	])(
		"with %s leaves the amount, receipt, date and phone intact",
		(_, balance) => {
			expect(parseStkCallbackBody(callback(balance))).toEqual({
				merchant_request_id: "29115-34620561-1",
				checkout_request_id: "ws_CO_191220191020363925",
				result_code: 0,
				result_desc: "The service request is processed successfully.",
				success: true,
				amount: 100,
				provider_receipt_number: "NLJ7RT61SV",
				transaction_date: "20191219102115",
				phone_number: "254708374149",
			});
		},
	);
});
