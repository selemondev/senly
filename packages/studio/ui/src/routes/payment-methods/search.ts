import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	paymentMethodIdSchema,
	paymentMethodStateSchema,
} from "../../../../src/lanes/domain/contract";
import type { PaymentMethodListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first page of live methods. */
export const paymentMethodsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		// The lane rejects a cursor that is not a payment method id, so a bad one falls back to the first page.
		starting_after: paymentMethodIdSchema.optional().catch(undefined),
		ending_before: paymentMethodIdSchema.optional().catch(undefined),
		state: paymentMethodStateSchema.optional().catch(undefined),
		customer: customerIdSchema.optional().catch(undefined),
		/** Held to the lane's 100-character cap, so an over-long hand-edited term heals to no search. */
		q: z.string().trim().min(1).max(100).optional().catch(undefined),
	})
	// The lane rejects both cursors together, so a URL carrying both keeps only `starting_after`.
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
	// The lane rejects an empty term, so a cleared box sends no search.
	const term = (search.q ?? "").trim();
	if (term !== "") query.search = term;
	return query;
};
