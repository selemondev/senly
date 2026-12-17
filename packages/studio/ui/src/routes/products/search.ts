import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { ProductListQueryInput } from "../../../../src/lanes/domain/contract";
import { orderSearchField } from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

const SEARCH_TERM_MAX = 100;

export const productsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	status: z.enum(["active", "archived", "all"]).default("all").catch("all"),
	order: orderSearchField,
	q: z
		.string()
		.refine((term) => term.trim().length <= SEARCH_TERM_MAX)
		.default("")
		.catch(""),
});

export type ProductsSearch = z.infer<typeof productsSearchSchema>;

export const initialProductsSearch: ProductsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	status: "all",
	q: "",
};

export const productQueryFromSearch = (
	search: ProductsSearch,
): ProductListQueryInput => {
	const query: ProductListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== "all") query.active = search.status === "active";
	if (search.order !== undefined) query.order = search.order;
	const term = search.q.trim();
	if (term !== "") query.search = term;
	return query;
};
