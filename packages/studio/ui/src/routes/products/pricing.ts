import type {
	BillingInterval,
	PriceSummary,
} from "../../../../src/lanes/domain/contract";
import { formatMoneyCompact } from "../../lib/domain-format";

const INTERVAL_UNITS: Record<BillingInterval, [string, string]> = {
	DAY: ["day", "days"],
	WEEK: ["week", "weeks"],
	MONTH: ["month", "months"],
	YEAR: ["year", "years"],
};

const MODEL_NAMES = { TIERED: "Tiered", VOLUME: "Volume" } as const;

export const perInterval = (
	price: Pick<PriceSummary, "billingInterval" | "billingIntervalCount">,
): string | null => {
	if (price.billingInterval === null) return null;
	const [one, many] = INTERVAL_UNITS[price.billingInterval];
	const count = price.billingIntervalCount ?? 1;
	return count === 1 ? one : `${count} ${many}`;
};

export const pricingText = (
	price: Pick<
		PriceSummary,
		| "unitAmount"
		| "currency"
		| "type"
		| "model"
		| "billingInterval"
		| "billingIntervalCount"
	>,
	tierCount: number | null,
): string | null => {
	if (price.model === "TIERED" || price.model === "VOLUME") {
		const name = MODEL_NAMES[price.model];
		if (tierCount === null) return name;
		return `${name} · ${tierCount} ${tierCount === 1 ? "tier" : "tiers"}`;
	}
	if (price.unitAmount === null) return null;
	const amount = formatMoneyCompact(price.unitAmount, price.currency);
	if (price.type === "METERED") return `Metered · ${amount} per unit`;
	const interval = price.type === "RECURRING" ? perInterval(price) : null;
	return interval === null ? amount : `${amount} / ${interval}`;
};

export const productPricingText = (product: {
	priceCount: number;
	defaultPrice: Parameters<typeof pricingText>[0] | null;
	defaultPriceTierCount: number | null;
}): string | null => {
	if (product.priceCount > 1) return `${product.priceCount} prices`;
	if (product.defaultPrice === null) return null;
	return pricingText(product.defaultPrice, product.defaultPriceTierCount);
};

export const intervalText = (
	price: Pick<
		PriceSummary,
		"type" | "billingInterval" | "billingIntervalCount"
	>,
): string | null => {
	if (price.type === "ONE_TIME") return "One-time";
	if (price.billingInterval === null) return null;
	const count = price.billingIntervalCount ?? 1;
	if (count === 1) {
		return {
			DAY: "Daily",
			WEEK: "Weekly",
			MONTH: "Monthly",
			YEAR: "Yearly",
		}[price.billingInterval];
	}
	return `Every ${perInterval(price)}`;
};
