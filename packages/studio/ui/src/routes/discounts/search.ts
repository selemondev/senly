import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { DiscountListQuery } from "../../../../src/lanes/domain/contract";

/**
 * The discounts list keeps its whole state in the URL — page size, the cursor
 * on screen, the trail of cursors behind it, the active filter and the code
 * search. A shared link reproduces the exact page; a reload does not throw
 * the reader to page one.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the first unfiltered page rather than an error boundary. The paging model
 * is the customers list's exactly; see `routes/customers/search.ts` for why
 * the way back is a trail of cursors rather than a reverse cursor.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** `discountListQuerySchema`'s own cap on `code`, measured after trimming. */
const CODE_TERM_MAX = 50;

/** Repeated `trail` params arrive as an array; a single one as a string. */
const toCursorTrail = (value: unknown): string[] => {
	const raw = Array.isArray(value) ? value : [value];
	const trail: string[] = [];
	for (const item of raw) {
		if (typeof item === "string" && item !== "") trail.push(item);
	}
	return trail;
};

export const discountsSearchSchema = z.object({
	// Held to the picker's sizes, not the lane's range: a limit the select
	// has no item for would leave it showing nothing.
	limit: z.coerce
		.number()
		.int()
		.refine(isPageSize)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	/** Cursor of the page on screen: rows older than this id. */
	ending_before: z.string().min(1).optional().catch(undefined),
	/** Cursors of the pages behind this one, oldest hop first. */
	trail: z.preprocess(toCursorTrail, z.array(z.string())).catch([]),
	/** Forwarded, never produced by the pager: "rows newer than this id". */
	starting_after: z.string().min(1).optional().catch(undefined),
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
	trail: [],
	active: "all",
	code: "",
};

/** Turn the validated search into the wire query the lane's list route reads. */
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
