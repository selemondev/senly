import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../src/lanes/domain/contract";

/**
 * Stripe-style cursors over newest-first lists; `page` only feeds the row-range label and the lane never sees it.
 * Each field heals with `.catch`, so a hand-edited URL lands on the newest page instead of an error.
 */
export const cursorSearchFields = {
	/** Next-page cursor: the rows older than this id. */
	starting_after: z.string().min(1).optional().catch(undefined),
	/** Previous-page cursor: the rows immediately newer than this id. */
	ending_before: z.string().min(1).optional().catch(undefined),
	page: z.coerce.number().int().min(2).optional().catch(undefined),
};

export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export const isPageSize = (value: number): value is PageSize =>
	(PAGE_SIZES as readonly number[]).includes(value);

/** A hand-edited `?limit=10` heals to the default instead of a size the menu cannot show. */
export const pageSizeField = z.coerce
	.number()
	.refine(isPageSize)
	.catch(DOMAIN_LIST_LIMIT_DEFAULT);

export type CursorSearch = {
	starting_after?: string | undefined;
	ending_before?: string | undefined;
	page?: number | undefined;
};

/** A changed filter, term or page size re-cuts the results, so old cursors and page counts no longer apply. */
export const firstPage: CursorSearch = {
	starting_after: undefined,
	ending_before: undefined,
	page: undefined,
};

export type CursorPager = {
	/** 1-based rows on screen, or null when the URL has a cursor but no page. */
	range: { from: number; to: number } | null;
	shown: number;
	/** The search patch that steps to the newer page, or null at the top. */
	previous: CursorSearch | null;
	/** The search patch that steps to the older page, or null at the end. */
	next: CursorSearch | null;
};

/**
 * `hasMore` covers only the direction the page was read; the cursor itself proves rows beyond it the other way.
 * Stepping back to page 1 sends no cursor, so rows created meanwhile show up.
 * An empty cursor page, from a deleted or stale cursor, points Previous at page 1 so the reader has a way out.
 */
export const cursorPager = (
	search: CursorSearch,
	limit: number,
	list: { data: ReadonlyArray<{ id: string }>; hasMore: boolean } | undefined,
): CursorPager => {
	const rows = list?.data ?? [];
	const hasMore = list?.hasMore ?? false;
	const first = rows[0];
	const last = rows[rows.length - 1];
	const backward = search.ending_before !== undefined;
	const stranded =
		list !== undefined &&
		first === undefined &&
		(backward || search.starting_after !== undefined);

	const newer = backward ? hasMore : search.starting_after !== undefined;
	const older = backward || hasMore;

	// A page with nothing newer is the first one, whatever count led here.
	const index = newer ? search.page : 1;
	const offset = index === undefined ? undefined : (index - 1) * limit;

	return {
		range:
			offset === undefined
				? null
				: { from: offset + 1, to: offset + rows.length },
		shown: rows.length,
		previous: stranded
			? firstPage
			: newer && first !== undefined
				? index === undefined || index > 2
					? {
							ending_before: first.id,
							starting_after: undefined,
							page: index === undefined ? undefined : index - 1,
						}
					: firstPage
				: null,
		// Only a full page tells where the next page's numbering starts.
		next:
			older && last !== undefined
				? {
						starting_after: last.id,
						ending_before: undefined,
						page:
							index === undefined || rows.length < limit
								? undefined
								: index + 1,
					}
				: null,
	};
};

const COUNT = new Intl.NumberFormat();

export const showingLabel = (
	pager: CursorPager,
	total?: number,
): string | null => {
	if (pager.shown === 0) return null;
	if (pager.range === null) return `Showing ${COUNT.format(pager.shown)}`;
	const range = `Showing ${COUNT.format(pager.range.from)}–${COUNT.format(pager.range.to)}`;
	return total === undefined ? range : `${range} of ${COUNT.format(total)}`;
};
