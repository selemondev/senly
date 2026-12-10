import { ApiError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import { moneyOptionForCurrency } from "@/core/init/money-options";
import type { SenlyPluginContext } from "@/core/plugins/types";

import { splitsErrors } from "./errors";
import { splitsEvents } from "./events";
import { computeSplitBalance, planSplitPayoutAmount } from "./math";
import {
	appendLedgerEntry,
	createSplitId,
	createSplitPayoutRow,
	findAllLedgerEntriesByRecipient,
	findAllSplitPayoutsByRecipient,
	findRecipientById,
	findSplitPayoutByConversation,
	findSplitPayoutById,
	findSplitPayoutByIdempotencyKey,
	lockRecipientRow,
	lockSplitPayoutRow,
	type StoredSplitPayout,
	sumRecentPayoutGrossAmount,
	toPublicSplitPayout,
	updateSplitPayoutRow,
} from "./store";
import {
	resolveSplitPayoutTransport,
	type SplitPayoutTransport,
} from "./transport";
import type {
	ResolvedSplitsOptions,
	SplitCurrency,
	SplitPayout,
	SplitPayoutStatus,
	SplitRecipient,
} from "./types";

export const SPLIT_JOB_DISPATCH_PAYOUT = "dispatchPayout";
export const SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT = "retryAutomaticPayout";

const DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS = 1000;
const DEFAULT_DISPATCH_TIMEOUT_MS = 30_000;
const DEFAULT_AUTOMATIC_RETRY_DELAY_MS = 15 * 60_000;
const ROLLING_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const FLOAT_SHORTFALL_FAILURE_CODE = "payout_insufficient_balance";
const DEFAULT_QUEUE_TIMEOUT_CODE = "PAYOUT_QUEUE_TIMEOUT";

const NON_RETRYABLE_PROVIDER_CODES = new Set([
	"2",
	"3",
	"11",
	"21",
	"2001",
	"2006",
	"2028",
	"2040",
	"8006",
	"SFC_IC0003",
]);

export interface DispatchSplitPayoutJobPayload {
	splitPayoutId: string;
	automatic?: boolean;
}

export interface RetryAutomaticPayoutJobPayload {
	splitPayoutId: string;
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
}

export interface SplitPayoutDeps {
	transport?: SplitPayoutTransport;
	retryDelayMs?: number;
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
	const normalizedBase = baseURL.replace(/\/+$/, "");
	const url = new URL(`${normalizedBase}${path}`);
	if (token) {
		url.searchParams.set("t", token);
	}
	return url.toString();
};

const enqueueDispatchJob = async (
	ctx: SenlyPluginContext,
	splitPayoutId: string,
	automatic: boolean,
): Promise<void> => {
	await ctx.jobs.enqueue<DispatchSplitPayoutJobPayload>(
		SPLIT_JOB_DISPATCH_PAYOUT,
		{ splitPayoutId, automatic },
		{ jobId: `split-payout-${splitPayoutId}` },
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
	const automatic = input.automatic ?? false;
	const explicitIdempotencyKey = input.idempotencyKey?.trim() || undefined;

	if (explicitIdempotencyKey) {
		const existing = await findSplitPayoutByIdempotencyKey(
			ctx.adapter,
			explicitIdempotencyKey,
		);
		if (existing) {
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

		const payout = await createSplitPayoutRow(ctx.adapter, {
			recipientId: recipient.id,
			currency: input.currency,
			grossAmount: planned.grossAmount,
			feeAmount: planned.feeAmount,
			netAmount: planned.netAmount,
			status: "pending",
			idempotencyKey,
			createdAt: asOf,
		});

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

	if (txResult.created) {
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
			await enqueueAutomaticRetryJob(ctx, failed.payout.id, retryDelayMs);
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
			await failAndNotify("SPLIT_DAILY_LIMIT_EXCEEDED", true);
			return;
		}
	}

	const shortfall = await transport.findBalanceShortfall({
		amount: payout.netAmount,
	});
	if (shortfall !== null) {
		await failAndNotify(FLOAT_SHORTFALL_FAILURE_CODE, true);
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

	const callbackToken = transport.signCallbackToken(payout.id, asOf);
	const resultUrl = buildCallbackUrl(
		ctx.baseURL,
		transport.resultCallbackPath,
		callbackToken,
	);
	const timeoutUrl = buildCallbackUrl(
		ctx.baseURL,
		transport.timeoutCallbackPath,
		callbackToken,
	);

	let ack: { originatorConversationId: string; conversationId: string };
	try {
		const timeoutMs = transport.callTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
		ack = await transport.sendPayout({
			originatorConversationId,
			phoneNumber: recipient.destination.phoneNumber,
			amount: payout.netAmount,
			remarks: `Split payout ${payout.id}`,
			resultUrl,
			timeoutUrl,
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (cause) {
		const classified = transport.classifySendFailure(cause);
		if (classified.outcome === "unknown") {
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
	const receivedAt = now();

	let attestedSplitPayoutId: string | null = null;
	if (transport.hasCallbackTokenSecret()) {
		attestedSplitPayoutId = transport.verifyCallbackToken(
			input.token,
			receivedAt,
		);
		if (!attestedSplitPayoutId) {
			throw new ApiError(
				"Invalid or expired split payout callback token.",
				"SPLIT_INVALID_CALLBACK_TOKEN",
				401,
			);
		}
	}

	const parsedResult =
		input.kind === "result" ? transport.parseResultCallback(input.body) : null;
	if (parsedResult?.interim) {
		return { handled: false };
	}

	const parsedTimeout =
		input.kind === "timeout"
			? transport.parseTimeoutCallback(input.body)
			: null;

	const originatorConversationId =
		parsedResult?.originatorConversationId ??
		parsedTimeout?.originatorConversationId ??
		null;
	const conversationId =
		parsedResult?.conversationId ?? parsedTimeout?.conversationId ?? null;

	const hasConversationIds = Boolean(
		originatorConversationId || conversationId,
	);

	const candidate = hasConversationIds
		? await findSplitPayoutByConversation(ctx.adapter, {
				originatorConversationId,
				conversationId,
			})
		: attestedSplitPayoutId
			? await findSplitPayoutById(ctx.adapter, attestedSplitPayoutId)
			: null;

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

	if (
		(originatorConversationId &&
			candidate.providerOriginatorConversationId &&
			candidate.providerOriginatorConversationId !==
				originatorConversationId) ||
		(conversationId &&
			candidate.providerConversationId &&
			candidate.providerConversationId !== conversationId)
	) {
		return { handled: false };
	}

	const recordFundsSafely = async (funds: {
		completedAt?: number;
		utilityAccountFunds?: number;
		workingAccountFunds?: number;
		chargesPaidAccountFunds?: number;
	}): Promise<void> => {
		try {
			await transport.recordAccountFunds(funds);
		} catch (error) {
			ctx.logger?.warn("Failed to record split payout account funds", error);
		}
	};

	if (parsedResult && parsedResult.success) {
		const completedAt =
			parsedResult.completedAt !== undefined
				? new Date(parsedResult.completedAt)
				: receivedAt;

		const settled = await runWithTransaction(ctx.adapter, async () => {
			await lockRecipientRow(ctx.adapter, candidate.recipientId);
			const locked = await lockSplitPayoutRow(ctx.adapter, candidate.id);
			if (
				!locked ||
				locked.status === "succeeded" ||
				locked.status === "failed"
			) {
				return null;
			}
			const updated = await updateSplitPayoutRow(ctx.adapter, {
				splitPayoutId: locked.id,
				status: "succeeded",
				providerTransactionId: parsedResult.transactionId,
				failureCode: null,
				retryable: false,
				completedAt,
			});
			if (!updated) return null;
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

		if (!settled) {
			return { handled: false };
		}

		await ctx.events.emit(
			splitsEvents.payoutSucceeded.name,
			{ splitPayout: toEventPayout(settled) },
			{
				objectType: "split_payout",
				objectId: settled.id,
				idempotencyKey: `split.payout.succeeded:${settled.id}`,
			},
		);

		await recordFundsSafely({
			completedAt: parsedResult.completedAt,
			utilityAccountFunds: parsedResult.utilityAccountFunds,
			workingAccountFunds: parsedResult.workingAccountFunds,
			chargesPaidAccountFunds: parsedResult.chargesPaidAccountFunds,
		});

		return { handled: true };
	}

	const failureCode =
		parsedResult?.providerCode ??
		parsedTimeout?.providerCode ??
		DEFAULT_QUEUE_TIMEOUT_CODE;
	const retryable = parsedResult
		? (parsedResult.retryable ??
			!NON_RETRYABLE_PROVIDER_CODES.has(parsedResult.providerCode))
		: true;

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
		await enqueueAutomaticRetryJob(
			ctx,
			failed.payout.id,
			deps?.retryDelayMs ?? DEFAULT_AUTOMATIC_RETRY_DELAY_MS,
		);
	}

	if (parsedResult) {
		await recordFundsSafely({
			completedAt: parsedResult.completedAt,
			utilityAccountFunds: parsedResult.utilityAccountFunds,
			workingAccountFunds: parsedResult.workingAccountFunds,
			chargesPaidAccountFunds: parsedResult.chargesPaidAccountFunds,
		});
	}

	return { handled: true };
};
