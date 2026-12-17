import { type CursorParam, InvalidCursorError } from "@senly/errors";

import { hasNumericId } from "@/core/db/canonical-table-metadata";
import type { AdapterOperations, ModelMap, ModelName } from "@/core/db/hooks";
import { POSITIVE_INTEGER_RE, stripPrefix, UUID_RE } from "@/core/db/utils";
import type { Where } from "@/core/types/db/adapter";

export type ListOrder = "asc" | "desc";

export interface CursorPageRequest {
	limit: number | undefined;
	startingAfter: string | number | undefined;
	endingBefore: string | number | undefined;
	order?: ListOrder | undefined;
}

export const matchAny = (
	field: string,
	value: string | readonly string[] | undefined,
): Where[] => {
	const values = value === undefined ? [] : [value].flat();
	const [only, ...rest] = values;
	if (only === undefined) return [];
	if (rest.length === 0) return only === "" ? [] : [{ field, value: only }];
	return [{ field, value: values, operator: "in" }];
};

export interface CursorPage<Row> {
	rows: Row[];
	hasMore: boolean;
}

type IdModelName = {
	[K in ModelName]: "id" extends keyof ModelMap[K]["select"] ? K : never;
}[ModelName];

export type CursorPager = <M extends IdModelName>(
	model: M,
	filters: Where[],
	page: CursorPageRequest,
) => Promise<CursorPage<ModelMap[M]["select"]>>;

const DEFAULT_PAGE_SIZE = 10;

const isNumber = (value: string | number): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

const isRowId = (model: ModelName, id: string | number): boolean => {
	const raw = isNumber(id) ? String(id) : stripPrefix(id);
	return hasNumericId(model)
		? POSITIVE_INTEGER_RE.test(raw) && Number.isSafeInteger(Number(raw))
		: UUID_RE.test(raw);
};

const findCursorRows = async <M extends IdModelName>(
	findOne: AdapterOperations["findOne"],
	model: M,
	filters: Where[],
	page: CursorPageRequest,
) => {
	const findCursorRow = async (
		param: CursorParam,
		id: string | number | undefined,
	) => {
		if (id === undefined) return null;
		if (!isRowId(model, id)) throw new InvalidCursorError(param);
		const row = await findOne(model, [...filters, { field: "id", value: id }]);
		if (!row) throw new InvalidCursorError(param);
		return row;
	};
	return {
		after: await findCursorRow("starting_after", page.startingAfter),
		before: await findCursorRow("ending_before", page.endingBefore),
	};
};

export const createCursorPager =
	({
		findMany,
		findOne,
	}: Pick<AdapterOperations, "findMany" | "findOne">): CursorPager =>
	async (model, filters, page) => {
		const pageSize = page.limit ?? DEFAULT_PAGE_SIZE;
		const { after, before } = await findCursorRows(
			findOne,
			model,
			filters,
			page,
		);
		const where = [...filters];
		const backward = before !== null;
		const ascending = page.order === "asc";
		const [beyond, behind] = ascending
			? (["gt", "lt"] as const)
			: (["lt", "gt"] as const);
		if (after) {
			where.push({ field: "id", value: after.id, operator: beyond });
		}
		if (before) {
			where.push({ field: "id", value: before.id, operator: behind });
		}
		const rows = await findMany(model, where, {
			limit: pageSize + 1,
			sortBy: {
				field: "id",
				direction: ascending === backward ? "desc" : "asc",
			},
		});
		const pageRows = rows.slice(0, pageSize);
		return {
			rows: backward ? pageRows.reverse() : pageRows,
			hasMore: rows.length > pageSize,
		};
	};

export interface KeysetSort<M extends IdModelName> {
	field: Extract<keyof ModelMap[M]["select"], string>;
	direction: "asc" | "desc";
}

export type KeysetPager = <M extends IdModelName>(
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
		const { after, before } = await findCursorRows(
			findOne,
			model,
			filters,
			page,
		);
		const cursor = after ?? before;
		const backward = after === null && before !== null;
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
