import * as z from "zod";

/**
 * The list pages' pager, over the lane's two cursors read the way Stripe
 * reads them. Every list is newest first; `starting_after=<last id>` is the
 * next page (the rows older than it) and `ending_before=<first id>` is the
 * previous one (the rows newer than it that sit immediately before it). Each
 * step is one cursor derived from the page on screen, so the URL alone — a
 * reload, Back, a shared link — lands on the same page.
 *
 * Cursor paging has no offset, so the row-range label ("Showing 26–50")
 * takes the page's position from `page`: the 1-based index the pager counts
 * as it steps. The lane never sees it, and it is absent on the first page so
 * a list's own URL stays clean.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the newest page rather than an error boundary.
 */
export const cursorSearchFields = {
	/** Next-page cursor: the rows older than this id. */
	starting_after: z.string().min(1).optional().catch(undefined),
	/** Previous-page cursor: the rows immediately newer than this id. */
	ending_before: z.string().min(1).optional().catch(undefined),
	/** The page the pager has stepped to, for the row-range label only. */
	page: z.coerce.number().int().min(2).optional().catch(undefined),
};

/** The pager's fields in a list's URL search. */
export type CursorSearch = {
	starting_after?: string | undefined;
	ending_before?: string | undefined;
	page?: number | undefined;
};

/**
 * The pager cleared to the newest page. A changed filter, term or page size
 * re-cuts the result set, so a cursor from the old one names a row the new
 * one may not contain and the page count describes nothing.
 */
export const firstPage: CursorSearch = {
	starting_after: undefined,
	ending_before: undefined,
	page: undefined,
};

/** Whether the search sits on the newest page with nothing to clear. */
export const onFirstPage = (search: CursorSearch): boolean =>
	search.starting_after === undefined &&
	search.ending_before === undefined &&
	search.page === undefined;

export type CursorPager = {
	/** 1-based position of the first and last row on screen. */
	from: number;
	to: number;
	/** The search patch that steps to the newer page, or null at the top. */
	previous: CursorSearch | null;
	/** The search patch that steps to the older page, or null at the end. */
	next: CursorSearch | null;
};

/**
 * The pager for the page on screen. `hasMore` is the lane's verdict in the
 * direction the page was read — newer rows beyond an `ending_before` page,
 * older rows beyond any other — and the other direction follows from the
 * cursor itself: a page read from a cursor has that cursor's row beyond it.
 *
 * Stepping back onto page 1 sends no cursor at all rather than
 * `ending_before`: page 1 is always the live head of the list, so rows
 * created while the reader was paging show up when they return to it.
 *
 * A cursor page that comes back empty — its cursor row was deleted, or the
 * link is stale — has no row to step from in either direction, so Previous
 * falls back to page 1 rather than leaving the reader with no way out.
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
	const index = newer ? (search.page ?? 2) : 1;
	const offset = (index - 1) * limit;

	return {
		from: offset + 1,
		to: offset + rows.length,
		previous: stranded
			? firstPage
			: newer && first !== undefined
				? index > 2
					? {
							ending_before: first.id,
							starting_after: undefined,
							page: index - 1,
						}
					: firstPage
				: null,
		next:
			older && last !== undefined
				? {
						starting_after: last.id,
						ending_before: undefined,
						page: index + 1,
					}
				: null,
	};
};
