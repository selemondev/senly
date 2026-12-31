import { packageQuantity } from "@senly/shared";

import { type MeteredCoverage } from "@/core/db/adapters/internal/billing-thresholds";
import type { ResolvedTiers } from "@/core/prices/currency-options";
import type { DbPrice, DbUsageRecord } from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";

export const exactUsageAmount = (value: number, subject: string): number => {
	if (!Number.isSafeInteger(value)) {
		throw new Error(
			`${subject} ${value} is above ${Number.MAX_SAFE_INTEGER} and cannot be billed exactly`,
		);
	}
	return value;
};

const roundedMean = (values: readonly number[]): number => {
	if (values.length === 0) return 0;
	let sum = 0n;
	for (const value of values) sum += BigInt(value);
	const count = BigInt(values.length);
	return Number((2n * sum + count) / (2n * count));
};

export type MeteredLineAmount = {
	quantity: number;
	unitAmount: number;
	amount: number;
};

export const unitLineAmount = (
	price: DbPrice,
	rawQuantity: number,
	unitAmount: number,
): MeteredLineAmount => {
	if (price.model === "PACKAGE" && !price.transform_quantity_divide_by) {
		throw new Error(`PACKAGE price ${price.id} has no package size`);
	}
	const quantity = packageQuantity(
		rawQuantity,
		price.transform_quantity_divide_by,
		price.transform_quantity_round,
	);
	return {
		quantity,
		unitAmount,
		amount: exactUsageAmount(
			unitAmount * quantity,
			`Price ${price.id} line amount`,
		),
	};
};

export const meteredLineAmount = (
	price: DbPrice,
	rawQuantity: number,
	tiers: ResolvedTiers | undefined,
): MeteredLineAmount => {
	const unitAmount = exactUsageAmount(price.unit_amount ?? 0, "Unit amount");
	if (price.model === "PER_UNIT" || price.model === "PACKAGE") {
		return unitLineAmount(price, rawQuantity, unitAmount);
	}
	const quantity = packageQuantity(
		rawQuantity,
		price.transform_quantity_divide_by,
		price.transform_quantity_round,
	);
	if (quantity === 0 && price.model !== "TIERED" && price.model !== "VOLUME") {
		return { quantity: 0, unitAmount, amount: 0 };
	}

	if (price.model === "FLAT") {
		return { quantity: 1, unitAmount, amount: unitAmount };
	}

	if (!tiers?.length || tiers.at(-1)?.up_to !== null) {
		throw new Error(`Price ${price.id} has incomplete tiers`);
	}
	if (quantity === 0) {
		const first = tiers[0];
		return {
			quantity: 0,
			unitAmount: price.model === "VOLUME" ? (first?.unit_amount ?? 0) : 0,
			amount: first?.flat_amount ?? 0,
		};
	}
	if (price.model === "VOLUME") {
		const tier = tiers.find(
			(candidate) => candidate.up_to === null || quantity <= candidate.up_to,
		);
		if (!tier) throw new Error(`Price ${price.id} has no volume tier`);
		return {
			quantity,
			unitAmount: tier.unit_amount,
			amount: exactUsageAmount(
				tier.unit_amount * quantity + tier.flat_amount,
				`Price ${price.id} line amount`,
			),
		};
	}

	let previousLimit = 0;
	let remaining = quantity;
	let amount = 0;
	for (const tier of tiers) {
		if (remaining === 0) break;
		const capacity =
			tier.up_to === null ? remaining : tier.up_to - previousLimit;
		const units = Math.min(remaining, capacity);
		if (units > 0) {
			amount += tier.unit_amount * units + tier.flat_amount;
			remaining -= units;
		}
		if (tier.up_to !== null) previousLimit = tier.up_to;
	}
	if (remaining > 0) throw new Error(`Price ${price.id} has incomplete tiers`);
	return {
		quantity,
		unitAmount: 0,
		amount: exactUsageAmount(amount, `Price ${price.id} line amount`),
	};
};

export const meteredRemainder = (
	price: DbPrice,
	tiers: ResolvedTiers | undefined,
	covered: MeteredCoverage,
	newUsage: number,
	credits: number,
): MeteredLineAmount => {
	const cumulative = meteredLineAmount(
		price,
		Math.max(
			0,
			exactInteger(
				BigInt(exactInteger(covered.usage)) +
					BigInt(exactInteger(newUsage)) -
					BigInt(exactInteger(covered.credited)) -
					BigInt(exactInteger(credits)),
			),
		),
		tiers,
	);
	if (covered.usage === 0 && covered.amount === 0) return cumulative;
	const billed = meteredLineAmount(
		price,
		Math.max(0, covered.usage - covered.credited),
		tiers,
	);
	return {
		quantity: Math.max(0, cumulative.quantity - billed.quantity),
		unitAmount: cumulative.unitAmount,
		amount: Math.max(0, cumulative.amount - covered.amount),
	};
};

export const carriesLastEverReading = (
	price: DbPrice | null | undefined,
): boolean =>
	price?.usage_aggregation === "LAST_EVER" &&
	price.type !== "METERED" &&
	(price.model === "TIERED" || price.model === "VOLUME");

export const aggregateUsageRecords = (
	aggregation: string | null,
	records: DbUsageRecord[],
): number => {
	switch (aggregation) {
		case "COUNT":
			return records.length;
		case "MAX":
			return records.reduce(
				(maximum, record) => Math.max(maximum, record.quantity),
				0,
			);
		case "MIN":
			return records.reduce(
				(minimum, record) => Math.min(minimum, record.quantity),
				records[0]?.quantity ?? 0,
			);
		case "AVG":
			return roundedMean(records.map((record) => record.quantity));
		case "LAST_DURING_PERIOD":
		case "LAST_EVER":
			return records[records.length - 1]?.quantity ?? 0;
		default:
			return exactUsageAmount(
				records.reduce((sum, record) => sum + record.quantity, 0),
				"Usage record total",
			);
	}
};
