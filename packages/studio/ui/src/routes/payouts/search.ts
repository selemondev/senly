import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	payoutStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { PayoutListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const payoutsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	status: facetSearchField(payoutStatusSchema),
	order: orderSearchField,
	q: z.string().optional().catch(undefined),
	customer: customerIdSchema.optional().catch(undefined),
	created_before: z.iso.datetime().optional().catch(undefined),
});

export type PayoutsSearch = z.infer<typeof payoutsSearchSchema>;

export const initialPayoutsSearch: PayoutsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const payoutQueryFromSearch = (
	search: PayoutsSearch,
): PayoutListQueryInput => {
	const query: PayoutListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	if (search.created_before !== undefined) {
		query.createdBefore = search.created_before;
	}
	const term = (search.q ?? "").trim();
	if (term !== "") query.search = term;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
