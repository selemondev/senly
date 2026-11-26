import { ApiError } from "@senly/errors";

import { MAX_STACKED_DISCOUNTS_LIMIT } from "@/core/discounts/stack-limit";
import type { DbDiscount } from "@/core/types/db/schema/db";
import type { SenlyOptions } from "@/core/types/init";
import { discountValue, floorShareOfAmount } from "@/core/utils/basis-points";

export const DISCOUNT_STACKING_MODES = ["add", "largest"] as const;

export type DiscountStackingMode = (typeof DISCOUNT_STACKING_MODES)[number];

export type DiscountStackingConfig = {
	maxStacked: number;
	stacking: DiscountStackingMode;
};

export const validateDiscountStacking = (
	input: SenlyOptions["discounts"],
): string | null => {
	if (
		input?.maxStacked !== undefined &&
		(!Number.isInteger(input.maxStacked) ||
			input.maxStacked < 1 ||
			input.maxStacked > MAX_STACKED_DISCOUNTS_LIMIT)
	) {
		return `discounts.maxStacked must be a whole number from 1 to ${MAX_STACKED_DISCOUNTS_LIMIT}`;
	}
	if (
		input?.stacking !== undefined &&
		!DISCOUNT_STACKING_MODES.includes(input.stacking)
	) {
		return `discounts.stacking must be "add" or "largest"`;
	}
	return null;
};

export const resolveDiscountStacking = (
	options: Pick<SenlyOptions, "discounts">,
): DiscountStackingConfig => ({
	maxStacked: options.discounts?.maxStacked ?? 1,
	stacking: options.discounts?.stacking ?? "add",
});

export const refuseDiscountsPastLimit = (
	discountIds: readonly string[],
	config: DiscountStackingConfig,
	param: string,
): void => {
	if (new Set(discountIds).size !== discountIds.length) {
		throw new ApiError(
			"Each discount can appear only once in the list",
			"DISCOUNT_DUPLICATE",
			400,
			{ param },
		);
	}
	if (discountIds.length > config.maxStacked) {
		throw new ApiError(
			config.maxStacked === 1
				? "Only one discount can apply at a time"
				: `At most ${config.maxStacked} discounts can apply at the same time`,
			"DISCOUNT_STACK_LIMIT_EXCEEDED",
			422,
			{ param, max_stacked: config.maxStacked },
		);
	}
};

export const calculateDiscountAmount = (
	discount:
		| DbDiscount
		| {
				type: string;
				value?: number;
				percent_off?: number | null;
				amount_off?: number | null;
				percent_basis_points?: number | null;
				maximum_discount_amount: number | null;
		  },
	base: number,
): number => {
	if (base <= 0) return 0;
	const raw =
		discount.type === "PERCENTAGE"
			? floorShareOfAmount(base, discountValue(discount))
			: discountValue(discount);
	const capped = discount.maximum_discount_amount
		? Math.min(raw, discount.maximum_discount_amount)
		: raw;
	return Math.max(0, Math.min(capped, base));
};

export const allocateByAmount = (
	amounts: readonly number[],
	total: number,
): number[] => {
	const base = amounts.reduce((sum, amount) => sum + amount, 0);
	const applied = Math.max(0, Math.min(total, base));
	const weights = amounts.map((amount) =>
		amount > 0 && base > 0 ? applied * amount : 0,
	);
	const allocated = weights.map((weight) => Math.floor(weight / base) || 0);
	let unallocated =
		applied - allocated.reduce((sum, amount) => sum + amount, 0);
	const byRemainder = weights
		.flatMap((weight, index) => {
			const remainder = base > 0 ? weight % base : 0;
			return remainder > 0 ? [{ index, remainder }] : [];
		})
		.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
	for (const entry of byRemainder) {
		if (unallocated <= 0) break;
		allocated[entry.index] = (allocated[entry.index] ?? 0) + 1;
		unallocated -= 1;
	}
	return allocated;
};

type StackableDiscount = Parameters<typeof calculateDiscountAmount>[0];

export type DiscountStackCandidate<D extends StackableDiscount> = {
	discount: D;
	eligible: readonly boolean[];
	maxAmount?: number;
};

export type AppliedStackedDiscount<D extends StackableDiscount> = {
	discount: D;
	amount: number;
	lineAmounts: number[];
};

export type DiscountStack<D extends StackableDiscount> = {
	applied: AppliedStackedDiscount<D>[];
	lineDiscounts: number[];
	lineDiscountedBy: (D | null)[];
	total: number;
};

export const stackDiscounts = <D extends StackableDiscount>(
	lines: readonly { amount: number; discountable: boolean }[],
	candidates: readonly DiscountStackCandidate<D>[],
	mode: DiscountStackingMode,
): DiscountStack<D> => {
	const remaining = lines.map((line) =>
		line.discountable && line.amount > 0 ? line.amount : 0,
	);
	const evaluate = (
		candidate: DiscountStackCandidate<D>,
		available: readonly number[],
	): AppliedStackedDiscount<D> => {
		const eligibleAmounts = available.map((amount, index) =>
			candidate.eligible[index] ? amount : 0,
		);
		const base = eligibleAmounts.reduce((sum, amount) => sum + amount, 0);
		const calculated = calculateDiscountAmount(candidate.discount, base);
		const amount =
			candidate.maxAmount === undefined
				? calculated
				: Math.max(0, Math.min(calculated, candidate.maxAmount));
		return {
			discount: candidate.discount,
			amount,
			lineAmounts: allocateByAmount(eligibleAmounts, amount),
		};
	};

	const applied: AppliedStackedDiscount<D>[] = [];
	if (mode === "largest") {
		let best: AppliedStackedDiscount<D> | null = null;
		for (const candidate of candidates) {
			const result = evaluate(candidate, remaining);
			if (result.amount > (best?.amount ?? 0)) best = result;
		}
		if (best) applied.push(best);
	} else {
		const left = [...remaining];
		for (const candidate of candidates) {
			const result = evaluate(candidate, left);
			if (result.amount <= 0) continue;
			result.lineAmounts.forEach((amount, index) => {
				left[index] = (left[index] ?? 0) - amount;
			});
			applied.push(result);
		}
	}

	const lineDiscounts = lines.map((_, index) =>
		applied.reduce((sum, entry) => sum + (entry.lineAmounts[index] ?? 0), 0),
	);
	const lineDiscountedBy = lines.map((line, index) => {
		if (!line.discountable) return null;
		for (const entry of applied) {
			const candidate = candidates.find(
				(item) => item.discount === entry.discount,
			);
			if (candidate?.eligible[index]) return entry.discount;
		}
		return null;
	});
	return {
		applied,
		lineDiscounts,
		lineDiscountedBy,
		total: applied.reduce((sum, entry) => sum + entry.amount, 0),
	};
};
