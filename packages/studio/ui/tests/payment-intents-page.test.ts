import { describe, expect, it } from "vitest";

import { paymentIntentStatusLabel } from "../src/routes/payment-intents/format";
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
