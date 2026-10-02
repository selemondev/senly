import { describe, expect, it } from "vitest";

import {
	mpesaFields,
	paymentIntentStatusLabel,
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
	it("reads the worker's keys from the callback-shaped metadata", () => {
		expect(
			mpesaFields({
				MerchantRequestID: "29115-34620561-1",
				CheckoutRequestID: "ws_CO_2600811",
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				merchant_request_id: "29115-34620561-1",
				checkout_request_id: "ws_CO_2600811",
				provider_receipt_number: "Q2Z7NH",
			}),
		).toEqual({
			receipt: "Q2Z7NH",
			checkoutRequestId: "ws_CO_2600811",
			merchantRequestId: "29115-34620561-1",
			result: "The service request is processed successfully.",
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
