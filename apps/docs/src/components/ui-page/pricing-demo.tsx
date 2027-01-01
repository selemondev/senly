"use client";

import { PricingTable, type PricingPlan } from "@senly/react";
import { useState } from "react";

import { landingPrices, type LandingCurrency } from "../../lib/landing-prices";
import { useExampleCurrency } from "../docs/example-currency";

const BASE_PLANS = [
	{
		id: "starter",
		name: "Starter",
		description: "For your first customers.",
		features: [
			"Hosted checkout",
			"Invoices and receipts",
			"Mobile money and stablecoins",
			"Up to 100 customers",
			"Email support",
		],
	},
	{
		id: "pro",
		name: "Pro",
		description: "For teams billing every month.",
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
		features: [
			"Everything in Pro",
			"Agent payments",
			"Unlimited customers",
			"Custom invoice branding",
			"Priority support",
		],
	},
] satisfies (Omit<PricingPlan, "price"> & {
	id: "starter" | "pro" | "scale";
})[];

const ignore = () => {};

export function PricingDemo() {
	const primary = useExampleCurrency("KES");
	const [currency, setCurrency] = useState<LandingCurrency>(primary);
	const alternate = primary === "USD" ? "EUR" : "USD";
	const { format, pricing } = landingPrices(currency);
	const plans = BASE_PLANS.map((plan) => ({
		...plan,
		price: pricing[plan.id],
	}));

	return (
		<div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-3 px-2 pb-2">
			<div
				role="group"
				aria-label="Currency"
				className="inline-grid grid-cols-2 rounded-[calc(var(--senly-radius-control,0.375rem)+0.1875rem)] bg-[var(--senly-color-muted)] p-[0.1875rem] shadow-[inset_0_0_0_1px_var(--senly-color-border)]"
			>
				{(
					[
						{ id: primary, label: primary },
						{
							id: alternate,
							label: alternate === "USD" ? "USD · USDC" : alternate,
						},
					] as const
				).map((option) => {
					const active = currency === option.id;
					return (
						<button
							key={option.id}
							type="button"
							aria-pressed={active}
							onClick={() => setCurrency(option.id)}
							className="h-[1.625rem] cursor-pointer rounded-[var(--senly-radius-control,0.375rem)] px-3 text-[var(--senly-text-base,0.8125rem)] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--senly-color-ring)]"
							style={{
								backgroundColor: active
									? "var(--senly-color-card)"
									: "transparent",
								color: active
									? "var(--senly-color-foreground)"
									: "var(--senly-color-muted-foreground)",
								boxShadow: active
									? "0 0 0 1px var(--senly-color-border)"
									: undefined,
							}}
						>
							{option.label}
						</button>
					);
				})}
			</div>
			<PricingTable
				plans={plans}
				format={format}
				locales="en-US"
				defaultInterval="yearly"
				yearlyBadge="2 months free"
				currentPlanId="starter"
				onSelect={ignore}
			/>
		</div>
	);
}
