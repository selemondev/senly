import type { AdapterOperations, ModelMap, ModelName } from "@/core/db/hooks";
import type { Where } from "@/core/types/db/adapter";

export interface CursorPageRequest {
	limit: number | undefined;
	startingAfter: string | number | undefined;
	endingBefore: string | number | undefined;
}

export interface CursorPage<Row> {
	rows: Row[];
	hasMore: boolean;
}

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

export interface KeysetSort<M extends ModelName> {
	field: Extract<keyof ModelMap[M]["select"], string>;
	direction: "asc" | "desc";
}

export type KeysetPager = <M extends ModelName>(
	model: M,
	filters: Where[],
	sort: KeysetSort<M>,
	page: CursorPageRequest,
) => Promise<CursorPage<ModelMap[M]["select"]>>;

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
			// SAFETY: `sort.field` is a row key whose paged column holds a `Where` value (a Date).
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
