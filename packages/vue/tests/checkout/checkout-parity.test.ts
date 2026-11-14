import type {
	CheckoutProps as ReactCheckoutProps,
	PrepaidCreditsProps as ReactPrepaidCreditsProps,
} from "@senly/react";
import {
	Checkout as ReactCheckout,
	PrepaidCredits as ReactPrepaidCredits,
} from "@senly/react";
import { flushPromises } from "@vue/test-utils";
import { act, createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import { Checkout, PrepaidCredits } from "../../src/components/checkout";
import type {
	CheckoutProps,
	PrepaidCreditsProps,
} from "../../src/components/checkout";
import { expectNoAxeViolations } from "../a11y";
import { cleanup, domTree, renderReact, renderVue } from "./dom";

afterEach(() => {
	cleanup();
});

const noop = () => {};
const format = { style: "currency", currency: "KES" } as const;

type SharedCheckoutProps = ReactCheckoutProps & CheckoutProps;
type SharedPrepaidCreditsProps = ReactPrepaidCreditsProps & PrepaidCreditsProps;

const order: SharedCheckoutProps = {
	merchant: { name: "Acme" },
	product: { name: "Pro plan", description: "Everything in Starter." },
	price: 4900,
	total: 5400,
	items: [
		{ name: "Seats", description: "Team", quantity: 3, amount: 3000 },
		{ name: "Setup", amount: 1900 },
	],
	summary: [
		{ label: "Subtotal", value: 4900 },
		{ label: "VAT", value: "KES 500" },
		{ label: "Total", value: 5400, emphasis: true },
	],
	features: ["Unlimited invoices", "Priority support"],
	format,
	locales: "en-KE",
};

async function compareCheckout(props: SharedCheckoutProps) {
	const react = await renderReact(createElement(ReactCheckout, props));
	const expected = domTree(react);
	await expectNoAxeViolations(react);
	cleanup();
	const vue = await renderVue(() => h(Checkout, props));
	expect(domTree(vue)).toEqual(expected);
	await expectNoAxeViolations(vue);
}

async function comparePrepaid(props: SharedPrepaidCreditsProps) {
	const react = await renderReact(createElement(ReactPrepaidCredits, props));
	const expected = domTree(react);
	await expectNoAxeViolations(react);
	cleanup();
	const vue = await renderVue(() => h(PrepaidCredits, props));
	expect(domTree(vue)).toEqual(expected);
	await expectNoAxeViolations(vue);
}

describe("Checkout DOM parity with @senly/react", () => {
	it("one-off payment with items, rows and features", async () => {
		await compareCheckout(order);
	});

	it("subscription with an applied discount, notice, back button and business toggle", async () => {
		await compareCheckout({
			...order,
			mode: "subscription",
			priceNote: "per month",
			discount: { code: "SAVE10", amount: -490, label: "10% off" },
			onApplyDiscount: noop,
			onRemoveDiscount: noop,
			onBack: noop,
			notice: {
				title: "Test mode",
				description: "No money moves.",
				action: { label: "Learn more", href: "/docs" },
			},
			allowBusiness: true,
			defaultEmail: "ada@example.com",
			defaultNetwork: "mpesa",
		});
	});

	it("discount entry with an error while open", async () => {
		await compareCheckout({
			...order,
			onApplyDiscount: noop,
			discountOpen: true,
			discountCode: "BAD",
			discountError: "That code has expired.",
			discountStatus: "applying",
		});
	});

	it("processing", async () => {
		await compareCheckout({
			...order,
			status: "processing",
			defaultPhoneNumber: "0712 345 678",
		});
	});

	it("failed with a retry", async () => {
		await compareCheckout({
			...order,
			status: "failed",
			error: "Insufficient funds.",
			onRetry: noop,
			terms: "By paying you agree to the terms.",
		});
	});

	it("succeeded on mount shows the receipt", async () => {
		await compareCheckout({
			...order,
			status: "succeeded",
			reference: "SNL-123",
			successDescription: "A receipt is on its way.",
			footer: "Secured by Acme",
		});
	});

	it("field errors after submitting an empty form", async () => {
		const react = await renderReact(createElement(ReactCheckout, order));
		await act(async () => react.querySelector("form")!.requestSubmit());
		const expected = domTree(react);
		await expectNoAxeViolations(react);
		cleanup();
		const vue = await renderVue(() => h(Checkout, order));
		vue.querySelector("form")!.requestSubmit();
		await flushPromises();
		expect(domTree(vue)).toEqual(expected);
		await expectNoAxeViolations(vue);
	});
});

describe("PrepaidCredits DOM parity with @senly/react", () => {
	const history: SharedPrepaidCreditsProps["history"] = [
		{
			id: "t1",
			date: "12 Oct",
			amount: 1000,
			network: "mpesa",
			status: "succeeded",
		},
		{
			id: "t2",
			date: "10 Oct",
			amount: 500,
			network: "Bank transfer",
			status: "failed",
		},
	];

	it("balance with meter, days left and history", async () => {
		await comparePrepaid({
			balance: 1200,
			baseline: 2600,
			dailyUsage: 100,
			history,
			format,
			locales: "en-KE",
		});
	});

	it("empty balance, custom amount and processing", async () => {
		await comparePrepaid({
			balance: 0,
			baseline: 2600,
			defaultAmount: 750,
			defaultPhoneNumber: "0712345678",
			status: "processing",
			history: [],
			format,
		});
	});

	it("failed with retry and custom labels", async () => {
		await comparePrepaid({
			balance: 400,
			status: "failed",
			error: "Declined.",
			onRetry: noop,
			presets: [100, 200],
			defaultAmount: 200,
			labels: { title: "Wallet", submit: "Add" },
		});
	});

	it("succeeded on mount shows the receipt", async () => {
		await comparePrepaid({
			balance: 2200,
			status: "succeeded",
			reference: "TOP-9",
		});
	});
});
