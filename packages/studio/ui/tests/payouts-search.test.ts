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
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

describe("payoutsSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			payoutsSearchSchema.parse({
				limit: "7",
				status: "SENT",
				customer: "ada",
				starting_after: "",
				page: "1",
			}),
		).toEqual(initialPayoutsSearch);
	});

	it("keeps the status, customer and page a shared link carries", () => {
		expect(
			payoutsSearchSchema.parse({
				limit: "50",
				status: "FAILED",
				customer: CUSTOMER,
				starting_after: PAYOUT,
				page: "3",
			}),
		).toEqual({
			limit: 50,
			status: "FAILED",
			customer: CUSTOMER,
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
			expect(payoutsSearchSchema.parse({ status }).status).toBe(status);
		}
		expect(payoutsSearchSchema.parse({ status: "pending" }).status).toBe(
			undefined,
		);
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

	it("carries status, customer and the backward cursor", () => {
		expect(
			payoutQueryFromSearch({
				limit: 100,
				status: "PENDING",
				customer: CUSTOMER,
				ending_before: PAYOUT,
			}),
		).toEqual({
			limit: 100,
			status: "PENDING",
			customer: CUSTOMER,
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
			customer: CUSTOMER,
			status: "SUCCEEDED" as const,
		};

		const decoded = decodePayoutListQuery(
			new URLSearchParams(encodePayoutListQuery(query)),
		);

		expect(decoded.success && decoded.data).toEqual(query);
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
