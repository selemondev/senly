import {
	UsageBreakdown as ReactUsageBreakdown,
	type UsageBreakdownProps as ReactUsageBreakdownProps,
} from "@senly/react";
import { render, screen } from "@testing-library/svelte";
import { createElement } from "react";
import { createRawSnippet, tick } from "svelte";
import { describe, expect, it } from "vitest";

import UsageBreakdown, {
	type UsageBreakdownItem,
	type UsageBreakdownProps,
} from "../../src/components/usage/UsageBreakdown.svelte";
import { domTree, renderReact, renderSvelte } from "./parity";

// The animated number is a framework-specific custom element (number-flow-react vs number-flow-svelte);
// its tag is skipped in the tree and its class and rendered shadow digits are compared instead.
const NUMBER_FLOW = "number-flow-react, number-flow-svelte";

async function expectParity(
	props: UsageBreakdownProps & ReactUsageBreakdownProps,
) {
	const react = await renderReact(createElement(ReactUsageBreakdown, props));
	const svelte = await renderSvelte(UsageBreakdown, props);
	const [svelteView, reactView] = [svelte, react].map((host) => ({
		tree: domTree(host, { ignoreSelectors: [NUMBER_FLOW] }),
		numbers: Array.from(host.querySelectorAll(NUMBER_FLOW), (element) => [
			element.className,
			element.shadowRoot?.innerHTML.replace(/<style>[\s\S]*?<\/style>/, ""),
		]),
		cellText: Array.from(
			host.querySelectorAll("h2, p, th, td"),
			(cell) => cell.textContent,
		),
	}));
	expect(svelteView).toEqual(reactView);
}

const items: UsageBreakdownItem[] = [
	{
		id: "api",
		name: "API calls",
		unit: "calls",
		used: 1_250_000,
		included: 1_000_000,
		unitPrice: 2,
		per: 1000,
	},
	{
		id: "storage",
		name: "Storage",
		unit: "GB",
		used: 40,
		included: 100,
		unitPrice: 0.25,
	},
	{
		id: "seats",
		name: "Seats",
		unit: "seats",
		used: 9,
		included: 10,
		unitPrice: 12,
	},
	{ id: "sms", name: "SMS", unit: "messages", used: 320, unitPrice: 0.0075 },
];

const usd = { style: "currency", currency: "USD" } as const;

describe("UsageBreakdown parity", () => {
	it("renders items without a plan", async () => {
		await expectParity({ items, format: usd });
	});

	it("renders plan base price and estimated total", async () => {
		await expectParity({
			items,
			plan: { name: "Pro", price: 49 },
			period: "Mar 1 – Mar 31",
			format: usd,
		});
	});

	it("marks overage rows and tones", async () => {
		await expectParity({
			items: [
				{
					id: "over",
					name: "Builds",
					unit: "minutes",
					used: 3000,
					included: 2000,
					unitPrice: 0.008,
				},
				{
					id: "near",
					name: "Bandwidth",
					unit: "GB",
					used: 95,
					included: 100,
					unitPrice: 0.1,
				},
				{
					id: "fine",
					name: "Projects",
					unit: "projects",
					used: 1,
					included: 10,
					unitPrice: 5,
				},
			],
			format: usd,
		});
	});

	it("renders the empty state", async () => {
		await expectParity({
			items: [],
			period: "This month",
			plan: { name: "Pro", price: 49 },
		});
	});

	it("applies label overrides", async () => {
		await expectParity({
			items,
			plan: { name: "Team", price: 99 },
			labels: {
				title: "Consommation",
				meter: "Compteur",
				included: "Inclus",
				used: "Utilisé",
				overage: "Dépassement",
				rate: "Tarif",
				cost: "Coût",
				usageCharges: "Frais d'usage",
				basePrice: "Prix de base",
				total: "Total estimé",
				noneIncluded: "Aucun",
				usedPercent: "{percent} % utilisé",
			},
		});
		await expectParity({ items: [], labels: { empty: "Rien ce mois-ci." } });
	});

	it("uses a custom format and locale", async () => {
		await expectParity({
			items,
			plan: { name: "Pro", price: 49 },
			format: { style: "currency", currency: "EUR", maximumFractionDigits: 4 },
			locales: "de-DE",
		});
	});

	it("passes the class through", async () => {
		await expectParity({ items, class: "custom", className: "custom" });
	});
});

describe("UsageBreakdown behaviour", () => {
	it("describes the table with the period and labels it with the title", async () => {
		render(UsageBreakdown, { items, period: "March" });
		const table = screen.getByRole("table", { name: "Usage breakdown" });
		const describedBy = table.getAttribute("aria-describedby");
		expect(describedBy).toBeTruthy();
		expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
			"March",
		);
	});

	it("drops aria-describedby without a period", () => {
		render(UsageBreakdown, { items });
		expect(screen.getByRole("table").hasAttribute("aria-describedby")).toBe(
			false,
		);
	});

	it("renders a snippet period", () => {
		const period = createRawSnippet(() => ({
			render: () => "<strong>Q1 2026</strong>",
		}));
		render(UsageBreakdown, { items, period });
		expect(screen.getByText("Q1 2026").tagName).toBe("STRONG");
	});

	it("updates rows and totals when items change", async () => {
		const { container, rerender } = render(UsageBreakdown, {
			items: items.slice(0, 1),
			format: usd,
		});
		expect(
			container.querySelectorAll(".senly-usage-breakdown__row"),
		).toHaveLength(1);
		await rerender({ items: [], format: usd });
		await tick();
		expect(screen.getByText("No usage this period.")).toBeTruthy();
		expect(container.querySelector("table")).toBeNull();
	});
});
