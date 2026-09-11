import { describe, expect, it } from "vitest";

import {
	customerQueryFromSearch,
	customersSearchSchema,
	initialCustomersSearch,
} from "../src/routes/customers/search";

const CURSOR = "cus_40010000-000d-4000-8000-0000000f424d";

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

	it("sends the typed term as the lane's one search parameter", () => {
		expect(
			customerQueryFromSearch({ ...initialCustomersSearch, q: "ruth" }),
		).toMatchObject({ search: "ruth" });
		expect(
			customerQueryFromSearch({
				...initialCustomersSearch,
				q: "+254715343819",
			}),
		).toMatchObject({ search: "+254715343819" });
	});

	it("omits the term when the box is empty or only whitespace", () => {
		// The lane's schema rejects `""`, so a cleared box must send nothing
		// rather than an empty string it would answer with invalid_query.
		expect(
			customerQueryFromSearch({ ...initialCustomersSearch, q: "" }).search,
		).toBeUndefined();
		expect(
			customerQueryFromSearch({ ...initialCustomersSearch, q: "   " }).search,
		).toBeUndefined();
	});

	it("trims the term, so a stray space does not become part of the search", () => {
		expect(
			customerQueryFromSearch({
				...initialCustomersSearch,
				q: "  ruth ",
			}),
		).toMatchObject({ search: "ruth" });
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
