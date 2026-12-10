import { DEFAULT_CURRENCY } from "@senly/shared";

import { readCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import { moneyOptionForCurrency } from "@/core/init/money-options";
import type {
	SenlyPluginContext,
	SenlyRefundHookEvent,
} from "@/core/plugins/types";
import type {
	CheckoutSessionResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	PriceResponse,
} from "@/core/schemas";

import { splitsEvents } from "./events";
import {
	calculateRefundOffsets,
	calculateSplitAllocations,
	computeSplitBalance,
	prorateLineBase,
} from "./math";
import {
	appendLedgerEntry,
	buildActiveScopeKey,
	findActiveRuleByScope,
	findAllLedgerEntriesByRecipient,
	findAllSplitPayoutsByRecipient,
	findLedgerEntriesByPaymentIntent,
	findRecipientById,
	lockRecipientRow,
} from "./store";
import type {
	ResolvedSplitsOptions,
	SplitCurrency,
	SplitRecipient,
	SplitRefundPolicy,
	SplitRule,
	SplitRuleScope,
} from "./types";

export const SPLIT_JOB_INITIATE_INSTANT_PAYOUT = "initiateInstantPayout";
export const SPLIT_JOB_RELEASE_PENDING = "releasePending";

export interface InitiateInstantPayoutJobPayload {
	recipientId: string;
	currency: SplitCurrency;
}

export interface ReleasePendingJobPayload {
	recipientId: string;
	paymentIntentId: string;
}

export type SplitAllocationItem = {
	recipientId: string;
	ruleId: string;
	lineItemId: string | null;
	amount: number;
};

export interface AllocatePaymentSplitsResult {
	allocations: SplitAllocationItem[];
}

export interface ReleasePendingSplitInput {
	recipientId: string;
	paymentIntentId: string;
}

export interface ReleasePendingSplitResult {
	releasedAmount: number;
	currency: SplitCurrency;
}

interface AllocateTransactionResult {
	allocations: SplitAllocationItem[];
	createdAllocations: SplitAllocationItem[];
	instantPayoutRecipients: string[];
	delayedReleases: Array<{
		recipientId: string;
		delayHours: number;
	}>;
}

interface RefundTransactionResult {
	appliedOffsets: Array<{
		recipientId: string;
		pendingOffset: number;
		availableOffset: number;
	}>;
	negativeBalances: Array<{
		recipientId: string;
		available: number;
	}>;
}

interface PlannedAllocation {
	recipientId: string;
	ruleId: string;
	refundPolicy: SplitRefundPolicy;
	releaseDelayHours: number;
	lineItemId: string | null;
	amount: number;
}

interface RecipientCreditSummary {
	originalCredit: number;
	ruleId: string | null;
	refundPolicy: SplitRefundPolicy;
}

const HOUR_MS = 3_600_000;
const DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS = 1000;
const RELEASE_KEY_PREFIX = "release:";

const resolveEffectiveMinimumPayout = (
	recipient: SplitRecipient,
	options: ResolvedSplitsOptions,
	currency: SplitCurrency,
): number =>
	moneyOptionForCurrency(recipient.minimumPayout, currency) ??
	moneyOptionForCurrency(options.minimumPayout, currency) ??
	DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS;

const shouldEnqueueInstantPayout = async (
	ctx: SenlyPluginContext,
	recipientId: string,
	currency: SplitCurrency,
	options: ResolvedSplitsOptions,
	asOf: Date,
): Promise<boolean> => {
	const recipient = await findRecipientById(ctx.adapter, recipientId);
	if (
		!recipient ||
		recipient.status !== "active" ||
		recipient.mode !== "instant"
	) {
		return false;
	}
	const entries = await findAllLedgerEntriesByRecipient(ctx.adapter, {
		recipientId,
		currency,
	});
	const payouts = await findAllSplitPayoutsByRecipient(ctx.adapter, {
		recipientId,
		currency,
	});
	const balance = computeSplitBalance({
		recipientId,
		currency,
		entries,
		payouts,
		now: asOf,
	});
	return (
		balance.available >=
		resolveEffectiveMinimumPayout(recipient, options, currency)
	);
};

const resolvePaymentLevelBaseAmount = async (
	ctx: SenlyPluginContext,
	rule: SplitRule,
	paymentIntent: PaymentIntentResponse,
	invoice: InvoiceResponse | null,
	checkoutSession: CheckoutSessionResponse | null,
): Promise<number> => {
	if (rule.base === "gross") {
		return paymentIntent.amount;
	}
	if (invoice && invoice.tax > 0 && invoice.total > 0) {
		const invoicePreTax = Math.max(0, invoice.subtotal - invoice.discount);
		return prorateLineBase(invoicePreTax, paymentIntent.amount, invoice.total);
	}
	if (checkoutSession) {
		const internalMetadata =
			await ctx.internalAdapter.findCheckoutSessionInternalMetadata?.(
				checkoutSession.id,
			);
		const snapshot = internalMetadata
			? readCheckoutChargeSnapshot(internalMetadata, paymentIntent.id)
			: null;
		if (snapshot && snapshot.tax_amount > 0) {
			const gross = snapshot.net_amount + snapshot.tax_amount;
			if (gross > 0) {
				return prorateLineBase(
					snapshot.net_amount,
					paymentIntent.amount,
					gross,
				);
			}
		}
	}
	return paymentIntent.amount;
};

export const allocatePaymentSplits = async (
	ctx: SenlyPluginContext,
	paymentIntentId: string,
	options: ResolvedSplitsOptions,
): Promise<AllocatePaymentSplitsResult> => {
	const paymentIntent =
		await ctx.internalAdapter.findPaymentIntentById(paymentIntentId);
	if (
		!paymentIntent ||
		paymentIntent.currency !== DEFAULT_CURRENCY ||
		paymentIntent.amount <= 0
	) {
		return { allocations: [] };
	}

	const currency: SplitCurrency = DEFAULT_CURRENCY;
	const canonicalPaymentIntentId = paymentIntent.id;
	const checkoutSession =
		await ctx.internalAdapter.findCheckoutSessionByPaymentIntentId(
			canonicalPaymentIntentId,
		);
	const invoice = paymentIntent.invoice_id
		? await ctx.internalAdapter.findInvoiceById(paymentIntent.invoice_id)
		: null;
	const invoiceItems = invoice
		? await ctx.internalAdapter.findInvoiceItemsByInvoice(invoice.id)
		: [];

	const priceCache = new Map<string, PriceResponse | null>();
	const findCachedPrice = async (
		priceId: string,
	): Promise<PriceResponse | null> => {
		if (priceCache.has(priceId)) {
			return priceCache.get(priceId) ?? null;
		}
		const price = await ctx.internalAdapter.findPriceById(priceId, {
			includeArchived: true,
		});
		priceCache.set(priceId, price);
		return price;
	};

	const txResult = await runWithTransaction(
		ctx.adapter,
		async (): Promise<AllocateTransactionResult> => {
			const allocatedAt = now();
			const existingEntries = await findLedgerEntriesByPaymentIntent(
				ctx.adapter,
				canonicalPaymentIntentId,
				{ currency },
			);
			const existingCredits = existingEntries.filter(
				(entry) => entry.kind === "allocation_credit",
			);
			if (existingCredits.length > 0) {
				return {
					allocations: existingCredits.map((entry) => ({
						recipientId: entry.recipientId,
						ruleId: entry.ruleId ?? "",
						lineItemId: entry.lineItemId,
						amount: entry.amount,
					})),
					createdAllocations: [],
					instantPayoutRecipients: [],
					delayedReleases: [],
				};
			}

			const ruleCache = new Map<string, SplitRule | null>();
			const findCachedActiveRule = async (
				scope: SplitRuleScope,
			): Promise<SplitRule | null> => {
				const cacheKey = buildActiveScopeKey(scope, currency);
				if (ruleCache.has(cacheKey)) {
					return ruleCache.get(cacheKey) ?? null;
				}
				const rule = await findActiveRuleByScope(ctx.adapter, scope, currency);
				ruleCache.set(cacheKey, rule);
				return rule;
			};

			const resolveItemRule = async (
				priceId: string | null,
			): Promise<SplitRule | null> => {
				if (priceId) {
					const priceRule = await findCachedActiveRule({
						type: "price",
						priceId,
					});
					if (priceRule) return priceRule;
					const price = await findCachedPrice(priceId);
					if (price?.product_id) {
						const productRule = await findCachedActiveRule({
							type: "product",
							productId: price.product_id,
						});
						if (productRule) return productRule;
					}
				}
				return findCachedActiveRule({ type: "account" });
			};

			const planned: PlannedAllocation[] = [];
			const pushRuleAllocations = (
				rule: SplitRule,
				baseAmount: number,
				lineItemId: string | null,
			): void => {
				if (baseAmount <= 0) return;
				const shares = calculateSplitAllocations(baseAmount, rule.shares);
				for (const share of shares) {
					if (share.amount <= 0) continue;
					planned.push({
						recipientId: share.recipientId,
						ruleId: rule.id,
						refundPolicy: rule.refundPolicy,
						releaseDelayHours: rule.releaseDelayHours,
						lineItemId,
						amount: share.amount,
					});
				}
			};

			const paymentIntentRule = await findCachedActiveRule({
				type: "payment_intent",
				paymentIntentId: canonicalPaymentIntentId,
			});
			const checkoutSessionRule =
				paymentIntentRule || !checkoutSession
					? null
					: await findCachedActiveRule({
							type: "checkout_session",
							checkoutSessionId: checkoutSession.id,
						});
			const paymentLevelRule = paymentIntentRule ?? checkoutSessionRule;

			if (paymentLevelRule) {
				const baseAmount = await resolvePaymentLevelBaseAmount(
					ctx,
					paymentLevelRule,
					paymentIntent,
					invoice,
					checkoutSession,
				);
				pushRuleAllocations(paymentLevelRule, baseAmount, null);
			} else if (invoice && invoiceItems.length > 0) {
				for (const item of invoiceItems) {
					const rule = await resolveItemRule(item.price_id);
					if (!rule) continue;
					const linePreTax = Math.max(0, item.amount - item.discount_amount);
					const lineGross = Math.max(0, linePreTax + item.tax_amount);
					const rawLineBase = rule.base === "gross" ? lineGross : linePreTax;
					const effectiveBase =
						invoice.total > 0
							? prorateLineBase(
									rawLineBase,
									paymentIntent.amount,
									invoice.total,
								)
							: 0;
					pushRuleAllocations(rule, effectiveBase, item.id);
				}
			} else {
				const singlePriceId =
					checkoutSession && checkoutSession.line_items.length === 1
						? (checkoutSession.line_items[0]?.price_id ?? null)
						: null;
				const standaloneRule = await resolveItemRule(singlePriceId);
				if (standaloneRule) {
					const baseAmount = await resolvePaymentLevelBaseAmount(
						ctx,
						standaloneRule,
						paymentIntent,
						invoice,
						checkoutSession,
					);
					pushRuleAllocations(standaloneRule, baseAmount, null);
				}
			}

			if (planned.length === 0) {
				return {
					allocations: [],
					createdAllocations: [],
					instantPayoutRecipients: [],
					delayedReleases: [],
				};
			}

			const allocations: SplitAllocationItem[] = [];
			const createdAllocations: SplitAllocationItem[] = [];
			const immediateRecipients = new Set<string>();
			const delayedHoursByRecipient = new Map<string, number>();

			for (const item of planned) {
				const availableAt =
					item.releaseDelayHours === 0
						? null
						: new Date(
								allocatedAt.getTime() + item.releaseDelayHours * HOUR_MS,
							);
				const { entry, created } = await appendLedgerEntry(ctx.adapter, {
					recipientId: item.recipientId,
					currency,
					kind: "allocation_credit",
					amount: item.amount,
					ruleId: item.ruleId,
					refundPolicy: item.refundPolicy,
					paymentIntentId: canonicalPaymentIntentId,
					lineItemId: item.lineItemId,
					availableAt,
					idempotencyKey: `alloc:${canonicalPaymentIntentId}:${item.lineItemId ?? "payment"}:${item.recipientId}`,
					createdAt: allocatedAt,
				});

				const allocationRecord: SplitAllocationItem = {
					recipientId: entry.recipientId,
					ruleId: entry.ruleId ?? item.ruleId,
					lineItemId: entry.lineItemId,
					amount: entry.amount,
				};
				allocations.push(allocationRecord);

				if (created) {
					createdAllocations.push(allocationRecord);
					if (item.releaseDelayHours === 0) {
						immediateRecipients.add(item.recipientId);
					} else {
						const existingDelay =
							delayedHoursByRecipient.get(item.recipientId) ?? 0;
						delayedHoursByRecipient.set(
							item.recipientId,
							Math.max(existingDelay, item.releaseDelayHours),
						);
					}
				}
			}

			const instantPayoutRecipients: string[] = [];
			for (const recipientId of immediateRecipients) {
				const eligible = await shouldEnqueueInstantPayout(
					ctx,
					recipientId,
					currency,
					options,
					allocatedAt,
				);
				if (eligible) {
					instantPayoutRecipients.push(recipientId);
				}
			}

			const delayedReleases = Array.from(
				delayedHoursByRecipient.entries(),
				([recipientId, delayHours]) => ({ recipientId, delayHours }),
			);

			return {
				allocations,
				createdAllocations,
				instantPayoutRecipients,
				delayedReleases,
			};
		},
	);

	if (txResult.createdAllocations.length > 0) {
		await ctx.events.emit(
			splitsEvents.allocated.name,
			{
				paymentIntentId: canonicalPaymentIntentId,
				currency,
				allocations: txResult.createdAllocations,
			},
			{
				objectType: "payment_intent",
				objectId: canonicalPaymentIntentId,
				idempotencyKey: `split.allocated:${canonicalPaymentIntentId}`,
			},
		);
	}

	for (const recipientId of txResult.instantPayoutRecipients) {
		await ctx.jobs.enqueue<InitiateInstantPayoutJobPayload>(
			SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			{ recipientId, currency },
			{ jobId: `split-instant-${canonicalPaymentIntentId}-${recipientId}` },
		);
	}

	for (const release of txResult.delayedReleases) {
		await ctx.jobs.enqueue<ReleasePendingJobPayload>(
			SPLIT_JOB_RELEASE_PENDING,
			{
				recipientId: release.recipientId,
				paymentIntentId: canonicalPaymentIntentId,
			},
			{
				delay: release.delayHours * HOUR_MS,
				jobId: `split-release-${canonicalPaymentIntentId}-${release.recipientId}`,
			},
		);
	}

	return { allocations: txResult.allocations };
};

export const releasePendingSplit = async (
	ctx: SenlyPluginContext,
	input: ReleasePendingSplitInput,
	options: ResolvedSplitsOptions,
): Promise<ReleasePendingSplitResult> => {
	const currency: SplitCurrency = DEFAULT_CURRENCY;

	const txResult = await runWithTransaction(ctx.adapter, async () => {
		const releasedAt = now();
		await lockRecipientRow(ctx.adapter, input.recipientId);

		const entries = await findLedgerEntriesByPaymentIntent(
			ctx.adapter,
			input.paymentIntentId,
			{ recipientId: input.recipientId, currency },
		);

		const releasedCreditIds = new Set<string>();
		let pendingRefundSum = 0;
		for (const entry of entries) {
			if (
				entry.kind === "allocation_released" &&
				entry.idempotencyKey.startsWith(RELEASE_KEY_PREFIX)
			) {
				releasedCreditIds.add(
					entry.idempotencyKey.slice(RELEASE_KEY_PREFIX.length),
				);
			} else if (entry.kind === "pending_refund_debit") {
				pendingRefundSum += entry.amount;
			}
		}

		const unreleasedCredits = entries.filter(
			(entry) =>
				entry.kind === "allocation_credit" &&
				entry.availableAt !== null &&
				!releasedCreditIds.has(entry.id),
		);

		if (unreleasedCredits.length === 0) {
			return { releasedAmount: 0, enqueueInstantPayout: false };
		}

		let newlyReleasedCreditSum = 0;
		let createdCount = 0;
		for (const credit of unreleasedCredits) {
			const { created } = await appendLedgerEntry(ctx.adapter, {
				recipientId: input.recipientId,
				currency,
				kind: "allocation_released",
				amount: 0,
				ruleId: credit.ruleId,
				paymentIntentId: credit.paymentIntentId,
				lineItemId: credit.lineItemId,
				idempotencyKey: `${RELEASE_KEY_PREFIX}${credit.id}`,
				createdAt: releasedAt,
			});
			if (created) {
				createdCount += 1;
				newlyReleasedCreditSum += credit.amount;
			}
		}

		if (createdCount === 0) {
			return { releasedAmount: 0, enqueueInstantPayout: false };
		}

		const releasedAmount = Math.max(
			0,
			newlyReleasedCreditSum + pendingRefundSum,
		);
		const enqueueInstantPayout = await shouldEnqueueInstantPayout(
			ctx,
			input.recipientId,
			currency,
			options,
			releasedAt,
		);

		return { releasedAmount, enqueueInstantPayout };
	});

	if (txResult.enqueueInstantPayout) {
		await ctx.jobs.enqueue<InitiateInstantPayoutJobPayload>(
			SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			{ recipientId: input.recipientId, currency },
			{
				jobId: `split-instant-release-${input.paymentIntentId}-${input.recipientId}`,
			},
		);
	}

	return {
		releasedAmount: txResult.releasedAmount,
		currency,
	};
};

export const applyRefundSplits = async (
	ctx: SenlyPluginContext,
	event: SenlyRefundHookEvent,
): Promise<void> => {
	const refund = event.refund;
	if (refund.currency !== DEFAULT_CURRENCY || refund.amount <= 0) {
		return;
	}

	const currency: SplitCurrency = DEFAULT_CURRENCY;
	const paymentIntent = await ctx.internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	if (
		!paymentIntent ||
		paymentIntent.currency !== DEFAULT_CURRENCY ||
		paymentIntent.amount <= 0
	) {
		return;
	}

	const paymentIntentId = paymentIntent.id;
	const refundId = refund.id;

	const txResult = await runWithTransaction(
		ctx.adapter,
		async (): Promise<RefundTransactionResult> => {
			const refundAt = now();
			const initialPiEntries = await findLedgerEntriesByPaymentIntent(
				ctx.adapter,
				paymentIntentId,
				{ currency },
			);

			const initialCredits = initialPiEntries.filter(
				(entry) => entry.kind === "allocation_credit",
			);
			if (initialCredits.length === 0) {
				return {
					appliedOffsets: [],
					negativeBalances: [],
				};
			}

			const recipientIdsToLock = Array.from(
				new Set(initialCredits.map((entry) => entry.recipientId)),
			).sort();
			// Lock recipient rows in sorted order before reading balances to prevent deadlocks across concurrent refunds and payouts.
			for (const recipientId of recipientIdsToLock) {
				await lockRecipientRow(ctx.adapter, recipientId);
			}

			const piEntries = await findLedgerEntriesByPaymentIntent(
				ctx.adapter,
				paymentIntentId,
				{ currency },
			);
			const creditEntries = piEntries.filter(
				(entry) => entry.kind === "allocation_credit",
			);

			const alreadyProcessed = piEntries.some(
				(entry) =>
					entry.refundId === refundId &&
					(entry.kind === "pending_refund_debit" ||
						entry.kind === "refund_debit"),
			);
			if (alreadyProcessed) {
				return {
					appliedOffsets: [],
					negativeBalances: [],
				};
			}

			const recipientOrder: string[] = [];
			const summaryByRecipient = new Map<string, RecipientCreditSummary>();
			for (const credit of creditEntries) {
				const policy: SplitRefundPolicy =
					credit.refundPolicy ?? "carry_negative";
				const existing = summaryByRecipient.get(credit.recipientId);
				if (!existing) {
					recipientOrder.push(credit.recipientId);
					summaryByRecipient.set(credit.recipientId, {
						originalCredit: credit.amount,
						ruleId: credit.ruleId,
						refundPolicy: policy,
					});
				} else {
					existing.originalCredit += credit.amount;
					if (policy === "carry_negative") {
						existing.refundPolicy = "carry_negative";
					}
				}
			}

			const recipientInputs: Array<{
				recipientId: string;
				originalCredit: number;
				alreadyRefunded: number;
				pendingCredit: number;
				availableBalance: number;
				refundPolicy: SplitRefundPolicy;
			}> = [];

			for (const recipientId of recipientOrder) {
				const summary = summaryByRecipient.get(recipientId);
				if (!summary) continue;

				const recipientPiEntries = piEntries.filter(
					(entry) => entry.recipientId === recipientId,
				);
				let alreadyRefunded = 0;
				for (const entry of recipientPiEntries) {
					if (
						entry.kind === "pending_refund_debit" ||
						entry.kind === "refund_debit"
					) {
						alreadyRefunded += Math.max(0, -entry.amount);
					}
				}

				const piBalance = computeSplitBalance({
					recipientId,
					currency,
					entries: recipientPiEntries,
					payouts: [],
					now: refundAt,
				});

				const allEntries = await findAllLedgerEntriesByRecipient(ctx.adapter, {
					recipientId,
					currency,
				});
				const allPayouts = await findAllSplitPayoutsByRecipient(ctx.adapter, {
					recipientId,
					currency,
				});
				const fullBalance = computeSplitBalance({
					recipientId,
					currency,
					entries: allEntries,
					payouts: allPayouts,
					now: refundAt,
				});

				recipientInputs.push({
					recipientId,
					originalCredit: summary.originalCredit,
					alreadyRefunded,
					pendingCredit: piBalance.pending,
					availableBalance: fullBalance.available,
					refundPolicy: summary.refundPolicy,
				});
			}

			const computedOffsets = calculateRefundOffsets({
				originalPaymentAmount: paymentIntent.amount,
				refundAmount: refund.amount,
				recipients: recipientInputs,
			});

			const appliedOffsets: Array<{
				recipientId: string;
				pendingOffset: number;
				availableOffset: number;
			}> = [];
			const negativeBalances: Array<{
				recipientId: string;
				available: number;
			}> = [];

			for (const offset of computedOffsets) {
				const summary = summaryByRecipient.get(offset.recipientId);
				if (!summary) continue;

				let createdPending = 0;
				let createdAvailable = 0;

				if (offset.pendingOffset > 0) {
					const { created } = await appendLedgerEntry(ctx.adapter, {
						recipientId: offset.recipientId,
						currency,
						kind: "pending_refund_debit",
						amount: -offset.pendingOffset,
						ruleId: summary.ruleId,
						refundPolicy: summary.refundPolicy,
						paymentIntentId,
						refundId,
						idempotencyKey: `prefund:${refundId}:${offset.recipientId}`,
						createdAt: refundAt,
					});
					if (created) {
						createdPending = offset.pendingOffset;
					}
				}

				if (offset.availableOffset > 0) {
					const { created } = await appendLedgerEntry(ctx.adapter, {
						recipientId: offset.recipientId,
						currency,
						kind: "refund_debit",
						amount: -offset.availableOffset,
						ruleId: summary.ruleId,
						refundPolicy: summary.refundPolicy,
						paymentIntentId,
						refundId,
						idempotencyKey: `refund:${refundId}:${offset.recipientId}`,
						createdAt: refundAt,
					});
					if (created) {
						createdAvailable = offset.availableOffset;
						if (offset.resultingAvailable < 0) {
							negativeBalances.push({
								recipientId: offset.recipientId,
								available: offset.resultingAvailable,
							});
						}
					}
				}

				if (createdPending > 0 || createdAvailable > 0) {
					appliedOffsets.push({
						recipientId: offset.recipientId,
						pendingOffset: createdPending,
						availableOffset: createdAvailable,
					});
				}
			}

			return { appliedOffsets, negativeBalances };
		},
	);

	if (txResult.appliedOffsets.length > 0) {
		await ctx.events.emit(
			splitsEvents.refundOffset.name,
			{
				refundId,
				paymentIntentId,
				currency,
				offsets: txResult.appliedOffsets,
			},
			{
				objectType: "refund",
				objectId: refundId,
				idempotencyKey: `split.refund_offset:${refundId}`,
			},
		);
	}

	for (const negative of txResult.negativeBalances) {
		await ctx.events.emit(
			splitsEvents.balanceNegative.name,
			{
				recipientId: negative.recipientId,
				currency,
				available: negative.available,
			},
			{
				objectType: "split_recipient",
				objectId: negative.recipientId,
				idempotencyKey: `split.balance_negative:${refundId}:${negative.recipientId}`,
			},
		);
	}
};
