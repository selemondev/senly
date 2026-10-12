import {
	PricingTable as ReactPricingTable,
	type PricingTableProps as ReactPricingTableProps,
} from "@senly/react";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";

import {
	PricingTable,
	type PricingTableProps,
} from "../../src/components/usage";
import { expectSameDom } from "./dom";

const plans = [
	{
		id: "starter",
		name: "Starter",
		description: "For side projects",
		price: { monthly: 0 },
		features: ["1 project", "Email support"],
	},
	{
		id: "pro",
		name: "Pro",
		description: "For growing teams",
		price: { monthly: 29, yearly: 290 },
		features: ["Unlimited projects", "Priority support"],
		badge: "Popular",
		highlighted: true,
	},
	{
		id: "enterprise",
		name: "Enterprise",
		price: { monthly: "Custom", yearly: "Custom" },
		features: [],
		ctaLabel: "Contact sales",
	},
];

const compare = (props: ReactPricingTableProps & PricingTableProps) =>
	expectSameDom(createElement(ReactPricingTable, props), () =>
		h(PricingTable, props),
	);

describe("PricingTable parity", () => {
	it("monthly with a current plan and a yearly badge", async () => {
		await compare({
			plans,
			currentPlanId: "starter",
			yearlyBadge: "Save 17%",
			onSelect: () => {},
		});
	});

	it("yearly", async () => {
		await compare({ plans, interval: "yearly", onSelect: () => {} });
	});

	it("monthly-only plans hide the interval switch", async () => {
		await compare({ plans: plans.slice(0, 1), onSelect: () => {} });
	});
});

describe("PricingTable behaviour", () => {
	it("switches interval uncontrolled and selects with the shown interval", async () => {
		const onIntervalChange = vi.fn();
		const onSelect = vi.fn();
		const wrapper = mount(PricingTable, {
			props: { plans, onSelect, "onInterval-change": onIntervalChange },
		});
		const [monthly, yearly] = wrapper.findAll(".senly-pricing-table__interval");
		await monthly!.trigger("click");
		expect(onIntervalChange).not.toHaveBeenCalled();
		await yearly!.trigger("click");
		expect(onIntervalChange).toHaveBeenCalledWith("yearly");
		expect(
			wrapper
				.get(".senly-pricing-table__intervals")
				.attributes("data-interval"),
		).toBe("yearly");
		await wrapper.findAll(".senly-pricing-table__cta")[1]!.trigger("click");
		expect(onSelect).toHaveBeenCalledWith("pro", "yearly");
		// Starter has no yearly price, so it is still bought monthly.
		await wrapper.findAll(".senly-pricing-table__cta")[0]!.trigger("click");
		expect(onSelect).toHaveBeenLastCalledWith("starter", "monthly");
	});
	it("only notifies when the interval is controlled", async () => {
		const onChange = vi.fn();
		const wrapper = mount(PricingTable, {
			props: {
				plans,
				interval: "monthly" as const,
				"onInterval-change": onChange,
			},
		});
		await wrapper
			.findAll(".senly-pricing-table__interval")[1]!
			.trigger("click");
		expect(wrapper.emitted("update:interval")).toEqual([["yearly"]]);
		expect(onChange).toHaveBeenCalledWith("yearly");
		expect(
			wrapper
				.get(".senly-pricing-table__intervals")
				.attributes("data-interval"),
		).toBe("monthly");
	});

	it("shows the current plan as text instead of a button", () => {
		const wrapper = mount(PricingTable, {
			props: { plans, currentPlanId: "pro" },
		});
		const plan = wrapper.findAll(".senly-pricing-table__plan")[1]!;
		expect(plan.find(".senly-pricing-table__cta").exists()).toBe(false);
		expect(plan.find("button").exists()).toBe(false);
		expect(plan.get(".senly-pricing-table__current").text()).toBe(
			"Current plan",
		);
	});

	it("drops the period after a text price and keeps it on numbers", () => {
		const wrapper = mount(PricingTable, { props: { plans } });
		const [, pro, enterprise] = wrapper.findAll(".senly-pricing-table__plan");
		expect(enterprise!.text()).toContain("Custom");
		expect(enterprise!.find(".senly-pricing-table__period").exists()).toBe(
			false,
		);
		expect(pro!.get(".senly-pricing-table__period[data-active]").text()).toBe(
			"/ month",
		);
	});
});
