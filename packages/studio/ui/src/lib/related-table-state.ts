import * as z from "zod";

import type { RelatedOrder } from "../../../src/lanes/domain/related/contract";

export const RELATED_PAGE_SIZES = [10, 25, 50, 100] as const;
export type RelatedPageSize = (typeof RELATED_PAGE_SIZES)[number];
export const RELATED_TABLE_LIMIT_DEFAULT: RelatedPageSize = 10;

export const isRelatedPageSize = (value: number): value is RelatedPageSize =>
	RELATED_PAGE_SIZES.some((size) => size === value);

export type RelatedSort = { key: string; order: RelatedOrder };

export type RelatedFilterOption = { value: string; label: string };

export type RelatedFilter = {
	key: string;
	label: string;
	allLabel: string;
	options: ReadonlyArray<RelatedFilterOption>;
};

export type RelatedStateConfig = {
	prefix: string;
	sortKeys: ReadonlyArray<string>;
	filters: ReadonlyArray<RelatedFilter>;
};

export type RelatedState = {
	limit: RelatedPageSize;
	offset: number;
	q: string;
	sort: RelatedSort | null;
	filters: Readonly<Record<string, string>>;
	columns: string | undefined;
};

export type RelatedWireQuery = {
	limit: number;
	offset: number;
	q?: string;
	sort?: string;
	order?: RelatedOrder;
	filters: Readonly<Record<string, string>>;
};

export type RelatedTablePage<T> = {
	data: ReadonlyArray<T>;
	total: number;
	hasMore: boolean;
};

export const relatedParam = (prefix: string, name: string): string =>
	`${prefix}_${name}`;

const scalarSchema = z.union([
	z.string(),
	z.number().transform(String),
	z.boolean().transform(String),
]);

const searchObjectSchema = z.looseObject({});

const offsetField = z.coerce.number().int().min(0);

export const readRelatedState = (
	search: unknown,
	config: RelatedStateConfig,
): RelatedState => {
	const parsedSearch = searchObjectSchema.safeParse(search);
	const rawSearch = parsedSearch.success ? parsedSearch.data : {};
	const param = (name: string): string | undefined => {
		const parsed = scalarSchema.safeParse(
			rawSearch[relatedParam(config.prefix, name)],
		);
		return parsed.success ? parsed.data : undefined;
	};

	const limit = Number(param("limit"));
	const offset = offsetField.safeParse(param("offset"));
	const q = (param("q") ?? "").trim();

	const rawSort = param("sort");
	const descending = rawSort?.startsWith("-") === true;
	const sortKey = descending ? rawSort?.slice(1) : rawSort;
	const sort =
		sortKey !== undefined && config.sortKeys.includes(sortKey)
			? {
					key: sortKey,
					order: descending ? ("desc" as const) : ("asc" as const),
				}
			: null;

	const filters: Record<string, string> = {};
	for (const filter of config.filters) {
		const value = param(filter.key);
		if (
			value !== undefined &&
			filter.options.some((option) => option.value === value)
		) {
			filters[filter.key] = value;
		}
	}

	const columns = param("columns");

	return {
		limit: isRelatedPageSize(limit) ? limit : RELATED_TABLE_LIMIT_DEFAULT,
		offset: offset.success ? offset.data : 0,
		q,
		sort,
		filters,
		columns: columns === undefined || columns === "" ? undefined : columns,
	};
};

export type RelatedPatch = Partial<RelatedState>;

export type RelatedSearchPatch = Record<string, string | number | undefined>;

const RESETS_OFFSET = ["limit", "q", "sort", "filters"] as const;

export const relatedSearchPatch = (
	config: RelatedStateConfig,
	patch: RelatedPatch,
): RelatedSearchPatch => {
	const entries: Array<[string, string | number | undefined]> = [];
	const set = (name: string, value: string | number | undefined): void => {
		entries.push([relatedParam(config.prefix, name), value]);
	};

	if ("limit" in patch) {
		set(
			"limit",
			patch.limit === undefined || patch.limit === RELATED_TABLE_LIMIT_DEFAULT
				? undefined
				: patch.limit,
		);
	}
	if ("q" in patch) {
		const term = (patch.q ?? "").trim();
		set("q", term === "" ? undefined : term);
	}
	if ("sort" in patch) {
		set(
			"sort",
			patch.sort === null || patch.sort === undefined
				? undefined
				: `${patch.sort.order === "desc" ? "-" : ""}${patch.sort.key}`,
		);
	}
	if ("filters" in patch) {
		for (const filter of config.filters) {
			const value = patch.filters?.[filter.key];
			set(filter.key, value === undefined || value === "" ? undefined : value);
		}
	}
	if ("columns" in patch) {
		set("columns", patch.columns);
	}
	if ("offset" in patch) {
		set(
			"offset",
			patch.offset === undefined || patch.offset <= 0
				? undefined
				: patch.offset,
		);
	} else if (RESETS_OFFSET.some((name) => name in patch)) {
		set("offset", undefined);
	}
	return Object.fromEntries(entries);
};

export const mergeSearch = <V>(
	previous: Readonly<Record<string, V>>,
	patch: RelatedSearchPatch,
) => {
	const entries = new Map<string, V | string | number>(
		Object.entries(previous),
	);
	for (const [name, value] of Object.entries(patch)) {
		if (value === undefined) entries.delete(name);
		else entries.set(name, value);
	}
	return Object.fromEntries(entries);
};

export const relatedWireQuery = (state: RelatedState): RelatedWireQuery => {
	const query: RelatedWireQuery = {
		limit: state.limit,
		offset: state.offset,
		filters: state.filters,
	};
	if (state.q !== "") query.q = state.q;
	if (state.sort !== null) {
		query.sort = state.sort.key;
		query.order = state.sort.order;
	}
	return query;
};

export const encodeRelatedWireQuery = (query: RelatedWireQuery): string => {
	const params = new URLSearchParams();
	params.set("limit", String(query.limit));
	if (query.offset > 0) params.set("offset", String(query.offset));
	if (query.q !== undefined) params.set("q", query.q);
	if (query.sort !== undefined) params.set("sort", query.sort);
	if (query.order !== undefined) params.set("order", query.order);
	for (const [name, value] of Object.entries(query.filters)) {
		params.set(name, value);
	}
	return params.toString();
};

export const hasActiveFilters = (state: RelatedState): boolean =>
	state.q !== "" || Object.keys(state.filters).length > 0;

export type RelatedRange = { from: number; to: number; total: number };

export const relatedRange = (
	state: Pick<RelatedState, "offset">,
	shown: number,
	total: number,
): RelatedRange | null =>
	shown === 0
		? null
		: { from: state.offset + 1, to: state.offset + shown, total };

export const previousOffset = (state: RelatedState): number | null =>
	state.offset > 0 ? Math.max(0, state.offset - state.limit) : null;

export const nextOffset = (
	state: RelatedState,
	page: Pick<RelatedTablePage<unknown>, "total" | "hasMore">,
): number | null =>
	page.hasMore && state.offset + state.limit < page.total
		? state.offset + state.limit
		: null;

export type RelatedFilterLabels = Readonly<
	Record<string, Readonly<Record<string, string>>>
>;

const FILTER_TITLES = new Map<string, string>([
	["status", "Status"],
	["type", "Type"],
	["outcome", "Outcome"],
]);

const FILTER_ALL_LABELS = new Map<string, string>([
	["status", "All statuses"],
	["type", "All types"],
	["outcome", "All outcomes"],
]);

export const humanizeValue = (value: string): string => {
	const words = value.replaceAll("_", " ").toLowerCase();
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

export const relationFilters = (
	registry: Readonly<Record<string, ReadonlyArray<string>>>,
	labels: RelatedFilterLabels = {},
): RelatedFilter[] =>
	Object.entries(registry).map(([key, values]) => ({
		key,
		label: FILTER_TITLES.get(key) ?? humanizeValue(key),
		allLabel: FILTER_ALL_LABELS.get(key) ?? `All ${key}`,
		options: values.map((value) => ({
			value,
			label: labels[key]?.[value] ?? humanizeValue(value),
		})),
	}));
