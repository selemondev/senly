import * as z from "zod";

import {
	checkoutSessionIdSchema,
	checkoutSessionStatusSchema,
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
} from "../../../../src/lanes/domain/contract";
import type { CheckoutSessionListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const checkoutSessionsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		starting_after: checkoutSessionIdSchema.optional().catch(undefined),
		ending_before: checkoutSessionIdSchema.optional().catch(undefined),
		status: facetSearchField(checkoutSessionStatusSchema),
		order: orderSearchField,
		customer: customerIdSchema.optional().catch(undefined),
	})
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
): CheckoutSessionListQueryInput => {
	const query: CheckoutSessionListQueryInput = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
