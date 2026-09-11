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

/**
 * The explorer's URL *is* its state: the search params are exactly the query
 * string `encodeRowsQuery` puts on the wire (minus `table`, which is the path
 * segment), so a shared link reproduces the view and the request behind it.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL should show
 * the table's first page, never an error boundary. Values arrive as strings
 * because the router's search serialization is string-only (see `router.tsx`).
 */
export const PAGE_SIZES = [25, 50, 100, 200] as const;

const SORT_PATTERN = /^[^:]+:(?:asc|desc)$/;
/** `column:operator:value` — the value may be empty, or contain colons. */
const FILTER_PATTERN = /^[^:]+:[a-z_]+:/;

const toFilterList = (value: unknown): string[] => {
	const raw = Array.isArray(value) ? value : [value];
	const filters: string[] = [];
	for (const item of raw) {
		// Malformed entries are dropped one by one rather than failing the
		// whole list, so one bad chip cannot wipe the others.
		if (typeof item === "string" && FILTER_PATTERN.test(item)) {
			filters.push(item);
		}
	}
	return filters;
};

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
	/**
	 * Which face of the table is on screen. It lives in the URL so a
	 * structure view is shareable and survives a reload; the rows query
	 * ignores it, so switching faces never refetches.
	 */
	view: z.enum(["data", "structure"]).catch("data"),
});

export type TableSearch = z.infer<typeof tableSearchSchema>;

export type TableView = TableSearch["view"];

/** The search a table link starts from: first page, no sort, no filters. */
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

/**
 * Turn the validated search into the wire query, through the contract's own
 * decoder — so the UI and the connector can never disagree about what a URL
 * means.
 */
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
	// Shape-valid but contract-invalid (an operator outside the enum, say):
	// degrade to the table's first page instead of refusing to render.
	return {
		table,
		schema: search.schema,
		limit: ROWS_LIMIT_DEFAULT,
		offset: 0,
		filters: [],
	};
};
