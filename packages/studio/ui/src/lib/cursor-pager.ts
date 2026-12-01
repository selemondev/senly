import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../src/lanes/domain/contract";

export const columnsSearchField = z.string().min(1).optional().catch(undefined);

export const cursorSearchFields = {
	starting_after: z.string().min(1).optional().catch(undefined),
	ending_before: z.string().min(1).optional().catch(undefined),
	page: z.coerce.number().int().min(2).optional().catch(undefined),
	columns: columnsSearchField,
};

export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export const isPageSize = (value: number): value is PageSize =>
	(PAGE_SIZES as readonly number[]).includes(value);

export const pageSizeField = z.coerce
	.number()
	.refine(isPageSize)
	.catch(DOMAIN_LIST_LIMIT_DEFAULT);

export type CursorSearch = {
	starting_after?: string | undefined;
	ending_before?: string | undefined;
	page?: number | undefined;
};

export const firstPage: CursorSearch = {
	starting_after: undefined,
	ending_before: undefined,
	page: undefined,
};

export type CursorPager = {
	page: number | undefined;
	range: { from: number; to: number } | null;
	shown: number;
	previous: CursorSearch | null;
	next: CursorSearch | null;
};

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

	const index = newer ? search.page : 1;
	const offset = index === undefined ? undefined : (index - 1) * limit;

	return {
		page: index,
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
