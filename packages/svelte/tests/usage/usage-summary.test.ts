import {
	UsageSummary as ReactUsageSummary,
	type UsageSummaryProps as ReactUsageSummaryProps,
} from "@senly/react";
import { render, screen } from "@testing-library/svelte";
import { createElement } from "react";
import { createRawSnippet, tick } from "svelte";
import { describe, expect, it } from "vitest";

import UsageSummary, {
	type UsageSummaryProps,
} from "../../src/components/usage/UsageSummary.svelte";
import { domTree, renderReact, renderSvelte, styleOf } from "./parity";

// The animated number is a framework-specific custom element (number-flow-react vs number-flow-svelte);
// its tag is skipped in the tree and its class and rendered shadow digits are compared instead.
const NUMBER_FLOW = "number-flow-react, number-flow-svelte";

async function expectParity(props: UsageSummaryProps & ReactUsageSummaryProps) {
	const react = await renderReact(createElement(ReactUsageSummary, props));
	const svelte = await renderSvelte(UsageSummary, props);
	const [svelteView, reactView] = [svelte, react].map((host) => ({
		tree: domTree(host, { ignoreSelectors: [NUMBER_FLOW] }),
		numbers: Array.from(host.querySelectorAll(NUMBER_FLOW), (element) => [
			element.className,
			element.shadowRoot?.innerHTML.replace(/<style>[\s\S]*?<\/style>/, ""),
		]),
		indicator: styleOf(host, ".senly-usage-summary__indicator"),
		cellText: Array.from(
			host.querySelectorAll("dt, dd"),
			(cell) => cell.textContent,
		),
	}));
	expect(svelteView).toEqual(reactView);
}

const usd = { style: "currency", currency: "USD" } as const;
const period = {
	elapsedDays: 12,
	totalDays: 30,
	label: "Mar 1 – Mar 30",
	resetsOn: "Apr 1",
};

describe("UsageSummary parity", () => {
	it("renders the default tiles", async () => {
		await expectParity({ spend: 120, period, format: usd });
	});

	it("splits the projected bill into plan and usage", async () => {
		await expectParity({ spend: 120, planPrice: 49, period, format: usd });
		await expectParity({
			spend: 120,
			planPrice: 49,
			projectedUsage: 400,
			period,
			format: usd,
		});
	});

	it("shows an upward comparison", async () => {
		await expectParity({
			spend: 150,
			planPrice: 49,
			period,
			comparison: { label: "last month", spend: 100, bill: 300 },
			format: usd,
		});
	});

	it("shows a downward comparison", async () => {
		await expectParity({
			spend: 80,
			period,
			comparison: { label: "last month", spend: 100, bill: 900 },
			format: usd,
		});
	});

	it("shows a flat comparison", async () => {
		await expectParity({
			spend: 100.2,
			period,
			comparison: { label: "last month", spend: 100, bill: 250.5 },
			format: usd,
		});
	});

	it("skips comparisons without a positive previous value", async () => {
		await expectParity({
			spend: 100,
			period,
			comparison: { label: "last month", spend: 0 },
		});
	});

	it("renders notes overrides", async () => {
		await expectParity({
			spend: 100,
			planPrice: 49,
			period,
			notes: {
				spend: "Since Mar 1",
				projected: "Includes tax",
				period: "Monthly",
			},
		});
		await expectParity({
			spend: 100,
			planPrice: 49,
			period,
			notes: { projected: "", period: "" },
		});
	});

	it("handles period edge cases", async () => {
		await expectParity({
			spend: 10,
			period: { elapsedDays: 29, totalDays: 30 },
		});
		await expectParity({
			spend: 10,
			period: { elapsedDays: 0, totalDays: 0, label: "Trial" },
		});
		await expectParity({
			spend: 10,
			period: { elapsedDays: 40, totalDays: 30, resetsOn: "Tomorrow" },
		});
	});

	it("applies label overrides", async () => {
		await expectParity({
			spend: 120,
			planPrice: 49,
			period,
			comparison: { label: "le mois dernier", spend: 100, bill: 100 },
			labels: {
				title: "Résumé",
				spend: "Dépensé",
				projected: "Facture prévue",
				period: "Période",
				daysLeftOne: "jour restant",
				daysLeftOther: "jours restants",
				progress: "Jour {elapsed} sur {total}",
				projectedBreakdown: "Forfait {plan} + usage {usage}",
				resets: "Réinitialisation {date}",
				comparison: "{change} par rapport à {period}",
				comparisonFlat: "Comme {period}",
			},
		});
	});

	it("uses a custom format and locale", async () => {
		await expectParity({
			spend: 1234.5,
			planPrice: 99,
			period,
			comparison: { label: "Vormonat", spend: 1000, bill: 2000 },
			format: { style: "currency", currency: "EUR" },
			locales: "de-DE",
		});
	});

	it("passes the class through", async () => {
		await expectParity({
			spend: 1,
			period,
			class: "custom",
			className: "custom",
		});
	});
});

describe("UsageSummary behaviour", () => {
	it("labels the period bar with the period heading", () => {
		render(UsageSummary, { spend: 10, period });
		const bar = screen.getByRole("progressbar", { name: "Billing period" });
		expect(bar.getAttribute("aria-valuetext")).toBe("Day 12 of 30");
		expect(
			screen.getByRole("group", { name: "Billing period summary" }),
		).toBeTruthy();
	});

	it("renders snippet notes and period labels", () => {
		render(UsageSummary, {
			spend: 10,
			period: {
				...period,
				label: createRawSnippet(() => ({
					render: () => "<strong>Spring</strong>",
				})),
			},
			notes: {
				spend: createRawSnippet(() => ({
					render: () => "<strong>So far</strong>",
				})),
			},
		});
		expect(screen.getByText("Spring").tagName).toBe("STRONG");
		expect(screen.getByText("So far").closest("dd")?.className).toBe(
			"senly-usage-summary__note",
		);
	});

	it("updates the comparison when spend changes", async () => {
		const comparison = { label: "last month", spend: 100 };
		const { container, rerender } = render(UsageSummary, {
			spend: 150,
			period,
			comparison,
		});
		const compare = ".senly-usage-summary__compare";
		expect(
			container.querySelector(compare)?.getAttribute("data-direction"),
		).toBe("up");
		await rerender({ spend: 50, period, comparison });
		await tick();
		expect(
			container.querySelector(compare)?.getAttribute("data-direction"),
		).toBe("down");
	});
});
