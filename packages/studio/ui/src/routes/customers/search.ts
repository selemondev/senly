import * as z from "zod";

import { CUSTOMERS_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { CustomerListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the newest page. */
export const customersSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	/** Matched case-insensitively against email, phone number, first and last name. */
	q: z.string().optional().catch(undefined),
});

export type CustomersSearch = z.infer<typeof customersSearchSchema>;

export const initialCustomersSearch: CustomersSearch = {
	limit: CUSTOMERS_LIMIT_DEFAULT,
};

export const customerQueryFromSearch = (
	search: CustomersSearch,
): CustomerListQueryInput => {
	const term = (search.q ?? "").trim();
	const query: CustomerListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	// The lane rejects an empty term, so a cleared box sends no search.
	if (term !== "") query.search = term;
	return query;
};
