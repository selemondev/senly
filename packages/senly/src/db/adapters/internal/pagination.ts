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
 * disagree (seeded, imported or migrated ids). A list sorted on another key
 * pages through {@link createKeysetPager} instead.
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

/**
 * The order of a keyset-paged list: `field` first, then `id`, both in
 * `direction` (findMany adds the `id` tiebreak whenever it sorts on another
 * field, so the order is total).
 */
export interface KeysetSort<M extends ModelName> {
	field: Extract<keyof ModelMap[M]["select"], string>;
	direction: "asc" | "desc";
}

/** One page of `model` rows matching `filters`, in `sort` order. */
export type KeysetPager = <M extends ModelName>(
	model: M,
	filters: Where[],
	sort: KeysetSort<M>,
	page: CursorPageRequest,
) => Promise<CursorPage<ModelMap[M]["select"]>>;

/**
 * Cursor pagination for a list sorted on a key other than `id` (a timestamp,
 * say), with Stripe's semantics read in list order. The public cursor stays a
 * row id; the pager loads that row and pages from its `(key, id)` pair.
 *
 * - No cursor: the first `limit` rows in list order.
 * - `starting_after = x`: the next `limit` rows after x in list order. On a
 *   descending list those are older (`(key, id) < (v, x)`); on an ascending
 *   list they are later (`(key, id) > (v, x)`). Either way, passing a page's
 *   last id serves the next page.
 * - `ending_before = x`: the `limit` rows just before x in list order, still
 *   served in list order. They are read in reverse from the cursor and
 *   flipped back, so passing a page's first id serves the adjacent previous
 *   page, not the first one.
 * - `has_more`: more rows lie beyond the page in the direction being paged.
 * - A cursor id that matches no row is ignored and the first page is served,
 *   as `listEvents` and `listUsageRecords` always did. If both cursors are
 *   given, `starting_after` wins; routes reject the pair before this point.
 *
 * `(key, id) < (v, x)` means `key < v OR (key = v AND id < x)`. The flat
 * `Where` list has one OR group of single conditions, so it is sent as the
 * equivalent `key <= v AND (key < v OR id < x)`. That is why `filters` must be
 * AND-only: an OR among them would join the keyset's OR group.
 *
 * The comparison is only as exact as the key's read-back value. A timestamp
 * stored with more precision than a JS `Date` holds (the database's own
 * `now()` keeps microseconds) compares unequal to the millisecond value read
 * back, so keys paged here must be written from the app.
 */
export const createKeysetPager =
	({
		findMany,
		findOne,
	}: Pick<AdapterOperations, "findMany" | "findOne">): KeysetPager =>
	async (model, filters, sort, page) => {
		if (filters.some((filter) => filter.connector === "OR")) {
			throw new Error("Keyset pages take AND-only filters.");
		}
		const pageSize = page.limit ?? DEFAULT_PAGE_SIZE;
		const cursorId = page.startingAfter || page.endingBefore;
		const cursor = cursorId
			? await findOne(model, [{ field: "id", value: cursorId }])
			: null;
		const backward = cursor !== null && !page.startingAfter;
		const flipped = sort.direction === "desc" ? "asc" : "desc";
		const direction = backward ? flipped : sort.direction;

		const where = [...filters];
		if (cursor) {
			// SAFETY: `sort.field` is a key of this model's row type and every
			// key paged here is a column whose value is a `Where` value (a Date).
			const value = cursor[sort.field] as Where["value"];
			const [beyond, beyondOrAt] =
				direction === "desc"
					? (["lt", "lte"] as const)
					: (["gt", "gte"] as const);
			where.push(
				{ field: sort.field, value, operator: beyondOrAt },
				{ field: sort.field, value, operator: beyond, connector: "OR" },
				{ field: "id", value: cursor.id, operator: beyond, connector: "OR" },
			);
		}
		const rows = await findMany(model, where, {
			limit: pageSize + 1,
			sortBy: { field: sort.field, direction },
		});
		const pageRows = rows.slice(0, pageSize);
		return {
			rows: backward ? pageRows.reverse() : pageRows,
			hasMore: rows.length > pageSize,
		};
	};
