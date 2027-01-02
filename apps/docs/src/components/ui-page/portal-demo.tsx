"use client";

import {
	CustomerPortal,
	MpesaLogo,
	type CustomerPortalPaymentMethod,
	type CustomerPortalSubscription,
	type PricingInterval,
} from "@senly/react";
import { useMemo, useState } from "react";

import { useLandingPrices } from "../landing/use-landing-prices";

const ignore = () => {};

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

function portalData({
	pricing,
	label,
	seats,
	seat,
}: ReturnType<typeof useLandingPrices>) {
	const plans = [
		{
			id: "starter",
			name: "Starter",
			description: "For your first customers.",
			price: pricing.starter,
			features: CORE_FEATURES,
		},
		{
			id: "pro",
			name: "Pro",
			description: "For teams billing every month.",
			price: pricing.pro,
			features: [...CORE_FEATURES, ...GROWTH_FEATURES],
			badge: "Most popular",
			highlighted: true,
		},
		{
			id: "scale",
			name: "Scale",
			description: "For high volume teams.",
			price: pricing.scale,
			features: [
				...CORE_FEATURES,
				...GROWTH_FEATURES,
				"Agent payments",
				"Custom invoice branding",
				"Priority support",
			],
		},
	];

	const invoices = [
		{
			id: "inv_47",
			number: "ACME-0047",
			date: "Oct 1",
			dueDate: "Oct 15",
			amount: label(seats) + " / 8 USDC",
			status: "open" as const,
		},
		{
			id: "inv_46",
			number: "ACME-0046",
			date: "Sep 1",
			dueDate: "Sep 15",
			amount: label(seats + seat) + " / 12 USDC",
			status: "paid" as const,
		},
		{
			id: "inv_45",
			number: "ACME-0045",
			date: "Aug 1",
			dueDate: "Aug 15",
			amount: label(seats) + " / 8 USDC",
			status: "paid" as const,
		},
		{
			id: "inv_44",
			number: "ACME-0044",
			date: "Jul 1",
			dueDate: "Jul 15",
			amount: label(seats) + " / 8 USDC",
			status: "paid" as const,
		},
		{
			id: "inv_43",
			number: "ACME-0043",
			date: "Jun 1",
			dueDate: "Jun 15",
			amount: label(seats) + " / 8 USDC",
			status: "paid" as const,
		},
		{
			id: "inv_42",
			number: "ACME-0042",
			date: "May 1",
			dueDate: "May 15",
			amount: label(seats) + " / 8 USDC",
			status: "paid" as const,
		},
	];

	return { plans, invoices };
}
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

const MOBILE_METHODS: CustomerPortalPaymentMethod[] = [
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

const CARDS: CustomerPortalPaymentMethod[] = [
	{ id: "pm_1", label: "Visa", detail: "•••• 4214", isDefault: true },
	{ id: "pm_2", label: "Mastercard", detail: "•••• 5678" },
];

function starter(
	amount: number,
): CustomerPortalSubscription & { amount: number } {
	return {
		planName: "Starter",
		status: "active",
		amount,
		interval: "month",
		renewsOn: "Nov 1, 2026",
	};
}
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
	const prices = useLandingPrices("KES");
	const { currency, format, pricing, seat, plan } = prices;
	const { plans, invoices } = useMemo(() => portalData(prices), [prices]);
	const [methods, setMethods] = useState(
		currency === "KES" ? MOBILE_METHODS : CARDS,
	);
	const [subscription, setSubscription] = useState(() =>
		starter(pricing.starter.monthly),
	);
	const [checkoutPlanId, setCheckoutPlanId] = useState<string | null>(null);

	const subscribe = (planId: string, interval: PricingInterval) => {
		const plan = plans.find((candidate) => candidate.id === planId);
		if (!plan) return;
		const yearly = interval === "yearly";
		setSubscription({
			...subscription,
			cancelAtPeriodEnd: false,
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
				amount: subscription.amount + seat / 100,
				lines: [
					{
						label: `${subscription.planName} plan`,
						amount: subscription.amount,
					},
					{ label: "Extra seat", amount: seat / 100 },
				],
			}}
			paymentMethods={methods}
			billingDetails={{
				name: "Acme Ltd",
				email: "billing@acme.dev",
				phone: "0712 345 678",
				address: "4 Riverside Drive",
			}}
			plans={plans}
			plansNote="Changes apply right away. Unused time is credited to your next invoice."
			usage={METERS}
			usagePeriod="Oct 1 to Oct 31"
			usageHistory={{
				data: USAGE,
				series: [{ key: "calls", label: "API calls" }],
			}}
			usageCharges={seat / 100}
			access={ACCESS}
			invoices={invoices}
			invoiceSummary={{
				paidThisYear: (plan * 5) / 100,
				paidCount: 9,
				outstanding: pricing.starter.monthly,
			}}
			format={format}
			locales="en-US"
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
