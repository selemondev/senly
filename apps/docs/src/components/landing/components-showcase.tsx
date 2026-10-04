"use client";

import {
	Checkout,
	CustomerPortal,
	InvoiceDetail,
	PricingTable,
	UsageChart,
	UsageMeters,
	type CheckoutStatus,
} from "@senly/react";
import { useEffect, useState } from "react";

import { Section } from "./kit/section";
import { Showcase, type ShowcaseView } from "./kit/showcase";
import { usePrefersReducedMotion } from "./kit/use-playback";

/** Stands in for every amount: the landing never shows prices or currency. */
function Amount({ width = "w-14" }: { width?: string }) {
	return (
		<span
			aria-hidden="true"
			className={`inline-block h-2.5 ${width} rounded-full bg-current/15 align-middle`}
		/>
	);
}

const ignore = () => {};

/** Idle, then processing, then succeeded, looping while the Checkout row is open. */
const CHECKOUT_STEPS: readonly { status: CheckoutStatus; ms: number }[] = [
	{ status: "idle", ms: 2200 },
	{ status: "processing", ms: 2200 },
	{ status: "succeeded", ms: 3200 },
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

	return (
		<Checkout
			merchant={{ name: "Acme" }}
			title="Acme Pro"
			description="Billed monthly. Cancel anytime."
			lineItems={[
				{ label: "Pro plan", detail: "Monthly", amount: <Amount /> },
				{ label: "Extra seats", detail: "2 seats", amount: <Amount /> },
			]}
			total={<Amount width="w-16" />}
			status={cycling ? CHECKOUT_STEPS[step]!.status : "idle"}
			defaultPhoneNumber="0712 345 678"
			onPay={ignore}
			reference="ACME-7F3K2Q"
			onContinue={ignore}
		/>
	);
}

const PLANS = [
	{
		id: "starter",
		name: "Starter",
		description: "For side projects and first customers.",
		price: { monthly: <Amount />, yearly: <Amount /> },
		features: ["Hosted checkout", "Invoices and receipts", "Email support"],
	},
	{
		id: "pro",
		name: "Pro",
		description: "For teams billing every month.",
		price: { monthly: <Amount />, yearly: <Amount /> },
		features: [
			"Everything in Starter",
			"Usage-based pricing",
			"Customer portal",
		],
		badge: "Popular",
		highlighted: true,
	},
	{
		id: "scale",
		name: "Scale",
		description: "For high volume and custom terms.",
		price: { monthly: <Amount />, yearly: <Amount /> },
		features: ["Everything in Pro", "Agent payments", "Priority support"],
	},
];

const INVOICES = [
	{
		id: "inv_42",
		number: "ACME-0042",
		date: "Oct 1, 2026",
		amount: <Amount />,
		status: "paid" as const,
	},
	{
		id: "inv_41",
		number: "ACME-0041",
		date: "Sep 1, 2026",
		amount: <Amount />,
		status: "paid" as const,
	},
];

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
			"A payment form that takes a phone number, waits for approval and confirms the payment.",
		items: ["<Checkout />"],
		cardClassName: "w-[min(26.25rem,100%)]",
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
				defaultInterval="yearly"
				currentPlanId="starter"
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
		cardClassName: "w-[min(36rem,100%)]",
		render: () => (
			<CustomerPortal
				customer={{ name: "Ada Lovelace", email: "ada@acme.dev" }}
				subscription={{
					planName: "Pro",
					status: "active",
					amount: <Amount />,
					interval: "month",
					renewsOn: "Nov 1, 2026",
				}}
				paymentMethod={{ label: "Mobile money", detail: "Ends in 678" }}
				invoices={INVOICES}
				onChangePlan={ignore}
				onCancelSubscription={ignore}
				onUpdatePaymentMethod={ignore}
				onViewInvoice={ignore}
			/>
		),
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
						{ label: "Pro plan", quantity: 1, amount: <Amount /> },
						{ label: "Extra seats", quantity: 2, amount: <Amount /> },
					],
					total: <Amount width="w-16" />,
					amountDue: <Amount width="w-16" />,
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
				<UsageMeters
					period="Resets Nov 1"
					meters={[
						{
							id: "calls",
							name: "API calls",
							used: 48210,
							limit: 100000,
							unit: "calls",
						},
						{ id: "seats", name: "Seats", used: 8, limit: 10, unit: "seats" },
						{ id: "storage", name: "Storage", used: 32, limit: 50, unit: "GB" },
					]}
				/>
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
				/>
			)}
		/>
	);
}
