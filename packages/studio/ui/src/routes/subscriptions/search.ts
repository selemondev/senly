import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	subscriptionIdSchema,
	subscriptionStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { SubscriptionListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first unfiltered page. */
export const subscriptionsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		// The lane rejects a cursor that is not a subscription id, so a bad one falls back to the first page.
		starting_after: subscriptionIdSchema.optional().catch(undefined),
		ending_before: subscriptionIdSchema.optional().catch(undefined),
		status: subscriptionStatusSchema.optional().catch(undefined),
		customer: customerIdSchema.optional().catch(undefined),
	})
	// The lane rejects both cursors together, so a URL carrying both keeps only `starting_after`.
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type SubscriptionsSearch = z.infer<typeof subscriptionsSearchSchema>;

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
