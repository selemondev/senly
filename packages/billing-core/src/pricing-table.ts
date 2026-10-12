export type PricingInterval = "monthly" | "yearly";

export type PricingPlan<Node = string> = {
	id: string;
	name: string;
	description?: string;
	price: { monthly: Node | number; yearly?: Node | number };
	features: string[];
	badge?: string;
	highlighted?: boolean;
	ctaLabel?: string;
};

export const PRICING_TABLE_DEFAULTS = {
	monthlyLabel: "Monthly",
	yearlyLabel: "Yearly",
	intervalLabel: "Billing interval",
	ctaLabel: "Get started",
	currentPlanLabel: "Current plan",
	perMonthLabel: "/ month",
	perYearLabel: "/ year",
} as const;

/** The grid never lays out more than three columns. */
export function pricingColumns(planCount: number): number {
	return Math.min(Math.max(planCount, 1), 3);
}

export function hasYearlyPricing<Node>(
	plans: readonly PricingPlan<Node>[],
): boolean {
	return plans.some((plan) => plan.price.yearly != null);
}

export type PlanPrice<Node> =
	| { kind: "number"; value: number; yearly: boolean; hasYearly: boolean }
	| {
			kind: "node";
			monthly: Node | number;
			yearlyAmount: Node | number | undefined;
			yearly: boolean;
	  };

/**
 * Numeric prices roll in one line between intervals; anything else
 * renders a static line per interval and cross-fades.
 */
export function planPrice<Node>(
	plan: PricingPlan<Node>,
	interval: PricingInterval,
): PlanPrice<Node> {
	const { monthly, yearly: yearlyAmount } = plan.price;
	const yearly = interval === "yearly" && yearlyAmount != null;
	if (
		typeof monthly === "number" &&
		(yearlyAmount == null || typeof yearlyAmount === "number")
	) {
		return {
			kind: "number",
			value:
				yearly && typeof yearlyAmount === "number" ? yearlyAmount : monthly,
			yearly,
			hasYearly: yearlyAmount != null,
		};
	}
	return { kind: "node", monthly, yearlyAmount, yearly };
}
