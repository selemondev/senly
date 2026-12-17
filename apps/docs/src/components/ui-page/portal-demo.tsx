"use client";

import {
	CustomerPortal,
	MpesaLogo,
	type AnimatedNumberFormat,
	type CustomerPortalPaymentMethod,
	type CustomerPortalSubscription,
	type PricingInterval,
} from "@senly/react";
import { useState } from "react";

const ignore = () => {};

const KES_FORMAT: AnimatedNumberFormat = {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
};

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

const PLANS = [
	{
		id: "starter",
		name: "Starter",
		description: "For your first customers.",
		price: { monthly: 1000, yearly: 10000 },
		features: CORE_FEATURES,
	},
	{
		id: "pro",
		name: "Pro",
		description: "For teams billing every month.",
		price: { monthly: 2500, yearly: 25000 },
		features: [...CORE_FEATURES, ...GROWTH_FEATURES],
		badge: "Most popular",
		highlighted: true,
	},
	{
		id: "scale",
		name: "Scale",
		description: "For high volume teams.",
		price: { monthly: 7500, yearly: 75000 },
		features: [
			...CORE_FEATURES,
			...GROWTH_FEATURES,
			"Agent payments",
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
		amount: "KES 1,000 / 8 USDC",
		status: "open" as const,
	},
	{
		id: "inv_46",
		number: "ACME-0046",
		date: "Sep 1",
		dueDate: "Sep 15",
		amount: "KES 1,500 / 12 USDC",
		status: "paid" as const,
	},
	{
		id: "inv_45",
		number: "ACME-0045",
		date: "Aug 1",
		dueDate: "Aug 15",
		amount: "KES 1,000 / 8 USDC",
		status: "paid" as const,
	},
	{
		id: "inv_44",
		number: "ACME-0044",
		date: "Jul 1",
		dueDate: "Jul 15",
		amount: "KES 1,000 / 8 USDC",
		status: "paid" as const,
	},
	{
		id: "inv_43",
		number: "ACME-0043",
		date: "Jun 1",
		dueDate: "Jun 15",
		amount: "KES 1,000 / 8 USDC",
		status: "paid" as const,
	},
	{
		id: "inv_42",
		number: "ACME-0042",
		date: "May 1",
		dueDate: "May 15",
		amount: "KES 1,000 / 8 USDC",
		status: "paid" as const,
	},
];

const METERS = [
	{ id: "calls", name: "API calls", used: 48210, limit: 100000, unit: "calls" },
	{ id: "seats", name: "Seats", used: 8, limit: 10, unit: "seats" },
	{ id: "storage", name: "Storage", used: 32, limit: 50, unit: "GB" },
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

const INITIAL_METHODS: CustomerPortalPaymentMethod[] = [
	{
		id: "pm_1",
		network: { label: "M-Pesa", logo: <MpesaLogo /> },
		detail: "0722 ••• 214",
		isDefault: true,
	},
	{
		id: "pm_2",
		network: { label: "M-Pesa", logo: <MpesaLogo /> },
		detail: "0712 ••• 678",
	},
];

const INITIAL_SUBSCRIPTION: CustomerPortalSubscription = {
	planName: "Starter",
	status: "active",
	amount: 1000,
	interval: "month",
	renewsOn: "Nov 1, 2026",
};

const ACCESS = {
	licenseKeys: [
		{
			id: "lk_1",
			name: "SDK Pro License",
			key: "SNLY-PRO-••••-9A4F",
			copyValue: "SNLY-PRO-83K2-9A4F",
			activations: 2,
			activationLimit: 5,
		},
	],
	communities: [
		{
			id: "com_1",
			provider: "github" as const,
			name: "acme/private-sdk",
			detail: "Repository access granted",
			account: "@adalovelace",
		},
	],
};

export function PortalDemo() {
	const [methods, setMethods] = useState(INITIAL_METHODS);
	const [subscription, setSubscription] = useState(INITIAL_SUBSCRIPTION);
	const [checkoutPlanId, setCheckoutPlanId] = useState<string | null>(null);

	const subscribe = (planId: string, interval: PricingInterval) => {
		const plan = PLANS.find((candidate) => candidate.id === planId);
		if (!plan) return;
		const yearly = interval === "yearly";
		setSubscription({
			...INITIAL_SUBSCRIPTION,
			planName: plan.name,
			amount: yearly ? plan.price.yearly : plan.price.monthly,
			interval: yearly ? "year" : "month",
		});
		setCheckoutPlanId(null);
	};

	return (
		<CustomerPortal
			className="w-full [--senly-portal-height:37.875rem]"
			customer={{ name: "Ada Lovelace", email: "ada@acme.dev" }}
			subscription={subscription}
			upcomingInvoice={{
				date: "Nov 1, 2026",
				amount: 1500,
				lines: [
					{
						label: `${subscription.planName} plan`,
						amount: subscription.amount,
					},
					{ label: "Extra seats (2)", amount: 500 },
				],
			}}
			paymentMethods={methods}
			billingDetails={{
				name: "Acme Ltd",
				email: "billing@acme.dev",
				phone: "0712 345 678",
				address: "4 Riverside Drive",
			}}
			plans={PLANS}
			plansNote="Changes apply right away. Unused time is credited to your next invoice."
			usage={METERS}
			usagePeriod="Oct 1 to Oct 31"
			usageHistory={{
				data: USAGE,
				series: [{ key: "calls", label: "API calls" }],
			}}
			usageCharges={480}
			access={ACCESS}
			invoices={INVOICES}
			invoiceSummary={{ paidThisYear: 12500, paidCount: 9, outstanding: 1000 }}
			format={KES_FORMAT}
			locales="en-KE"
			defaultSection="overview"
			checkoutPlanId={checkoutPlanId}
			onCheckoutPlanIdChange={setCheckoutPlanId}
			onSubscribe={subscribe}
			onCancelSubscription={() =>
				setSubscription((current) => ({ ...current, cancelAtPeriodEnd: true }))
			}
			onResumeSubscription={() =>
				setSubscription((current) => ({ ...current, cancelAtPeriodEnd: false }))
			}
			onUpdatePaymentMethod={ignore}
			onAddPaymentMethod={ignore}
			onMakeDefaultPaymentMethod={(id) =>
				setMethods((current) =>
					current.map((method) => ({ ...method, isDefault: method.id === id })),
				)
			}
			onRemovePaymentMethod={(id) =>
				setMethods((current) => current.filter((method) => method.id !== id))
			}
			onEditBillingDetails={ignore}
			onViewInvoice={ignore}
		/>
	);
}
