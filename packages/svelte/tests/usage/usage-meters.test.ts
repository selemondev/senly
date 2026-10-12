import {
	type UsageMetersProps as ReactUsageMetersProps,
	UsageMeters as ReactUsageMeters,
} from "@senly/react";
import { screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import UsageMeters from "../../src/components/usage/UsageMeters.svelte";
import type { UsageMeter } from "../../src/components/usage/UsageMeters.svelte";
import { domTree, renderReact, renderSvelte, styleOf } from "./parity";

// The animated number registers a framework-specific custom element tag; its digits live in shadow DOM.
const NUMBER_FLOW = {
	ignoreSelectors: ["number-flow-react", "number-flow-svelte"],
};

const meters: UsageMeter[] = [
	{
		id: "api",
		name: "API calls",
		used: 9_400,
		limit: 10_000,
		unit: "calls",
		resetsOn: "Mar 1",
	},
	{
		id: "storage",
		name: "Storage",
		used: 12,
		limit: 50,
		unit: "GB",
		resetsOn: "Mar 1",
	},
	{ id: "seats", name: "Seats", used: 3, unit: "seats", resetsOn: "Mar 1" },
];

const mixedResets: UsageMeter[] = [
	{
		id: "api",
		name: "API calls",
		used: 10_500,
		limit: 10_000,
		unit: "calls",
		resetsOn: "Mar 1",
	},
	{
		id: "storage",
		name: "Storage",
		used: 0,
		limit: 50,
		unit: "GB",
		resetsOn: "Mar 9",
	},
	{ id: "seats", name: "Seats", used: 3, unit: "seats" },
];

type Case = [
	string,
	Omit<
		ReactUsageMetersProps,
		"title" | "emptyLabel" | "upgradeHint" | "upgradeLabel"
	> & {
		title?: string;
		emptyLabel?: string;
		upgradeHint?: string;
		upgradeLabel?: string;
	},
];

const cases: Case[] = [
	[
		"shared reset with upgrade",
		{ meters, period: "February", onUpgrade: () => {} },
	],
	["shared reset without an upgrade handler", { meters }],
	[
		"per-meter resets and an over-limit meter",
		{ meters: mixedResets, onUpgrade: () => {} },
	],
	["custom formatter", { meters, formatNumber: (n) => `#${n}` }],
	[
		"empty",
		{
			meters: [],
			title: "Quota",
			emptyLabel: "Nothing yet",
			className: "extra",
		},
	],
	[
		"custom labels",
		{
			meters,
			title: "Plan usage",
			upgradeHint: "Almost out",
			upgradeLabel: "Go pro",
			onUpgrade: () => {},
		},
	],
];

describe("UsageMeters parity", () => {
	it.each(cases)("%s", async (_, props) => {
		const react = await renderReact(createElement(ReactUsageMeters, props));
		const { className, ...rest } = props;
		const svelte = await renderSvelte(UsageMeters, {
			...rest,
			class: className,
		});

		expect(domTree(svelte, NUMBER_FLOW)).toEqual(domTree(react, NUMBER_FLOW));
		expect(svelte.textContent).toBe(react.textContent);
		expect(styleOf(svelte, ".senly-usage-meters__indicator")).toEqual(
			styleOf(react, ".senly-usage-meters__indicator"),
		);
		expect(
			svelte.querySelectorAll("number-flow-svelte.tabular-nums"),
		).toHaveLength(
			react.querySelectorAll("number-flow-react.tabular-nums").length,
		);
	});
});

describe("UsageMeters behaviour", () => {
	it("calls onUpgrade when a meter is near its limit", async () => {
		const onUpgrade = vi.fn();
		await renderSvelte(UsageMeters, { meters, onUpgrade });

		await userEvent.click(screen.getByRole("button", { name: "Upgrade plan" }));
		expect(onUpgrade).toHaveBeenCalledTimes(1);
	});

	it("hides the upgrade prompt when no meter is near its limit", async () => {
		await renderSvelte(UsageMeters, {
			meters: [{ id: "a", name: "A", used: 1, limit: 100, unit: "u" }],
			onUpgrade: () => {},
		});

		expect(screen.queryByRole("button")).toBeNull();
		expect(document.querySelector(".senly-usage-meters__footer")).toBeNull();
	});

	it("labels each progress bar with its meter and caps the value at the limit", async () => {
		await renderSvelte(UsageMeters, { meters: mixedResets });
		const bar = screen.getByRole("progressbar", { name: "API calls" });

		expect(bar.getAttribute("aria-valuenow")).toBe("10000");
		expect(bar.getAttribute("aria-valuemax")).toBe("10000");
		expect(bar.getAttribute("aria-valuetext")).toBe("10,500 of 10,000 calls");
		expect(screen.getAllByRole("progressbar")).toHaveLength(2);
		expect(screen.getByRole("region", { name: "Usage" })).toBeTruthy();
	});
});
