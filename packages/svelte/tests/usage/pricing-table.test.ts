import type { PricingPlan as CorePricingPlan } from "@senly/billing-core";
import { PricingTable as ReactPricingTable } from "@senly/react";
import type { PricingTableProps as ReactPricingTableProps } from "@senly/react";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { createRawSnippet } from "svelte";
import { describe, expect, it, vi } from "vitest";

import PricingTable from "../../src/components/usage/PricingTable.svelte";
import type { PricingTableProps } from "../../src/components/usage/PricingTable.svelte";
import { expectNoAxeViolations } from "../a11y";
import { domTree, renderReact, renderSvelte } from "./parity";
import PricingTableFixture from "./pricing-table-fixture.svelte";

const plans: CorePricingPlan<never>[] = [
	{
		id: "hobby",
		name: "Hobby",
		description: "For side projects",
		price: { monthly: 0 },
		features: ["1 project", "Community support"],
	},
	{
		id: "pro",
		name: "Pro",
		description: "For growing teams",
		price: { monthly: 29, yearly: 290 },
		features: ["Unlimited projects", "Email support"],
		badge: "Popular",
		highlighted: true,
		ctaLabel: "Go Pro",
	},
	{
		id: "scale",
		name: "Scale",
		price: { monthly: 99, yearly: 990 },
		features: [],
		badge: "New",
	},
];

type SharedProps = Omit<
	PricingTableProps,
	| "onSelect"
	| "class"
	| "plans"
	| "monthlyLabel"
	| "yearlyLabel"
	| "yearlyBadge"
> & {
	plans: CorePricingPlan<never>[];
	monthlyLabel?: string;
	yearlyLabel?: string;
	yearlyBadge?: string;
	class?: string;
};

function treeOf(host: HTMLElement) {
	return JSON.parse(
		JSON.stringify(domTree(host)).replaceAll(
			/number-flow-(react|svelte)/g,
			"number-flow",
		),
	);
}

async function expectParity(
	{ class: className, ...shared }: SharedProps,
	svelteOnly: Partial<PricingTableProps> = {},
	reactOnly: Partial<ReactPricingTableProps> = {},
) {
	const onSelect = () => {};
	const react = await renderReact(
		createElement(ReactPricingTable, {
			...shared,
			className,
			onSelect,
			...reactOnly,
		}),
	);
	await expectNoAxeViolations(react);
	const svelte = await renderSvelte(PricingTable, {
		...shared,
		class: className,
		onSelect,
		...svelteOnly,
	});
	expect(treeOf(svelte)).toEqual(treeOf(react));
	await expectNoAxeViolations(svelte);
}

describe("PricingTable parity", () => {
	it("matches React for the monthly default", async () => {
		await expectParity({ plans });
	});

	it("matches React for the yearly interval with a consumer class", async () => {
		await expectParity({ plans, interval: "yearly", class: "custom-table" });
	});

	it("matches React when the default interval is yearly", async () => {
		await expectParity({ plans, defaultInterval: "yearly" });
	});

	it("matches React for the current plan", async () => {
		await expectParity({ plans, currentPlanId: "pro" });
	});

	it("matches React without yearly pricing", async () => {
		await expectParity({
			plans: [plans[0]!, { ...plans[1]!, price: { monthly: 29 } }],
		});
	});

	it("matches React with an empty plan list", async () => {
		await expectParity({ plans: [] });
	});

	it("matches React with custom labels and a yearly badge", async () => {
		await expectParity({
			plans,
			interval: "yearly",
			currentPlanId: "scale",
			monthlyLabel: "Per month",
			yearlyLabel: "Per year",
			yearlyBadge: "Save 20%",
			intervalLabel: "Billing period",
			ctaLabel: "Choose",
			currentPlanLabel: "Your plan",
			perMonthLabel: "/mo",
			perYearLabel: "/yr",
			format: { style: "currency", currency: "EUR" },
			locales: "de-DE",
		});
	});

	it("matches React for node prices on both intervals", async () => {
		const plan = {
			id: "enterprise",
			name: "Enterprise",
			features: ["SSO"],
		};
		const sveltePlan = {
			...plan,
			price: {
				monthly: createRawSnippet(() => ({
					render: () => "<span>Custom</span>",
				})),
				yearly: createRawSnippet(() => ({
					render: () => "<span>Custom yearly</span>",
				})),
			},
		};
		const reactPlan = {
			...plan,
			price: {
				monthly: createElement("span", null, "Custom"),
				yearly: createElement("span", null, "Custom yearly"),
			},
		};
		for (const interval of ["monthly", "yearly"] as const) {
			await expectParity(
				{ plans: [], interval },
				{ plans: [sveltePlan] },
				{ plans: [reactPlan] },
			);
		}
	});

	it("matches React for a numeric monthly and a text yearly price", async () => {
		const mixed = [
			{
				id: "enterprise",
				name: "Enterprise",
				price: { monthly: 29, yearly: "Custom" },
				features: [],
			},
		];
		for (const interval of ["monthly", "yearly"] as const) {
			await expectParity(
				{ plans: [], interval },
				{ plans: mixed },
				{ plans: mixed },
			);
		}
	});

	it("matches React for snippet interval labels", async () => {
		await expectParity(
			{ plans },
			{
				monthlyLabel: createRawSnippet(() => ({
					render: () => "<em>Monthly</em>",
				})),
				yearlyBadge: createRawSnippet(() => ({
					render: () => "<strong>-20%</strong>",
				})),
			},
			{
				monthlyLabel: createElement("em", null, "Monthly"),
				yearlyBadge: createElement("strong", null, "-20%"),
			},
		);
	});
});

describe("PricingTable behaviour", () => {
	it("switches interval uncontrolled and reports it once per change", async () => {
		const onIntervalChange = vi.fn();
		render(PricingTable, { plans, onSelect: () => {}, onIntervalChange });
		const yearly = screen.getByRole("button", { name: "Yearly" });
		const monthly = screen.getByRole("button", { name: "Monthly" });

		expect(monthly.getAttribute("aria-pressed")).toBe("true");
		await userEvent.click(yearly);
		expect(yearly.getAttribute("aria-pressed")).toBe("true");
		expect(
			screen.getByRole("group", { name: "Billing interval" }).dataset.interval,
		).toBe("yearly");
		await userEvent.click(yearly);
		expect(onIntervalChange).toHaveBeenCalledTimes(1);
		expect(onIntervalChange).toHaveBeenCalledWith("yearly");
	});

	it("writes the interval back through bind:interval", async () => {
		const onIntervalChange = vi.fn();
		render(PricingTableFixture, {
			plans,
			onSelect: () => {},
			onIntervalChange,
		});

		await userEvent.click(screen.getByRole("button", { name: "Yearly" }));
		expect(screen.getByTestId("interval").textContent).toBe("yearly");
		await userEvent.click(screen.getByRole("button", { name: "Monthly" }));
		expect(screen.getByTestId("interval").textContent).toBe("monthly");
		expect(onIntervalChange.mock.calls).toEqual([["yearly"], ["monthly"]]);
	});

	it("selects a plan with the interval it is priced on", async () => {
		const onSelect = vi.fn();
		render(PricingTable, { plans, onSelect, interval: "yearly" });

		await userEvent.click(screen.getByRole("button", { name: "Go Pro" }));
		await userEvent.click(
			screen.getAllByRole("button", { name: "Get started" })[0]!,
		);
		expect(onSelect.mock.calls).toEqual([
			["pro", "yearly"],
			["hobby", "monthly"],
		]);
	});

	it("shows the current plan as text instead of a button", () => {
		render(PricingTable, { plans, onSelect: vi.fn(), currentPlanId: "pro" });

		expect(screen.queryByRole("button", { name: "Current plan" })).toBeNull();
		expect(screen.getByText("Current plan").className).toBe(
			"senly-pricing-table__current",
		);
	});
});
