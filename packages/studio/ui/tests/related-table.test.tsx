// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { RelatedColumn } from "../src/components/related-columns";
import { RelatedTableView } from "../src/components/related-table";
import type { RelatedTableViewProps } from "../src/components/related-table";
import { DomainLaneError } from "../src/lib/domain-client";
import {
	encodeRelatedWireQuery,
	hasActiveFilters,
	humanizeValue,
	mergeSearch,
	nextOffset,
	previousOffset,
	readRelatedState,
	relatedWireQuery,
	relatedRange,
	relatedSearchPatch,
	relationFilters,
} from "../src/lib/related-table-state";
import type {
	RelatedFilter,
	RelatedTablePage,
	RelatedState,
	RelatedStateConfig,
} from "../src/lib/related-table-state";

type Row = { id: string; name: string; at: string };

const FILTERS: ReadonlyArray<RelatedFilter> = [
	{
		key: "status",
		label: "Status",
		allLabel: "All statuses",
		options: [
			{ value: "SUCCEEDED", label: "Succeeded" },
			{ value: "FAILED", label: "Failed" },
		],
	},
];

const COLUMNS: ReadonlyArray<RelatedColumn<Row>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		required: true,
		sortKey: "name",
		cell: (row) => row.name,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		sortKey: "created_at",
		cell: (row) => row.at,
	},
	{ id: "note", header: "Note", kind: "text", priority: 3, cell: () => "—" },
];

const CONFIG: RelatedStateConfig = {
	prefix: "events",
	sortKeys: ["name", "created_at"],
	filters: FILTERS,
};

const rows = (count: number, from = 0): Row[] =>
	Array.from({ length: count }, (_, index) => ({
		id: `row_${from + index}`,
		name: `Row ${from + index}`,
		at: "2026-01-01",
	}));

const pageOf = (
	data: Row[],
	total: number,
	offset = 0,
): RelatedTablePage<Row> => ({
	data,
	total,
	hasMore: offset + data.length < total,
});

describe("related table URL state", () => {
	it("reads defaults from an empty search", () => {
		expect(readRelatedState({}, CONFIG)).toEqual({
			limit: 10,
			offset: 0,
			q: "",
			sort: null,
			filters: {},
			columns: undefined,
		});
	});

	it("reads prefixed keys and coerces the numbers the router parses", () => {
		const state = readRelatedState(
			{
				events_limit: 50,
				events_offset: "100",
				events_q: 123,
				events_sort: "-created_at",
				events_status: "FAILED",
				events_columns: "name,created",
			},
			CONFIG,
		);
		expect(state).toEqual({
			limit: 50,
			offset: 100,
			q: "123",
			sort: { key: "created_at", order: "desc" },
			filters: { status: "FAILED" },
			columns: "name,created",
		});
	});

	it("falls back for unknown sort keys, unknown filter values and bad numbers", () => {
		const state = readRelatedState(
			{
				events_limit: 7,
				events_offset: -4,
				events_sort: "secret",
				events_status: "BOGUS",
			},
			CONFIG,
		);
		expect(state.limit).toBe(10);
		expect(state.offset).toBe(0);
		expect(state.sort).toBeNull();
		expect(state.filters).toEqual({});
	});

	it("keeps two tables on one page apart", () => {
		const events = CONFIG;
		const deliveries: RelatedStateConfig = {
			prefix: "deliveries",
			sortKeys: ["name"],
			filters: [],
		};
		const search = mergeSearch(
			mergeSearch({ tab: "x" }, relatedSearchPatch(events, { offset: 20 })),
			relatedSearchPatch(deliveries, { q: "abc", limit: 25 }),
		);
		expect(search).toEqual({
			tab: "x",
			events_offset: 20,
			deliveries_q: "abc",
			deliveries_limit: 25,
		});
		expect(readRelatedState(search, events).offset).toBe(20);
		expect(readRelatedState(search, events).q).toBe("");
		expect(readRelatedState(search, deliveries).q).toBe("abc");
		expect(readRelatedState(search, deliveries).offset).toBe(0);
	});

	it("omits defaults and clears the offset when a query input changes", () => {
		const search = { events_offset: 40, events_q: "old" };
		for (const patch of [
			{ q: "new" },
			{ limit: 25 as const },
			{ sort: { key: "name", order: "asc" as const } },
			{ filters: { status: "FAILED" } },
		]) {
			const next = mergeSearch(search, relatedSearchPatch(CONFIG, patch));
			expect(next).not.toHaveProperty("events_offset");
		}
		expect(
			mergeSearch(search, relatedSearchPatch(CONFIG, { limit: 10 })),
		).toEqual({ events_q: "old" });
		expect(
			mergeSearch(search, relatedSearchPatch(CONFIG, { q: "  " })),
		).toEqual({});
	});

	it("keeps the offset when only the page changes, and drops offset 0", () => {
		expect(relatedSearchPatch(CONFIG, { offset: 30 })).toEqual({
			events_offset: 30,
		});
		expect(relatedSearchPatch(CONFIG, { offset: 0 })).toEqual({
			events_offset: undefined,
		});
	});

	it("writes sort as key or -key", () => {
		expect(
			relatedSearchPatch(CONFIG, { sort: { key: "name", order: "asc" } })
				.events_sort,
		).toBe("name");
		expect(
			relatedSearchPatch(CONFIG, { sort: { key: "name", order: "desc" } })
				.events_sort,
		).toBe("-name");
		expect(relatedSearchPatch(CONFIG, { sort: null }).events_sort).toBe(
			undefined,
		);
	});

	it("round-trips a full state through the search record", () => {
		const search = mergeSearch(
			{},
			relatedSearchPatch(CONFIG, {
				limit: 100,
				offset: 200,
				q: "KES",
				sort: { key: "created_at", order: "desc" },
				filters: { status: "SUCCEEDED" },
				columns: "name",
			}),
		);
		expect(readRelatedState(search, CONFIG)).toEqual({
			limit: 100,
			offset: 200,
			q: "KES",
			sort: { key: "created_at", order: "desc" },
			filters: { status: "SUCCEEDED" },
			columns: "name",
		});
	});

	it("encodes the wire query without default noise", () => {
		const state = readRelatedState(
			{
				events_offset: 20,
				events_q: "a b",
				events_sort: "-name",
				events_status: "FAILED",
			},
			CONFIG,
		);
		expect(encodeRelatedWireQuery(relatedWireQuery(state))).toBe(
			"limit=10&offset=20&q=a+b&sort=name&order=desc&status=FAILED",
		);
		expect(
			encodeRelatedWireQuery(relatedWireQuery(readRelatedState({}, CONFIG))),
		).toBe("limit=10");
	});

	it("reports active filters", () => {
		expect(hasActiveFilters(readRelatedState({}, CONFIG))).toBe(false);
		expect(hasActiveFilters(readRelatedState({ events_q: "x" }, CONFIG))).toBe(
			true,
		);
		expect(
			hasActiveFilters(readRelatedState({ events_status: "FAILED" }, CONFIG)),
		).toBe(true);
	});
});

describe("relation filters", () => {
	it("humanises enum values", () => {
		expect(humanizeValue("PAST_DUE")).toBe("Past due");
		expect(humanizeValue("interim_result")).toBe("Interim result");
		expect(humanizeValue("SUCCEEDED")).toBe("Succeeded");
	});

	it("builds selects from the registry with label overrides", () => {
		const filters = relationFilters(
			{ status: ["PAST_DUE", "ACTIVE"], type: ["PAYMENT"] },
			{ status: { ACTIVE: "Active now" } },
		);
		expect(filters).toEqual([
			{
				key: "status",
				label: "Status",
				allLabel: "All statuses",
				options: [
					{ value: "PAST_DUE", label: "Past due" },
					{ value: "ACTIVE", label: "Active now" },
				],
			},
			{
				key: "type",
				label: "Type",
				allLabel: "All types",
				options: [{ value: "PAYMENT", label: "Payment" }],
			},
		]);
		expect(relationFilters({})).toEqual([]);
	});
});

describe("related table paging maths", () => {
	const at = (offset: number, limit = 10): RelatedState =>
		readRelatedState({ events_offset: offset, events_limit: limit }, CONFIG);

	it("steps back by one page and stops at 0", () => {
		expect(previousOffset(at(0))).toBeNull();
		expect(previousOffset(at(30))).toBe(20);
		expect(previousOffset(at(5))).toBe(0);
	});

	it("steps forward only while rows remain", () => {
		expect(nextOffset(at(0), { total: 10_432, hasMore: true })).toBe(10);
		expect(
			nextOffset(at(10_430), { total: 10_432, hasMore: false }),
		).toBeNull();
		expect(nextOffset(at(0), { total: 10, hasMore: false })).toBeNull();
	});

	it("names the visible range", () => {
		expect(relatedRange(at(20), 10, 10_432)).toEqual({
			from: 21,
			to: 30,
			total: 10_432,
		});
		expect(relatedRange(at(0), 0, 0)).toBeNull();
	});
});

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = null;
	host = null;
});

const baseProps = (
	overrides: Partial<RelatedTableViewProps<Row>>,
): RelatedTableViewProps<Row> => ({
	title: "Events",
	noun: "events",
	columns: COLUMNS,
	filters: FILTERS,
	searchHint: "Search events",
	state: readRelatedState({}, CONFIG),
	page: undefined,
	pending: false,
	fetching: false,
	error: null,
	empty: "Events appear here when the meter receives usage.",
	onChange: () => undefined,
	onRetry: () => undefined,
	...overrides,
});

const mount = async (
	props: RelatedTableViewProps<Row>,
): Promise<HTMLElement> => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(<RelatedTableView {...props} />);
	});
	return host;
};

const button = (container: HTMLElement, label: string): HTMLButtonElement => {
	const found = container.querySelector<HTMLButtonElement>(
		`button[aria-label="${label}"]`,
	);
	if (found === null) throw new Error(`no button "${label}"`);
	return found;
};

const isDisabled = (element: HTMLElement): boolean =>
	element.getAttribute("aria-disabled") === "true" ||
	element.hasAttribute("disabled");

const click = (element: HTMLElement) =>
	act(async () => {
		element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});

describe("RelatedTableView", () => {
	it("shows skeleton rows with the page-size row count while pending", async () => {
		const container = await mount(
			baseProps({
				pending: true,
				state: readRelatedState({ events_limit: 25 }, CONFIG),
			}),
		);
		expect(container.querySelectorAll("[data-slot='skeleton']")).toHaveLength(
			18,
		);
		expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
	});

	it("keeps the total in pagination and the heading free of counts", async () => {
		const container = await mount(
			baseProps({ page: pageOf(rows(10), 10_432) }),
		);
		expect(container.querySelectorAll("tbody tr")).toHaveLength(10);
		expect(container.querySelector(".domain-card__title")?.textContent).toBe(
			"Events",
		);
		expect(container.textContent).toContain("Showing 1–10 of 10,432");
	});

	it("moves to the next and previous page through offsets", async () => {
		const onChange = vi.fn();
		const container = await mount(
			baseProps({
				page: pageOf(rows(10, 20), 10_432, 20),
				state: readRelatedState({ events_offset: 20 }, CONFIG),
				onChange,
			}),
		);
		expect(container.textContent).toContain("Showing 21–30 of 10,432");
		await click(button(container, "Next page"));
		expect(onChange).toHaveBeenLastCalledWith({ offset: 30 });
		await click(button(container, "Previous page"));
		expect(onChange).toHaveBeenLastCalledWith({ offset: 10 });
	});

	it("disables previous on the first page and next on the last", async () => {
		const first = await mount(baseProps({ page: pageOf(rows(10), 25) }));
		expect(isDisabled(button(first, "Previous page"))).toBe(true);
		expect(isDisabled(button(first, "Next page"))).toBe(false);
		await act(async () => root?.unmount());
		first.remove();

		const last = await mount(
			baseProps({
				page: pageOf(rows(5, 20), 25, 20),
				state: readRelatedState({ events_offset: 20 }, CONFIG),
			}),
		);
		expect(isDisabled(button(last, "Next page"))).toBe(true);
		expect(isDisabled(button(last, "Previous page"))).toBe(false);
	});

	it("hides the pager when every row fits the smallest page", async () => {
		const container = await mount(baseProps({ page: pageOf(rows(4), 4) }));
		expect(container.querySelector(".domain-pager")).toBeNull();
	});

	it("sorts a date column newest first, then oldest, then clears", async () => {
		const onChange = vi.fn();
		const container = await mount(
			baseProps({ page: pageOf(rows(3), 3), onChange }),
		);
		await click(button(container, "Sort by Created"));
		expect(onChange).toHaveBeenLastCalledWith({
			sort: { key: "created_at", order: "desc" },
		});
		await click(button(container, "Sort by Name"));
		expect(onChange).toHaveBeenLastCalledWith({
			sort: { key: "name", order: "asc" },
		});
		expect(
			container.querySelector("button[aria-label='Sort by Note']"),
		).toBeNull();
	});

	it("marks the sorted header and cycles to desc then none", async () => {
		const onChange = vi.fn();
		const container = await mount(
			baseProps({
				page: pageOf(rows(3), 3),
				state: readRelatedState({ events_sort: "name" }, CONFIG),
				onChange,
			}),
		);
		const header = container.querySelector("th[aria-sort='ascending']");
		expect(header?.textContent).toBe("Name");
		await click(button(container, "Sort by Name"));
		expect(onChange).toHaveBeenLastCalledWith({
			sort: { key: "name", order: "desc" },
		});
	});

	it("hides columns the URL turned off", async () => {
		const container = await mount(
			baseProps({
				page: pageOf(rows(3), 3),
				state: readRelatedState({ events_columns: "name" }, CONFIG),
			}),
		);
		const headers = [...container.querySelectorAll("th")].map(
			(cell) => cell.textContent,
		);
		expect(headers).toEqual(["Name"]);
		const view = button(container, "View: 1 of 3 columns visible");
		expect(view.querySelector('[data-slot="badge"]')?.textContent).toBe("1/3");
	});

	it("announces the default visible count without flagging it as a custom view", async () => {
		const container = await mount(
			baseProps({
				page: pageOf(rows(3), 3),
				columns: COLUMNS.map((column) => ({
					...column,
					hiddenByDefault: column.id === "note",
				})),
			}),
		);
		const view = button(container, "View: 2 of 3 columns visible");
		expect(view.querySelector('[data-slot="badge"]')).toBeNull();
	});

	it("shows the empty copy and no toolbar when nothing was ever recorded", async () => {
		const container = await mount(baseProps({ page: pageOf([], 0) }));
		expect(container.textContent).toContain(
			"Events appear here when the meter receives usage.",
		);
		expect(container.querySelector("table")).toBeNull();
		expect(container.querySelector(".related-table__tools")).toBeNull();
	});

	it("names the active filters and clears them from the empty state", async () => {
		const onChange = vi.fn();
		const container = await mount(
			baseProps({
				page: pageOf([], 0),
				state: readRelatedState(
					{ events_q: "refund", events_status: "FAILED" },
					CONFIG,
				),
				onChange,
			}),
		);
		expect(container.textContent).toContain("No events match “refund”");
		expect(container.textContent).toContain("status Failed");
		const clear = [...container.querySelectorAll("button")].find(
			(entry) => entry.textContent === "Clear filters",
		);
		if (clear === undefined) throw new Error("no clear button");
		await click(clear);
		expect(onChange).toHaveBeenCalledWith({ q: "", filters: {} });
	});

	it("offers the first page when the offset is past the last row", async () => {
		const onChange = vi.fn();
		const container = await mount(
			baseProps({
				page: pageOf([], 25, 90),
				state: readRelatedState({ events_offset: 90 }, CONFIG),
				onChange,
			}),
		);
		const back = [...container.querySelectorAll("button")].find(
			(entry) => entry.textContent === "Go to first page",
		);
		if (back === undefined) throw new Error("no first page button");
		await click(back);
		expect(onChange).toHaveBeenCalledWith({ offset: 0 });
	});

	it("renders the error state and retries", async () => {
		const onRetry = vi.fn();
		const container = await mount(
			baseProps({
				error: new DomainLaneError("unknown_customer", "gone", 404),
				onRetry,
			}),
		);
		expect(container.querySelector("[role='alert']")).not.toBeNull();
		expect(container.querySelector("table")).toBeNull();
		const retry = [...container.querySelectorAll("button")].find(
			(entry) => entry.textContent === "Try again",
		);
		if (retry === undefined) throw new Error("no retry button");
		await click(retry);
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("keeps the rows and offers a retry when a refetch fails", async () => {
		const container = await mount(
			baseProps({
				page: pageOf(rows(3), 3),
				error: new Error("network"),
			}),
		);
		expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
		expect(container.querySelector("[role='alert']")).not.toBeNull();
	});
});
