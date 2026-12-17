import { SenlyError } from "@senly/errors";
import {
	type Currency,
	DEFAULT_CURRENCY,
	isCurrency,
	type Money,
} from "@senly/shared";
import * as z from "zod";

import type { Metadata } from "@/core/utils/metadata";

export type SplitCurrency = Currency;

export type SplitPayoutMode = "instant" | "manual";

export type SplitCalculationBase = "pre_tax" | "gross";

export type SplitRefundPolicy = "carry_negative" | "unpaid_only";

export type SplitRecipientStatus = "active" | "paused";

export type SplitDestination = {
	type: "mobile_money";
	phoneNumber: string;
};

export type SplitRuleScope =
	| { type: "account" }
	| { type: "product"; productId: string }
	| { type: "price"; priceId: string }
	| { type: "checkout_session"; checkoutSessionId: string }
	| { type: "payment_intent"; paymentIntentId: string };

export type SplitShareInput =
	| { recipientId: string; basisPoints: number }
	| { recipientId: string; fixedAmount: number };

export type SplitLedgerEntryKind =
	| "allocation_credit"
	| "allocation_released"
	| "pending_refund_debit"
	| "refund_debit"
	| "payout_reserved"
	| "payout_settled"
	| "payout_released";

export type SplitPayoutStatus =
	| "pending"
	| "processing"
	| "succeeded"
	| "failed";

export type SplitPayoutReviewReason =
	| "reconciliation_exhausted"
	| "stale_processing"
	| "callback_url_unavailable"
	| "late_success_after_failure";

export interface SplitPayoutReconcileResult {
	splitPayout: SplitPayout;
	action: "dispatched" | "reconcile_enqueued" | "already_settled";
}

export interface SplitsPluginOptions {
	defaultMode?: SplitPayoutMode;
	defaultBase?: SplitCalculationBase;
	defaultRefundPolicy?: SplitRefundPolicy;
	defaultReleaseDelayHours?: number;
	minimumPayout?: readonly Money<SplitCurrency>[];
	maxAmount?: readonly Money<SplitCurrency>[];
	dailyLimit?: readonly Money<SplitCurrency>[];
	payoutFee?: readonly Money<SplitCurrency>[];
}

export interface ResolvedSplitsOptions {
	defaultMode: SplitPayoutMode;
	defaultBase: SplitCalculationBase;
	defaultRefundPolicy: SplitRefundPolicy;
	defaultReleaseDelayHours: number;
	minimumPayout: readonly Money<SplitCurrency>[];
	maxAmount: readonly Money<SplitCurrency>[];
	dailyLimit: readonly Money<SplitCurrency>[];
	payoutFee: readonly Money<SplitCurrency>[];
}

export interface SplitRecipient {
	id: string;
	name: string;
	externalId: string | null;
	status: SplitRecipientStatus;
	destination: SplitDestination;
	mode: SplitPayoutMode;
	minimumPayout: readonly Money<SplitCurrency>[];
	payoutFee: readonly Money<SplitCurrency>[];
	metadata: Metadata;
	createdAt: string;
	updatedAt: string;
}

export interface SplitRule {
	id: string;
	scope: SplitRuleScope;
	currency: SplitCurrency;
	base: SplitCalculationBase;
	refundPolicy: SplitRefundPolicy;
	releaseDelayHours: number;
	shares: readonly SplitShareInput[];
	active: boolean;
	createdAt: string;
	archivedAt: string | null;
}

export interface SplitBalance {
	recipientId: string;
	currency: SplitCurrency;
	pending: number;
	available: number;
	reserved: number;
	paidTotal: number;
}

export interface SplitLedgerEntry {
	id: string;
	recipientId: string;
	currency: SplitCurrency;
	kind: SplitLedgerEntryKind;
	amount: number;
	ruleId: string | null;
	paymentIntentId: string | null;
	lineItemId: string | null;
	refundId: string | null;
	splitPayoutId: string | null;
	availableAt: string | null;
	createdAt: string;
}

export interface SplitPayout {
	id: string;
	recipientId: string;
	currency: SplitCurrency;
	grossAmount: number;
	feeAmount: number;
	netAmount: number;
	status: SplitPayoutStatus;
	providerTransactionId: string | null;
	retriedFromId: string | null;
	failureCode: string | null;
	retryable: boolean;
	createdAt: string;
	completedAt: string | null;
}

export interface SplitsClient {
	recipients: {
		create(input: {
			name: string;
			externalId?: string;
			destination: SplitDestination;
			mode?: SplitPayoutMode;
			minimumPayout?: readonly Money<SplitCurrency>[];
			payoutFee?: readonly Money<SplitCurrency>[];
			metadata?: Metadata;
		}): Promise<SplitRecipient>;
		retrieve(input: { recipientId: string }): Promise<SplitRecipient>;
		list(input?: {
			status?: SplitRecipientStatus;
			externalId?: string;
			limit?: number;
			cursor?: string;
		}): Promise<{ data: SplitRecipient[]; nextCursor: string | null }>;
		update(input: {
			recipientId: string;
			name?: string;
			destination?: SplitDestination;
			mode?: SplitPayoutMode;
			minimumPayout?: readonly Money<SplitCurrency>[];
			payoutFee?: readonly Money<SplitCurrency>[];
			metadata?: Metadata;
		}): Promise<SplitRecipient>;
		pause(input: { recipientId: string }): Promise<SplitRecipient>;
		resume(input: { recipientId: string }): Promise<SplitRecipient>;
	};
	rules: {
		create(input: {
			scope: SplitRuleScope;
			currency: SplitCurrency;
			shares: readonly SplitShareInput[];
			base?: SplitCalculationBase;
			refundPolicy?: SplitRefundPolicy;
			releaseDelayHours?: number;
		}): Promise<SplitRule>;
		retrieve(input: { ruleId: string }): Promise<SplitRule>;
		list(input?: {
			scopeType?: SplitRuleScope["type"];
			active?: boolean;
			limit?: number;
			cursor?: string;
		}): Promise<{ data: SplitRule[]; nextCursor: string | null }>;
		archive(input: { ruleId: string }): Promise<SplitRule>;
	};
	balances: {
		retrieve(input: {
			recipientId: string;
			currency: SplitCurrency;
		}): Promise<SplitBalance>;
		entries(input: {
			recipientId: string;
			currency?: SplitCurrency;
			limit?: number;
			cursor?: string;
		}): Promise<{ data: SplitLedgerEntry[]; nextCursor: string | null }>;
		releasePending(input: {
			recipientId: string;
			paymentIntentId: string;
		}): Promise<{ releasedAmount: number; currency: SplitCurrency }>;
	};
	payouts: {
		create(input: {
			recipientId: string;
			currency: SplitCurrency;
			amount?: number;
			idempotencyKey?: string;
		}): Promise<SplitPayout>;
		retrieve(input: { splitPayoutId: string }): Promise<SplitPayout>;
		list(input?: {
			recipientId?: string;
			status?: SplitPayoutStatus;
			limit?: number;
			cursor?: string;
		}): Promise<{ data: SplitPayout[]; nextCursor: string | null }>;
		retry(input: { splitPayoutId: string }): Promise<SplitPayout>;
		reconcile(input: {
			splitPayoutId: string;
		}): Promise<SplitPayoutReconcileResult>;
		resolve(input: {
			splitPayoutId: string;
			outcome: "succeeded" | "failed";
			providerTransactionId?: string;
			failureCode?: string;
			retryable?: boolean;
		}): Promise<SplitPayout>;
	};
}

export type SplitWebhookEvents = {
	"split.allocated": {
		paymentIntentId: string;
		currency: SplitCurrency;
		allocations: readonly {
			recipientId: string;
			ruleId: string;
			lineItemId: string | null;
			amount: number;
		}[];
	};
	"split.payout.created": { splitPayout: SplitPayout };
	"split.payout.succeeded": { splitPayout: SplitPayout };
	"split.payout.failed": { splitPayout: SplitPayout; retryable: boolean };
	"split.payout.review_required": {
		splitPayout: SplitPayout;
		reason: SplitPayoutReviewReason;
	};
	"split.refund_offset": {
		refundId: string;
		paymentIntentId: string;
		currency: SplitCurrency;
		offsets: readonly {
			recipientId: string;
			pendingOffset: number;
			availableOffset: number;
		}[];
	};
	"split.balance_negative": {
		recipientId: string;
		currency: SplitCurrency;
		available: number;
	};
};

export const SPLIT_ERROR_CODES = [
	"SPLIT_RECIPIENT_NOT_FOUND",
	"SPLIT_RECIPIENT_PAUSED",
	"SPLIT_RULE_NOT_FOUND",
	"SPLIT_RULE_CONFLICT",
	"SPLIT_SHARES_EXCEED_TOTAL",
	"SPLIT_INVALID_DESTINATION",
	"SPLIT_BELOW_MINIMUM_PAYOUT",
	"SPLIT_PAYOUT_ABOVE_LIMIT",
	"SPLIT_DAILY_LIMIT_EXCEEDED",
	"SPLIT_INSUFFICIENT_AVAILABLE_BALANCE",
	"SPLIT_PAYOUT_NOT_RETRYABLE",
	"SPLIT_PAYOUT_ALREADY_SETTLED",
] as const;

const DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS = 1000;

const modeSchema = z.enum(["instant", "manual"]);
const baseSchema = z.enum(["pre_tax", "gross"]);
const refundPolicySchema = z.enum(["carry_negative", "unpaid_only"]);
const nonNegativeIntSchema = z
	.number()
	.refine((value) => Number.isSafeInteger(value) && value >= 0);
const positiveIntSchema = z
	.number()
	.refine((value) => Number.isSafeInteger(value) && value > 0);
const moneyEntriesSchema = z.array(z.unknown());
const moneyEntrySchema = z.object({
	amount: z.unknown(),
	currency: z.unknown(),
});
const currencySchema = z.string().refine(isCurrency);

const validateMoneyEntries = (
	optionName: string,
	entries: readonly Money<SplitCurrency>[] | undefined,
	options: {
		allowZero: boolean;
		defaultCurrencyFloor?: number;
		requireDefaultCurrency?: boolean;
	},
): readonly Money<SplitCurrency>[] => {
	if (entries === undefined) return [];
	const parsedEntries = moneyEntriesSchema.safeParse(entries);
	if (!parsedEntries.success) {
		throw new SenlyError(
			`${optionName} must be an array of { amount, currency } entries.`,
		);
	}

	const seenCurrencies = new Set<Currency>();
	const resolved: Money<SplitCurrency>[] = [];
	const amountValidator = options.allowZero
		? nonNegativeIntSchema
		: positiveIntSchema;

	for (let index = 0; index < parsedEntries.data.length; index += 1) {
		const entry = moneyEntrySchema.safeParse(parsedEntries.data[index]);
		if (!entry.success) {
			throw new SenlyError(
				`${optionName}[${index}] must be an { amount, currency } entry.`,
			);
		}
		const currency = currencySchema.safeParse(entry.data.currency);
		if (!currency.success) {
			throw new SenlyError(
				`${optionName}[${index}].currency must be a supported three-letter currency code; got ${JSON.stringify(entry.data.currency)}.`,
			);
		}
		if (currency.data !== DEFAULT_CURRENCY) {
			throw new SenlyError(
				`${optionName}[${index}].currency must be ${DEFAULT_CURRENCY}; got ${JSON.stringify(entry.data.currency)}.`,
			);
		}
		const amount = amountValidator.safeParse(entry.data.amount);
		if (!amount.success) {
			const expected = options.allowZero
				? "a non-negative integer of minor units"
				: "a positive integer of minor units";
			throw new SenlyError(
				`${optionName}[${index}].amount for ${currency.data} must be ${expected}; got ${JSON.stringify(entry.data.amount)}.`,
			);
		}
		if (
			options.defaultCurrencyFloor !== undefined &&
			currency.data === DEFAULT_CURRENCY &&
			amount.data < options.defaultCurrencyFloor
		) {
			throw new SenlyError(
				`${optionName}[${index}].amount for ${currency.data} must be at least ${options.defaultCurrencyFloor} minor units.`,
			);
		}
		if (seenCurrencies.has(currency.data)) {
			throw new SenlyError(
				`${optionName} has more than one entry for ${currency.data}; list at most one { amount, currency } entry per currency.`,
			);
		}
		seenCurrencies.add(currency.data);
		resolved.push({ amount: amount.data, currency: currency.data });
	}

	if (options.requireDefaultCurrency && !seenCurrencies.has(DEFAULT_CURRENCY)) {
		throw new SenlyError(
			`${optionName} must include a ${DEFAULT_CURRENCY} entry.`,
		);
	}

	return resolved;
};

export const resolveSplitsOptions = (
	options?: SplitsPluginOptions,
): ResolvedSplitsOptions => {
	const defaultMode =
		options?.defaultMode === undefined
			? "instant"
			: modeSchema.parse(options.defaultMode);
	const defaultBase =
		options?.defaultBase === undefined
			? "pre_tax"
			: baseSchema.parse(options.defaultBase);
	const defaultRefundPolicy =
		options?.defaultRefundPolicy === undefined
			? "carry_negative"
			: refundPolicySchema.parse(options.defaultRefundPolicy);

	let defaultReleaseDelayHours = 0;
	if (options?.defaultReleaseDelayHours !== undefined) {
		const parsedDelay = nonNegativeIntSchema.safeParse(
			options.defaultReleaseDelayHours,
		);
		if (!parsedDelay.success) {
			throw new SenlyError(
				`splits.defaultReleaseDelayHours must be a non-negative safe integer; got ${JSON.stringify(options.defaultReleaseDelayHours)}.`,
			);
		}
		defaultReleaseDelayHours = parsedDelay.data;
	}

	const minimumPayout =
		options?.minimumPayout === undefined
			? [
					{
						amount: DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS,
						currency: DEFAULT_CURRENCY,
					},
				]
			: validateMoneyEntries("splits.minimumPayout", options.minimumPayout, {
					allowZero: false,
					defaultCurrencyFloor: DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS,
					requireDefaultCurrency: true,
				});

	const maxAmount = validateMoneyEntries(
		"splits.maxAmount",
		options?.maxAmount,
		{ allowZero: false },
	);
	const dailyLimit = validateMoneyEntries(
		"splits.dailyLimit",
		options?.dailyLimit,
		{ allowZero: false },
	);

	const payoutFee =
		options?.payoutFee === undefined
			? [{ amount: 0, currency: DEFAULT_CURRENCY }]
			: validateMoneyEntries("splits.payoutFee", options.payoutFee, {
					allowZero: true,
				});

	return {
		defaultMode,
		defaultBase,
		defaultRefundPolicy,
		defaultReleaseDelayHours,
		minimumPayout,
		maxAmount,
		dailyLimit,
		payoutFee,
	};
};
