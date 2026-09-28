import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	subscriptionIdSchema,
	subscriptionStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { SubscriptionListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The subscriptions list keeps its whole state in the URL, so a shared link
 * or a reload reproduces the exact page. Every field self-heals with
 * `.catch(...)`, so a hand-edited URL degrades to the first unfiltered page;
 * the paging model is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

export const subscriptionsSearchSchema = z
	.object({
		// Held to the picker's sizes, not the lane's range: a limit the select
		// has no item for would leave it showing nothing.
		limit: z.coerce
			.number()
			.int()
			.refine(isPageSize)
			.catch(DOMAIN_LIST_LIMIT_DEFAULT),
		...cursorSearchFields,
		// The lane refuses a cursor that is not a subscription id, so a
		// hand-edited one heals to the first page instead of an invalid_query.
		starting_after: subscriptionIdSchema.optional().catch(undefined),
		ending_before: subscriptionIdSchema.optional().catch(undefined),
		status: subscriptionStatusSchema.optional().catch(undefined),
		/** One customer's subscriptions, held to the lane's id shape. */
		customer: customerIdSchema.optional().catch(undefined),
	})
	// The lane refuses both cursors at once, and the pager reads a page with
	// `ending_before` as a backward read. A hand-edited URL carrying both
	// heals to the older page, so the pager and the query agree.
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type SubscriptionsSearch = z.infer<typeof subscriptionsSearchSchema>;

/** The search a subscriptions link starts from: first page, no filter. */
export const initialSubscriptionsSearch: SubscriptionsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const subscriptionQueryFromSearch = (
	search: SubscriptionsSearch,
): SubscriptionListQuery => {
	const query: SubscriptionListQuery = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	return query;
};
