import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { ProductListQuery } from "../../../../src/lanes/domain/contract";

/**
 * The products list keeps its whole state in the URL — page size, the cursor
 * on screen, the trail of cursors behind it, the status filter and the name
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

/** `productListQuerySchema`'s own cap on `search`, measured after trimming. */
const SEARCH_TERM_MAX = 100;

/** Repeated `trail` params arrive as an array; a single one as a string. */
const toCursorTrail = (value: unknown): string[] => {
	const raw = Array.isArray(value) ? value : [value];
	const trail: string[] = [];
	for (const item of raw) {
		if (typeof item === "string" && item !== "") trail.push(item);
	}
	return trail;
};

export const productsSearchSchema = z.object({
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
	trail: [],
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
