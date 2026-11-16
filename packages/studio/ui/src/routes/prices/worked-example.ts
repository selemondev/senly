import type {
	PriceFull,
	PriceTier,
} from "../../../../src/lanes/domain/contract";

export type ExampleStep = {
	id: string;
	range: string;
	units: number;
	unitAmount: number;
	flatAmount: number;
	amount: number;
};

export type WorkedExample =
	| { kind: "priced"; quantity: number; steps: ExampleStep[]; total: number }
	| { kind: "uncovered"; quantity: number };

const COUNT = new Intl.NumberFormat("en-US");

const orderedTiers = (tiers: ReadonlyArray<PriceTier>): PriceTier[] =>
	[...tiers].sort(
		(a, b) =>
			(a.upTo ?? Number.POSITIVE_INFINITY) -
			(b.upTo ?? Number.POSITIVE_INFINITY),
	);

const rangeLabel = (from: number, upTo: number | null): string =>
	upTo === null
		? `${COUNT.format(from)} and above`
		: `${COUNT.format(from)}–${COUNT.format(upTo)}`;

export const exampleSupported = (
	price: Pick<PriceFull, "model" | "transformQuantity">,
): boolean =>
	price.model === "TIERED" ||
	price.model === "VOLUME" ||
	(price.model === "PACKAGE" && price.transformQuantity.divideBy !== null);

export const defaultExampleQuantity = (
	price: Pick<PriceFull, "model" | "transformQuantity">,
	tiers: ReadonlyArray<PriceTier>,
): number => {
	if (price.model === "PACKAGE") {
		return (price.transformQuantity.divideBy ?? 1) + 1;
	}
	const [first] = orderedTiers(tiers);
	return first?.upTo === null || first === undefined ? 1 : first.upTo + 1;
};

const packageExample = (
	price: Pick<PriceFull, "unitAmount" | "transformQuantity">,
	quantity: number,
): WorkedExample => {
	const { divideBy, round } = price.transformQuantity;
	const size = divideBy ?? 1;
	const divided = quantity / size;
	const packages = round === "DOWN" ? Math.floor(divided) : Math.ceil(divided);
	const unitAmount = price.unitAmount ?? 0;
	const amount = packages * unitAmount;
	return {
		kind: "priced",
		quantity,
		steps: [
			{
				id: "packages",
				range: `${COUNT.format(packages)} ${packages === 1 ? "package" : "packages"} of ${COUNT.format(size)}`,
				units: packages,
				unitAmount,
				flatAmount: 0,
				amount,
			},
		],
		total: amount,
	};
};

const volumeExample = (
	tiers: ReadonlyArray<PriceTier>,
	quantity: number,
): WorkedExample => {
	const ordered = orderedTiers(tiers);
	const index = ordered.findIndex(
		(tier) => tier.upTo === null || quantity <= tier.upTo,
	);
	const tier = ordered[index];
	if (tier === undefined) return { kind: "uncovered", quantity };
	const from = index === 0 ? 1 : (ordered[index - 1]?.upTo ?? 0) + 1;
	const amount = tier.unitAmount * quantity + tier.flatAmount;
	return {
		kind: "priced",
		quantity,
		steps: [
			{
				id: String(tier.upTo),
				range: rangeLabel(from, tier.upTo),
				units: quantity,
				unitAmount: tier.unitAmount,
				flatAmount: tier.flatAmount,
				amount,
			},
		],
		total: amount,
	};
};

const graduatedExample = (
	tiers: ReadonlyArray<PriceTier>,
	quantity: number,
): WorkedExample => {
	const steps: ExampleStep[] = [];
	let previousLimit = 0;
	let remaining = quantity;
	for (const tier of orderedTiers(tiers)) {
		if (remaining === 0) break;
		const capacity = tier.upTo === null ? remaining : tier.upTo - previousLimit;
		const units = Math.min(remaining, capacity);
		if (units > 0) {
			steps.push({
				id: String(tier.upTo),
				range: rangeLabel(previousLimit + 1, tier.upTo),
				units,
				unitAmount: tier.unitAmount,
				flatAmount: tier.flatAmount,
				amount: tier.unitAmount * units + tier.flatAmount,
			});
			remaining -= units;
		}
		if (tier.upTo !== null) previousLimit = tier.upTo;
	}
	if (remaining > 0) return { kind: "uncovered", quantity };
	return {
		kind: "priced",
		quantity,
		steps,
		total: steps.reduce((sum, step) => sum + step.amount, 0),
	};
};

export const workedExample = (
	price: Pick<PriceFull, "model" | "unitAmount" | "transformQuantity">,
	tiers: ReadonlyArray<PriceTier>,
	quantity: number,
): WorkedExample | null => {
	if (!Number.isSafeInteger(quantity) || quantity < 1) return null;
	if (price.model === "PACKAGE") {
		return price.transformQuantity.divideBy === null
			? null
			: packageExample(price, quantity);
	}
	if (price.model === "VOLUME") return volumeExample(tiers, quantity);
	if (price.model === "TIERED") return graduatedExample(tiers, quantity);
	return null;
};
