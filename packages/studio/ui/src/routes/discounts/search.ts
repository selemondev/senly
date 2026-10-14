import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { DiscountListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

const CODE_TERM_MAX = 50;

export const discountsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	active: z.enum(["active", "inactive", "all"]).default("all").catch("all"),
	code: z
		.string()
		.refine((term) => term.trim().length <= CODE_TERM_MAX)
		.default("")
		.catch(""),
});

export type DiscountsSearch = z.infer<typeof discountsSearchSchema>;
export type DiscountActiveFilter = DiscountsSearch["active"];

export const initialDiscountsSearch: DiscountsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	active: "all",
	code: "",
};

export const discountQueryFromSearch = (
	search: DiscountsSearch,
): DiscountListQuery => {
	const query: DiscountListQuery = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.active !== "all") query.active = search.active === "active";
	const term = search.code.trim();
	if (term !== "") query.code = term;
	return query;
};
