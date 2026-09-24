/**
 * Cursor pagination shared by the internal adapter's id-cursor `list*`
 * methods, with Stripe's semantics.
 *
 * A list's order is `id` descending — newest first, since production ids are
 * uuidv7 and id order is creation order — and its cursors compare that same
 * key. The two cursors are mutually exclusive.
 *
 * - No cursor: the newest `limit` rows.
 * - `starting_after = x`: the `limit` rows just older than `x` (`id < x`);
 *   passing a page's last id serves the next page.
 * - `ending_before = x`: the `limit` rows just newer than `x` (`id > x`),
 *   still served newest first; passing a page's first id serves the adjacent
 *   previous page, not the newest one.
 * - `has_more`: more rows lie beyond the page in the direction being paged
 *   (older for no cursor and `starting_after`, newer for `ending_before`).
 *
 * The sort key must be the cursor key. Sorting on `created_at` while the
 * cursor compares `id` repeats and skips rows the moment the two orders
 * disagree (seeded, imported or migrated ids).
 */

import type { AdapterOperations, ModelMap, ModelName } from "@/core/db/hooks";
import type { Where } from "@/core/types/db/adapter";

export interface CursorPageRequest {
	limit: number | undefined;
	startingAfter: string | number | undefined;
	endingBefore: string | number | undefined;
}

export interface CursorPage<Row> {
	/** At most `limit` rows, newest id first. */
	rows: Row[];
	/** At least one more row matched beyond this page. */
	hasMore: boolean;
}

/** One page of `model` rows matching `filters`, per the convention above. */
export type CursorPager = <M extends ModelName>(
	model: M,
	filters: Where[],
	page: CursorPageRequest,
) => Promise<CursorPage<ModelMap[M]["select"]>>;

const DEFAULT_PAGE_SIZE = 10;

export const createCursorPager =
	({ findMany }: Pick<AdapterOperations, "findMany">): CursorPager =>
	async (model, filters, page) => {
		const pageSize = page.limit ?? DEFAULT_PAGE_SIZE;
		const where = [...filters];
		// `ending_before` reads upward from its cursor so the page is the rows
		// nearest it, then flips them back to newest first.
		const backward = Boolean(page.endingBefore);
		if (page.startingAfter) {
			where.push({ field: "id", value: page.startingAfter, operator: "lt" });
		}
		if (page.endingBefore) {
			where.push({ field: "id", value: page.endingBefore, operator: "gt" });
		}
		const rows = await findMany(model, where, {
			limit: pageSize + 1,
			sortBy: { field: "id", direction: backward ? "asc" : "desc" },
		});
		const pageRows = rows.slice(0, pageSize);
		return {
			rows: backward ? pageRows.reverse() : pageRows,
			hasMore: rows.length > pageSize,
		};
	};
