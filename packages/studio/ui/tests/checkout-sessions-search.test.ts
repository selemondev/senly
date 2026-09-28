import { describe, expect, it } from "vitest";

import { checkoutSessionListQuerySchema } from "../../src/lanes/domain/contract";
import { cursorPager } from "../src/lib/cursor-pager";
import {
	checkoutSessionQueryFromSearch,
	checkoutSessionsSearchSchema,
	initialCheckoutSessionsSearch,
} from "../src/routes/checkout-sessions/search";

const ID = "cs_40090000-0000-4000-8000-000000000001";
const OLDER = "cs_40090000-0000-4000-8000-000000000002";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

describe("checkoutSessionsSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			checkoutSessionsSearchSchema.parse({
				limit: "7",
				status: "PAID",
				customer: "abc",
				starting_after: "in_40060000-0003-4000-8000-0000005b8d83",
				ending_before: "cs_1",
				page: "0",
			}),
		).toEqual(initialCheckoutSessionsSearch);
	});

	it("heals a cursor that is not a checkout session id", () => {
		expect(
			checkoutSessionsSearchSchema.parse({
				starting_after: "sub_40050000-0000-4000-8000-000000000001",
			}),
		).toEqual(initialCheckoutSessionsSearch);
	});

	it("keeps the page and filters a shared link carries", () => {
		expect(
			checkoutSessionsSearchSchema.parse({
				limit: "100",
				starting_after: ID,
				page: "3",
				status: "EXPIRED",
				customer: CUSTOMER,
			}),
		).toEqual({
			limit: 100,
			starting_after: ID,
			page: 3,
			status: "EXPIRED",
			customer: CUSTOMER,
		});
	});

	it("keeps only the older-page cursor when a url carries both", () => {
		// The pager and the query must read the same cursor: with both, the
		// pager would treat a forward page as a backward one.
		const search = checkoutSessionsSearchSchema.parse({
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

		const query = checkoutSessionQueryFromSearch(search);
		expect(checkoutSessionListQuerySchema.safeParse(query).success).toBe(true);
		expect(query).toMatchObject({ startingAfter: ID });
		expect(query.endingBefore).toBeUndefined();
	});
});

describe("checkoutSessionQueryFromSearch", () => {
	it("sends status and customer only when the list is filtered by them", () => {
		const unfiltered = checkoutSessionQueryFromSearch(
			initialCheckoutSessionsSearch,
		);
		expect(unfiltered).not.toHaveProperty("status");
		expect(unfiltered).not.toHaveProperty("customer");
		expect(
			checkoutSessionQueryFromSearch({
				...initialCheckoutSessionsSearch,
				status: "EXPIRED",
				customer: CUSTOMER,
			}),
		).toMatchObject({ status: "EXPIRED", customer: CUSTOMER });
	});
});
