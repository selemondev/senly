import { describe, expect, it } from "vitest";

import {
	decodePayoutListQuery,
	DOMAIN_LIST_LIMIT_DEFAULT,
	encodePayoutListQuery,
	payoutListQuerySchema,
} from "../../src/lanes/domain/contract";
import {
	initialPayoutsSearch,
	payoutQueryFromSearch,
	payoutsSearchSchema,
} from "../src/routes/payouts/search";

const PAYOUT = "po_00000000-0000-4000-8000-000000000001";
const CUSTOMER = "cus_00000000-0000-4000-8000-000000000009";

describe("payoutsSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			payoutsSearchSchema.parse({
				limit: "7",
				status: "SENT",
				q: 5,
				starting_after: "",
				page: "1",
			}),
		).toEqual(initialPayoutsSearch);
	});

	it("keeps the status, search term and page a shared link carries", () => {
		expect(
			payoutsSearchSchema.parse({
				limit: "50",
				status: "FAILED",
				q: "0712",
				starting_after: PAYOUT,
				page: "3",
			}),
		).toEqual({
			limit: 50,
			status: ["FAILED"],
			q: "0712",
			starting_after: PAYOUT,
			page: 3,
		});
	});

	it("accepts every payout status and nothing else", () => {
		for (const status of [
			"PENDING",
			"PROCESSING",
			"SUCCEEDED",
			"FAILED",
			"CANCELED",
		]) {
			expect(payoutsSearchSchema.parse({ status }).status).toEqual([status]);
		}
		expect(payoutsSearchSchema.parse({ status: "pending" }).status).toBe(
			undefined,
		);
	});

	it("keeps a customer filter and drops one that is not a customer id", () => {
		expect(payoutsSearchSchema.parse({ customer: CUSTOMER }).customer).toBe(
			CUSTOMER,
		);
		expect(payoutsSearchSchema.parse({ customer: "po_1" }).customer).toBe(
			undefined,
		);
		expect(
			payoutQueryFromSearch({
				...initialPayoutsSearch,
				customer: CUSTOMER,
			}).customer,
		).toBe(CUSTOMER);
	});
});

describe("payoutQueryFromSearch", () => {
	it("leaves out filters the search does not set", () => {
		expect(payoutQueryFromSearch(initialPayoutsSearch)).toEqual({
			limit: DOMAIN_LIST_LIMIT_DEFAULT,
			startingAfter: undefined,
			endingBefore: undefined,
		});
	});

	it("carries status, the trimmed search term and the backward cursor", () => {
		expect(
			payoutQueryFromSearch({
				limit: 100,
				status: ["PENDING"],
				q: "  Ada  ",
				ending_before: PAYOUT,
			}),
		).toEqual({
			limit: 100,
			status: ["PENDING"],
			search: "Ada",
			startingAfter: undefined,
			endingBefore: PAYOUT,
		});
	});
});

describe("payout list query wire format", () => {
	it("round-trips through the url the lane receives", () => {
		const query = {
			limit: 50,
			startingAfter: PAYOUT,
			search: "+254712345678",
			status: ["SUCCEEDED" as const],
			customer: CUSTOMER,
		};

		const decoded = decodePayoutListQuery(
			new URLSearchParams(encodePayoutListQuery(query)),
		);

		expect(decoded.success && decoded.data).toEqual(query);
	});

	it("sends the customer filter as the customer query parameter", () => {
		expect(
			new URLSearchParams(encodePayoutListQuery({ customer: CUSTOMER })).get(
				"customer",
			),
		).toBe(CUSTOMER);
		expect(
			decodePayoutListQuery(new URLSearchParams({ customer: "cus_nope" }))
				.success,
		).toBe(false);
	});

	it("refuses an id that is not a payout id and both cursors at once", () => {
		expect(
			decodePayoutListQuery(new URLSearchParams({ starting_after: "cn_1" }))
				.success,
		).toBe(false);
		expect(
			payoutListQuerySchema.safeParse({
				startingAfter: PAYOUT,
				endingBefore: PAYOUT,
			}).success,
		).toBe(false);
	});
});
