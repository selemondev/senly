import * as z from "zod";

import {
	checkoutSessionIdSchema,
	checkoutSessionStatusSchema,
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
} from "../../../../src/lanes/domain/contract";
import type { CheckoutSessionListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first unfiltered page. */
export const checkoutSessionsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		// The lane rejects a cursor that is not a session id, so a bad one falls back to the first page.
		starting_after: checkoutSessionIdSchema.optional().catch(undefined),
		ending_before: checkoutSessionIdSchema.optional().catch(undefined),
		status: checkoutSessionStatusSchema.optional().catch(undefined),
		customer: customerIdSchema.optional().catch(undefined),
	})
	// The lane rejects both cursors together, so a URL carrying both keeps only `starting_after`.
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type CheckoutSessionsSearch = z.infer<
	typeof checkoutSessionsSearchSchema
>;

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
