"use client";

import {
	Checkout,
	CustomerPortal,
	InvoiceDetail,
	PricingTable,
	UsageChart,
	UsageMeters,
	type AnimatedNumberFormat,
	type CheckoutStatus,
	type CustomerPortalSection,
} from "@senly/react";
import { useEffect, useState } from "react";

import { Section } from "./kit/section";
import { Showcase, type ShowcaseView } from "./kit/showcase";
import { usePrefersReducedMotion } from "./kit/use-playback";

const ignore = () => {};

const KES_FORMAT: AnimatedNumberFormat = {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
};

/** Applies LAUNCH20, removes it, applies it again, then pays; loops while the Checkout row is open. */
const CHECKOUT_STEPS: readonly {
	status: CheckoutStatus;
	discounted: boolean;
	ms: number;
}[] = [
	{ status: "idle", discounted: true, ms: 1600 },
	{ status: "idle", discounted: false, ms: 1600 },
	{ status: "idle", discounted: true, ms: 1600 },
	{ status: "processing", discounted: true, ms: 2200 },
	{ status: "succeeded", discounted: true, ms: 3200 },
];

function CheckoutDemo({ open }: { open: boolean }) {
	const reduced = usePrefersReducedMotion();
	const [step, setStep] = useState(0);
	const cycling = open && !reduced;

	useEffect(() => {
		setStep(0);
	}, [open]);

	useEffect(() => {
		if (!cycling) return;
		const timer = window.setTimeout(
			() => setStep((value) => (value + 1) % CHECKOUT_STEPS.length),
			CHECKOUT_STEPS[step]!.ms,
		);
		return () => window.clearTimeout(timer);
	}, [cycling, step]);

	const current = CHECKOUT_STEPS[cycling ? step : 0]!;
	const total = current.discounted ? 2800 : 3500;

	return (
		<Checkout
			merchant={{ name: "Acme" }}
			product={{ name: "Acme Pro" }}
			price={2500}
			priceNote="per month"
			items={[
				{ name: "Acme Pro", description: "Monthly plan", amount: 2500 },
				{ name: "Extra seat", quantity: 2, amount: 1000 },
			]}
			summary={[
				{ label: "Subtotal", value: 3500 },
				{ label: "Taxes", value: 0 },
				{ label: "Total due today", value: total, emphasis: true },
			]}
			discount={
				current.discounted ? { code: "LAUNCH20", amount: -700 } : undefined
			}
			onApplyDiscount={ignore}
			onRemoveDiscount={ignore}
			total={total}
			format={KES_FORMAT}
			locales="en-KE"
			status={current.status}
			defaultEmail="ada@acme.dev"
			defaultFirstName="Amani"
			defaultLastName="Otieno"
			defaultPhoneNumber="0712 345 678"
			allowBusiness
			onPay={ignore}
			reference="ACME-7F3K2Q"
			onContinue={ignore}
			terms="By paying you agree to Acme's terms."
		/>
	);
}

const PLANS = [
	{
		id: "starter",
		name: "Starter",
		description: "For your first customers.",
		price: { monthly: 1000, yearly: 10000 },
		features: [
			"Hosted checkout",
			"Invoices and receipts",
			"Mobile money payments",
			"Up to 100 customers",
			"Email support",
		],
	},
	{
		id: "pro",
		name: "Pro",
		description: "For teams billing every month.",
		price: { monthly: 2500, yearly: 25000 },
		features: [
			"Everything in Starter",
			"Usage-based pricing",
			"Customer portal",
			"Up to 1,000 customers",
			"Discount codes",
		],
		badge: "Most popular",
		highlighted: true,
	},
	{
		id: "scale",
		name: "Scale",
		description: "For high volume teams.",
		price: { monthly: 7500, yearly: 75000 },
		features: [
			"Everything in Pro",
			"Agent payments",
			"Unlimited customers",
			"Custom invoice branding",
			"Priority support",
		],
	},
];

const INVOICES = [
	{
		id: "inv_47",
		number: "ACME-0047",
		date: "Oct 1",
		dueDate: "Oct 15",
		amount: "KES 1,000",
		status: "open" as const,
	},
	{
		id: "inv_46",
		number: "ACME-0046",
		date: "Sep 1",
		dueDate: "Sep 15",
		amount: "KES 1,500",
		status: "overdue" as const,
	},
	{
		id: "inv_45",
		number: "ACME-0045",
		date: "Aug 1",
		dueDate: "Aug 15",
		amount: "KES 1,000",
		status: "paid" as const,
	},
	{
		id: "inv_44",
		number: "ACME-0044",
		date: "Jul 14",
		dueDate: "Jul 28",
		amount: "KES 500",
		status: "void" as const,
	},
	{
		id: "inv_43",
		number: "ACME-0043",
		date: "Jul 1",
		dueDate: "Jul 15",
		amount: "KES 1,000",
		status: "paid" as const,
	},
	{
		id: "inv_42",
		number: "ACME-0042",
		date: "Jun 1",
		dueDate: "Jun 15",
		amount: "KES 1,000",
		status: "paid" as const,
	},
];

const CORE_FEATURES = [
	"Hosted checkout",
	"Invoices and receipts",
	"Mobile money payments",
	"Email support",
];
const GROWTH_FEATURES = [
	"Usage-based pricing",
	"Customer portal",
	"Discount codes",
];

/** Full feature lists so the portal's plan comparison has one row per feature. */
const PORTAL_FEATURES: Record<string, string[]> = {
	starter: CORE_FEATURES,
	pro: [...CORE_FEATURES, ...GROWTH_FEATURES],
	scale: [
		...CORE_FEATURES,
		...GROWTH_FEATURES,
		"Agent payments",
		"Custom invoice branding",
		"Priority support",
	],
};

const PORTAL_PLANS = PLANS.map((plan) => ({
	...plan,
	features: PORTAL_FEATURES[plan.id] ?? plan.features,
}));

const METERS = [
	{ id: "calls", name: "API calls", used: 48210, limit: 100000, unit: "calls" },
	{ id: "seats", name: "Seats", used: 8, limit: 10, unit: "seats" },
	{ id: "storage", name: "Storage", used: 32, limit: 50, unit: "GB" },
];

type PortalStep = { section: CustomerPortalSection; plan: string | null };

/** Overview, then Plans, then the Pro checkout drawer, then back, looping while the row is open. */
const PORTAL_STEPS: readonly (PortalStep & { ms: number })[] = [
	{ section: "overview", plan: null, ms: 1600 },
	{ section: "plans", plan: null, ms: 1400 },
	{ section: "plans", plan: "pro", ms: 2400 },
	{ section: "plans", plan: null, ms: 800 },
];

function PortalDemo({ open }: { open: boolean }) {
	const reduced = usePrefersReducedMotion();
	const [step, setStep] = useState(0);
	const [touched, setTouched] = useState(false);
	const [manual, setManual] = useState<PortalStep>(PORTAL_STEPS[0]!);
	const cycling = open && !reduced && !touched;

	useEffect(() => {
		setStep(0);
		setTouched(false);
		setManual(PORTAL_STEPS[0]!);
	}, [open]);

	useEffect(() => {
		if (!cycling) return;
		const timer = window.setTimeout(
			() => setStep((value) => (value + 1) % PORTAL_STEPS.length),
			PORTAL_STEPS[step]!.ms,
		);
		return () => window.clearTimeout(timer);
	}, [cycling, step]);

	const shown = cycling ? PORTAL_STEPS[step]! : manual;
	const take = (next: Partial<PortalStep>) => {
		setTouched(true);
		setManual({ ...shown, ...next });
	};

	return (
		<CustomerPortal
			onPointerDown={() => setTouched(true)}
			customer={{ name: "Ada Lovelace", email: "ada@acme.dev" }}
			subscription={{
				planName: "Starter",
				status: "active",
				amount: 1000,
				interval: "month",
				renewsOn: "Nov 1, 2026",
			}}
			upcomingInvoice={{
				date: "Nov 1, 2026",
				amount: 1500,
				lines: [
					{ label: "Starter plan", amount: 1000 },
					{ label: "Extra seats (2)", amount: 500 },
				],
			}}
			paymentMethods={[
				{
					id: "pm_1",
					label: "Mobile money",
					detail: "0712 ••• 678",
					isDefault: true,
				},
				{ id: "pm_2", label: "Mobile money", detail: "0733 ••• 214" },
			]}
			billingDetails={{
				name: "Acme Ltd",
				email: "billing@acme.dev",
				phone: "0712 345 678",
				address: "4 Riverside Drive",
			}}
			plans={PORTAL_PLANS}
			plansNote="Changes apply right away. Unused time is credited to your next invoice."
			usage={METERS}
			usagePeriod="Oct 1 to Oct 31"
			usageHistory={{
				data: USAGE,
				series: [{ key: "calls", label: "API calls" }],
			}}
			usageCharges={480}
			invoices={INVOICES}
			invoiceSummary={{ paidThisYear: 12500, outstanding: 2500 }}
			format={KES_FORMAT}
			locales="en-KE"
			section={shown.section}
			onSectionChange={(section) => take({ section })}
			checkoutPlanId={shown.plan}
			onCheckoutPlanIdChange={(plan) => take({ plan })}
			onSubscribe={ignore}
			onCancelSubscription={ignore}
			onUpdatePaymentMethod={ignore}
			onMakeDefaultPaymentMethod={ignore}
			onRemovePaymentMethod={ignore}
			onEditBillingDetails={ignore}
			onViewInvoice={ignore}
			onPayInvoice={ignore}
		/>
	);
}

const USAGE = [
	{ date: "Sep 28", calls: 4100 },
	{ date: "Sep 29", calls: 5200 },
	{ date: "Sep 30", calls: 4800 },
	{ date: "Oct 1", calls: 6900 },
	{ date: "Oct 2", calls: 7400 },
	{ date: "Oct 3", calls: 8800 },
	{ date: "Oct 4", calls: 11000 },
];

const VIEWS: readonly ShowcaseView[] = [
	{
		id: "checkout",
		label: "Checkout",
		description:
			"A two-pane checkout: an order summary beside a form that takes an email and phone number, waits for approval and confirms the payment.",
		items: ["<Checkout />"],
		cardClassName: "w-[min(45rem,100%)]",
		render: (open) => <CheckoutDemo open={open} />,
	},
	{
		id: "pricing",
		label: "Pricing table",
		description:
			"Your plans side by side, with a monthly or yearly switch and one button to start.",
		items: ["<PricingTable />"],
		cardClassName: "w-full lg:w-[min(50rem,96%)]",
		render: () => (
			<PricingTable
				plans={PLANS}
				format={KES_FORMAT}
				locales="en-KE"
				defaultInterval="yearly"
				currentPlanId="starter"
				yearlyBadge="2 months free"
				onSelect={ignore}
			/>
		),
	},
	{
		id: "portal",
		label: "Customer portal",
		description:
			"Customers change their plan, update how they pay and find past invoices on their own.",
		items: ["<CustomerPortal />"],
		cardClassName: "w-[min(56.25rem,100%)] lg:w-[88%]",
		render: (open) => <PortalDemo open={open} />,
	},
	{
		id: "invoices",
		label: "Invoices",
		description:
			"Clear invoices your customers can read, pay and download, plus a list of every one.",
		items: ["<InvoiceDetail />", "<InvoiceList />"],
		cardClassName: "w-[min(36rem,100%)]",
		render: () => (
			<InvoiceDetail
				merchant={{ name: "Acme" }}
				invoice={{
					number: "ACME-0042",
					status: "open",
					issuedOn: "Oct 1, 2026",
					dueOn: "Oct 15, 2026",
					billedTo: { name: "Ada Lovelace", email: "ada@acme.dev" },
					lines: [
						{ label: "Pro plan", quantity: 1, amount: "KES 2,500" },
						{ label: "Extra seats", quantity: 2, amount: "KES 1,000" },
					],
					total: "KES 3,500",
					amountDue: "KES 3,500",
				}}
				onPay={ignore}
				onDownload={ignore}
			/>
		),
	},
	{
		id: "usage",
		label: "Usage",
		description:
			"Meters and charts that show customers what they used and what is left this period.",
		items: ["<UsageMeters />", "<UsageChart />"],
		cardClassName: "w-[min(36rem,100%)] lg:w-[min(48rem,96%)]",
		render: () => (
			<div className="grid items-start gap-3 lg:grid-cols-2">
				<UsageMeters period="Resets Nov 1" meters={METERS} />
				<UsageChart
					title="API calls"
					data={USAGE}
					series={[{ key: "calls", label: "API calls" }]}
					total="48,210"
				/>
			</div>
		),
	},
];

export function ComponentsShowcase() {
	return (
		<Section
			id="components"
			wide
			label="Components"
			title="Billing screens, ready to ship"
			lede="Drop-in React components for checkout, pricing, the customer portal, invoices and usage. They pick up your brand and work in light and dark."
			action={{ label: "Read the quickstart", href: "/docs" }}
			compose={(header) => (
				<Showcase
					header={header}
					views={VIEWS}
					stageClassName="px-1 py-6 lg:min-h-[40rem] lg:py-20 lg:[mask-composite:intersect] lg:[mask-image:linear-gradient(to_right,transparent,#000_6%,#000_94%,transparent),linear-gradient(to_bottom,transparent,#000_4rem,#000_calc(100%_-_4rem),transparent)]"
					neighbourClassName="max-lg:hidden"
					columnsClassName="lg:grid-cols-[minmax(0,28fr)_minmax(0,72fr)]"
				/>
			)}
		/>
	);
}
