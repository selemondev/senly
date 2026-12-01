import { describe, expect, it } from "vitest";

import {
	initialReceiptsSearch,
	receiptQueryFromSearch,
	receiptsSearchSchema,
} from "../src/routes/receipts/search";

const CURSOR = "019a2b3c-4d5e-7f60-8a1b-2c3d4e5f6a7b";

describe("receiptQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			receiptQueryFromSearch({ limit: 50, page: 2, starting_after: CURSOR }),
		).toMatchObject({ limit: 50, startingAfter: CURSOR });
	});

	it("forwards the match filter, review reason and trimmed search term when set", () => {
		expect(
			receiptQueryFromSearch({
				...initialReceiptsSearch,
				match: ["unmatched"],
				review_reason: "low_value",
				q: "  TJD4K8L2QX ",
			}),
		).toMatchObject({
			match: ["unmatched"],
			reviewReason: "low_value",
			search: "TJD4K8L2QX",
		});
	});

	it("omits the filter and the search when they are absent", () => {
		const query = receiptQueryFromSearch(initialReceiptsSearch);
		expect(query.match).toBeUndefined();
		expect(query.reviewReason).toBeUndefined();
		expect(query.search).toBeUndefined();
	});
});

describe("receiptsSearchSchema", () => {
	it("keeps the cursor, page, filter and term a shared link carries", () => {
		expect(
			receiptsSearchSchema.parse({
				limit: "25",
				match: "claimed",
				q: " INV-0042 ",
				ending_before: CURSOR,
				page: "3",
			}),
		).toEqual({
			limit: 25,
			match: ["claimed"],
			q: "INV-0042",
			ending_before: CURSOR,
			page: 3,
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			receiptsSearchSchema.parse({
				limit: "abc",
				match: "settled",
				q: "   ",
				page: "x",
			}),
		).toEqual({ limit: 50 });
	});

	it("drops a term longer than the lane accepts", () => {
		expect(receiptsSearchSchema.parse({ q: "x".repeat(101) })).toEqual({
			limit: 50,
		});
	});
});
