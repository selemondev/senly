import { describe, expect, it } from "vitest";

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
				trail: [CURSOR],
				ending_before: CURSOR,
			}),
		).toMatchObject({ limit: 50, endingBefore: CURSOR });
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
	it("keeps the cursor, trail and filters a shared link carries", () => {
		expect(
			paymentIntentsSearchSchema.parse({
				limit: "50",
				status: "SUCCEEDED",
				customer: CUSTOMER,
				ending_before: CURSOR,
				trail: CURSOR,
			}),
		).toEqual({
			limit: 50,
			status: "SUCCEEDED",
			customer: CUSTOMER,
			ending_before: CURSOR,
			trail: [CURSOR],
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			paymentIntentsSearchSchema.parse({
				limit: "abc",
				status: "WEIRD",
				trail: 7,
			}),
		).toEqual({ limit: 25, trail: [] });
	});
});
