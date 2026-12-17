import { describe, expect, test } from "vitest";

import {
	parseC2BCallbackBody,
	parseStkCallbackBody,
	parseTransactionStatusResultBody,
} from "@/core/providers/daraja/contracts";

describe("payloads printed in the current Daraja developer documentation", () => {
	test("the C2B v2 confirmation with a masked MSISDN parses and flags the mask", () => {
		const parsed = parseC2BCallbackBody({
			TransactionType: "Pay Bill",
			TransID: "RKL51ZDR4F",
			TransTime: "20231121121325",
			TransAmount: "5.00",
			BusinessShortCode: "600966",
			BillRefNumber: "Sample Transaction",
			InvoiceNumber: "",
			OrgAccountBalance: "25.00",
			ThirdPartyTransID: "",
			MSISDN: "2547 ***** 126",
			FirstName: "NICHOLAS",
			MiddleName: "",
			LastName: "",
		});

		expect(parsed.transaction_id).toBe("RKL51ZDR4F");
		expect(parsed.transaction_amount).toBe(500);
		expect(parsed.msisdn_is_masked).toBe(true);
		expect(parsed.normalized_msisdn).toBeUndefined();
		expect(parsed.middle_name).toBeUndefined();
	});

	test("the STK success callback with numeric Amount, TransactionDate and PhoneNumber parses", () => {
		const parsed = parseStkCallbackBody({
			Body: {
				stkCallback: {
					MerchantRequestID: "29115-34620561-1",
					CheckoutRequestID: "ws_CO_191220191020363925",
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					CallbackMetadata: {
						Item: [
							{ Name: "Amount", Value: 1.0 },
							{ Name: "MpesaReceiptNumber", Value: "NLJ7RT61SV" },
							{ Name: "TransactionDate", Value: 20191219102115 },
							{ Name: "PhoneNumber", Value: 254708374149 },
						],
					},
				},
			},
		});

		expect(parsed).toMatchObject({
			success: true,
			amount: 100,
			provider_receipt_number: "NLJ7RT61SV",
			transaction_date: "20191219102115",
			phone_number: "254708374149",
		});
	});

	test("the STK cancelled-by-user callback parses as a failure without metadata", () => {
		const parsed = parseStkCallbackBody({
			Body: {
				stkCallback: {
					MerchantRequestID: "f1e2-4b95-a71d-b30d3cdbb7a7942864",
					CheckoutRequestID: "ws_CO_21072024125243250722943992",
					ResultCode: 1032,
					ResultDesc: "Request cancelled by user",
				},
			},
		});

		expect(parsed.success).toBe(false);
		expect(parsed.result_code).toBe(1032);
		expect(parsed.amount).toBeUndefined();
	});

	test("the unsuccessful Reversal Result keeps its string ResultCode", () => {
		const parsed = parseTransactionStatusResultBody({
			Result: {
				ResultType: 0,
				ResultCode: "R000002",
				ResultDesc: "The OriginalTransactionID is invalid.",
				OriginatorConversationID: "3124-481d-b706-10bdd6fbc8e21792398",
				ConversationID: "AG_20211114_2010573069aefb6b625a",
				TransactionID: "SKE0000000",
				ReferenceData: {
					ReferenceItem: {
						Key: "QueueTimeoutURL",
						Value:
							"https://internalsandbox.safaricom.co.ke/mpesa/reversalresults/v1/submit",
					},
				},
			},
		});

		expect(parsed.result_code).toBe("R000002");
		expect(parsed.amount).toBeUndefined();
	});

	test("the Transaction Status Result with a valueless ReferenceItem and repeated keys parses", () => {
		const parsed = parseTransactionStatusResultBody({
			Result: {
				ConversationID: "AG_20180223_0000493344ae97d86f75",
				OriginatorConversationID: "3213-416199-2",
				ReferenceData: { ReferenceItem: { Key: "Occasion" } },
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				ResultParameters: {
					ResultParameter: [
						{ Key: "DebitPartyName", Value: "600310 - Safaricom333" },
						{ Key: "DebitPartyName", Value: "254708374149 - John Doe" },
						{ Key: "TransactionReason" },
						{ Key: "TransactionStatus", Value: "Completed" },
						{ Key: "Amount", Value: "300" },
						{ Key: "ReceiptNo", Value: "MBN31H462N" },
					],
				},
				ResultType: 0,
				TransactionID: "MBN0000000",
			},
		});

		expect(parsed.transaction_status).toBe("Completed");
		expect(parsed.receipt_no).toBe("MBN31H462N");
		expect(parsed.amount).toBe(30_000);
	});
});
