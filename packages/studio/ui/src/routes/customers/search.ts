import * as z from "zod";

import {
	CUSTOMERS_LIMIT_DEFAULT,
	CUSTOMERS_LIMIT_MAX,
} from "../../../../src/lanes/domain/contract";
import type { CustomerListQueryInput } from "../../../../src/lanes/domain/contract";

/**
 * The customers list keeps its whole state in the URL: the page size, the
 * cursor it is sitting on, the trail it took to get there, and the term it
 * was searched by. A shared link reproduces the exact page, and a reload does
 * not throw the reader back to the first page.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the newest page rather than an error boundary. Values arrive as strings,
 * because the router's search serialization is string-only (see
 * `router.tsx`), so anything numeric is coerced here.
 *
 * Paging is one-directional by necessity. The lane forwards the SDK's
 * cursors verbatim, and `listCustomers` sorts by id descending: `ending_before`
 * walks forward into older customers, while `starting_after` filters to rows
 * *newer* than an id and then takes the newest page of them — which is the
 * first page, not the previous one. So the way back is a trail of the cursors
 * already used, not a cursor pointing the other way. Keeping that trail in
 * the URL (rather than in component state) is what makes Back, a reload and
 * a shared link all land on the same page.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

/** Repeated `trail` params arrive as an array; a single one as a string. */
const toCursorTrail = (value: unknown): string[] => {
	const raw = Array.isArray(value) ? value : [value];
	const trail: string[] = [];
	// A malformed entry is dropped on its own rather than failing the list,
	// so one bad hop cannot strand the reader with no way back.
	for (const item of raw) {
		if (typeof item === "string" && item !== "") trail.push(item);
	}
	return trail;
};

export const customersSearchSchema = z.object({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(CUSTOMERS_LIMIT_MAX)
		.catch(CUSTOMERS_LIMIT_DEFAULT),
	/** Cursor of the page on screen: rows older than this id. */
	ending_before: z.string().min(1).optional().catch(undefined),
	/** Cursors of the pages behind this one, oldest hop first. */
	trail: z.preprocess(toCursorTrail, z.array(z.string())).catch([]),
	/**
	 * Accepted and forwarded, never produced by the pager: it means "rows
	 * newer than this id", which is a filter, not a previous page.
	 */
	starting_after: z.string().min(1).optional().catch(undefined),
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
	trail: [],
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
