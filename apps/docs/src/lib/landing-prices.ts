import type { Example } from "./regional-examples";

export type LandingCurrency = Example["currency"];

const prices = {
	USD: { plan: 2_000, seat: 400, call: 1, limit: 150_000 },
	KES: { plan: 250_000, seat: 50_000, call: 5, limit: 20_000_000 },
	NGN: { plan: 2_000_000, seat: 400_000, call: 50, limit: 200_000_000 },
	GBP: { plan: 1_600, seat: 300, call: 1, limit: 120_000 },
	INR: { plan: 160_000, seat: 30_000, call: 2, limit: 12_000_000 },
	EUR: { plan: 1_800, seat: 400, call: 1, limit: 140_000 },
} satisfies Record<
	LandingCurrency,
	{ plan: number; seat: number; call: number; limit: number }
>;

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function landingPrices(currency: LandingCurrency) {
	const { plan, seat, call, limit } = prices[currency];
	const label = (minor: number) => currency + " " + number.format(minor / 100);
	const format = {
		style: "currency",
		currency,
		currencyDisplay: "code",
		maximumFractionDigits: 0,
	} as const;
	const cents = {
		...format,
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	};
	const seats = seat * 2;
	const subtotal = plan + seats;
	const discount = subtotal / 5;
	return {
		currency,
		plan,
		seat,
		seats,
		call,
		limit,
		label,
		format,
		cents,
		subtotal,
		discount,
		pricing: {
			starter: { monthly: seats / 100, yearly: seats / 10 },
			pro: { monthly: plan / 100, yearly: plan / 10 },
			scale: { monthly: (3 * plan) / 100, yearly: (3 * plan) / 10 },
		},
	};
}

export function landingLabels(currency: LandingCurrency) {
	const { plan, seat, label } = landingPrices(currency);
	return {
		plan: label(plan),
		discounted: label((plan * 4) / 5),
		credits: label(seat),
		email: label((seat * 3) / 5),
		payment: currency === "KES" ? "Mobile money" : "Card",
	};
}

export function billingExamples(currency: LandingCurrency) {
	const primary = landingPrices(currency);
	const other = landingPrices(currency === "USD" ? "EUR" : "USD");
	return {
		planCurrency: currency,
		alternateCurrency: other.currency,
		perCall: String(primary.call),
		alternateCall: String(other.call),
		travelLimit: String(primary.limit),
		alternateLimit: String(other.limit),
	};
}
