import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { ProductListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** `productListQuerySchema`'s own cap on `search`, measured after trimming. */
const SEARCH_TERM_MAX = 100;

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first unfiltered page. */
export const productsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	/** "archived" is the SDK's inactive product; "all" sends no filter. */
	status: z.enum(["active", "archived", "all"]).default("all").catch("all"),
	/** Held to the lane's cap on the trimmed term, so an over-long hand-edited term heals to no search. */
	q: z
		.string()
		.refine((term) => term.trim().length <= SEARCH_TERM_MAX)
		.default("")
		.catch(""),
});

export type ProductsSearch = z.infer<typeof productsSearchSchema>;
export type ProductStatusFilter = ProductsSearch["status"];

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
	// The lane rejects an empty term, so a cleared box sends no search.
	if (term !== "") query.search = term;
	return query;
};
