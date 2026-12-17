import { describe, expect, it } from "vitest";

import {
	initialPaymentMethodsSearch,
	paymentMethodQueryFromSearch,
	paymentMethodsSearchSchema,
} from "../src/routes/payment-methods/search";
import {
	PAYMENT_METHOD_STATE_LABELS,
	PAYMENT_METHOD_STATE_TONES,
	paymentMethodProviderLabel,
} from "../src/routes/payment-methods/state";

const AFTER = "pm_40070000-0000-4000-8000-000000000001";
const BEFORE = "pm_40070000-0000-4000-8000-000000000002";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

describe("paymentMethodQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			paymentMethodQueryFromSearch({
				limit: 50,
				page: 2,
				starting_after: AFTER,
			}),
		).toEqual({ limit: 50, startingAfter: AFTER });
	});

	it("forwards the state, customer and trimmed phone term when set", () => {
		expect(
			paymentMethodQueryFromSearch({
				...initialPaymentMethodsSearch,
				ending_before: BEFORE,
				state: ["detached"],
				customer: CUSTOMER,
				q: "  +254712 ",
			}),
		).toEqual({
			limit: 50,
			endingBefore: BEFORE,
			state: ["detached"],
			customer: CUSTOMER,
			search: "+254712",
		});
	});

	it("sends no filter, cursor or search on the first unfiltered page", () => {
		expect(paymentMethodQueryFromSearch(initialPaymentMethodsSearch)).toEqual({
			limit: 50,
		});
	});
});

describe("paymentMethodsSearchSchema", () => {
	it("keeps the cursor, page, filters and term a shared link carries", () => {
		expect(
			paymentMethodsSearchSchema.parse({
				limit: "25",
				state: "default",
				customer: CUSTOMER,
				q: " 0712 ",
				ending_before: BEFORE,
				page: "3",
			}),
		).toEqual({
			limit: 25,
			state: ["default"],
			customer: CUSTOMER,
			q: "0712",
			ending_before: BEFORE,
			page: 3,
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			paymentMethodsSearchSchema.parse({
				limit: "abc",
				state: "active",
				customer: "cus_nope",
				q: "   ",
				page: "x",
				starting_after: "cus_40010000-0000-4000-8000-000000000004",
			}),
		).toEqual({ limit: 50 });
	});

	it("keeps only starting_after when a url carries both cursors", () => {
		const search = paymentMethodsSearchSchema.parse({
			starting_after: AFTER,
			ending_before: BEFORE,
		});
		expect(search.starting_after).toBe(AFTER);
		expect(search.ending_before).toBeUndefined();
	});

	it("drops a term longer than the lane accepts", () => {
		expect(paymentMethodsSearchSchema.parse({ q: "7".repeat(101) })).toEqual({
			limit: 50,
		});
	});
});

describe("payment method state display", () => {
	it("shows the default method as attached and green, like any attached one", () => {
		expect(PAYMENT_METHOD_STATE_LABELS.default).toBe("Attached");
		expect(PAYMENT_METHOD_STATE_TONES.default).toBe("positive");
		expect(PAYMENT_METHOD_STATE_TONES.attached).toBe("positive");
	});

	it("keeps detached and deleted methods neutral", () => {
		expect(PAYMENT_METHOD_STATE_TONES.detached).toBe("neutral");
		expect(PAYMENT_METHOD_STATE_TONES.deleted).toBe("neutral");
	});

	it("humanizes provider ids from data without hardcoding provider names", () => {
		expect(paymentMethodProviderLabel("DARAJA")).toBe("Daraja");
	});
});
