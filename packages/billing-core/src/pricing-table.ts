export type PricingInterval = "monthly" | "yearly";

export type PricingPlan<Node = string> = {
	id: string;
	name: string;
	description?: string;
	/** Numbers render formatted with a "/ month" or "/ year" period; any other node renders as given. */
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

/** Column count for the pricing grid. */
export function pricingColumns(planCount: number): number {
	if (planCount === 4) return 4;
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

const isNumber = <Node>(value: Node | number): value is number =>
	Number.isFinite(value) ||
	Number.isNaN(value) ||
	value === Number.POSITIVE_INFINITY ||
	value === Number.NEGATIVE_INFINITY;

/** Numeric prices roll between intervals; other prices cross-fade. */
export function planPrice<Node>(
	plan: PricingPlan<Node>,
	interval: PricingInterval,
): PlanPrice<Node> {
	const { monthly, yearly: yearlyAmount } = plan.price;
	const yearly = interval === "yearly" && yearlyAmount != null;
	if (isNumber(monthly) && (yearlyAmount == null || isNumber(yearlyAmount))) {
		return {
			kind: "number",
			value: yearly && isNumber(yearlyAmount) ? yearlyAmount : monthly,
			yearly,
			hasYearly: yearlyAmount != null,
		};
	}
	return { kind: "node", monthly, yearlyAmount, yearly };
}

/** Whether the amount shows a "/ month" or "/ year" period; only numbers do. */
export function showsPricePeriod<Node>(amount: Node | number): boolean {
	return isNumber(amount);
}
