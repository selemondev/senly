import { describe, expect, it } from "vitest";

import {
	customerQueryFromSearch,
	customerSearchFilter,
	customersSearchSchema,
	initialCustomersSearch,
} from "../src/routes/customers/search";

const CURSOR = "cus_40010000-000d-4000-8000-0000000f424d";

/**
 * The list has one search box for two lane filters, so the classification is
 * what decides whether a typed term finds anybody at all: send a phone number
 * to `email` and the lane answers with an empty page.
 */
describe("customerSearchFilter", () => {
	it("sends an E.164 or all-digit term to the phone filter", () => {
		expect(customerSearchFilter("+254715343819")).toEqual({
			phone: "+254715343819",
		});
		expect(customerSearchFilter("254715343819")).toEqual({
			phone: "254715343819",
		});
	});

	it("sends anything else — including an unclassifiable term — to email", () => {
		expect(customerSearchFilter("ruth.tumbo37@mailbox.test")).toEqual({
			email: "ruth.tumbo37@mailbox.test",
		});
		expect(customerSearchFilter("ruth")).toEqual({ email: "ruth" });
	});

	it("treats a blank or whitespace-only term as no filter", () => {
		expect(customerSearchFilter("")).toEqual({});
		expect(customerSearchFilter("   ")).toEqual({});
	});

	it("trims the term, so a stray space does not become part of the lookup", () => {
		expect(customerSearchFilter("  +254715343819 ")).toEqual({
			phone: "+254715343819",
		});
	});
});

describe("customerQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			customerQueryFromSearch({
				limit: 50,
				trail: [CURSOR],
				ending_before: CURSOR,
			}),
		).toMatchObject({ limit: 50, endingBefore: CURSOR });
	});

	it("omits both filters when the box is empty", () => {
		// The lane's schema rejects `""`, so a cleared box must send nothing
		// rather than an empty string it would answer with invalid_query.
		const query = customerQueryFromSearch({ ...initialCustomersSearch, q: "" });
		expect(query.email).toBeUndefined();
		expect(query.phone).toBeUndefined();
	});
});

describe("customersSearchSchema", () => {
	it("keeps the term, the cursor and the trail a shared link carries", () => {
		expect(
			customersSearchSchema.parse({
				limit: "50",
				q: "ruth.tumbo37@mailbox.test",
				ending_before: CURSOR,
				trail: CURSOR,
			}),
		).toEqual({
			limit: 50,
			q: "ruth.tumbo37@mailbox.test",
			ending_before: CURSOR,
			trail: [CURSOR],
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(customersSearchSchema.parse({ limit: "abc", trail: 7 })).toEqual({
			limit: 25,
			trail: [],
		});
	});
});
