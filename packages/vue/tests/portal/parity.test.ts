import type {
	CustomerPortalSection,
	CustomerPortalSubscriptionStatus,
} from "@senly/billing-core";
import {
	AnimatedNumber as ReactAnimatedNumber,
	CustomerPortal as ReactCustomerPortal,
	HoldToConfirm as ReactHoldToConfirm,
	ScrollFadeList as ReactScrollFadeList,
} from "@senly/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import {
	AnimatedNumber,
	CustomerPortal,
	HoldToConfirm,
	ScrollFadeList,
} from "../../src/components/portal";
import { expectNoAxeViolations } from "../a11y";
import { renderReact, renderVue, serialize } from "./dom";

const noop = () => {};

function portalData<Node>(logo: Node) {
	return {
		customer: { name: "Amina Wanjiru", email: "amina@example.com" },
		subscription: {
			planName: "Pro",
			status: "active" as const,
			amount: 2500,
			interval: "month" as const,
			renewsOn: "1 Nov 2026",
		},
		paymentMethods: [
			{
				id: "pm_1",
				network: { label: "M-Pesa", logo },
				detail: "+254 7•• ••• 123",
				isDefault: true,
			},
			{ id: "pm_2", label: "T-Kash", detail: "+254 7•• ••• 456" },
		],
		invoices: [
			{
				id: "in_1",
				number: "INV-001",
				date: "1 Oct 2026",
				amount: "KES 2,500",
				status: "paid" as const,
			},
			{
				id: "in_2",
				number: "INV-002",
				date: "1 Sep 2026",
				dueDate: "8 Sep 2026",
				amount: "KES 2,500",
				status: "overdue" as const,
			},
			{
				id: "in_3",
				number: "INV-003",
				date: "1 Aug 2026",
				amount: "KES 2,500",
				status: "open" as const,
			},
			{
				id: "in_4",
				number: "INV-004",
				date: "1 Jul 2026",
				amount: "KES 2,500",
				status: "void" as const,
			},
		],
		plans: [
			{
				id: "starter",
				name: "Starter",
				description: "For side projects",
				price: { monthly: 1000, yearly: 10000 },
				features: ["1 project", "Email support"],
			},
			{
				id: "pro",
				name: "Pro",
				price: { monthly: 2500, yearly: 25000 },
				features: ["1 project", "10 projects", "Email support"],
				highlighted: true,
				badge: "Popular",
			},
			{
				id: "team",
				name: "Team",
				price: { monthly: 9000 },
				features: ["10 projects", "Priority support"],
				badge: "New",
			},
		],
		usage: [
			{ id: "api", name: "API calls", used: 8200, limit: 10000, unit: "calls" },
			{ id: "seats", name: "Seats", used: 3, unit: "seats" },
			{ id: "storage", name: "Storage", used: 2, limit: 50, unit: "GB" },
		],
		usagePeriod: "1 Oct to 31 Oct",
		usageCharges: 1200,
		upcomingInvoice: {
			date: "1 Nov 2026",
			amount: 3700,
			lines: [
				{ label: "Pro plan", amount: 2500 },
				{ label: "API overage", amount: "KES 1,200" },
			],
		},
		usageHistory: {
			data: [
				{ date: "Oct 1", api: 120 },
				{ date: "Oct 2", api: 340 },
			],
			series: [{ key: "api", label: "API calls" }],
		},
		plansNote: "Prices include VAT.",
		billingDetails: {
			name: "Amina Wanjiru",
			email: "billing@example.com",
			address: "Nairobi",
		},
		invoiceSummary: { paidThisYear: 25000, paidCount: 9, outstanding: 2500 },
		format: { style: "currency" as const, currency: "KES" },
		locales: "en-KE",
	};
}

const handlers = {
	onViewInvoice: noop,
	onPayInvoice: noop,
	onUpdatePaymentMethod: noop,
	onMakeDefaultPaymentMethod: noop,
	onRemovePaymentMethod: noop,
	onEditBillingDetails: noop,
	onCancelSubscription: noop,
};

const exceptions = {
	opaque: ["[data-slot='switch']", ".senly-usage-meters", ".senly-usage-chart"],
	skip: [".senly-customer-portal__annual > input"],
	ignore: { ".senly-customer-portal__annual": ["id"] },
};

interface PortalCompareOverrides {
	section?: CustomerPortalSection;
	checkoutPlanId?: string | null;
	subscription?: {
		planName: string;
		status: CustomerPortalSubscriptionStatus;
		amount: number;
		interval: "month" | "year";
		renewsOn?: string;
		cancelAtPeriodEnd?: boolean;
		trialEndsOn?: string;
	};
	onViewInvoice?: () => void;
	onPayInvoice?: () => void;
	onUpdatePaymentMethod?: () => void;
	onMakeDefaultPaymentMethod?: () => void;
	onRemovePaymentMethod?: () => void;
	onEditBillingDetails?: () => void;
	onCancelSubscription?: () => void;
	onResumeSubscription?: () => void;
}

async function comparePortal(props: PortalCompareOverrides) {
	const react = await renderReact(
		createElement(ReactCustomerPortal, {
			...portalData(createElement("span", { className: "logo" }, "M")),
			...props,
		}),
	);
	const vue = await renderVue(() =>
		h(CustomerPortal, {
			...portalData(h("span", { class: "logo" }, "M")),
			...props,
		}),
	);
	// Vue confirms cancellation with a hold. React exposes a regular action
	// for host confirmation. Compare availability and labels before the rest of the DOM.
	const cancelButton =
		".senly-customer-portal__actions .senly-customer-portal__danger-text";
	const hold = ".senly-customer-portal__actions .senly-customer-portal__danger";
	const reactCancel = react.querySelector<HTMLButtonElement>(cancelButton);
	const vueCancel = vue.querySelector<HTMLButtonElement>(hold + " button");
	expect(vueCancel?.disabled).toBe(reactCancel?.disabled);
	expect(
		vueCancel?.querySelector(".senly-hold__label")?.textContent?.trim(),
	).toBe(reactCancel?.textContent?.trim());
	const options = {
		...exceptions,
		skip: [...exceptions.skip, cancelButton, hold],
	};
	expect(serialize(vue, options)).toBe(serialize(react, options));
	await expectNoAxeViolations(react);
	await expectNoAxeViolations(vue);
}

describe("CustomerPortal parity", () => {
	it.each<CustomerPortalSection>([
		"overview",
		"plans",
		"payment-methods",
		"invoices",
		"usage",
	])("%s section with handlers", (section) =>
		comparePortal({ section, ...handlers }),
	);

	it.each<CustomerPortalSection>(["overview", "payment-methods", "invoices"])(
		"%s section without handlers",
		(section) => comparePortal({ section }),
	);

	it("open checkout drawer", () =>
		comparePortal({ section: "plans", checkoutPlanId: "team" }));

	it("empty portal", async () => {
		const customer = { name: "Lee", email: "lee@example.com" };
		const react = await renderReact(
			createElement(ReactCustomerPortal, { customer, title: "Account" }),
		);
		const vue = await renderVue(() =>
			h(CustomerPortal, { customer, title: "Account" }),
		);
		expect(serialize(vue)).toBe(serialize(react));
		await expectNoAxeViolations(react);
		await expectNoAxeViolations(vue);
	});

	const subscriptionCases: Array<
		[string, Partial<NonNullable<PortalCompareOverrides["subscription"]>>]
	> = [
		[
			"trialing, cancels at period end",
			{ status: "trialing", cancelAtPeriodEnd: true },
		],
		["canceled", { status: "canceled" }],
		[
			"yearly past due",
			{ status: "past_due", interval: "year", trialEndsOn: "x" },
		],
	];

	it.each(subscriptionCases)("subscription %s", (_, overrides) =>
		comparePortal({
			subscription: { ...portalData(null).subscription, ...overrides },
			onResumeSubscription: noop,
		}),
	);
});

describe("HoldToConfirm parity", () => {
	const holdCases: Array<{
		label: string;
		tone?: "destructive" | "default";
		holdLabel?: string;
		disabled?: boolean;
		hint?: string;
	}> = [
		{ label: "Remove", tone: "destructive" },
		{
			label: "Cancel",
			holdLabel: "Keep holding",
			disabled: true,
			hint: "Hold it",
		},
	];

	it.each(holdCases)("%o", async (props) => {
		const react = await renderReact(
			createElement(ReactHoldToConfirm, { ...props, onConfirm: noop }),
		);
		const vue = await renderVue(() => h(HoldToConfirm, props));
		expect(serialize(vue)).toBe(serialize(react));
	});
});

describe("ScrollFadeList parity", () => {
	it("renders children in the fading scroller", async () => {
		const react = await renderReact(
			createElement(
				ReactScrollFadeList,
				{ className: "list", maxHeight: "10rem" },
				createElement("p", null, "Row"),
			),
		);
		const vue = await renderVue(() =>
			h(ScrollFadeList, { class: "list", maxHeight: "10rem" }, () =>
				h("p", null, "Row"),
			),
		);
		expect(serialize(vue)).toBe(serialize(react));
		expect(
			vue.querySelector<HTMLElement>(".senly-scroll-fade")?.style.maxHeight,
		).toBe("10rem");
	});
});

describe("AnimatedNumber parity", () => {
	it("renders the number-flow element with the same class", async () => {
		const props = {
			value: 1234.5,
			locales: "en-US",
			format: { style: "currency" as const, currency: "USD" },
		};
		const react = await renderReact(
			createElement(ReactAnimatedNumber, { ...props, className: "big" }),
		);
		const vue = await renderVue(() =>
			h(AnimatedNumber, { ...props, class: "big" }),
		);
		expect(serialize(vue)).toBe(serialize(react));
	});
});
