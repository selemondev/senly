/**
 * Cursor pagination shared by the internal adapter's id-cursor `list*`
 * methods.
 *
 * A list's order is `id` descending — newest first, since production ids are
 * uuidv7 and id order is creation order — and its cursors compare that same
 * key:
 *
 * - `ending_before = x` keeps rows with `id < x`: passing a page's last id
 *   serves the next, older page.
 * - `starting_after = x` keeps rows with `id > x`, served newest first.
 * - `has_more` says at least one more row matched beyond the page.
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
		if (page.startingAfter) {
			where.push({ field: "id", value: page.startingAfter, operator: "gt" });
		}
		if (page.endingBefore) {
			where.push({ field: "id", value: page.endingBefore, operator: "lt" });
		}
		const rows = await findMany(model, where, {
			limit: pageSize + 1,
			sortBy: { field: "id", direction: "desc" },
		});
		return {
			rows: rows.slice(0, pageSize),
			hasMore: rows.length > pageSize,
		};
	};
