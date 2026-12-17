import * as z from "zod";

import {
	decodeRowsQuery,
	ROWS_LIMIT_DEFAULT,
	ROWS_LIMIT_MAX,
	UNARY_OPERATORS,
} from "../../../../src/lanes/database/contract";
import type {
	RowFilter,
	RowsQuery,
} from "../../../../src/lanes/database/contract";

export const PAGE_SIZES = [25, 50, 100, 200] as const;

const SORT_PATTERN = /^[^:]+:(?:asc|desc)$/;
const FILTER_PATTERN = /^[^:]+:[a-z_]+:/;

const filterEntrySchema = z.string().regex(FILTER_PATTERN);
const rawFilterInputSchema = z.union([filterEntrySchema, z.array(z.unknown())]);

const toFilterList = (value: unknown): string[] => {
	const parsed = rawFilterInputSchema.safeParse(value);
	if (!parsed.success) return [];
	if (!Array.isArray(parsed.data)) return [parsed.data];
	const filters: string[] = [];
	for (const item of parsed.data) {
		const entry = filterEntrySchema.safeParse(item);
		if (entry.success) filters.push(entry.data);
	}
	return filters;
};

export const diagramSearchSchema = z.object({
	schema: z.string().min(1).optional().catch(undefined),
	focus: z.string().min(1).optional().catch(undefined),
});

export const tableSearchSchema = z.object({
	schema: z.string().min(1).catch("public"),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(ROWS_LIMIT_MAX)
		.catch(ROWS_LIMIT_DEFAULT),
	offset: z.coerce.number().int().min(0).catch(0),
	sort: z.string().regex(SORT_PATTERN).optional().catch(undefined),
	filter: z.preprocess(toFilterList, z.array(z.string())).catch([]),
	view: z.enum(["data", "structure"]).catch("data"),
});

export type TableSearch = z.infer<typeof tableSearchSchema>;

export type TableView = TableSearch["view"];

export const initialTableSearch = (schema: string): TableSearch => ({
	schema,
	limit: ROWS_LIMIT_DEFAULT,
	offset: 0,
	filter: [],
	view: "data",
});

export const encodeFilter = (filter: RowFilter): string => {
	const value = UNARY_OPERATORS.includes(filter.operator)
		? ""
		: (filter.value ?? "");
	return `${filter.column}:${filter.operator}:${value}`;
};

export const rowsQueryFromSearch = (
	table: string,
	search: TableSearch,
): RowsQuery => {
	const params = new URLSearchParams();
	params.set("table", table);
	params.set("schema", search.schema);
	params.set("limit", String(search.limit));
	params.set("offset", String(search.offset));
	if (search.sort !== undefined) params.set("sort", search.sort);
	for (const filter of search.filter) params.append("filter", filter);

	const parsed = decodeRowsQuery(params);
	if (parsed.success) return parsed.data;
	return {
		table,
		schema: search.schema,
		limit: ROWS_LIMIT_DEFAULT,
		offset: 0,
		filters: [],
	};
};
