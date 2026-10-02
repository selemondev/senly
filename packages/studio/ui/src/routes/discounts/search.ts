import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { DiscountListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** `discountListQuerySchema`'s own cap on `code`, measured after trimming. */
const CODE_TERM_MAX = 50;

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first unfiltered page. */
export const discountsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	/** The SDK's `active` flag, not the derived state: an active code may still be expired or used up. */
	active: z.enum(["active", "inactive", "all"]).default("all").catch("all"),
	/** Held to the lane's cap on the trimmed term, so an over-long hand-edited code heals to no search. */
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
	// The lane rejects an empty term, so a cleared box sends no search.
	if (term !== "") query.code = term;
	return query;
};
