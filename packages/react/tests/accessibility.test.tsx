// @vitest-environment happy-dom
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, it } from "vitest";

import { Checkout, type CheckoutProps } from "../src/components/checkout";
import { CustomerPortal } from "../src/components/customer-portal";
import { InvoiceDetail, InvoiceList } from "../src/components/invoices";
import {
	PrepaidCredits,
	type PrepaidCreditsProps,
} from "../src/components/prepaid-credits";
import { PricingTable } from "../src/components/pricing-table";
import {
	UsageAlerts,
	type UsageAlertsProps,
} from "../src/components/usage-alerts";
import { expectNoAxeViolations } from "./a11y";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;

async function renderHost(element: ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root?.render(element));
	return host;
}

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

const noop = () => {};
const format = { style: "currency", currency: "KES" } as const;

const order: CheckoutProps = {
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

const checkoutStates: Array<[string, CheckoutProps]> = [
	["one-off payment with items, rows and features", order],
	[
		"subscription with a discount, notice, back button and business toggle",
		{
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
		},
	],
	[
		"discount entry with an error while open",
		{
			...order,
			onApplyDiscount: noop,
			discountOpen: true,
			discountCode: "BAD",
			discountError: "That code has expired.",
			discountStatus: "applying",
		},
	],
	[
		"processing",
		{ ...order, status: "processing", defaultPhoneNumber: "0712 345 678" },
	],
	[
		"failed with a retry",
		{
			...order,
			status: "failed",
			error: "Insufficient funds.",
			onRetry: noop,
			terms: "By paying you agree to the terms.",
		},
	],
	[
		"succeeded with the receipt",
		{
			...order,
			status: "succeeded",
			reference: "SNL-123",
			successDescription: "A receipt is on its way.",
			footer: "Secured by Acme",
		},
	],
];

describe("Checkout accessibility", () => {
	it.each(checkoutStates)("%s has no violations", async (_, props) => {
		await expectNoAxeViolations(await renderHost(<Checkout {...props} />));
	});

	it("shows no violations with field errors after submitting an empty form", async () => {
		const host = await renderHost(<Checkout {...order} />);
		await act(async () => host.querySelector("form")?.requestSubmit());

		await expectNoAxeViolations(host);
	});
});

const prepaidHistory: PrepaidCreditsProps["history"] = [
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

const prepaidStates: Array<[string, PrepaidCreditsProps]> = [
	[
		"balance with meter, days left and history",
		{
			balance: 1200,
			baseline: 2600,
			dailyUsage: 100,
			history: prepaidHistory,
			format,
			locales: "en-KE",
		},
	],
	[
		"empty balance, custom amount and processing",
		{
			balance: 0,
			baseline: 2600,
			defaultAmount: 750,
			defaultPhoneNumber: "0712345678",
			status: "processing",
			history: [],
			format,
		},
	],
	[
		"failed with retry and custom labels",
		{
			balance: 400,
			status: "failed",
			error: "Declined.",
			onRetry: noop,
			presets: [100, 200],
			defaultAmount: 200,
			labels: { title: "Wallet", submit: "Add" },
		},
	],
	[
		"succeeded with the receipt",
		{ balance: 2200, status: "succeeded", reference: "TOP-9" },
	],
];

describe("PrepaidCredits accessibility", () => {
	it.each(prepaidStates)("%s has no violations", async (_, props) => {
		await expectNoAxeViolations(
			await renderHost(<PrepaidCredits {...props} />),
		);
	});
});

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

describe("PricingTable accessibility", () => {
	it("monthly with a current plan and a yearly badge has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<PricingTable
					plans={plans}
					currentPlanId="starter"
					yearlyBadge="Save 17%"
					onSelect={noop}
				/>,
			),
		);
	});

	it("yearly has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<PricingTable plans={plans} interval="yearly" onSelect={noop} />,
			),
		);
	});

	it("monthly-only plans have no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<PricingTable
					plans={plans.map((plan) => ({
						...plan,
						price: { monthly: plan.price.monthly },
					}))}
					onSelect={noop}
				/>,
			),
		);
	});
});

const subscription = {
	planName: "Pro",
	status: "active" as const,
	amount: 2500,
	interval: "month" as const,
	renewsOn: "1 Nov 2026",
};

const portalData = {
	customer: { name: "Amina Wanjiru", email: "amina@example.com" },
	subscription,
	paymentMethods: [
		{
			id: "pm_1",
			network: { label: "M-Pesa", logo: <span className="logo">M</span> },
			detail: "+254 7•• ••• 123",
			isDefault: true,
		},
		{ id: "pm_2", label: "Airtel Money", detail: "+254 7•• ••• 456" },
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
	format,
	locales: "en-KE",
};

const handlers = {
	onViewInvoice: noop,
	onPayInvoice: noop,
	onUpdatePaymentMethod: noop,
	onMakeDefaultPaymentMethod: noop,
	onRemovePaymentMethod: noop,
	onEditBillingDetails: noop,
	onCancelSubscription: noop,
};

describe("CustomerPortal accessibility", () => {
	it.each([
		"overview",
		"plans",
		"payment-methods",
		"invoices",
		"usage",
	] as const)("%s section with handlers has no violations", async (section) => {
		await expectNoAxeViolations(
			await renderHost(
				<CustomerPortal {...portalData} {...handlers} section={section} />,
			),
		);
	});

	it.each(["overview", "payment-methods", "invoices"] as const)(
		"%s section without handlers has no violations",
		async (section) => {
			await expectNoAxeViolations(
				await renderHost(<CustomerPortal {...portalData} section={section} />),
			);
		},
	);

	it("open checkout drawer has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<CustomerPortal
					{...portalData}
					section="plans"
					checkoutPlanId="team"
				/>,
			),
		);
	});

	it("empty portal has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<CustomerPortal
					customer={{ name: "Lee", email: "lee@example.com" }}
					title="Account"
				/>,
			),
		);
	});

	it.each([
		[
			"trialing, cancels at period end",
			{ status: "trialing", cancelAtPeriodEnd: true },
		],
		["canceled", { status: "canceled" }],
		[
			"yearly past due",
			{ status: "past_due", interval: "year", trialEndsOn: "x" },
		],
	] as const)("subscription %s has no violations", async (_, overrides) => {
		await expectNoAxeViolations(
			await renderHost(
				<CustomerPortal
					{...portalData}
					subscription={{ ...subscription, ...overrides }}
					onResumeSubscription={noop}
				/>,
			),
		);
	});
});

const invoices = [
	{
		id: "in_1",
		number: "INV-0001",
		date: "Jun 1, 2026",
		dueDate: "Jun 15, 2026",
		amount: "KES 4,500.00",
		status: "open" as const,
	},
	{
		id: "in_2",
		number: "INV-0002",
		date: "May 1, 2026",
		amount: "KES 2,000.00",
		status: "paid" as const,
	},
];

const invoiceDocument = {
	number: "INV-0001",
	status: "overdue" as const,
	issuedOn: "Jun 1, 2026",
	dueOn: "Jun 15, 2026",
	billedTo: { name: "Acme Ltd", email: "billing@acme.test" },
	lines: [
		{ label: "Pro plan", quantity: 1, amount: "KES 4,000.00" },
		{ label: "Extra seats", quantity: 2, amount: "KES 1,000.00" },
	],
	subtotal: "KES 5,000.00",
	discount: { label: "Launch discount", amount: "−KES 500.00" },
	total: "KES 4,500.00",
	amountDue: "KES 4,500.00",
};

describe("Invoice accessibility", () => {
	it("interactive list with a selected row and custom labels has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<InvoiceList
					invoices={invoices}
					selectedId="in_1"
					onSelect={noop}
					labels={{ caption: "Billing history" }}
					statusLabels={{ open: "Due" }}
				/>,
			),
		);
	});

	it("read-only list has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(<InvoiceList invoices={invoices} />),
		);
	});

	it("empty list has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(<InvoiceList invoices={[]} emptyLabel="No invoices" />),
		);
	});

	it("payable invoice with download, discount and quantities has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<InvoiceDetail
					invoice={invoiceDocument}
					merchant={{ name: "Senly", logo: "S" }}
					onPay={noop}
					onDownload={noop}
				/>,
			),
		);
	});

	it("paid invoice without quantities, subtotal or due date has no violations", async () => {
		await expectNoAxeViolations(
			await renderHost(
				<InvoiceDetail
					invoice={{
						number: "INV-0002",
						status: "paid",
						issuedOn: "May 1, 2026",
						billedTo: { name: "Acme Ltd" },
						lines: [{ label: "Pro plan", amount: "KES 2,000.00" }],
						total: "KES 2,000.00",
						amountDue: "KES 0.00",
					}}
					merchant={{ name: "Senly" }}
				/>,
			),
		);
	});
});

const meters = [
	{ id: "api", name: "API calls", used: 8_600, limit: 10_000, unit: "calls" },
	{ id: "sms", name: "SMS", used: 120, limit: 1_000, unit: "messages" },
	{ id: "storage", name: "Storage", used: 3, unit: "GB" },
];

const alertsValue = {
	rules: {
		api: { thresholds: [50, 80], custom: 85, stopAtLimit: true },
	},
	channels: ["email" as const],
};

const alertStates: Array<[string, UsageAlertsProps]> = [
	[
		"rules, reached thresholds and a save footer",
		{ meters, value: alertsValue, onSave: noop },
	],
	[
		"without channels, custom thresholds or stop-at-limit",
		{
			meters,
			channels: [],
			allowCustom: false,
			allowStopAtLimit: false,
			presets: [25, 50, 100],
		},
	],
	[
		"no channel selected",
		{ meters, value: { rules: {}, channels: [] }, onSave: noop },
	],
	["no limited meters", { meters: meters.slice(2) }],
];

describe("UsageAlerts accessibility", () => {
	it.each(alertStates)("%s has no violations", async (_, props) => {
		await expectNoAxeViolations(await renderHost(<UsageAlerts {...props} />));
	});
});
