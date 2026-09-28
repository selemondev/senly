import * as z from "zod";

import {
	checkoutSessionIdSchema,
	checkoutSessionStatusSchema,
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
} from "../../../../src/lanes/domain/contract";
import type { CheckoutSessionListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The checkout sessions list keeps its whole state in the URL, so a shared
 * link or a reload reproduces the exact page. Every field self-heals with
 * `.catch(...)`, so a hand-edited URL degrades to the first unfiltered page;
 * the paging model is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

export const checkoutSessionsSearchSchema = z
	.object({
		// Held to the picker's sizes, not the lane's range: a limit the select
		// has no item for would leave it showing nothing.
		limit: z.coerce
			.number()
			.int()
			.refine(isPageSize)
			.catch(DOMAIN_LIST_LIMIT_DEFAULT),
		...cursorSearchFields,
		// The lane refuses a cursor that is not a checkout session id, so a
		// hand-edited one heals to the first page instead of an invalid_query.
		starting_after: checkoutSessionIdSchema.optional().catch(undefined),
		ending_before: checkoutSessionIdSchema.optional().catch(undefined),
		status: checkoutSessionStatusSchema.optional().catch(undefined),
		/** One customer's checkout sessions, held to the lane's id shape. */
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

export type CheckoutSessionsSearch = z.infer<
	typeof checkoutSessionsSearchSchema
>;

/** The search a checkout sessions link starts from: first page, no filter. */
export const initialCheckoutSessionsSearch: CheckoutSessionsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const checkoutSessionQueryFromSearch = (
	search: CheckoutSessionsSearch,
): CheckoutSessionListQuery => {
	const query: CheckoutSessionListQuery = { limit: search.limit };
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
