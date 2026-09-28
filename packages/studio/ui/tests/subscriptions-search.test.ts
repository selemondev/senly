import { describe, expect, it } from "vitest";

import { subscriptionListQuerySchema } from "../../src/lanes/domain/contract";
import { cursorPager } from "../src/lib/cursor-pager";
import {
	initialSubscriptionsSearch,
	subscriptionQueryFromSearch,
	subscriptionsSearchSchema,
} from "../src/routes/subscriptions/search";

const ID = "sub_40050000-0000-4000-8000-000000000001";
const OLDER = "sub_40050000-0000-4000-8000-000000000002";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

describe("subscriptionsSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			subscriptionsSearchSchema.parse({
				limit: "7",
				status: "ENDED",
				customer: "abc",
				starting_after: "in_40060000-0003-4000-8000-0000005b8d83",
				ending_before: "sub_1",
				page: "0",
			}),
		).toEqual(initialSubscriptionsSearch);
	});

	it("keeps the page and filters a shared link carries", () => {
		expect(
			subscriptionsSearchSchema.parse({
				limit: "100",
				starting_after: ID,
				page: "3",
				status: "PAST_DUE",
				customer: CUSTOMER,
			}),
		).toEqual({
			limit: 100,
			starting_after: ID,
			page: 3,
			status: "PAST_DUE",
			customer: CUSTOMER,
		});
	});

	it("keeps only the older-page cursor when a url carries both", () => {
		// The pager and the query must read the same cursor: with both, the
		// pager would treat a forward page as a backward one.
		const search = subscriptionsSearchSchema.parse({
			starting_after: ID,
			ending_before: OLDER,
			page: "3",
		});
		expect(search).toEqual({ limit: 25, starting_after: ID, page: 3 });

		const pager = cursorPager(search, search.limit, {
			data: [{ id: OLDER }],
			hasMore: false,
		});
		expect(pager.previous).not.toBeNull();
		expect(pager.next).toBeNull();

		const query = subscriptionQueryFromSearch(search);
		expect(subscriptionListQuerySchema.safeParse(query).success).toBe(true);
		expect(query).toMatchObject({ startingAfter: ID });
		expect(query.endingBefore).toBeUndefined();
	});
});

describe("subscriptionQueryFromSearch", () => {
	it("sends status and customer only when the list is filtered by them", () => {
		const unfiltered = subscriptionQueryFromSearch(initialSubscriptionsSearch);
		expect(unfiltered).not.toHaveProperty("status");
		expect(unfiltered).not.toHaveProperty("customer");
		expect(
			subscriptionQueryFromSearch({
				...initialSubscriptionsSearch,
				status: "PAUSED",
				customer: CUSTOMER,
			}),
		).toMatchObject({ status: "PAUSED", customer: CUSTOMER });
	});
});
