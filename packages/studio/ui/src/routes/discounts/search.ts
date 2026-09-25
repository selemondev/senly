import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { DiscountListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The discounts list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the first unfiltered page; the paging model
 * is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** `discountListQuerySchema`'s own cap on `code`, measured after trimming. */
const CODE_TERM_MAX = 50;

export const discountsSearchSchema = z.object({
	// Held to the picker's sizes, not the lane's range: a limit the select
	// has no item for would leave it showing nothing.
	limit: z.coerce
		.number()
		.int()
		.refine(isPageSize)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	/**
	 * The SDK's `active` flag only, not the derived state: a switched-on code
	 * may still be expired or used up. "all" sends no filter.
	 */
	active: z.enum(["active", "inactive", "all"]).default("all").catch("all"),
	/**
	 * Code search, as typed; trimmed only on its way to the lane. Held to the
	 * lane's cap on the trimmed term, so an over-long hand-edited code heals
	 * to no search instead of an invalid_query.
	 */
	code: z
		.string()
		.refine((term) => term.trim().length <= CODE_TERM_MAX)
		.default("")
		.catch(""),
});

export type DiscountsSearch = z.infer<typeof discountsSearchSchema>;
export type DiscountActiveFilter = DiscountsSearch["active"];

/** The search a discounts link starts from: first page, no filter. */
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
	// An empty box is no search: the lane's schema rejects `""`, and sending
	// it would turn a cleared box into an invalid_query.
	if (term !== "") query.code = term;
	return query;
};
