import type { UsageEvent, UsageEventMeter } from "@senly/billing-core";
import { UsageEvents as ReactUsageEvents } from "@senly/react";
import { render, screen, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { createRawSnippet, tick } from "svelte";
import { describe, expect, it, vi } from "vitest";

import UsageEvents, {
	type UsageEventsProps,
} from "../../src/components/usage/UsageEvents.svelte";
import {
	domTree,
	renderReact,
	renderSvelte,
	styleOf,
	type TreeOptions,
} from "./parity";
import UsageEventsFixture from "./usage-events-fixture.svelte";

const NOW = "2026-03-10T12:00:00Z";

const meters: UsageEventMeter[] = [
	{ id: "api", name: "API calls", unit: "calls" },
	{ id: "sms", name: "SMS", unit: "messages" },
];

const manyMeters: UsageEventMeter[] = [
	...meters,
	{ id: "storage", name: "Storage", unit: "GB" },
	{ id: "seats", name: "Seats" },
	{ id: "minutes", name: "Minutes", unit: "min" },
];

const events: UsageEvent[] = [
	{
		id: "evt_1",
		meter: "api",
		quantity: 1200,
		timestamp: "2026-03-10T11:59:40Z",
		source: "POST /v1/charges",
		sourceKind: "api",
	},
	{
		id: "evt_2",
		meter: "sms",
		quantity: 3,
		timestamp: "2026-03-10T11:20:00Z",
		source: "Dashboard",
		sourceKind: "dashboard",
	},
	{
		id: "evt_3",
		meter: "api",
		quantity: 1,
		unit: "call",
		timestamp: "2026-03-10T07:05:00Z",
		source: "webhook.delivered",
		sourceKind: "webhook",
	},
	{
		id: "evt_4",
		meter: "sms",
		quantity: 42,
		timestamp: "2026-03-09T16:30:00Z",
		source: "Nightly job",
		sourceKind: "system",
	},
	{
		id: "evt_5",
		meter: "storage",
		quantity: 2.5,
		timestamp: "2026-03-01T09:00:00Z",
		source: "Importer",
	},
];

const base = {
	events,
	meters,
	now: NOW,
	timeZone: "UTC",
	locales: "en-US",
} satisfies UsageEventsProps;

// Each framework's AnimatedNumber renders its own custom element tag; its content is covered by AnimatedNumber's tests.
const ignoreSelectors = ["number-flow-react", "number-flow-svelte"];
// React mirrors a controlled input's value into the attribute; Svelte binds the property, compared below instead.
const ignoreAttributes = ["value"];

// Whitespace-only nodes between Svelte's block-formatted tags are not rendered text; every other text node must match.
function visibleText(host: HTMLElement) {
	const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
	let text = "";
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.textContent?.trim()) text += node.textContent;
	}
	return text;
}

// Parity cases pass the description as a plain string, the type both frameworks accept.
type SharedProps = Omit<UsageEventsProps, "description"> & {
	description?: string;
};

async function trees({ class: className, ...props }: SharedProps) {
	const react = await renderReact(
		createElement(ReactUsageEvents, { ...props, className }),
	);
	const svelte = await renderSvelte(UsageEvents, {
		...props,
		class: className,
	});
	return { react, svelte };
}

async function expectParity(props: SharedProps, options: TreeOptions = {}) {
	const { react, svelte } = await trees(props);
	const treeOptions = {
		ignoreSelectors: [...ignoreSelectors, ...(options.ignoreSelectors ?? [])],
		ignoreAttributes: [
			...ignoreAttributes,
			...(options.ignoreAttributes ?? []),
		],
	};
	expect(domTree(svelte, treeOptions)).toEqual(domTree(react, treeOptions));
	expect(visibleText(svelte)).toBe(visibleText(react));
	expect(styleOf(svelte, ".senly-usage-events__filter")).toEqual(
		styleOf(react, ".senly-usage-events__filter"),
	);
	expect(
		svelte.querySelector<HTMLInputElement>('input[type="search"]')?.value,
	).toBe(react.querySelector<HTMLInputElement>('input[type="search"]')?.value);
	return { react, svelte };
}

describe("UsageEvents parity", () => {
	it("groups events by day with the segmented meter filter", async () => {
		await expectParity(base);
	});

	it("renders the search field", async () => {
		await expectParity({ ...base, searchable: true });
	});

	it("renders a filtered list from the default meter and search", async () => {
		await expectParity({
			...base,
			searchable: true,
			defaultMeterFilter: "api",
			defaultSearch: "webhook",
		});
	});

	it("renders a controlled meter filter", async () => {
		await expectParity({ ...base, meterFilter: "sms" });
	});

	it("switches to a closed select past the segment limit", async () => {
		await expectParity(
			{ ...base, meters: manyMeters },
			{
				// Base UI always renders an unnamed, hidden form input; bits-ui renders it only when the select has a name.
				ignoreSelectors: ['input[aria-hidden="true"]'],
				// bits-ui stamps the value span with its own marker and id; the trigger's labelling ids still compare via aliases.
				ignoreAttributes: ["data-select-value", "id"],
			},
		);
	});

	it("shows the selected meter in the closed select", async () => {
		const { react, svelte } = await trees({
			...base,
			meters: manyMeters,
			defaultMeterFilter: "storage",
		});
		const value = (host: HTMLElement) =>
			host.querySelector('[data-slot="select-value"]')?.textContent;
		expect(value(svelte)).toBe("Storage");
		expect(value(svelte)).toBe(value(react));
	});

	it("hides the filter for a single meter and drops day groups and ids", async () => {
		await expectParity({
			...base,
			meters: [meters[0]!],
			groupByDay: false,
			showEventIds: false,
		});
	});

	it("renders the empty state", async () => {
		await expectParity({ ...base, events: [] });
	});

	it("renders the no-matches state", async () => {
		await expectParity({ ...base, searchable: true, defaultSearch: "nothing" });
	});

	it("renders the load-more footer", async () => {
		await expectParity({ ...base, hasMore: true, onLoadMore: () => {} });
	});

	it("renders the loading footer", async () => {
		await expectParity({
			...base,
			hasMore: true,
			loading: true,
			onLoadMore: () => {},
		});
	});

	it("applies label overrides and the description", async () => {
		await expectParity({
			...base,
			searchable: true,
			description: "Every metered request.",
			labels: {
				title: "Activity",
				meter: "Metric",
				all: "Everything",
				search: "Find",
				today: "This day",
				yesterday: "Prior day",
				justNow: "Moments ago",
				countOther: "{count} rows",
			},
		});
	});

	it("applies the class and number format", async () => {
		await expectParity({
			...base,
			class: "consumer-class",
			format: { maximumFractionDigits: 0 },
		});
	});
});

describe("UsageEvents description", () => {
	it("renders a snippet description", () => {
		render(UsageEvents, {
			props: {
				...base,
				description: createRawSnippet(() => ({
					render: () => "<strong>Live</strong>",
				})),
			},
		});
		expect(
			document.querySelector(".senly-usage-events__description strong")
				?.textContent,
		).toBe("Live");
	});
});

const rowsMeters = () =>
	screen
		.getAllByRole("row")
		.map((row) => row.querySelector(".senly-usage-events__meter")?.textContent)
		.filter(Boolean);

describe("UsageEvents behaviour", () => {
	it("filters by meter and reports the change once", async () => {
		const onMeterFilterChange = vi.fn();
		render(UsageEvents, { props: { ...base, onMeterFilterChange } });
		const group = screen.getByRole("group", { name: "Filter by meter" });
		const sms = within(group).getByRole("button", { name: "SMS" });

		await userEvent.click(sms);

		expect(onMeterFilterChange).toHaveBeenCalledExactlyOnceWith("sms");
		expect(sms.getAttribute("aria-pressed")).toBe("true");
		expect(rowsMeters()).toEqual(["SMS", "SMS"]);
		expect(screen.getByRole("status").textContent).toBe("2 events shown");

		await userEvent.click(sms);
		expect(onMeterFilterChange).toHaveBeenCalledTimes(1);

		await userEvent.click(within(group).getByRole("button", { name: "All" }));
		expect(onMeterFilterChange).toHaveBeenLastCalledWith(null);
		expect(rowsMeters()).toHaveLength(5);
	});

	it("searches and binds the query", async () => {
		const onSearchChange = vi.fn();
		render(UsageEventsFixture, {
			props: { ...base, searchable: true, onSearchChange },
		});

		await userEvent.type(
			screen.getByRole("searchbox", { name: "Search events" }),
			"night",
		);

		expect(onSearchChange).toHaveBeenLastCalledWith("night");
		expect(onSearchChange).toHaveBeenCalledTimes(5);
		expect(screen.getByTestId("search").textContent).toBe("night");
		expect(rowsMeters()).toEqual(["SMS"]);
	});

	it("binds the meter filter in both directions", async () => {
		const { rerender } = render(UsageEventsFixture, { props: { ...base } });

		await userEvent.click(screen.getByRole("button", { name: "API calls" }));
		expect(screen.getByTestId("meter").textContent).toBe("api");

		await rerender({ meterFilter: "sms" });
		expect(
			screen.getByRole("button", { name: "SMS" }).getAttribute("aria-pressed"),
		).toBe("true");
		expect(rowsMeters()).toEqual(["SMS", "SMS"]);
	});

	it("clears the meter and search from the no-matches state", async () => {
		const onMeterFilterChange = vi.fn();
		const onSearchChange = vi.fn();
		render(UsageEventsFixture, {
			props: {
				...base,
				searchable: true,
				meterFilter: "api",
				search: "nightly",
				onMeterFilterChange,
				onSearchChange,
			},
		});
		expect(
			screen.getByText("No events for API calls match “nightly”"),
		).toBeTruthy();

		await userEvent.click(
			screen.getByRole("button", { name: "Clear filters" }),
		);

		expect(onMeterFilterChange).toHaveBeenCalledExactlyOnceWith(null);
		expect(onSearchChange).toHaveBeenCalledExactlyOnceWith("");
		expect(screen.getByTestId("meter").textContent).toBe("none");
		expect(screen.getByRole("searchbox")).toHaveProperty("value", "");
		expect(rowsMeters()).toHaveLength(5);
	});

	it("filters through the select past the segment limit", async () => {
		const onMeterFilterChange = vi.fn();
		render(UsageEvents, {
			props: { ...base, meters: manyMeters, onMeterFilterChange },
		});
		const trigger = screen.getByRole("combobox", { name: "Filter by meter" });

		await userEvent.click(trigger);
		await userEvent.click(
			await screen.findByRole("option", { name: "Storage" }),
		);

		expect(onMeterFilterChange).toHaveBeenCalledExactlyOnceWith("storage");
		expect(trigger.textContent).toContain("Storage");
		expect(rowsMeters()).toEqual(["Storage"]);

		await userEvent.click(trigger);
		await userEvent.click(await screen.findByRole("option", { name: "All" }));
		expect(onMeterFilterChange).toHaveBeenLastCalledWith(null);
	});

	it("loads more and blocks clicks while loading", async () => {
		const onLoadMore = vi.fn();
		const { rerender } = render(UsageEvents, {
			props: { ...base, hasMore: true, onLoadMore },
		});
		const button = screen.getByRole("button", { name: "Load more" });

		await userEvent.click(button);
		expect(onLoadMore).toHaveBeenCalledTimes(1);

		await rerender({ loading: true });
		expect(button.getAttribute("aria-disabled")).toBe("true");
		expect(screen.getByRole("table").getAttribute("aria-busy")).toBe("true");
		expect(screen.getByRole("status").textContent).toBe("Loading more events…");
		await userEvent.click(button);
		expect(onLoadMore).toHaveBeenCalledTimes(1);
	});

	it("moves focus to the heading when the last page lands", async () => {
		const { rerender } = render(UsageEvents, {
			props: { ...base, hasMore: true, onLoadMore: () => {} },
		});
		screen.getByRole("button", { name: "Load more" }).focus();

		await rerender({ hasMore: false });
		await tick();

		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
		expect(document.activeElement).toBe(
			screen.getByRole("heading", { name: "Usage events" }),
		);
	});

	it("leaves focus alone when it moved off the button first", async () => {
		const { rerender } = render(UsageEvents, {
			props: { ...base, searchable: true, hasMore: true, onLoadMore: () => {} },
		});
		screen.getByRole("button", { name: "Load more" }).focus();
		const search = screen.getByRole("searchbox");
		search.focus();

		await rerender({ hasMore: false });
		await tick();

		expect(document.activeElement).toBe(search);
	});
});
