import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { ProductListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** `productListQuerySchema`'s own cap on `search`, measured after trimming. */
const SEARCH_TERM_MAX = 100;

/**
 * The products list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the first unfiltered page; the paging model
 * is `lib/cursor-pager.ts`'s.
 */
export const productsSearchSchema = z.object({
	limit: pageSizeField,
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
