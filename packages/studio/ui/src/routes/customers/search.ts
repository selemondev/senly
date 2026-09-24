import * as z from "zod";

import {
	CUSTOMERS_LIMIT_DEFAULT,
	CUSTOMERS_LIMIT_MAX,
} from "../../../../src/lanes/domain/contract";
import type { CustomerListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The customers list keeps its whole state in the URL: the page size, the
 * cursor it is sitting on, which page that is, and the term it was searched
 * by. A shared link reproduces the exact page, and a reload does not throw
 * the reader back to the first page.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the newest page rather than an error boundary. Values arrive as strings,
 * because the router's search serialization is string-only (see
 * `router.tsx`), so anything numeric is coerced here. The cursors are the
 * lane's, read as `lib/cursor-pager.ts` describes.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

export const customersSearchSchema = z.object({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(CUSTOMERS_LIMIT_MAX)
		.catch(CUSTOMERS_LIMIT_DEFAULT),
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

/** Turn the validated search into the wire query the lane's list route reads. */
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
