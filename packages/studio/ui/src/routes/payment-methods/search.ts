import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	paymentMethodIdSchema,
	paymentMethodStateSchema,
} from "../../../../src/lanes/domain/contract";
import type { PaymentMethodListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const paymentMethodsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		starting_after: paymentMethodIdSchema.optional().catch(undefined),
		ending_before: paymentMethodIdSchema.optional().catch(undefined),
		state: facetSearchField(paymentMethodStateSchema),
		order: orderSearchField,
		customer: customerIdSchema.optional().catch(undefined),
		q: z.string().trim().min(1).max(100).optional().catch(undefined),
	})
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type PaymentMethodsSearch = z.infer<typeof paymentMethodsSearchSchema>;

export const initialPaymentMethodsSearch: PaymentMethodsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const paymentMethodQueryFromSearch = (
	search: PaymentMethodsSearch,
): PaymentMethodListQueryInput => {
	const query: PaymentMethodListQueryInput = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.state !== undefined) query.state = search.state;
	if (search.customer !== undefined) query.customer = search.customer;
	const term = (search.q ?? "").trim();
	if (term !== "") query.search = term;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
