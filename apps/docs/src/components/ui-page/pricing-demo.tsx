"use client";

import {
	PricingTable,
	type AnimatedNumberFormat,
	type PricingPlan,
} from "@senly/react";

const KES_FORMAT: AnimatedNumberFormat = {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
};

const PLANS: PricingPlan[] = [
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

const ignore = () => {};

export function PricingDemo() {
	return (
		<div className="mx-auto w-full max-w-5xl px-2 pb-2">
			<PricingTable
				plans={PLANS}
				format={KES_FORMAT}
				locales="en-KE"
				defaultInterval="yearly"
				yearlyBadge="2 months free"
				currentPlanId="starter"
				onSelect={ignore}
			/>
		</div>
	);
}
