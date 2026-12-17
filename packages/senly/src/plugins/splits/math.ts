import { ApiError } from "@senly/errors";

import { splitsErrors } from "./errors";
import type {
	SplitBalance,
	SplitCurrency,
	SplitLedgerEntry,
	SplitPayout,
	SplitRefundPolicy,
	SplitShareInput,
} from "./types";

const BASIS_POINTS_TOTAL = 10_000;
const DEFAULT_PAYOUT_STEP = 100;
const RELEASE_KEY_PREFIX = "release:";

const validationError = (message: string): ApiError =>
	new ApiError(message, "VALIDATION_ERROR", 400);

const requireSafeInteger = (value: number, label: string): void => {
	if (!Number.isSafeInteger(value)) {
		throw validationError(`${label} must be a safe integer; got ${value}.`);
	}
};

const requireNonNegativeInteger = (value: number, label: string): void => {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw validationError(
			`${label} must be a non-negative safe integer; got ${value}.`,
		);
	}
};

const requirePositiveInteger = (value: number, label: string): void => {
	if (!Number.isSafeInteger(value) || value <= 0) {
		throw validationError(
			`${label} must be a positive safe integer; got ${value}.`,
		);
	}
};

const integerFloorRatio = (
	numeratorA: number,
	numeratorB: number,
	denominator: number,
): number =>
	Number((BigInt(numeratorA) * BigInt(numeratorB)) / BigInt(denominator));

const distributeLargestRemainder = (
	total: number,
	denominator: number,
	weightedItems: readonly { index: number; weight: number }[],
): Map<number, number> => {
	const result = new Map<number, number>();
	if (weightedItems.length === 0 || total === 0 || denominator <= 0) {
		for (const item of weightedItems) {
			result.set(item.index, 0);
		}
		return result;
	}

	const totalBig = BigInt(total);
	const denomBig = BigInt(denominator);
	const computed: { index: number; remainder: bigint }[] = [];
	let allocated = 0;

	for (const item of weightedItems) {
		const product = totalBig * BigInt(item.weight);
		const floorShare = Number(product / denomBig);
		result.set(item.index, floorShare);
		allocated += floorShare;
		computed.push({
			index: item.index,
			remainder: product % denomBig,
		});
	}

	const leftover = total - allocated;
	computed.sort((a, b) => {
		if (b.remainder !== a.remainder) {
			return b.remainder > a.remainder ? 1 : -1;
		}
		return a.index - b.index;
	});

	for (let i = 0; i < leftover; i += 1) {
		const target = computed[i];
		if (!target) break;
		result.set(target.index, (result.get(target.index) ?? 0) + 1);
	}

	return result;
};

export const validateRuleShares = (
	shares: readonly SplitShareInput[],
): void => {
	if (shares.length === 0) {
		throw validationError("Split rule shares must contain at least one share.");
	}

	const seenRecipients = new Set<string>();
	let totalBasisPoints = 0;

	for (let index = 0; index < shares.length; index += 1) {
		const share = shares[index];
		if (!share) continue;

		if (share.recipientId.trim().length === 0) {
			throw validationError(
				`shares[${index}].recipientId must be a non-empty string.`,
			);
		}

		if (seenRecipients.has(share.recipientId)) {
			throw validationError(
				`Duplicate recipientId in split rule shares: ${share.recipientId}.`,
			);
		}
		seenRecipients.add(share.recipientId);

		const hasBasisPoints =
			"basisPoints" in share && share.basisPoints !== undefined;
		const hasFixedAmount =
			"fixedAmount" in share && share.fixedAmount !== undefined;

		if (hasBasisPoints === hasFixedAmount) {
			throw validationError(
				`shares[${index}] must specify exactly one of basisPoints or fixedAmount.`,
			);
		}

		if ("basisPoints" in share && share.basisPoints !== undefined) {
			if (!Number.isSafeInteger(share.basisPoints) || share.basisPoints < 1) {
				throw validationError(
					`shares[${index}].basisPoints must be an integer between 1 and ${BASIS_POINTS_TOTAL}.`,
				);
			}
			if (share.basisPoints > BASIS_POINTS_TOTAL) {
				throw splitsErrors.sharesExceedTotal();
			}
			totalBasisPoints += share.basisPoints;
			if (totalBasisPoints > BASIS_POINTS_TOTAL) {
				throw splitsErrors.sharesExceedTotal();
			}
		} else if ("fixedAmount" in share && share.fixedAmount !== undefined) {
			requirePositiveInteger(share.fixedAmount, `shares[${index}].fixedAmount`);
		}
	}
};

export const prorateLineBase = (
	lineBase: number,
	paidAmount: number,
	invoiceTotal: number,
): number => {
	requireNonNegativeInteger(lineBase, "lineBase");
	requireNonNegativeInteger(paidAmount, "paidAmount");
	requireNonNegativeInteger(invoiceTotal, "invoiceTotal");

	if (lineBase === 0 || paidAmount === 0 || invoiceTotal === 0) {
		return 0;
	}
	if (paidAmount >= invoiceTotal) {
		return lineBase;
	}
	return integerFloorRatio(lineBase, paidAmount, invoiceTotal);
};

export const calculateSplitAllocations = (
	baseAmount: number,
	shares: readonly SplitShareInput[],
): Array<{ recipientId: string; amount: number }> => {
	requireNonNegativeInteger(baseAmount, "baseAmount");
	validateRuleShares(shares);

	const fixedItems: { index: number; weight: number }[] = [];
	const basisItems: { index: number; weight: number }[] = [];
	let sumFixed = 0;
	let sumBasisPoints = 0;

	for (let index = 0; index < shares.length; index += 1) {
		const share = shares[index];
		if (!share) continue;
		if ("fixedAmount" in share && share.fixedAmount !== undefined) {
			fixedItems.push({ index, weight: share.fixedAmount });
			sumFixed += share.fixedAmount;
		} else if ("basisPoints" in share && share.basisPoints !== undefined) {
			basisItems.push({ index, weight: share.basisPoints });
			sumBasisPoints += share.basisPoints;
		}
	}

	if (baseAmount === 0) {
		return shares.map((share) => ({
			recipientId: share.recipientId,
			amount: 0,
		}));
	}

	const allocations = Array.from({ length: shares.length }, () => 0);

	if (sumFixed > baseAmount) {
		const scaledFixed = distributeLargestRemainder(
			baseAmount,
			sumFixed,
			fixedItems,
		);
		for (const [index, amount] of scaledFixed.entries()) {
			allocations[index] = amount;
		}
	} else {
		for (const item of fixedItems) {
			allocations[item.index] = item.weight;
		}

		const remaining = baseAmount - sumFixed;
		if (remaining > 0 && basisItems.length > 0) {
			if (sumBasisPoints === BASIS_POINTS_TOTAL) {
				const distributedBasis = distributeLargestRemainder(
					remaining,
					BASIS_POINTS_TOTAL,
					basisItems,
				);
				for (const [index, amount] of distributedBasis.entries()) {
					allocations[index] = amount;
				}
			} else {
				for (const item of basisItems) {
					allocations[item.index] = integerFloorRatio(
						remaining,
						item.weight,
						BASIS_POINTS_TOTAL,
					);
				}
			}
		}
	}

	return shares.map((share, index) => ({
		recipientId: share.recipientId,
		amount: allocations[index] ?? 0,
	}));
};

export const computeSplitBalance = (input: {
	recipientId: string;
	currency: SplitCurrency;
	entries: readonly (Pick<
		SplitLedgerEntry,
		"id" | "kind" | "amount" | "paymentIntentId" | "availableAt"
	> & { idempotencyKey?: string | null })[];
	payouts: readonly Pick<SplitPayout, "status" | "grossAmount" | "netAmount">[];
	now: Date;
}): SplitBalance => {
	const nowMs = input.now.getTime();
	if (Number.isNaN(nowMs)) {
		throw validationError("now must be a valid Date timestamp.");
	}
	const releasedAllocationIds = new Set<string>();
	const releasedPaymentIntentsWithoutKey = new Set<string>();

	for (const entry of input.entries) {
		if (entry.kind !== "allocation_released") continue;
		if (entry.idempotencyKey?.startsWith(RELEASE_KEY_PREFIX)) {
			releasedAllocationIds.add(
				entry.idempotencyKey.slice(RELEASE_KEY_PREFIX.length),
			);
		} else if (entry.paymentIntentId !== null) {
			releasedPaymentIntentsWithoutKey.add(entry.paymentIntentId);
		}
	}

	let available = 0;
	const pendingCreditByPi = new Map<string, number>();
	const releasedCreditByPi = new Map<string, number>();
	const pendingRefundByPi = new Map<string, number>();

	for (const entry of input.entries) {
		switch (entry.kind) {
			case "allocation_credit": {
				const isReleasedByMarker =
					releasedAllocationIds.has(entry.id) ||
					(entry.paymentIntentId !== null &&
						releasedPaymentIntentsWithoutKey.has(entry.paymentIntentId));
				let availableMs: number | null = null;
				if (entry.availableAt !== null) {
					availableMs = new Date(entry.availableAt).getTime();
					if (Number.isNaN(availableMs)) {
						throw validationError(
							`Ledger entry '${entry.id}' has an invalid availableAt timestamp.`,
						);
					}
				}
				const isPending =
					availableMs !== null && availableMs > nowMs && !isReleasedByMarker;

				if (isPending) {
					const piKey = entry.paymentIntentId ?? "";
					pendingCreditByPi.set(
						piKey,
						(pendingCreditByPi.get(piKey) ?? 0) + entry.amount,
					);
				} else {
					available += entry.amount;
					if (entry.paymentIntentId !== null) {
						releasedCreditByPi.set(
							entry.paymentIntentId,
							(releasedCreditByPi.get(entry.paymentIntentId) ?? 0) +
								entry.amount,
						);
					}
				}
				break;
			}
			case "pending_refund_debit": {
				if (entry.paymentIntentId === null) {
					available += entry.amount;
				} else {
					pendingRefundByPi.set(
						entry.paymentIntentId,
						(pendingRefundByPi.get(entry.paymentIntentId) ?? 0) + entry.amount,
					);
				}
				break;
			}
			case "refund_debit":
			case "payout_reserved":
			case "payout_released": {
				available += entry.amount;
				break;
			}
			case "allocation_released":
			case "payout_settled": {
				break;
			}
		}
	}

	let pending = 0;
	for (const [piKey, pendingCredit] of pendingCreditByPi.entries()) {
		const pendingRefund = pendingRefundByPi.get(piKey) ?? 0;
		const netPending = pendingCredit + pendingRefund;
		if (netPending >= 0) {
			pending += netPending;
		} else if (piKey !== "") {
			const releasedCredit = releasedCreditByPi.get(piKey) ?? 0;
			available += Math.max(-releasedCredit, netPending);
		}
	}
	for (const [piKey, pendingRefund] of pendingRefundByPi.entries()) {
		if (!pendingCreditByPi.has(piKey)) {
			available += pendingRefund;
		}
	}

	let reserved = 0;
	let paidTotal = 0;
	for (const payout of input.payouts) {
		if (payout.status === "pending" || payout.status === "processing") {
			reserved += payout.grossAmount;
		} else if (payout.status === "succeeded") {
			paidTotal += payout.netAmount;
		}
	}

	return {
		recipientId: input.recipientId,
		currency: input.currency,
		pending,
		available,
		reserved,
		paidTotal,
	};
};

export const planSplitPayoutAmount = (input: {
	available: number;
	feeAmount: number;
	minimumPayout: number;
	explicitAmount?: number;
	step?: number;
}): { grossAmount: number; feeAmount: number; netAmount: number } | null => {
	requireSafeInteger(input.available, "available");
	requireNonNegativeInteger(input.feeAmount, "feeAmount");
	requirePositiveInteger(input.minimumPayout, "minimumPayout");

	const step = input.step ?? DEFAULT_PAYOUT_STEP;
	requirePositiveInteger(step, "step");

	if (input.explicitAmount === undefined) {
		const maxNet =
			Math.floor((input.available - input.feeAmount) / step) * step;
		if (maxNet < input.minimumPayout || maxNet <= 0) {
			return null;
		}
		return {
			grossAmount: maxNet + input.feeAmount,
			feeAmount: input.feeAmount,
			netAmount: maxNet,
		};
	}

	const grossAmount = input.explicitAmount;
	requirePositiveInteger(grossAmount, "explicitAmount");

	if (grossAmount > input.available) {
		throw splitsErrors.insufficientAvailableBalance();
	}

	const netAmount = grossAmount - input.feeAmount;
	if (netAmount < input.minimumPayout) {
		throw splitsErrors.belowMinimumPayout();
	}

	if (netAmount % step !== 0) {
		throw validationError(
			`Split payout net amount must be a multiple of ${step} minor units; got ${netAmount}.`,
		);
	}

	return {
		grossAmount,
		feeAmount: input.feeAmount,
		netAmount,
	};
};

export const calculateRefundOffsets = (input: {
	originalPaymentAmount: number;
	refundAmount: number;
	previousRefundAmount?: number;
	recipients: readonly {
		recipientId: string;
		originalCredit: number;
		alreadyRefunded: number;
		pendingCredit: number;
		availableBalance: number;
		refundPolicy: SplitRefundPolicy;
	}[];
}): Array<{
	recipientId: string;
	pendingOffset: number;
	availableOffset: number;
	resultingAvailable: number;
}> => {
	requirePositiveInteger(input.originalPaymentAmount, "originalPaymentAmount");
	requireNonNegativeInteger(input.refundAmount, "refundAmount");

	return input.recipients.map((recipient) => {
		requireNonNegativeInteger(recipient.originalCredit, "originalCredit");
		requireNonNegativeInteger(recipient.alreadyRefunded, "alreadyRefunded");
		requireNonNegativeInteger(recipient.pendingCredit, "pendingCredit");
		requireSafeInteger(recipient.availableBalance, "availableBalance");

		const remainingRefundable = Math.max(
			0,
			recipient.originalCredit - recipient.alreadyRefunded,
		);
		// Round the cumulative entitlement once. A previous unpaid_only shortfall
		// belongs to the platform and must not be collected from later sales.
		const previous = input.previousRefundAmount ?? 0;
		requireNonNegativeInteger(previous, "previousRefundAmount");
		const before = Math.min(previous, input.originalPaymentAmount);
		const after =
			before +
			Math.min(input.refundAmount, input.originalPaymentAmount - before);
		const proportional =
			integerFloorRatio(
				recipient.originalCredit,
				after,
				input.originalPaymentAmount,
			) -
			integerFloorRatio(
				recipient.originalCredit,
				before,
				input.originalPaymentAmount,
			);
		const targetOffset = Math.min(proportional, remainingRefundable);
		const pendingOffset = Math.min(targetOffset, recipient.pendingCredit);
		const remainder = targetOffset - pendingOffset;

		const availableOffset =
			recipient.refundPolicy === "carry_negative"
				? remainder
				: Math.min(remainder, Math.max(0, recipient.availableBalance));

		const resultingAvailable = recipient.availableBalance - availableOffset;

		return {
			recipientId: recipient.recipientId,
			pendingOffset,
			availableOffset,
			resultingAvailable,
		};
	});
};
