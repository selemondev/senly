/**
 * Cursor pagination for the internal adapter's id-cursor `list*` methods, with
 * Stripe's semantics: order is `id` descending (uuidv7, so creation order),
 * `starting_after` pages older, `ending_before` pages newer but is still served
 * newest first, and `has_more` looks in the direction being paged.
 *
 * The sort key must be the cursor key: sorting on `created_at` while comparing
 * `id` repeats and skips rows once the two orders disagree. Lists sorted on
 * another key page through {@link createKeysetPager} instead.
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
 * Cursor pagination for a list sorted on a key other than `id`, with Stripe's
 * semantics read in list order. The public cursor stays a row id; the pager loads
 * that row and pages from its `(key, id)` pair. A cursor id that matches no row
 * serves the first page; if both cursors are given, `starting_after` wins.
 *
 * `(key, id) < (v, x)` is sent as `key <= v AND (key < v OR id < x)` because the
 * flat `Where` list has one OR group, which is why `filters` must be AND-only.
 *
 * Keys paged here must be written from the app: a database `now()` keeps
 * microseconds and compares unequal to the millisecond value read back.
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
