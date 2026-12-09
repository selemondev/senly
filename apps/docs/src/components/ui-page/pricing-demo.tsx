"use client";

import {
	PricingTable,
	type AnimatedNumberFormat,
	type PricingPlan,
} from "@senly/react";
import { useState } from "react";

type DemoCurrency = "KES" | "USD";

const FORMATS: Record<
	DemoCurrency,
	{ format: AnimatedNumberFormat; locales: string }
> = {
	KES: {
		format: {
			style: "currency",
			currency: "KES",
			currencyDisplay: "code",
			maximumFractionDigits: 0,
		},
		locales: "en-KE",
	},
	USD: {
		format: {
			style: "currency",
			currency: "USD",
			currencyDisplay: "code",
			maximumFractionDigits: 0,
		},
		locales: "en-US",
	},
};

const BASE_PLANS: readonly (Omit<PricingPlan, "price"> & {
	prices: Record<DemoCurrency, { monthly: number; yearly: number }>;
})[] = [
	{
		id: "starter",
		name: "Starter",
		description: "For your first customers.",
		prices: {
			KES: { monthly: 1000, yearly: 10000 },
			USD: { monthly: 8, yearly: 80 },
		},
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
		prices: {
			KES: { monthly: 2500, yearly: 25000 },
			USD: { monthly: 20, yearly: 200 },
		},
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
		prices: {
			KES: { monthly: 7500, yearly: 75000 },
			USD: { monthly: 60, yearly: 600 },
		},
		features: [
			"Everything in Pro",
			"Agent payments",
			"Unlimited customers",
			"Custom invoice branding",
			"Priority support",
		],
	},
];

const PLANS_BY_CURRENCY: Record<DemoCurrency, PricingPlan[]> = {
	KES: BASE_PLANS.map(({ prices, ...plan }) => ({
		...plan,
		price: prices.KES,
	})),
	USD: BASE_PLANS.map(({ prices, ...plan }) => ({
		...plan,
		price: prices.USD,
	})),
};

const ignore = () => {};

export function PricingDemo() {
	const [currency, setCurrency] = useState<DemoCurrency>("KES");
	const { format, locales } = FORMATS[currency];

	return (
		<div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-3 px-2 pb-2">
			<div
				role="group"
				aria-label="Currency"
				className="inline-grid grid-cols-2 rounded-[calc(var(--senly-radius-control,0.375rem)+0.1875rem)] bg-[var(--senly-color-muted)] p-[0.1875rem] shadow-[inset_0_0_0_1px_var(--senly-color-border)]"
			>
				{(
					[
						{ id: "KES", label: "KES" },
						{ id: "USD", label: "USD · USDC" },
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
				plans={PLANS_BY_CURRENCY[currency]}
				format={format}
				locales={locales}
				defaultInterval="yearly"
				yearlyBadge="2 months free"
				currentPlanId="starter"
				onSelect={ignore}
			/>
		</div>
	);
}
