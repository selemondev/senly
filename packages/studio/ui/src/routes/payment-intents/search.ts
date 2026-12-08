import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	paymentIntentStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { PaymentIntentListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const paymentIntentsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	status: facetSearchField(paymentIntentStatusSchema),
	order: orderSearchField,
	customer: z.string().min(1).optional().catch(undefined),
	reconciliation: z
		.union([z.literal(true), z.literal("true").transform(() => true as const)])
		.optional()
		.catch(undefined),
	created_before: z.iso.datetime().optional().catch(undefined),
	q: z.string().optional().catch(undefined),
});

export type PaymentIntentsSearch = z.infer<typeof paymentIntentsSearchSchema>;

export const initialPaymentIntentsSearch: PaymentIntentsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const paymentIntentQueryFromSearch = (
	search: PaymentIntentsSearch,
): PaymentIntentListQueryInput => {
	const query: PaymentIntentListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	if (search.reconciliation === true) query.reconciliation = true;
	if (search.created_before !== undefined) {
		query.createdBefore = search.created_before;
	}
	const term = (search.q ?? "").trim();
	if (term !== "") query.search = term;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
