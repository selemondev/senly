import { describe, expect, it } from "vitest";

import {
	mpesaFields,
	paymentIntentStatusLabel,
	transactionReceipt,
} from "../src/routes/payment-intents/format";
import {
	initialPaymentIntentsSearch,
	paymentIntentQueryFromSearch,
	paymentIntentsSearchSchema,
} from "../src/routes/payment-intents/search";

const CURSOR = "pi_40090000-0000-4000-8000-000000895440";
const CUSTOMER = "cus_40010000-000d-4000-8000-0000000f424d";

describe("paymentIntentQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			paymentIntentQueryFromSearch({
				limit: 50,
				page: 2,
				starting_after: CURSOR,
			}),
		).toMatchObject({ limit: 50, startingAfter: CURSOR });
	});

	it("forwards the status and customer filters when set", () => {
		expect(
			paymentIntentQueryFromSearch({
				...initialPaymentIntentsSearch,
				status: "FAILED",
				customer: CUSTOMER,
			}),
		).toMatchObject({ status: "FAILED", customer: CUSTOMER });
	});

	it("omits the filters when they are absent", () => {
		const query = paymentIntentQueryFromSearch(initialPaymentIntentsSearch);
		expect(query.status).toBeUndefined();
		expect(query.customer).toBeUndefined();
	});
});

describe("paymentIntentsSearchSchema", () => {
	it("keeps the cursor, page and filters a shared link carries", () => {
		expect(
			paymentIntentsSearchSchema.parse({
				limit: "50",
				status: "SUCCEEDED",
				customer: CUSTOMER,
				ending_before: CURSOR,
				page: "3",
			}),
		).toEqual({
			limit: 50,
			status: "SUCCEEDED",
			customer: CUSTOMER,
			ending_before: CURSOR,
			page: 3,
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			paymentIntentsSearchSchema.parse({
				limit: "abc",
				status: "WEIRD",
				page: "x",
			}),
		).toEqual({ limit: 50 });
	});
});

describe("paymentIntentStatusLabel", () => {
	it("labels a known status and shows an unknown one as sent", () => {
		expect(paymentIntentStatusLabel("REQUIRES_ACTION")).toBe("Requires action");
		expect(paymentIntentStatusLabel("ON_HOLD")).toBe("ON_HOLD");
	});
});

describe("mpesaFields", () => {
	it("reads Daraja's own keys on an intent the STK status query recovered", () => {
		// The worker spreads the STK query response and adds only
		// checkout_request_id; merchant_request_id and the receipt stay unset.
		expect(
			mpesaFields({
				ResponseCode: "0",
				ResponseDescription:
					"The service request has been accepted successsfully",
				MerchantRequestID: "29115-34620561-1",
				CheckoutRequestID: "ws_CO_2600811",
				ResultCode: "0",
				ResultDesc: "The service request is processed successfully.",
				checkout_request_id: "ws_CO_2600811",
			}),
		).toEqual({
			receipt: null,
			checkoutRequestId: "ws_CO_2600811",
			merchantRequestId: "29115-34620561-1",
			result: "The service request is processed successfully.",
		});
	});
	it("falls back to Daraja's CheckoutRequestID and prefers the worker's keys", () => {
		expect(
			mpesaFields({
				MerchantRequestID: "daraja-merchant",
				CheckoutRequestID: "ws_CO_daraja",
				merchant_request_id: "worker-merchant",
			}),
		).toEqual({
			receipt: null,
			checkoutRequestId: "ws_CO_daraja",
			merchantRequestId: "worker-merchant",
			result: null,
		});
	});
	it("answers nulls for metadata that is absent or not an object", () => {
		const none = {
			receipt: null,
			checkoutRequestId: null,
			merchantRequestId: null,
			result: null,
		};
		expect(mpesaFields(null)).toEqual(none);
		expect(mpesaFields("x")).toEqual(none);
	});
	it("reads the result from a parsed callback's snake_case fields", () => {
		expect(
			mpesaFields({
				merchant_request_id: "29115-34620561-1",
				checkout_request_id: "ws_CO_2600811",
				result_code: 0,
				result_desc: "The service request is processed successfully.",
				success: true,
				amount: 987500,
				provider_receipt_number: "Q2Z7NH",
				callback: {
					Body: {
						stkCallback: {
							MerchantRequestID: "29115-34620561-1",
							CheckoutRequestID: "ws_CO_2600811",
							ResultCode: 0,
							ResultDesc: "The service request is processed successfully.",
						},
					},
				},
			}),
		).toEqual({
			receipt: "Q2Z7NH",
			checkoutRequestId: "ws_CO_2600811",
			merchantRequestId: "29115-34620561-1",
			result: "The service request is processed successfully.",
		});
	});
	it("keeps the fields it can read when others are missing, blank or mistyped", () => {
		expect(
			mpesaFields({
				provider_receipt_number: "Q2Z7NH",
				checkout_request_id: 42,
				ResultDesc: "  ",
			}),
		).toEqual({
			receipt: "Q2Z7NH",
			checkoutRequestId: null,
			merchantRequestId: null,
			result: null,
		});
	});
});

describe("transactionReceipt", () => {
	it("reads the receipt a transaction's provider metadata carries", () => {
		expect(transactionReceipt({ receiptNumber: "Q2Z7NH", balance: {} })).toBe(
			"Q2Z7NH",
		);
	});
	it("answers null when the key is absent, blank or not a string", () => {
		expect(
			transactionReceipt({ transactionDate: "20260514101010" }),
		).toBeNull();
		expect(transactionReceipt({ receiptNumber: "  " })).toBeNull();
		expect(transactionReceipt({ receiptNumber: 42 })).toBeNull();
		expect(transactionReceipt(null)).toBeNull();
	});
});
