import { ApiError } from "@senly/errors";
import {
	compareMoney,
	DEFAULT_CURRENCY,
	money,
	trimTrailing,
} from "@senly/shared";
import * as z from "zod";

import { runInSavepoint, runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import {
	isUniqueConstraintViolation,
	violatesConstraint,
} from "@/core/idempotency";
import { moneyOptionForCurrency } from "@/core/init/money-options";
import { isSenlyPluginError, type SenlyPluginContext } from "@/core/plugins";

import { splitsErrors } from "./errors";
import { splitsEvents } from "./events";
import { computeSplitBalance, planSplitPayoutAmount } from "./math";
import {
	appendLedgerEntry,
	createSplitId,
	createSplitPayoutRow,
	findAllLedgerEntriesByRecipient,
	findAllSplitPayoutsByRecipient,
	findRecentActivePayouts,
	findRecipientById,
	findSplitPayoutByConversation,
	findSplitPayoutById,
	findSplitPayoutByIdempotencyKey,
	findStaleSplitPayouts,
	lockRecipientRow,
	lockSplitPayoutRow,
	type StoredSplitPayout,
	sumRecentPayoutGrossAmount,
	toPublicSplitPayout,
	updateSplitPayoutRow,
} from "./store";
import {
	type ParsedSplitPayoutCallback,
	type ParsedSplitPayoutTimeout,
	resolveSplitPayoutTransport,
	type SplitPayoutTransport,
} from "./transport";
import type {
	ResolvedSplitsOptions,
	SplitCurrency,
	SplitPayout,
	SplitPayoutReconcileResult,
	SplitPayoutReviewReason,
	SplitPayoutStatus,
	SplitRecipient,
} from "./types";

export const SPLIT_JOB_DISPATCH_PAYOUT = "dispatchPayout";
export const SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT = "retryAutomaticPayout";
export const SPLIT_JOB_RECONCILE_PAYOUT = "reconcilePayoutStatus";
export const SPLIT_JOB_SWEEP_STUCK_PAYOUTS = "sweepStuckPayouts";
export const MAX_AUTOMATIC_RETRY_DEPTH = 5;
export const STALE_PENDING_PAYOUT_MS = 2 * 60_000;
export const STALE_PROCESSING_PAYOUT_MS = 5 * 60_000;
export const STALE_PROCESSING_REVIEW_MS = 15 * 60_000;
export const SWEEP_STUCK_PAYOUTS_INTERVAL_MS = 5 * 60_000;

const PAYOUT_IDEMPOTENCY_CONSTRAINT = "split_payouts_idempotency_key_unique";
const DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS = 1000;
const DEFAULT_DISPATCH_TIMEOUT_MS = 30_000;
const DEFAULT_AUTOMATIC_RETRY_DELAY_MS = 15 * 60_000;
const DEFAULT_RECONCILE_DELAY_MS = 2 * 60_000;
const MAX_RECONCILE_ATTEMPTS = 3;
const STALE_PAYOUT_SWEEP_LIMIT = 100;
const ROLLING_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MIN_DAILY_LIMIT_RETRY_DELAY_MS = 1_000;
const DAILY_LIMIT_WINDOW_BUFFER_MS = 1_000;
const FLOAT_SHORTFALL_FAILURE_CODE = "payout_insufficient_balance";
const DEFAULT_QUEUE_TIMEOUT_CODE = "PAYOUT_QUEUE_TIMEOUT";
const OPERATOR_FAILED_DEFAULT_CODE = "OPERATOR_MARKED_FAILED";

const IGNORABLE_AUTOMATIC_RETRY_CODES = new Set<string>([
	"SPLIT_BELOW_MINIMUM_PAYOUT",
	"SPLIT_INSUFFICIENT_AVAILABLE_BALANCE",
	"SPLIT_RECIPIENT_PAUSED",
	"SPLIT_PAYOUT_NOT_RETRYABLE",
]);

export interface DispatchSplitPayoutJobPayload {
	splitPayoutId: string;
	automatic?: boolean;
}

export interface RetryAutomaticPayoutJobPayload {
	splitPayoutId: string;
	dailyLimitReschedules?: number;
}

export interface ReconcilePayoutStatusJobPayload {
	splitPayoutId: string;
	attempt: number;
	batchId?: string;
}

export interface SweepStuckPayoutsJobPayload {
	reschedule?: boolean;
}

export interface ReconcileSplitPayoutInput {
	splitPayoutId: string;
}

export interface ResolveSplitPayoutInput {
	splitPayoutId: string;
	outcome: "succeeded" | "failed";
	providerTransactionId?: string;
	failureCode?: string;
	retryable?: boolean;
}

export interface SweepStuckPayoutsOptions {
	now?: Date;
	stalePendingMs?: number;
	staleProcessingMs?: number;
	staleProcessingReviewMs?: number;
	limit?: number;
}

export interface SweepStuckPayoutsResult {
	dispatchedPendingCount: number;
	reconciledProcessingCount: number;
	reviewAlertedCount: number;
}

export interface InitiateSplitPayoutInput {
	recipientId: string;
	currency: SplitCurrency;
	amount?: number;
	idempotencyKey?: string;
	automatic?: boolean;
}

export interface RetrySplitPayoutInput {
	splitPayoutId: string;
	automatic?: boolean;
}

export interface DispatchSplitPayoutInput {
	splitPayoutId: string;
	automatic?: boolean;
}

export interface SettleSplitPayoutCallbackInput {
	kind: "result" | "timeout";
	body: unknown;
	token?: string | null;
	receivedAt?: Date;
}

export interface SplitPayoutDeps {
	transport?: SplitPayoutTransport;
	retryDelayMs?: number;
	reconcileDelayMs?: number;
}

const resolveEffectiveMinimumPayout = (
	recipient: SplitRecipient,
	options: ResolvedSplitsOptions,
	currency: SplitCurrency,
): number =>
	moneyOptionForCurrency(recipient.minimumPayout, currency) ??
	moneyOptionForCurrency(options.minimumPayout, currency) ??
	DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS;

const resolveEffectivePayoutFee = (
	recipient: SplitRecipient,
	options: ResolvedSplitsOptions,
	currency: SplitCurrency,
): number =>
	moneyOptionForCurrency(recipient.payoutFee, currency) ??
	moneyOptionForCurrency(options.payoutFee, currency) ??
	0;

const toEventPayout = (payout: StoredSplitPayout) => ({
	...toPublicSplitPayout(payout),
});

const buildCallbackUrl = (
	baseURL: string,
	path: string,
	token: string | null,
): string => {
	const normalizedBase = trimTrailing(baseURL, "/");
	const url = new URL(`${normalizedBase}${path}`);
	if (token) {
		url.searchParams.set("t", token);
	}
	return url.toString();
};

const resolveFallbackCallbackBaseUrl = (
	baseURL: string,
	tunnelURL: string | undefined,
): string => {
	const trimmedTunnel = tunnelURL?.trim();
	if (trimmedTunnel && URL.canParse(trimmedTunnel)) {
		const basePath =
			baseURL && URL.canParse(baseURL) ? new URL(baseURL).pathname : "/";
		return new URL(basePath, trimmedTunnel).toString();
	}
	return baseURL;
};

export interface SplitCallbackUrls {
	resultUrl: string;
	timeoutUrl: string;
}

export const buildSplitCallbackUrls = (
	ctx: SenlyPluginContext,
	transport: SplitPayoutTransport,
	splitPayoutId: string,
	at: Date,
): SplitCallbackUrls => {
	const transportBase = transport.resolveCallbackBaseUrl?.();
	const rawBase =
		transportBase !== undefined
			? transportBase
			: resolveFallbackCallbackBaseUrl(ctx.baseURL, ctx.tunnelURL);
	const trimmedBase = rawBase?.trim() ?? "";
	if (!trimmedBase || !URL.canParse(trimmedBase)) {
		throw new ApiError(
			"Split payout callback base URL is not configured or invalid.",
			"SPLIT_CALLBACK_URL_UNAVAILABLE",
			503,
		);
	}
	const parsedBase = new URL(trimmedBase);
	if (parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") {
		throw new ApiError(
			"Split payout callback base URL must use http or https.",
			"SPLIT_CALLBACK_URL_UNAVAILABLE",
			503,
		);
	}

	return {
		resultUrl: buildCallbackUrl(
			trimmedBase,
			transport.resultCallbackPath,
			transport.signCallbackToken(splitPayoutId, at, "result"),
		),
		timeoutUrl: buildCallbackUrl(
			trimmedBase,
			transport.timeoutCallbackPath,
			transport.signCallbackToken(splitPayoutId, at, "timeout"),
		),
	};
};

const assertIdempotencyMatch = (
	existing: StoredSplitPayout,
	input: InitiateSplitPayoutInput,
): void => {
	if (
		existing.recipientId !== input.recipientId ||
		existing.currency !== input.currency ||
		(existing.explicitAmount != null &&
			existing.explicitAmount !== (input.amount !== undefined)) ||
		(input.amount !== undefined && existing.grossAmount !== input.amount)
	) {
		throw new ApiError(
			"Idempotency key was already used for a different split payout request.",
			"SPLIT_IDEMPOTENCY_KEY_CONFLICT",
			409,
		);
	}
};

const countPayoutRetryDepth = async (
	adapter: SenlyPluginContext["adapter"],
	payout: StoredSplitPayout,
): Promise<number> => {
	let depth = 0;
	let cursorId = payout.retriedFromId;
	const seen = new Set<string>([payout.id]);
	while (cursorId && depth <= MAX_AUTOMATIC_RETRY_DEPTH) {
		if (seen.has(cursorId)) break;
		seen.add(cursorId);
		depth += 1;
		const parent = await findSplitPayoutById(adapter, cursorId);
		if (!parent) break;
		cursorId = parent.retriedFromId;
	}
	return depth;
};

const computeDailyLimitRetryDelayMs = async (
	adapter: SenlyPluginContext["adapter"],
	params: {
		recipientId: string;
		currency: SplitCurrency;
		dailyLimit: number;
		neededAmount: number;
		excludePayoutId: string;
		now: Date;
	},
): Promise<number | null> => {
	if (params.neededAmount > params.dailyLimit) {
		return null;
	}
	const recentActive = await findRecentActivePayouts(adapter, {
		recipientId: params.recipientId,
		currency: params.currency,
		now: params.now,
	});
	const others = recentActive.filter(
		(entry) => entry.id !== params.excludePayoutId,
	);
	let runningTotal = others.reduce((sum, entry) => sum + entry.grossAmount, 0);
	if (runningTotal + params.neededAmount <= params.dailyLimit) {
		return MIN_DAILY_LIMIT_RETRY_DELAY_MS;
	}
	for (const entry of others) {
		runningTotal -= entry.grossAmount;
		if (runningTotal + params.neededAmount <= params.dailyLimit) {
			const opensAtMs =
				new Date(entry.createdAt).getTime() +
				ROLLING_DAILY_WINDOW_MS +
				DAILY_LIMIT_WINDOW_BUFFER_MS;
			return Math.max(
				MIN_DAILY_LIMIT_RETRY_DELAY_MS,
				opensAtMs - params.now.getTime(),
			);
		}
	}
	return null;
};

const enqueueDispatchJob = async (
	ctx: SenlyPluginContext,
	splitPayoutId: string,
	automatic: boolean,
	jobIdOverride?: string,
): Promise<void> => {
	await ctx.jobs.enqueue<DispatchSplitPayoutJobPayload>(
		SPLIT_JOB_DISPATCH_PAYOUT,
		{ splitPayoutId, automatic },
		{ jobId: jobIdOverride ?? `split-payout-${splitPayoutId}` },
	);
};

const reconcileJobIdFor = (
	splitPayoutId: string,
	attempt: number,
	batchId?: string,
): string =>
	batchId
		? `split-reconcile-${splitPayoutId}-${batchId}-${attempt}`
		: `split-reconcile-${splitPayoutId}-${attempt}`;

const emitPayoutReviewRequiredEvent = async (
	ctx: SenlyPluginContext,
	payout: StoredSplitPayout,
	reason: SplitPayoutReviewReason,
): Promise<void> => {
	const idempotencyKey =
		reason === "late_success_after_failure"
			? `split.payout.review_required:${payout.id}:late_success_after_failure`
			: `split.payout.review_required:${payout.id}`;
	await ctx.events.emit(
		splitsEvents.payoutReviewRequired.name,
		{
			splitPayout: toEventPayout(payout),
			reason,
		},
		{
			objectType: "split_payout",
			objectId: payout.id,
			idempotencyKey,
		},
	);
};

const enqueueAutomaticRetryJob = async (
	ctx: SenlyPluginContext,
	splitPayoutId: string,
	delayMs: number,
): Promise<void> => {
	await ctx.jobs.enqueue<RetryAutomaticPayoutJobPayload>(
		SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
		{ splitPayoutId },
		{
			delay: delayMs,
			jobId: `split-retry-${splitPayoutId}`,
		},
	);
};

const emitPayoutFailedEvent = async (
	ctx: SenlyPluginContext,
	payout: StoredSplitPayout,
	retryable: boolean,
): Promise<void> => {
	await ctx.events.emit(
		splitsEvents.payoutFailed.name,
		{
			splitPayout: toEventPayout(payout),
			retryable,
		},
		{
			objectType: "split_payout",
			objectId: payout.id,
			idempotencyKey: `split.payout.failed:${payout.id}`,
		},
	);
};

const failPayoutAtomically = async (
	ctx: SenlyPluginContext,
	params: {
		recipientId: string;
		splitPayoutId: string;
		failureCode: string;
		retryable: boolean;
		completedAt: Date;
		providerTransactionId?: string | null;
		allowedStatuses: readonly SplitPayoutStatus[];
	},
): Promise<{
	payout: StoredSplitPayout;
	recipient: SplitRecipient | null;
} | null> =>
	runWithTransaction(ctx.adapter, async () => {
		const recipient = await lockRecipientRow(ctx.adapter, params.recipientId);
		const locked = await lockSplitPayoutRow(ctx.adapter, params.splitPayoutId);
		if (!locked || !params.allowedStatuses.includes(locked.status)) {
			return null;
		}
		const updated = await updateSplitPayoutRow(ctx.adapter, {
			splitPayoutId: locked.id,
			status: "failed",
			providerTransactionId:
				params.providerTransactionId !== undefined
					? params.providerTransactionId
					: locked.providerTransactionId,
			failureCode: params.failureCode,
			retryable: params.retryable,
			completedAt: params.completedAt,
		});
		if (!updated) return null;
		await appendLedgerEntry(ctx.adapter, {
			recipientId: updated.recipientId,
			currency: updated.currency,
			kind: "payout_released",
			amount: updated.grossAmount,
			splitPayoutId: updated.id,
			idempotencyKey: `unreserve:${updated.id}`,
			createdAt: params.completedAt,
		});
		return { payout: updated, recipient };
	});

export const initiateSplitPayout = async (
	ctx: SenlyPluginContext,
	input: InitiateSplitPayoutInput,
	options: ResolvedSplitsOptions,
): Promise<SplitPayout | null> => {
	if (input.currency !== DEFAULT_CURRENCY) {
		throw new ApiError(
			`Split currency must be ${DEFAULT_CURRENCY}; got ${JSON.stringify(input.currency)}.`,
			"VALIDATION_ERROR",
			400,
		);
	}

	const automatic = input.automatic ?? false;
	const explicitIdempotencyKey = input.idempotencyKey?.trim() || undefined;

	if (explicitIdempotencyKey) {
		const existing = await findSplitPayoutByIdempotencyKey(
			ctx.adapter,
			explicitIdempotencyKey,
		);
		if (existing) {
			assertIdempotencyMatch(existing, input);
			if (existing.status === "pending") {
				await enqueueDispatchJob(ctx, existing.id, automatic);
			}
			return toPublicSplitPayout(existing);
		}
	}

	const txResult = await runWithTransaction(ctx.adapter, async () => {
		const asOf = now();
		const recipient = await lockRecipientRow(ctx.adapter, input.recipientId);
		if (!recipient) {
			throw splitsErrors.recipientNotFound();
		}

		if (explicitIdempotencyKey) {
			const existing = await findSplitPayoutByIdempotencyKey(
				ctx.adapter,
				explicitIdempotencyKey,
			);
			if (existing) {
				assertIdempotencyMatch(existing, input);
				return { payout: existing, created: false };
			}
		}

		if (recipient.status === "paused") {
			if (automatic) {
				return { payout: null, created: false };
			}
			throw splitsErrors.recipientPaused();
		}

		const entries = await findAllLedgerEntriesByRecipient(ctx.adapter, {
			recipientId: recipient.id,
			currency: input.currency,
		});
		const payouts = await findAllSplitPayoutsByRecipient(ctx.adapter, {
			recipientId: recipient.id,
			currency: input.currency,
		});
		const balance = computeSplitBalance({
			recipientId: recipient.id,
			currency: input.currency,
			entries,
			payouts,
			now: asOf,
		});

		const minimumPayout = resolveEffectiveMinimumPayout(
			recipient,
			options,
			input.currency,
		);
		const feeAmount = resolveEffectivePayoutFee(
			recipient,
			options,
			input.currency,
		);
		const maxAmount = moneyOptionForCurrency(options.maxAmount, input.currency);
		const dailyLimit = moneyOptionForCurrency(
			options.dailyLimit,
			input.currency,
		);

		let planned = planSplitPayoutAmount({
			available: balance.available,
			feeAmount,
			minimumPayout,
			explicitAmount: input.amount,
		});

		if (!planned) {
			if (automatic) {
				return { payout: null, created: false };
			}
			throw splitsErrors.belowMinimumPayout();
		}

		const recent24h =
			dailyLimit !== undefined
				? await sumRecentPayoutGrossAmount(ctx.adapter, {
						recipientId: recipient.id,
						currency: input.currency,
						now: asOf,
					})
				: 0;

		if (automatic && input.amount === undefined) {
			let cap = balance.available;
			if (maxAmount !== undefined) {
				cap = Math.min(cap, maxAmount);
			}
			if (dailyLimit !== undefined) {
				cap = Math.min(cap, Math.max(0, dailyLimit - recent24h));
			}
			if (cap < planned.grossAmount) {
				planned = planSplitPayoutAmount({
					available: cap,
					feeAmount,
					minimumPayout,
				});
				if (!planned) {
					return { payout: null, created: false };
				}
			}
		} else {
			if (maxAmount !== undefined && planned.grossAmount > maxAmount) {
				throw splitsErrors.payoutAboveLimit();
			}
			if (
				dailyLimit !== undefined &&
				recent24h + planned.grossAmount > dailyLimit
			) {
				throw splitsErrors.dailyLimitExceeded();
			}
		}

		const idempotencyKey =
			explicitIdempotencyKey ??
			`${automatic ? "auto" : "manual"}:${recipient.id}:${createSplitId("sppo")}`;

		let payout: StoredSplitPayout;
		try {
			payout = await runInSavepoint(() =>
				createSplitPayoutRow(ctx.adapter, {
					recipientId: recipient.id,
					currency: input.currency,
					explicitAmount: input.amount !== undefined,
					grossAmount: planned.grossAmount,
					feeAmount: planned.feeAmount,
					netAmount: planned.netAmount,
					status: "pending",
					idempotencyKey,
					createdAt: asOf,
				}),
			);
		} catch (error) {
			if (
				explicitIdempotencyKey &&
				(violatesConstraint(error, PAYOUT_IDEMPOTENCY_CONSTRAINT) ||
					isUniqueConstraintViolation(error))
			) {
				const raced = await findSplitPayoutByIdempotencyKey(
					ctx.adapter,
					explicitIdempotencyKey,
				);
				if (raced) {
					assertIdempotencyMatch(raced, input);
					return { payout: raced, created: false };
				}
			}
			throw error;
		}

		await appendLedgerEntry(ctx.adapter, {
			recipientId: recipient.id,
			currency: input.currency,
			kind: "payout_reserved",
			amount: -planned.grossAmount,
			splitPayoutId: payout.id,
			idempotencyKey: `reserve:${payout.id}`,
			createdAt: asOf,
		});

		return { payout, created: true };
	});

	if (!txResult.payout) {
		return null;
	}

	if (txResult.created || txResult.payout.status === "pending") {
		await enqueueDispatchJob(ctx, txResult.payout.id, automatic);
	}

	return toPublicSplitPayout(txResult.payout);
};

export const retrySplitPayout = async (
	ctx: SenlyPluginContext,
	input: RetrySplitPayoutInput,
	options: ResolvedSplitsOptions,
): Promise<SplitPayout> => {
	const automatic = input.automatic ?? false;

	const retried = await runWithTransaction(ctx.adapter, async () => {
		const asOf = now();
		const failed = await findSplitPayoutById(ctx.adapter, input.splitPayoutId);
		if (!failed || failed.status !== "failed" || !failed.retryable) {
			throw splitsErrors.payoutNotRetryable();
		}

		if (automatic) {
			const depth = await countPayoutRetryDepth(ctx.adapter, failed);
			if (depth >= MAX_AUTOMATIC_RETRY_DEPTH) {
				throw splitsErrors.payoutNotRetryable();
			}
		}

		const recipient = await lockRecipientRow(ctx.adapter, failed.recipientId);
		if (!recipient) {
			throw splitsErrors.recipientNotFound();
		}
		if (recipient.status === "paused") {
			throw splitsErrors.recipientPaused();
		}

		const entries = await findAllLedgerEntriesByRecipient(ctx.adapter, {
			recipientId: recipient.id,
			currency: failed.currency,
		});
		const payouts = await findAllSplitPayoutsByRecipient(ctx.adapter, {
			recipientId: recipient.id,
			currency: failed.currency,
		});
		const retryIdempotencyKey = `retry:${failed.id}`;
		if (
			payouts.some((candidate) => candidate.retriedFromId === failed.id) ||
			(await findSplitPayoutByIdempotencyKey(ctx.adapter, retryIdempotencyKey))
		) {
			throw splitsErrors.payoutNotRetryable();
		}
		const balance = computeSplitBalance({
			recipientId: recipient.id,
			currency: failed.currency,
			entries,
			payouts,
			now: asOf,
		});

		const minimumPayout = resolveEffectiveMinimumPayout(
			recipient,
			options,
			failed.currency,
		);
		const feeAmount = resolveEffectivePayoutFee(
			recipient,
			options,
			failed.currency,
		);
		const targetAvailable = Math.min(failed.grossAmount, balance.available);
		const planned = planSplitPayoutAmount({
			available: targetAvailable,
			feeAmount,
			minimumPayout,
		});

		if (!planned) {
			if (balance.available <= 0) {
				throw splitsErrors.insufficientAvailableBalance();
			}
			throw splitsErrors.belowMinimumPayout();
		}

		const maxAmount = moneyOptionForCurrency(
			options.maxAmount,
			failed.currency,
		);
		if (maxAmount !== undefined && planned.grossAmount > maxAmount) {
			throw splitsErrors.payoutAboveLimit();
		}
		const dailyLimit = moneyOptionForCurrency(
			options.dailyLimit,
			failed.currency,
		);
		if (dailyLimit !== undefined) {
			const recent24h = await sumRecentPayoutGrossAmount(ctx.adapter, {
				recipientId: recipient.id,
				currency: failed.currency,
				now: asOf,
			});
			if (recent24h + planned.grossAmount > dailyLimit) {
				throw splitsErrors.dailyLimitExceeded();
			}
		}

		const created = await createSplitPayoutRow(ctx.adapter, {
			recipientId: recipient.id,
			currency: failed.currency,
			grossAmount: planned.grossAmount,
			feeAmount: planned.feeAmount,
			netAmount: planned.netAmount,
			status: "pending",
			retriedFromId: failed.id,
			idempotencyKey: retryIdempotencyKey,
			createdAt: asOf,
		});

		await appendLedgerEntry(ctx.adapter, {
			recipientId: recipient.id,
			currency: failed.currency,
			kind: "payout_reserved",
			amount: -planned.grossAmount,
			splitPayoutId: created.id,
			idempotencyKey: `reserve:${created.id}`,
			createdAt: asOf,
		});

		return created;
	});

	await enqueueDispatchJob(ctx, retried.id, automatic);
	return toPublicSplitPayout(retried);
};

export const dispatchSplitPayoutJob = async (
	ctx: SenlyPluginContext,
	input: DispatchSplitPayoutInput,
	options: ResolvedSplitsOptions,
	deps?: SplitPayoutDeps,
): Promise<void> => {
	const payout = await findSplitPayoutById(ctx.adapter, input.splitPayoutId);
	if (!payout || payout.status !== "pending") {
		return;
	}

	const recipient = await findRecipientById(ctx.adapter, payout.recipientId);
	if (!recipient) {
		return;
	}

	const isAutomatic = input.automatic ?? recipient.mode === "instant";
	const retryDelayMs = deps?.retryDelayMs ?? DEFAULT_AUTOMATIC_RETRY_DELAY_MS;
	const transport =
		deps?.transport ??
		resolveSplitPayoutTransport(recipient.destination.type, ctx);

	const failAndNotify = async (
		failureCode: string,
		retryable: boolean,
		allowedStatuses: readonly SplitPayoutStatus[] = ["pending"],
		customRetryDelayMs?: number,
	) => {
		const failed = await failPayoutAtomically(ctx, {
			recipientId: payout.recipientId,
			splitPayoutId: payout.id,
			failureCode,
			retryable,
			completedAt: now(),
			allowedStatuses,
		});
		if (!failed) return;
		await emitPayoutFailedEvent(ctx, failed.payout, retryable);
		if (retryable && isAutomatic) {
			const depth = await countPayoutRetryDepth(ctx.adapter, failed.payout);
			if (depth < MAX_AUTOMATIC_RETRY_DEPTH) {
				await enqueueAutomaticRetryJob(
					ctx,
					failed.payout.id,
					customRetryDelayMs ?? retryDelayMs,
				);
			}
		}
	};

	const asOf = now();

	if (recipient.status === "paused") {
		await failAndNotify("SPLIT_RECIPIENT_PAUSED", false);
		return;
	}

	const maxAmount = moneyOptionForCurrency(options.maxAmount, payout.currency);
	if (maxAmount !== undefined && payout.grossAmount > maxAmount) {
		await failAndNotify("SPLIT_PAYOUT_ABOVE_LIMIT", false);
		return;
	}

	const dailyLimit = moneyOptionForCurrency(
		options.dailyLimit,
		payout.currency,
	);
	if (dailyLimit !== undefined) {
		const recent24h = await sumRecentPayoutGrossAmount(ctx.adapter, {
			recipientId: payout.recipientId,
			currency: payout.currency,
			now: asOf,
		});
		const windowStartMs = asOf.getTime() - ROLLING_DAILY_WINDOW_MS;
		const payoutAlreadyCounted =
			new Date(payout.createdAt).getTime() >= windowStartMs;
		const effectiveDailyTotal = payoutAlreadyCounted
			? recent24h
			: recent24h + payout.grossAmount;
		if (effectiveDailyTotal > dailyLimit) {
			const windowDelayMs = await computeDailyLimitRetryDelayMs(ctx.adapter, {
				recipientId: payout.recipientId,
				currency: payout.currency,
				dailyLimit,
				neededAmount: payout.grossAmount,
				excludePayoutId: payout.id,
				now: asOf,
			});
			if (windowDelayMs === null) {
				await failAndNotify("SPLIT_DAILY_LIMIT_EXCEEDED", false);
				return;
			}
			await failAndNotify(
				"SPLIT_DAILY_LIMIT_EXCEEDED",
				true,
				["pending"],
				windowDelayMs,
			);
			return;
		}
	}

	const requested = money(payout.netAmount, payout.currency);
	const shortfall = await transport.findBalanceShortfall(requested);
	if (
		shortfall?.available?.currency === requested.currency &&
		compareMoney(shortfall.available, requested) < 0
	) {
		await failAndNotify(FLOAT_SHORTFALL_FAILURE_CODE, true);
		return;
	}

	let callbackUrls: SplitCallbackUrls;
	try {
		callbackUrls = buildSplitCallbackUrls(ctx, transport, payout.id, asOf);
	} catch (error) {
		const failureCode =
			error instanceof ApiError
				? error.errorCode
				: "SPLIT_CALLBACK_URL_UNAVAILABLE";
		await failAndNotify(failureCode, false);
		return;
	}

	const originatorConversationId =
		payout.providerOriginatorConversationId ?? payout.id;

	const claimed = await runWithTransaction(ctx.adapter, async () => {
		await lockRecipientRow(ctx.adapter, payout.recipientId);
		const locked = await lockSplitPayoutRow(ctx.adapter, payout.id);
		if (!locked || locked.status !== "pending") {
			return null;
		}
		return updateSplitPayoutRow(ctx.adapter, {
			splitPayoutId: locked.id,
			status: "processing",
			providerOriginatorConversationId: originatorConversationId,
		});
	});
	if (!claimed) {
		return;
	}

	let ack: { originatorConversationId: string; conversationId: string };
	try {
		const timeoutMs = transport.callTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
		ack = await transport.sendPayout({
			currency: payout.currency,
			originatorConversationId,
			phoneNumber: recipient.destination.phoneNumber,
			amount: payout.netAmount,
			remarks: `Split payout ${payout.id}`,
			resultUrl: callbackUrls.resultUrl,
			timeoutUrl: callbackUrls.timeoutUrl,
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (cause) {
		const classified = transport.classifySendFailure(cause);
		if (classified.outcome === "unknown") {
			if (transport.queryPayoutStatus) {
				await ctx.jobs.enqueue<ReconcilePayoutStatusJobPayload>(
					SPLIT_JOB_RECONCILE_PAYOUT,
					{ splitPayoutId: payout.id, attempt: 1 },
					{
						delay: deps?.reconcileDelayMs ?? DEFAULT_RECONCILE_DELAY_MS,
						jobId: `split-reconcile-${payout.id}-1`,
					},
				);
			}
			return;
		}
		await failAndNotify(classified.failureCode, classified.retryable, [
			"pending",
			"processing",
		]);
		return;
	}

	const updated = await runWithTransaction(ctx.adapter, async () => {
		await lockRecipientRow(ctx.adapter, payout.recipientId);
		const locked = await lockSplitPayoutRow(ctx.adapter, payout.id);
		if (!locked || locked.status !== "processing") {
			return null;
		}
		return updateSplitPayoutRow(ctx.adapter, {
			splitPayoutId: locked.id,
			providerOriginatorConversationId: ack.originatorConversationId,
			providerConversationId: ack.conversationId,
		});
	});

	if (!updated) return;

	await ctx.events.emit(
		splitsEvents.payoutCreated.name,
		{ splitPayout: toEventPayout(updated) },
		{
			objectType: "split_payout",
			objectId: updated.id,
			idempotencyKey: `split.payout.created:${updated.id}`,
		},
	);
};

export const settleSplitPayoutCallback = async (
	ctx: SenlyPluginContext,
	input: SettleSplitPayoutCallbackInput,
	_options: ResolvedSplitsOptions,
	deps?: SplitPayoutDeps,
): Promise<{ handled: boolean }> => {
	const transport =
		deps?.transport ?? resolveSplitPayoutTransport("mobile_money", ctx);
	const receivedAt = input.receivedAt ?? now();

	let attestedSplitPayoutId: string | null = null;
	if (transport.hasCallbackTokenSecret()) {
		attestedSplitPayoutId = transport.verifyCallbackToken(
			input.token,
			receivedAt,
			input.kind,
		);
		if (!attestedSplitPayoutId) {
			throw new ApiError(
				"Invalid or expired split payout callback token.",
				"SPLIT_INVALID_CALLBACK_TOKEN",
				401,
			);
		}
	}

	let parsedResult: ParsedSplitPayoutCallback | null = null;
	let parsedTimeout: ParsedSplitPayoutTimeout | null = null;
	try {
		if (input.kind === "result") {
			parsedResult = transport.parseResultCallback(input.body);
		} else {
			parsedTimeout = transport.parseTimeoutCallback(input.body);
		}
	} catch (error) {
		if (error instanceof z.ZodError) {
			throw new ApiError(
				"Malformed split payout callback payload.",
				"VALIDATION_ERROR",
				400,
			);
		}
		throw error;
	}
	if (parsedResult?.interim) {
		return { handled: false };
	}

	const originatorConversationId =
		parsedResult?.originatorConversationId ??
		parsedTimeout?.originatorConversationId ??
		null;
	const conversationId =
		parsedResult?.conversationId ?? parsedTimeout?.conversationId ?? null;

	const resolvedStatusOriginatorId =
		originatorConversationId && transport.resolveStatusQueryOriginatorId
			? await transport.resolveStatusQueryOriginatorId(
					originatorConversationId,
					conversationId,
				)
			: null;

	if (parsedResult?.isStatusQueryResult && resolvedStatusOriginatorId === null)
		return { handled: false };
	if (resolvedStatusOriginatorId !== null) {
		if (parsedTimeout) {
			return { handled: false };
		}
		if (parsedResult && !parsedResult.isStatusQueryResult) {
			return { handled: false };
		}
	}

	const hasConversationIds = Boolean(
		originatorConversationId || conversationId,
	);

	let candidate: StoredSplitPayout | null = null;
	if (resolvedStatusOriginatorId !== null) {
		candidate = await findSplitPayoutByConversation(ctx.adapter, {
			originatorConversationId: resolvedStatusOriginatorId,
			conversationId: null,
		});
	} else if (hasConversationIds) {
		candidate = await findSplitPayoutByConversation(ctx.adapter, {
			originatorConversationId,
			conversationId,
		});
	} else if (attestedSplitPayoutId) {
		candidate = await findSplitPayoutById(ctx.adapter, attestedSplitPayoutId);
	}

	if (!candidate) {
		return { handled: false };
	}

	if (
		attestedSplitPayoutId !== null &&
		candidate.id !== attestedSplitPayoutId
	) {
		throw new ApiError(
			"Split payout callback token does not match payout.",
			"SPLIT_INVALID_CALLBACK_TOKEN",
			401,
		);
	}

	const isStatusQuery =
		resolvedStatusOriginatorId !== null ||
		parsedResult?.isStatusQueryResult === true;
	if (
		!isStatusQuery &&
		((originatorConversationId &&
			candidate.providerOriginatorConversationId &&
			candidate.providerOriginatorConversationId !==
				originatorConversationId) ||
			(conversationId &&
				candidate.providerConversationId &&
				candidate.providerConversationId !== conversationId))
	) {
		return { handled: false };
	}

	if (parsedResult?.success) {
		if (
			!parsedResult.payment ||
			!parsedResult.transactionId?.trim() ||
			!Number.isFinite(new Date(parsedResult.completedAt).getTime())
		)
			return { handled: false };
		const { amount, currency, recipient } = parsedResult.payment;
		const target = await findRecipientById(ctx.adapter, candidate.recipientId);
		if (
			!target ||
			recipient !== target.destination.phoneNumber ||
			currency !== candidate.currency ||
			amount !== candidate.netAmount
		)
			return { handled: false };
	}
	if (parsedTimeout && transport.queryPayoutStatus) {
		if (candidate.status !== "processing") return { handled: false };
		await ctx.jobs.enqueue<ReconcilePayoutStatusJobPayload>(
			SPLIT_JOB_RECONCILE_PAYOUT,
			{ splitPayoutId: candidate.id, attempt: 1 },
			{
				delay: deps?.reconcileDelayMs ?? DEFAULT_RECONCILE_DELAY_MS,
				jobId: `split-reconcile-${candidate.id}-1`,
			},
		);
		return { handled: true };
	}

	const fundingBalance = parsedResult?.fundingBalance;
	const recordFundsSafely = async (): Promise<void> => {
		if (
			!fundingBalance ||
			fundingBalance.available?.currency !== candidate.currency ||
			!Number.isSafeInteger(fundingBalance.available.amount)
		)
			return;
		try {
			await transport.recordAccountFunds(fundingBalance);
		} catch (error) {
			ctx.logger?.warn("Failed to record split payout account funds", error);
		}
	};

	if (parsedResult?.success) {
		const completedAt = new Date(parsedResult.completedAt);

		const settlementOutcome = await runWithTransaction(
			ctx.adapter,
			async () => {
				await lockRecipientRow(ctx.adapter, candidate.recipientId);
				const locked = await lockSplitPayoutRow(ctx.adapter, candidate.id);
				if (!locked || locked.status === "succeeded") {
					return { kind: "ignored" as const };
				}
				if (locked.status === "failed") {
					return { kind: "late_after_failure" as const, payout: locked };
				}
				const updated = await updateSplitPayoutRow(ctx.adapter, {
					splitPayoutId: locked.id,
					status: "succeeded",
					providerTransactionId: parsedResult.transactionId,
					failureCode: null,
					retryable: false,
					completedAt,
				});
				if (!updated) return { kind: "ignored" as const };
				await appendLedgerEntry(ctx.adapter, {
					recipientId: updated.recipientId,
					currency: updated.currency,
					kind: "payout_settled",
					amount: 0,
					splitPayoutId: updated.id,
					idempotencyKey: `settle:${updated.id}`,
					createdAt: completedAt,
				});
				return { kind: "settled" as const, payout: updated };
			},
		);

		if (settlementOutcome.kind === "late_after_failure") {
			await emitPayoutReviewRequiredEvent(
				ctx,
				settlementOutcome.payout,
				"late_success_after_failure",
			);
			return { handled: false };
		}

		if (settlementOutcome.kind !== "settled") {
			return { handled: false };
		}

		const settled = settlementOutcome.payout;

		await ctx.events.emit(
			splitsEvents.payoutSucceeded.name,
			{ splitPayout: toEventPayout(settled) },
			{
				objectType: "split_payout",
				objectId: settled.id,
				idempotencyKey: `split.payout.succeeded:${settled.id}`,
			},
		);

		await recordFundsSafely();

		return { handled: true };
	}

	const failureCode =
		parsedResult?.providerCode ??
		parsedTimeout?.providerCode ??
		DEFAULT_QUEUE_TIMEOUT_CODE;
	const retryable = parsedResult ? parsedResult.retryable : true;

	const failed = await failPayoutAtomically(ctx, {
		recipientId: candidate.recipientId,
		splitPayoutId: candidate.id,
		failureCode,
		retryable,
		completedAt: receivedAt,
		providerTransactionId: parsedResult
			? (parsedResult.transactionId ?? candidate.providerTransactionId)
			: candidate.providerTransactionId,
		allowedStatuses: ["pending", "processing"],
	});

	if (!failed) {
		return { handled: false };
	}

	await emitPayoutFailedEvent(ctx, failed.payout, retryable);

	if (retryable && failed.recipient?.mode === "instant") {
		const depth = await countPayoutRetryDepth(ctx.adapter, failed.payout);
		if (depth < MAX_AUTOMATIC_RETRY_DEPTH) {
			await enqueueAutomaticRetryJob(
				ctx,
				failed.payout.id,
				deps?.retryDelayMs ?? DEFAULT_AUTOMATIC_RETRY_DELAY_MS,
			);
		}
	}

	await recordFundsSafely();

	return { handled: true };
};

export const reconcileSplitPayoutStatusJob = async (
	ctx: SenlyPluginContext,
	input: ReconcilePayoutStatusJobPayload,
	_options: ResolvedSplitsOptions,
	deps?: SplitPayoutDeps,
): Promise<void> => {
	const attempt = input.attempt ?? 1;
	if (attempt < 1 || attempt > MAX_RECONCILE_ATTEMPTS) {
		return;
	}
	const payout = await findSplitPayoutById(ctx.adapter, input.splitPayoutId);
	if (
		!payout ||
		payout.status !== "processing" ||
		!payout.providerOriginatorConversationId
	) {
		return;
	}
	const recipient = await findRecipientById(ctx.adapter, payout.recipientId);
	if (!recipient) {
		return;
	}
	const transport =
		deps?.transport ??
		resolveSplitPayoutTransport(recipient.destination.type, ctx);
	if (!transport.queryPayoutStatus) {
		await emitPayoutReviewRequiredEvent(
			ctx,
			payout,
			"reconciliation_exhausted",
		);
		return;
	}

	const asOf = now();
	let callbackUrls: SplitCallbackUrls;
	try {
		callbackUrls = buildSplitCallbackUrls(ctx, transport, payout.id, asOf);
	} catch (error) {
		ctx.logger?.warn(
			"Skipped split payout status reconciliation because callback URL is unavailable.",
			{ splitPayoutId: payout.id, error },
		);
		await emitPayoutReviewRequiredEvent(
			ctx,
			payout,
			"callback_url_unavailable",
		);
		return;
	}

	try {
		const timeoutMs = transport.callTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
		await transport.queryPayoutStatus({
			originatorConversationId: payout.providerOriginatorConversationId,
			conversationId: payout.providerConversationId,
			resultUrl: callbackUrls.resultUrl,
			timeoutUrl: callbackUrls.timeoutUrl,
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		ctx.logger?.warn("Split payout status reconciliation query failed.", {
			splitPayoutId: payout.id,
			attempt,
			error,
		});
	}

	const latest = await findSplitPayoutById(ctx.adapter, payout.id);
	if (!latest || latest.status !== "processing") {
		return;
	}

	if (attempt >= MAX_RECONCILE_ATTEMPTS) {
		ctx.logger?.warn(
			"Split payout status reconciliation exhausted attempts while payout remained processing.",
			{ splitPayoutId: latest.id, attempts: attempt },
		);
		await emitPayoutReviewRequiredEvent(
			ctx,
			latest,
			"reconciliation_exhausted",
		);
		return;
	}

	const nextAttempt = attempt + 1;
	const nextPayload: ReconcilePayoutStatusJobPayload = {
		splitPayoutId: payout.id,
		attempt: nextAttempt,
	};
	if (input.batchId) {
		nextPayload.batchId = input.batchId;
	}
	await ctx.jobs.enqueue<ReconcilePayoutStatusJobPayload>(
		SPLIT_JOB_RECONCILE_PAYOUT,
		nextPayload,
		{
			delay: deps?.reconcileDelayMs ?? DEFAULT_RECONCILE_DELAY_MS,
			jobId: reconcileJobIdFor(payout.id, nextAttempt, input.batchId),
		},
	);
};

export const reconcileSplitPayout = async (
	ctx: SenlyPluginContext,
	input: ReconcileSplitPayoutInput,
	_options: ResolvedSplitsOptions,
): Promise<SplitPayoutReconcileResult> => {
	const payout = await findSplitPayoutById(ctx.adapter, input.splitPayoutId);
	if (!payout) {
		throw new ApiError(
			`Split payout '${input.splitPayoutId}' was not found.`,
			"SPLIT_PAYOUT_NOT_FOUND",
			404,
		);
	}

	if (payout.status === "succeeded" || payout.status === "failed") {
		return {
			splitPayout: toPublicSplitPayout(payout),
			action: "already_settled",
		};
	}

	const timestamp = now().getTime();
	if (payout.status === "pending") {
		const recipient = await findRecipientById(ctx.adapter, payout.recipientId);
		const automatic = recipient?.mode === "instant";
		await enqueueDispatchJob(
			ctx,
			payout.id,
			automatic,
			`split-payout-reconcile-${payout.id}-${timestamp}`,
		);
		return {
			splitPayout: toPublicSplitPayout(payout),
			action: "dispatched",
		};
	}

	const batchId = `op-${timestamp}`;
	await ctx.jobs.enqueue<ReconcilePayoutStatusJobPayload>(
		SPLIT_JOB_RECONCILE_PAYOUT,
		{ splitPayoutId: payout.id, attempt: 1, batchId },
		{ jobId: reconcileJobIdFor(payout.id, 1, batchId) },
	);
	return {
		splitPayout: toPublicSplitPayout(payout),
		action: "reconcile_enqueued",
	};
};

export const resolveSplitPayout = async (
	ctx: SenlyPluginContext,
	input: ResolveSplitPayoutInput,
	_options: ResolvedSplitsOptions,
): Promise<SplitPayout> => {
	const existing = await findSplitPayoutById(ctx.adapter, input.splitPayoutId);
	if (!existing) {
		throw new ApiError(
			`Split payout '${input.splitPayoutId}' was not found.`,
			"SPLIT_PAYOUT_NOT_FOUND",
			404,
		);
	}
	if (existing.status === "succeeded" || existing.status === "failed") {
		throw splitsErrors.payoutAlreadySettled();
	}

	const completedAt = now();
	if (input.outcome === "succeeded") {
		const settled = await runWithTransaction(ctx.adapter, async () => {
			await lockRecipientRow(ctx.adapter, existing.recipientId);
			const locked = await lockSplitPayoutRow(ctx.adapter, existing.id);
			if (!locked) {
				throw new ApiError(
					`Split payout '${input.splitPayoutId}' was not found.`,
					"SPLIT_PAYOUT_NOT_FOUND",
					404,
				);
			}
			if (locked.status === "succeeded" || locked.status === "failed") {
				throw splitsErrors.payoutAlreadySettled();
			}
			const updated = await updateSplitPayoutRow(ctx.adapter, {
				splitPayoutId: locked.id,
				status: "succeeded",
				providerTransactionId:
					input.providerTransactionId?.trim() || locked.providerTransactionId,
				failureCode: null,
				retryable: false,
				completedAt,
			});
			if (!updated) {
				throw new ApiError(
					`Split payout '${input.splitPayoutId}' was not found.`,
					"SPLIT_PAYOUT_NOT_FOUND",
					404,
				);
			}
			await appendLedgerEntry(ctx.adapter, {
				recipientId: updated.recipientId,
				currency: updated.currency,
				kind: "payout_settled",
				amount: 0,
				splitPayoutId: updated.id,
				idempotencyKey: `settle:${updated.id}`,
				createdAt: completedAt,
			});
			return updated;
		});

		await ctx.events.emit(
			splitsEvents.payoutSucceeded.name,
			{ splitPayout: toEventPayout(settled) },
			{
				objectType: "split_payout",
				objectId: settled.id,
				idempotencyKey: `split.payout.succeeded:${settled.id}`,
			},
		);

		return toPublicSplitPayout(settled);
	}

	const failureCode = input.failureCode?.trim() || OPERATOR_FAILED_DEFAULT_CODE;
	const retryable = input.retryable ?? false;
	const failed = await failPayoutAtomically(ctx, {
		recipientId: existing.recipientId,
		splitPayoutId: existing.id,
		failureCode,
		retryable,
		completedAt,
		providerTransactionId:
			input.providerTransactionId?.trim() || existing.providerTransactionId,
		allowedStatuses: ["pending", "processing"],
	});
	if (!failed) {
		throw splitsErrors.payoutAlreadySettled();
	}

	await emitPayoutFailedEvent(ctx, failed.payout, retryable);
	return toPublicSplitPayout(failed.payout);
};

export const sweepStuckSplitPayouts = async (
	ctx: SenlyPluginContext,
	_options: ResolvedSplitsOptions,
	sweepOptions?: SweepStuckPayoutsOptions,
): Promise<SweepStuckPayoutsResult> => {
	const asOf = sweepOptions?.now ?? now();
	const stalePendingMs =
		sweepOptions?.stalePendingMs ?? STALE_PENDING_PAYOUT_MS;
	const staleProcessingMs =
		sweepOptions?.staleProcessingMs ?? STALE_PROCESSING_PAYOUT_MS;
	const staleProcessingReviewMs =
		sweepOptions?.staleProcessingReviewMs ?? STALE_PROCESSING_REVIEW_MS;
	const limit = sweepOptions?.limit ?? STALE_PAYOUT_SWEEP_LIMIT;
	const slot = Math.floor(asOf.getTime() / SWEEP_STUCK_PAYOUTS_INTERVAL_MS);

	const stalePendingCutoff = new Date(asOf.getTime() - stalePendingMs);
	const stalePending = await findStaleSplitPayouts(ctx.adapter, {
		status: "pending",
		createdBefore: stalePendingCutoff,
		limit,
	});

	let dispatchedPendingCount = 0;
	for (const payout of stalePending) {
		const recipient = await findRecipientById(ctx.adapter, payout.recipientId);
		const automatic = recipient?.mode === "instant";
		await enqueueDispatchJob(
			ctx,
			payout.id,
			automatic,
			`split-payout-sweep-${payout.id}-${slot}`,
		);
		dispatchedPendingCount += 1;
	}

	const staleProcessingCutoff = new Date(asOf.getTime() - staleProcessingMs);
	const staleProcessingReviewCutoff = new Date(
		asOf.getTime() - staleProcessingReviewMs,
	);
	const staleProcessing = await findStaleSplitPayouts(ctx.adapter, {
		status: "processing",
		createdBefore: staleProcessingCutoff,
		limit,
	});

	let reconciledProcessingCount = 0;
	let reviewAlertedCount = 0;
	for (const payout of staleProcessing) {
		if (payout.providerOriginatorConversationId) {
			await ctx.jobs.enqueue<ReconcilePayoutStatusJobPayload>(
				SPLIT_JOB_RECONCILE_PAYOUT,
				{ splitPayoutId: payout.id, attempt: 1 },
				{ jobId: reconcileJobIdFor(payout.id, 1) },
			);
			reconciledProcessingCount += 1;
		}
		if (
			new Date(payout.createdAt).getTime() <=
			staleProcessingReviewCutoff.getTime()
		) {
			await emitPayoutReviewRequiredEvent(ctx, payout, "stale_processing");
			reviewAlertedCount += 1;
		}
	}

	return {
		dispatchedPendingCount,
		reconciledProcessingCount,
		reviewAlertedCount,
	};
};

export const runAutomaticPayoutRetryJob = async (
	ctx: SenlyPluginContext,
	payload: RetryAutomaticPayoutJobPayload,
	options: ResolvedSplitsOptions,
): Promise<void> => {
	try {
		await retrySplitPayout(
			ctx,
			{ splitPayoutId: payload.splitPayoutId, automatic: true },
			options,
		);
	} catch (error) {
		if (
			isSenlyPluginError(error) &&
			IGNORABLE_AUTOMATIC_RETRY_CODES.has(error.code)
		) {
			ctx.logger?.warn(
				"Skipped automatic split payout retry because payout or recipient state changed.",
				{
					splitPayoutId: payload.splitPayoutId,
					code: error.code,
				},
			);
			return;
		}
		if (
			isSenlyPluginError(error) &&
			error.code === "SPLIT_DAILY_LIMIT_EXCEEDED"
		) {
			const failed = await findSplitPayoutById(
				ctx.adapter,
				payload.splitPayoutId,
			);
			if (!failed || failed.status !== "failed" || !failed.retryable) {
				return;
			}
			const depth = await countPayoutRetryDepth(ctx.adapter, failed);
			const reschedules = payload.dailyLimitReschedules ?? 0;
			const dailyLimit = moneyOptionForCurrency(
				options.dailyLimit,
				failed.currency,
			);
			if (
				dailyLimit === undefined ||
				depth >= MAX_AUTOMATIC_RETRY_DEPTH ||
				reschedules >= MAX_AUTOMATIC_RETRY_DEPTH
			) {
				ctx.logger?.warn(
					"Stopped automatic split payout retry because daily limit retry bound was reached.",
					{
						splitPayoutId: payload.splitPayoutId,
						depth,
						reschedules,
					},
				);
				return;
			}
			const delayMs = await computeDailyLimitRetryDelayMs(ctx.adapter, {
				recipientId: failed.recipientId,
				currency: failed.currency,
				dailyLimit,
				neededAmount: failed.grossAmount,
				excludePayoutId: failed.id,
				now: now(),
			});
			if (delayMs === null) {
				ctx.logger?.warn(
					"Stopped automatic split payout retry because payout exceeds daily limit.",
					{ splitPayoutId: payload.splitPayoutId },
				);
				return;
			}
			const nextReschedule = reschedules + 1;
			await ctx.jobs.enqueue<RetryAutomaticPayoutJobPayload>(
				SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
				{
					splitPayoutId: failed.id,
					dailyLimitReschedules: nextReschedule,
				},
				{
					delay: delayMs,
					jobId: `split-retry-${failed.id}-dl-${nextReschedule}`,
				},
			);
			return;
		}
		throw error;
	}
};
