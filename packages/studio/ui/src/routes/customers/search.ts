import * as z from "zod";

import { CUSTOMERS_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { CustomerListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/**
 * The customers list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the newest page rather than an error
 * boundary. Values arrive as strings (see `router.tsx`), so numbers are
 * coerced here.
 */
export const customersSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	/**
	 * The one term the list is searched by: matched as a case-insensitive
	 * substring of a customer's email, phone number, first name or last name.
	 */
	q: z.string().optional().catch(undefined),
});

export type CustomersSearch = z.infer<typeof customersSearchSchema>;

/** The search a customers link starts from: newest page, no search term. */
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
	// An empty box is no search: the lane's schema rejects `""`, and sending
	// it would turn a cleared box into an invalid_query.
	if (term !== "") query.search = term;
	return query;
};
