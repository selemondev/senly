import { defaultUsageEventsLabels as labels } from "@senly/billing-core";
import {
	UsageEvents as ReactUsageEvents,
	type UsageEventsProps as ReactUsageEventsProps,
} from "@senly/react";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h, nextTick } from "vue";

import { UsageEvents, type UsageEventsProps } from "../../src/components/usage";
import { expectSameDom, outline, renderReact, renderVue } from "./dom";

const meters = [
	{ id: "api", name: "API calls", unit: "calls" },
	{ id: "sms", name: "SMS", unit: "messages" },
];

const manyMeters = [
	...meters,
	{ id: "storage", name: "Storage", unit: "GB" },
	{ id: "seats", name: "Seats" },
	{ id: "minutes", name: "Minutes", unit: "min" },
];

const events = [
	{
		id: "evt_1",
		meter: "api",
		quantity: 1_200,
		timestamp: "2026-06-10T11:59:40Z",
		source: "POST /v1/charges",
		sourceKind: "api" as const,
	},
	{
		id: "evt_2",
		meter: "sms",
		quantity: 3,
		timestamp: "2026-06-10T08:15:00Z",
		source: "Dashboard",
		sourceKind: "dashboard" as const,
	},
	{
		id: "evt_3",
		meter: "api",
		quantity: 40,
		unit: "requests",
		timestamp: "2026-06-09T18:00:00Z",
		source: "invoice.paid",
		sourceKind: "webhook" as const,
	},
	{
		id: "evt_4",
		meter: "storage",
		quantity: 2,
		timestamp: "2026-06-05T09:00:00Z",
		source: "Nightly job",
		sourceKind: "system" as const,
	},
	{
		id: "evt_5",
		meter: "sms",
		quantity: 1,
		timestamp: "2026-06-05T07:00:00Z",
		source: "Import",
	},
];

const base = {
	events,
	meters,
	now: "2026-06-10T12:00:00Z",
	timeZone: "UTC",
	locales: "en-US",
};

const compare = (props: ReactUsageEventsProps & UsageEventsProps) =>
	expectSameDom(createElement(ReactUsageEvents, props), () =>
		h(UsageEvents, props),
	);

describe("UsageEvents parity", () => {
	it("grouped by day with search, a segmented filter and a load-more footer", async () => {
		await compare({
			...base,
			searchable: true,
			hasMore: true,
			onLoadMore: () => {},
			description: "Every metered call, newest first",
		});
	});

	it("ungrouped without ids, loading", async () => {
		await compare({
			...base,
			groupByDay: false,
			showEventIds: false,
			loading: true,
			onLoadMore: () => {},
		});
	});

	it("filtered to one meter", async () => {
		await compare({ ...base, meterFilter: "sms" });
	});

	it("no matches", async () => {
		await compare({ ...base, searchable: true, search: "nothing like this" });
	});

	it("empty", async () => {
		await compare({ ...base, events: [] });
	});

	it("many meters use a select", async () => {
		const react = await renderReact(
			createElement(ReactUsageEvents, { ...base, meters: manyMeters }),
		);
		const vue = await renderVue(() =>
			h(UsageEvents, { ...base, meters: manyMeters }),
		);
		// The select trigger is a primitive with documented Base UI/reka differences
		// (VueFoundation's parity suite); compare everything around it, then its text.
		const trigger = (host: HTMLElement) =>
			host.querySelector<HTMLElement>(".senly-usage-events__select")!;
		expect(trigger(vue).textContent?.trim()).toBe(
			trigger(react).textContent?.trim(),
		);
		expect(trigger(vue).getAttribute("aria-labelledby")).toBe(
			vue.querySelector(".senly-usage-events__sr-only")!.id,
		);
		for (const host of [react, vue]) {
			trigger(host).replaceWith(document.createComment("select"));
		}
		// Base UI renders a hidden form input beside the trigger; reka-ui only does inside a form.
		react.querySelector("input[aria-hidden='true']")?.remove();
		expect(outline(vue)).toBe(outline(react));
	});
});

describe("UsageEvents behaviour", () => {
	const rows = (wrapper: VueWrapper) =>
		wrapper
			.findAll(".senly-usage-events__row")
			.map((row) => row.get("td").text());

	it("filters by meter uncontrolled and clears filters", async () => {
		const onChange = vi.fn();
		const wrapper = mount(UsageEvents, {
			props: { ...base, searchable: true, "onMeter-filter-change": onChange },
		});
		const filters = wrapper.findAll(".senly-usage-events__filter-item");
		await filters[2]!.trigger("click");
		expect(onChange).toHaveBeenCalledWith("sms");
		expect(rows(wrapper)).toEqual(["SMS", "SMS"]);
		expect(filters[2]!.attributes("aria-pressed")).toBe("true");

		await wrapper.get("input[type='search']").setValue("no such source");
		expect(wrapper.get(".senly-usage-events__empty-title").text()).toBe(
			"No events for SMS match “no such source”",
		);
		await wrapper.get(".senly-usage-events__empty button").trigger("click");
		expect(rows(wrapper)).toHaveLength(events.length);
		expect(onChange).toHaveBeenLastCalledWith(null);
	});

	it("searches across meter names and sources", async () => {
		const wrapper = mount(UsageEvents, {
			props: { ...base, searchable: true },
		});
		await wrapper.get("input[type='search']").setValue("invoice");
		expect(rows(wrapper)).toEqual(["API calls"]);
		expect(wrapper.emitted("search-change")).toEqual([["invoice"]]);
	});

	it("only notifies when the filter and search are controlled", async () => {
		const wrapper = mount(UsageEvents, {
			props: { ...base, searchable: true, meterFilter: null, search: "" },
		});
		await wrapper
			.findAll(".senly-usage-events__filter-item")[1]!
			.trigger("click");
		expect(wrapper.emitted("update:meterFilter")).toEqual([["api"]]);
		expect(wrapper.emitted("meter-filter-change")).toEqual([["api"]]);
		expect(rows(wrapper)).toHaveLength(events.length);

		await wrapper.get("input[type='search']").setValue("invoice");
		expect(wrapper.emitted("update:search")).toEqual([["invoice"]]);
		expect(rows(wrapper)).toHaveLength(events.length);
	});

	it("loads more, and moves focus to the heading once the button goes away", async () => {
		const onLoadMore = vi.fn();
		const wrapper = mount(UsageEvents, {
			props: { ...base, hasMore: true, onLoadMore },
			attachTo: document.body,
		});
		const button = wrapper.get<HTMLButtonElement>(
			".senly-usage-events__footer button",
		);
		button.element.focus();
		await button.trigger("click");
		expect(onLoadMore).toHaveBeenCalledOnce();

		await wrapper.setProps({ loading: true });
		expect(button.attributes("aria-disabled")).toBe("true");
		expect(wrapper.get("[role='status']").text()).toBe(labels.loading);

		button.element.blur();
		await wrapper.setProps({ loading: false, hasMore: false });
		await nextTick();
		expect(wrapper.find(".senly-usage-events__footer").exists()).toBe(false);
		expect(document.activeElement).toBe(wrapper.get("h2").element);
		wrapper.unmount();
	});
});
