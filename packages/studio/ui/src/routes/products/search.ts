import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { ProductListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The products list keeps its whole state in the URL — page size, the cursor
 * on screen, which page that is, the status filter and the name search. A
 * shared link reproduces the exact page; a reload does not throw the reader
 * to page one.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the first unfiltered page rather than an error boundary. The paging model
 * is every list's: see `lib/cursor-pager.ts`.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** `productListQuerySchema`'s own cap on `search`, measured after trimming. */
const SEARCH_TERM_MAX = 100;

export const productsSearchSchema = z.object({
	// Held to the picker's sizes, not the lane's range: a limit the select
	// has no item for would leave it showing nothing.
	limit: z.coerce
		.number()
		.int()
		.refine(isPageSize)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	/** "archived" is the SDK's inactive product; "all" sends no filter. */
	status: z.enum(["active", "archived", "all"]).default("all").catch("all"),
	/**
	 * Name search, as typed; trimmed only on its way to the lane. Held to the
	 * lane's cap on the trimmed term, so an over-long hand-edited term heals
	 * to no search instead of an invalid_query.
	 */
	q: z
		.string()
		.refine((term) => term.trim().length <= SEARCH_TERM_MAX)
		.default("")
		.catch(""),
});

export type ProductsSearch = z.infer<typeof productsSearchSchema>;
export type ProductStatusFilter = ProductsSearch["status"];

/** The search a products link starts from: first page, no filter. */
export const initialProductsSearch: ProductsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	status: "all",
	q: "",
};

/** Turn the validated search into the wire query the lane's list route reads. */
export const productQueryFromSearch = (
	search: ProductsSearch,
): ProductListQuery => {
	const query: ProductListQuery = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== "all") query.active = search.status === "active";
	const term = search.q.trim();
	// An empty box is no search: the lane's schema rejects `""`, and sending
	// it would turn a cleared box into an invalid_query.
	if (term !== "") query.search = term;
	return query;
};
