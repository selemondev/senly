import { DEFAULT_CURRENCY, packageQuantity } from "@senly/shared";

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

import { splitsErrors } from "./errors";
import { splitsEvents } from "./events";
import {
	calculateRefundOffsets,
	calculateSplitAllocations,
	computeSplitBalance,
	prorateLineBase,
} from "./math";
import {
	drainWork,
	stageEvent,
	stageWork,
	lockSplitPayment,
	refundReceipts,
	recordRefund,
	markRefundApplied,
} from "./recovery";
import {
	appendLedgerEntry,
	buildActiveScopeKey,
	findActiveRuleByScope,
	findAllLedgerEntriesByRecipient,
	findAllSplitPayoutsByRecipient,
	findLedgerEntriesByPaymentIntent,
	findRecipientById,
	findUnreleasedCreditsDue,
	lockRecipientRow,
	type StoredSplitLedgerEntry,
} from "./store";
import { resolveSplitsOptions } from "./types";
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
export const SPLIT_JOB_SWEEP_DUE_RELEASES = "sweepDueReleases";

export interface InitiateInstantPayoutJobPayload {
	recipientId: string;
	currency: SplitCurrency;
}

export interface ReleasePendingJobPayload {
	recipientId: string;
	paymentIntentId: string;
}

export interface SweepDueReleasesJobPayload {
	reschedule?: boolean;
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
	force?: boolean;
}

export interface ReleasePendingSplitResult {
	releasedAmount: number;
	currency: SplitCurrency;
}

export interface ReleaseDuePendingSplitsOptions {
	now?: Date;
	limit?: number;
}

export interface ReleaseDuePendingSplitsResult {
	releasedCount: number;
	releasedAmount: number;
}

interface PlannedAllocation {
	recipientId: string;
	ruleId: string;
	refundPolicy: SplitRefundPolicy;
	releaseDelayHours: number;
	lineItemId: string | null;
	amount: number;
}

interface RecipientPolicyBucket {
	refundPolicy: SplitRefundPolicy;
	originalCredit: number;
	ruleId: string | null;
	credits: StoredSplitLedgerEntry[];
}

const HOUR_MS = 3_600_000;
const DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS = 1000;
const RELEASE_KEY_PREFIX = "release:";
const SWEEP_BATCH_LIMIT = 100;
const MAX_SWEEP_BATCHES = 20;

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

const flushSplitWork = async (
	ctx: SenlyPluginContext,
	options: ResolvedSplitsOptions,
	sourceId?: string,
) => {
	await drainWork(ctx, sourceId, async (jobId, work) => {
		// Check eligibility after commit, when other payments to this recipient are visible.
		const { recipientId } = work;
		if (work.type === "instant") {
			const { currency } = work;
			if (
				!(await shouldEnqueueInstantPayout(
					ctx,
					recipientId,
					currency,
					options,
					now(),
				))
			)
				return;
			const job = await ctx.jobs.enqueue<InitiateInstantPayoutJobPayload>(
				SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
				{ recipientId, currency },
				{ jobId },
			);
			if (!job) throw new Error("Split payout queue is unavailable");
		} else {
			const job = await ctx.jobs.enqueue<ReleasePendingJobPayload>(
				SPLIT_JOB_RELEASE_PENDING,
				{ recipientId, paymentIntentId: work.paymentIntentId },
				{ jobId, delay: Math.max(0, work.due - now().getTime()) },
			);
			if (!job) throw new Error("Split release queue is unavailable");
		}
	});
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
	const pricedCheckoutLines =
		!invoice &&
		checkoutSession &&
		checkoutSession.line_items.length > 1 &&
		ctx.internalAdapter.priceCheckoutSessionLineItems
			? await ctx.internalAdapter
					.priceCheckoutSessionLineItems(
						checkoutSession.id,
						paymentIntent.currency,
					)
					.catch(() => null)
			: null;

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
		async (): Promise<AllocatePaymentSplitsResult> => {
			await lockSplitPayment(ctx, canonicalPaymentIntentId);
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
				let positiveLineMaxSum = 0;
				const preparedLines: Array<{
					itemId: string;
					rule: SplitRule;
					rawLineBase: number;
				}> = [];
				for (const item of invoiceItems) {
					const linePreTax = Math.max(0, item.amount - item.discount_amount);
					const lineGross = Math.max(0, linePreTax + item.tax_amount);
					positiveLineMaxSum += Math.max(linePreTax, lineGross);
					const rule = await resolveItemRule(item.price_id);
					if (!rule) continue;
					const rawLineBase = rule.base === "gross" ? lineGross : linePreTax;
					preparedLines.push({ itemId: item.id, rule, rawLineBase });
				}
				const positive = preparedLines.filter((line) => line.rawLineBase > 0);
				const fallback = positive[0]?.rule;
				if (
					fallback &&
					positive.every((line) => line.rule.scope.type === "account")
				) {
					pushRuleAllocations(
						fallback,
						await resolvePaymentLevelBaseAmount(
							ctx,
							fallback,
							paymentIntent,
							invoice,
							checkoutSession,
						),
						null,
					);
				} else {
					const effectiveDenominator =
						invoice.total > 0 ? Math.max(invoice.total, positiveLineMaxSum) : 0;
					for (const line of preparedLines) {
						const effectiveBase =
							effectiveDenominator > 0
								? prorateLineBase(
										line.rawLineBase,
										paymentIntent.amount,
										effectiveDenominator,
									)
								: 0;
						pushRuleAllocations(line.rule, effectiveBase, line.itemId);
					}
				}
			} else if (checkoutSession && checkoutSession.line_items.length > 1) {
				const resolvedLines: Array<{
					lineItemId: string;
					priceId: string;
					linePreTax: number;
					lineGross: number;
				}> = [];
				let allLinesPriced = true;
				let sumLinePreTax = 0;
				let sumLineGross = 0;

				for (
					let index = 0;
					index < checkoutSession.line_items.length;
					index += 1
				) {
					const lineItem = checkoutSession.line_items[index];
					if (!lineItem) continue;
					const pricedLine =
						pricedCheckoutLines &&
						pricedCheckoutLines.length === checkoutSession.line_items.length &&
						pricedCheckoutLines[index]?.price_id === lineItem.price_id
							? pricedCheckoutLines[index]
							: undefined;

					let linePreTax: number | null = null;
					let lineGross: number | null = null;
					if (pricedLine) {
						linePreTax = Math.max(0, pricedLine.amount);
						lineGross = Math.max(0, pricedLine.amount + pricedLine.tax_amount);
					} else {
						const price = await findCachedPrice(lineItem.price_id);
						const unitAmount =
							price?.currency === paymentIntent.currency
								? price.unit_amount
								: (price?.currency_options?.[paymentIntent.currency]
										?.unit_amount ?? null);
						if (unitAmount !== null && lineItem.quantity > 0) {
							const quantity = packageQuantity(
								lineItem.quantity,
								price?.transform_quantity?.divide_by ?? null,
								price?.transform_quantity?.round ?? null,
							);
							linePreTax = Math.max(0, unitAmount * quantity);
							lineGross = linePreTax;
						}
					}

					if (linePreTax === null || lineGross === null) {
						allLinesPriced = false;
						break;
					}
					sumLinePreTax += linePreTax;
					sumLineGross += lineGross;
					resolvedLines.push({
						lineItemId: String(lineItem.id),
						priceId: lineItem.price_id,
						linePreTax,
						lineGross,
					});
				}

				if (allLinesPriced && sumLineGross > 0) {
					const internalMetadata =
						await ctx.internalAdapter.findCheckoutSessionInternalMetadata?.(
							checkoutSession.id,
						);
					const snapshot = internalMetadata
						? readCheckoutChargeSnapshot(internalMetadata, paymentIntent.id)
						: null;
					const targetGross = paymentIntent.amount;
					const targetNet =
						snapshot && snapshot.net_amount + snapshot.tax_amount > 0
							? prorateLineBase(
									snapshot.net_amount,
									paymentIntent.amount,
									snapshot.net_amount + snapshot.tax_amount,
								)
							: prorateLineBase(
									sumLinePreTax,
									paymentIntent.amount,
									sumLineGross,
								);

					const rules: (SplitRule | null)[] = [];
					for (const line of resolvedLines)
						rules.push(await resolveItemRule(line.priceId));
					const fallback = rules[0];
					if (
						fallback &&
						rules.every((rule) => rule?.scope.type === "account")
					) {
						pushRuleAllocations(
							fallback,
							fallback.base === "gross" ? targetGross : targetNet,
							null,
						);
					} else {
						for (const [index, line] of resolvedLines.entries()) {
							const rule = rules[index];
							if (!rule) continue;
							const effectiveBase =
								rule.base === "gross"
									? prorateLineBase(line.lineGross, targetGross, sumLineGross)
									: sumLinePreTax > 0
										? prorateLineBase(line.linePreTax, targetNet, sumLinePreTax)
										: 0;
							pushRuleAllocations(rule, effectiveBase, line.lineItemId);
						}
					}
				} else {
					const fallbackRule = await resolveItemRule(null);
					if (fallbackRule) {
						const baseAmount = await resolvePaymentLevelBaseAmount(
							ctx,
							fallbackRule,
							paymentIntent,
							invoice,
							checkoutSession,
						);
						pushRuleAllocations(fallbackRule, baseAmount, null);
					}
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
				};
			}

			const allocations: SplitAllocationItem[] = [];
			const createdAllocations: SplitAllocationItem[] = [];
			const jobs = new Set<string>();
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

				if (!created) continue;
				createdAllocations.push(allocationRecord);
				const recipientId = item.recipientId;
				const jobId = availableAt
					? `split-release-${canonicalPaymentIntentId}-${recipientId}-${item.releaseDelayHours}h`
					: `split-instant-${canonicalPaymentIntentId}-${recipientId}`;
				if (jobs.has(jobId)) continue;
				jobs.add(jobId);
				await stageWork(
					ctx,
					canonicalPaymentIntentId,
					jobId,
					availableAt
						? {
								type: "release",
								recipientId,
								paymentIntentId: canonicalPaymentIntentId,
								due: availableAt.getTime(),
							}
						: { type: "instant", recipientId, currency },
				);
			}
			if (createdAllocations.length) {
				await stageEvent(
					ctx,
					canonicalPaymentIntentId,
					splitsEvents.allocated.name,
					{
						paymentIntentId: canonicalPaymentIntentId,
						currency,
						allocations: createdAllocations,
					},
					{
						objectType: "payment_intent",
						objectId: canonicalPaymentIntentId,
						idempotencyKey: `split.allocated:${canonicalPaymentIntentId}`,
					},
				);
				// A delayed payment hook must absorb earlier refunds before any credit is spendable.
				await applyRecordedRefunds(ctx, paymentIntent);
			}
			return { allocations };
		},
		{ requireTransaction: true },
	);
	await flushSplitWork(ctx, options, canonicalPaymentIntentId);
	return txResult;
};

interface ReleaseTxResult {
	releasedAmount: number;
	releasedCount: number;
}

const releasePendingSplitInternal = async (
	ctx: SenlyPluginContext,
	input: ReleasePendingSplitInput & { asOf?: Date },
	options: ResolvedSplitsOptions,
): Promise<ReleasePendingSplitResult & { releasedCount: number }> => {
	const currency: SplitCurrency = DEFAULT_CURRENCY;
	const force = input.force ?? true;

	const txResult = await runWithTransaction(
		ctx.adapter,
		async (): Promise<ReleaseTxResult> => {
			const releasedAt = input.asOf ?? now();
			const recipient = await lockRecipientRow(ctx.adapter, input.recipientId);
			if (!recipient) {
				if (force) {
					throw splitsErrors.recipientNotFound();
				}
				return {
					releasedAmount: 0,
					releasedCount: 0,
				};
			}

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

			let totalUnreleasedBefore = 0;
			for (const entry of entries) {
				if (
					entry.kind === "allocation_credit" &&
					entry.availableAt !== null &&
					!releasedCreditIds.has(entry.id)
				) {
					totalUnreleasedBefore += entry.amount;
				}
			}

			const releasedAtMs = releasedAt.getTime();
			const unreleasedCredits = entries.filter((entry) => {
				if (
					entry.kind !== "allocation_credit" ||
					entry.availableAt === null ||
					releasedCreditIds.has(entry.id)
				) {
					return false;
				}
				if (force) {
					return true;
				}
				return new Date(entry.availableAt).getTime() <= releasedAtMs;
			});

			if (unreleasedCredits.length === 0) {
				return {
					releasedAmount: 0,
					releasedCount: 0,
				};
			}

			let newlyReleasedCreditSum = 0;
			let createdCount = 0;
			let firstReleasedCreditId: string | null = null;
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
					if (firstReleasedCreditId === null) {
						firstReleasedCreditId = credit.id;
					}
				}
			}

			if (createdCount === 0) {
				return {
					releasedAmount: 0,
					releasedCount: 0,
				};
			}

			const totalUnreleasedAfter = Math.max(
				0,
				totalUnreleasedBefore - newlyReleasedCreditSum,
			);
			const excessRefundBefore = Math.max(
				0,
				-pendingRefundSum - totalUnreleasedBefore,
			);
			const excessRefundAfter = Math.max(
				0,
				-pendingRefundSum - totalUnreleasedAfter,
			);
			const releasedAmount = Math.max(
				0,
				newlyReleasedCreditSum - (excessRefundAfter - excessRefundBefore),
			);

			await stageWork(
				ctx,
				input.paymentIntentId,
				`split-instant-release-${input.paymentIntentId}-${input.recipientId}-${firstReleasedCreditId}`,
				{ type: "instant", recipientId: input.recipientId, currency },
			);
			return {
				releasedAmount,
				releasedCount: createdCount,
			};
		},
		{ requireTransaction: true },
	);
	await flushSplitWork(ctx, options, input.paymentIntentId);

	return {
		releasedAmount: txResult.releasedAmount,
		releasedCount: txResult.releasedCount,
		currency,
	};
};

export const releasePendingSplit = async (
	ctx: SenlyPluginContext,
	input: ReleasePendingSplitInput,
	options: ResolvedSplitsOptions,
): Promise<ReleasePendingSplitResult> => {
	const result = await releasePendingSplitInternal(ctx, input, options);
	return {
		releasedAmount: result.releasedAmount,
		currency: result.currency,
	};
};

const releaseStandaloneDueCredit = async (
	ctx: SenlyPluginContext,
	credit: StoredSplitLedgerEntry,
	options: ResolvedSplitsOptions,
	asOf: Date,
): Promise<boolean> => {
	const released = await runWithTransaction(
		ctx.adapter,
		async () => {
			const recipient = await lockRecipientRow(ctx.adapter, credit.recipientId);
			if (!recipient) return false;
			if (
				credit.availableAt === null ||
				new Date(credit.availableAt).getTime() > asOf.getTime()
			) {
				return false;
			}
			const { created } = await appendLedgerEntry(ctx.adapter, {
				recipientId: credit.recipientId,
				currency: credit.currency,
				kind: "allocation_released",
				amount: 0,
				ruleId: credit.ruleId,
				paymentIntentId: credit.paymentIntentId,
				lineItemId: credit.lineItemId,
				idempotencyKey: `${RELEASE_KEY_PREFIX}${credit.id}`,
				createdAt: asOf,
			});
			if (created)
				await stageWork(
					ctx,
					credit.id,
					`split-instant-release-credit-${credit.id}`,
					{
						type: "instant",
						recipientId: credit.recipientId,
						currency: credit.currency,
					},
				);
			return created;
		},
		{ requireTransaction: true },
	);
	await flushSplitWork(ctx, options, credit.id);
	return released;
};

export const releaseDuePendingSplits = async (
	ctx: SenlyPluginContext,
	options: ResolvedSplitsOptions,
	sweepOptions?: ReleaseDuePendingSplitsOptions,
): Promise<ReleaseDuePendingSplitsResult> => {
	const asOf = sweepOptions?.now ?? now();
	await flushSplitWork(ctx, options);
	const explicitLimit = sweepOptions?.limit;
	let totalReleasedCount = 0;
	let totalReleasedAmount = 0;

	const maxBatches = explicitLimit !== undefined ? 1 : MAX_SWEEP_BATCHES;
	for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
		const dueCredits = await findUnreleasedCreditsDue(ctx.adapter, {
			asOf,
			limit: explicitLimit ?? SWEEP_BATCH_LIMIT,
		});
		if (dueCredits.length === 0) break;

		let batchReleasedCount = 0;
		const seenPaymentIntentPairs = new Set<string>();
		for (const credit of dueCredits) {
			if (credit.paymentIntentId !== null) {
				const pairKey = `${credit.recipientId}:${credit.paymentIntentId}`;
				if (seenPaymentIntentPairs.has(pairKey)) continue;
				seenPaymentIntentPairs.add(pairKey);

				const released = await releasePendingSplitInternal(
					ctx,
					{
						recipientId: credit.recipientId,
						paymentIntentId: credit.paymentIntentId,
						force: false,
						asOf,
					},
					options,
				);
				batchReleasedCount += released.releasedCount;
				totalReleasedAmount += released.releasedAmount;
			} else {
				const released = await releaseStandaloneDueCredit(
					ctx,
					credit,
					options,
					asOf,
				);
				if (released) {
					batchReleasedCount += 1;
					totalReleasedAmount += Math.max(0, credit.amount);
				}
			}
		}

		totalReleasedCount += batchReleasedCount;
		if (
			explicitLimit !== undefined ||
			dueCredits.length < SWEEP_BATCH_LIMIT ||
			batchReleasedCount === 0
		) {
			break;
		}
	}

	return {
		releasedCount: totalReleasedCount,
		releasedAmount: totalReleasedAmount,
	};
};

export const applyRefundSplits = async (
	ctx: SenlyPluginContext,
	event: SenlyRefundHookEvent,
	options: ResolvedSplitsOptions = resolveSplitsOptions(),
): Promise<void> => {
	const refund = event.refund;
	if (refund.currency !== DEFAULT_CURRENCY || refund.amount <= 0) {
		return;
	}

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

	await runWithTransaction(
		ctx.adapter,
		async () => {
			await lockSplitPayment(ctx, paymentIntent.id);
			await applyRecordedRefunds(ctx, paymentIntent, refund);
		},
		{ requireTransaction: true },
	);
	await flushSplitWork(ctx, options, paymentIntent.id);
};

async function applyRecordedRefunds(
	ctx: SenlyPluginContext,
	paymentIntent: PaymentIntentResponse,
	refund?: { id: string; amount: number },
) {
	const paymentIntentId = paymentIntent.id;
	const receipts = await refundReceipts(ctx, paymentIntentId);
	if (refund && !receipts.some((row) => row.id === refund.id)) {
		await recordRefund(ctx, paymentIntentId, refund.id, refund.amount, false);
		receipts.push({ id: refund.id, amount: refund.amount, applied: false });
	}
	if (!receipts.some((row) => !row.applied)) return;
	const credits = await findLedgerEntriesByPaymentIntent(
		ctx.adapter,
		paymentIntentId,
		{ currency: DEFAULT_CURRENCY },
	);
	if (!credits.some((entry) => entry.kind === "allocation_credit")) return;
	// Older deployments recorded positive offsets only. Recover their original
	// refund amounts once, without applying the debits a second time.
	const known = new Set(receipts.map((row) => row.id));
	for (const entry of credits) {
		if (!entry.refundId || known.has(entry.refundId)) continue;
		known.add(entry.refundId);
		const prior = await ctx.internalAdapter.findRefundById(entry.refundId);
		if (!prior || prior.currency !== DEFAULT_CURRENCY) continue;
		await recordRefund(ctx, paymentIntentId, prior.id, prior.amount, true);
		receipts.push({ id: prior.id, amount: prior.amount, applied: true });
	}
	const initialCredits = credits.filter(
		(entry) => entry.kind === "allocation_credit",
	);
	const recipientIdsToLock = Array.from(
		new Set(initialCredits.map((entry) => entry.recipientId)),
	).sort();
	// Lock recipient rows in sorted order before reading balances to prevent deadlocks across concurrent refunds and payouts.
	for (const recipientId of recipientIdsToLock) {
		await lockRecipientRow(ctx.adapter, recipientId);
	}

	let previousRefundAmount = receipts.reduce(
		(sum, r) => sum + (r.applied ? r.amount : 0),
		0,
	);
	for (const receipt of receipts) {
		if (receipt.applied) continue;
		await applyOffset(ctx, paymentIntent, receipt, previousRefundAmount);
		await markRefundApplied(ctx, receipt.id);
		previousRefundAmount += receipt.amount;
	}
}

async function applyOffset(
	ctx: SenlyPluginContext,
	paymentIntent: PaymentIntentResponse,
	refund: { id: string; amount: number },
	previousRefundAmount: number,
) {
	const paymentIntentId = paymentIntent.id;
	const currency = DEFAULT_CURRENCY;
	const refundId = refund.id;
	const refundAt = now();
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
			(entry.kind === "pending_refund_debit" || entry.kind === "refund_debit"),
	);
	if (alreadyProcessed) return;
	const recipientOrder: string[] = [];
	const bucketsByRecipient = new Map<
		string,
		Map<SplitRefundPolicy, RecipientPolicyBucket>
	>();
	for (const credit of creditEntries) {
		const policy: SplitRefundPolicy = credit.refundPolicy ?? "carry_negative";
		let policyBuckets = bucketsByRecipient.get(credit.recipientId);
		if (!policyBuckets) {
			recipientOrder.push(credit.recipientId);
			policyBuckets = new Map();
			bucketsByRecipient.set(credit.recipientId, policyBuckets);
		}
		const existing = policyBuckets.get(policy);
		if (!existing) {
			policyBuckets.set(policy, {
				refundPolicy: policy,
				originalCredit: credit.amount,
				ruleId: credit.ruleId,
				credits: [credit],
			});
		} else {
			existing.originalCredit += credit.amount;
			existing.credits.push(credit);
		}
	}

	const computedOffsets: Array<{
		recipientId: string;
		pendingOffset: number;
		availableOffset: number;
		resultingAvailable: number;
		ruleId: string | null;
		refundPolicy: SplitRefundPolicy;
	}> = [];

	for (const recipientId of recipientOrder) {
		const policyBuckets = bucketsByRecipient.get(recipientId);
		if (!policyBuckets) continue;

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

		const unpaidBucket = policyBuckets.get("unpaid_only");
		const carryBucket = policyBuckets.get("carry_negative");
		const orderedBuckets = [
			...(unpaidBucket ? [unpaidBucket] : []),
			...(carryBucket ? [carryBucket] : []),
		];
		const totalOriginalCredit = orderedBuckets.reduce(
			(sum, bucket) => sum + bucket.originalCredit,
			0,
		);
		let remainingRefundable = Math.max(
			0,
			totalOriginalCredit - alreadyRefunded,
		);
		let remainingPending = piBalance.pending;
		let remainingAvailable = fullBalance.available;
		let totalPendingOffset = 0;
		let totalAvailableOffset = 0;
		let carryContributed = false;
		let firstRuleId: string | null = null;

		for (const bucket of orderedBuckets) {
			if (firstRuleId === null) {
				firstRuleId = bucket.ruleId;
			}
			const bucketPiEntries = recipientPiEntries.filter(
				(entry) =>
					(entry.kind === "allocation_credit" &&
						(entry.refundPolicy ?? "carry_negative") === bucket.refundPolicy) ||
					entry.kind === "allocation_released",
			);
			const rawBucketPending = computeSplitBalance({
				recipientId,
				currency,
				entries: bucketPiEntries,
				payouts: [],
				now: refundAt,
			}).pending;
			const bucketPendingCredit = Math.min(rawBucketPending, remainingPending);

			const [bucketOffset] = calculateRefundOffsets({
				originalPaymentAmount: paymentIntent.amount,
				refundAmount: refund.amount,
				previousRefundAmount,
				recipients: [
					{
						recipientId,
						originalCredit: bucket.originalCredit,
						alreadyRefunded: orderedBuckets.length === 1 ? alreadyRefunded : 0,
						pendingCredit: bucketPendingCredit,
						availableBalance: remainingAvailable,
						refundPolicy: bucket.refundPolicy,
					},
				],
			});
			if (!bucketOffset) continue;

			const pendingOffset = Math.min(
				bucketOffset.pendingOffset,
				remainingRefundable,
			);
			remainingRefundable -= pendingOffset;
			remainingPending -= pendingOffset;
			const availableOffset = Math.min(
				bucketOffset.availableOffset,
				remainingRefundable,
			);
			remainingRefundable -= availableOffset;
			remainingAvailable -= availableOffset;

			totalPendingOffset += pendingOffset;
			totalAvailableOffset += availableOffset;
			if (
				bucket.refundPolicy === "carry_negative" &&
				(pendingOffset > 0 || availableOffset > 0)
			) {
				carryContributed = true;
				firstRuleId = bucket.ruleId;
			}
		}

		const effectivePolicy: SplitRefundPolicy = carryContributed
			? "carry_negative"
			: totalPendingOffset > 0 || totalAvailableOffset > 0
				? "unpaid_only"
				: (orderedBuckets[0]?.refundPolicy ?? "carry_negative");

		computedOffsets.push({
			recipientId,
			pendingOffset: totalPendingOffset,
			availableOffset: totalAvailableOffset,
			resultingAvailable: fullBalance.available - totalAvailableOffset,
			ruleId: firstRuleId,
			refundPolicy: effectivePolicy,
		});
	}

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
		let createdPending = 0;
		let createdAvailable = 0;

		if (offset.pendingOffset > 0) {
			const { created } = await appendLedgerEntry(ctx.adapter, {
				recipientId: offset.recipientId,
				currency,
				kind: "pending_refund_debit",
				amount: -offset.pendingOffset,
				ruleId: offset.ruleId,
				refundPolicy: offset.refundPolicy,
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
				ruleId: offset.ruleId,
				refundPolicy: offset.refundPolicy,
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

	if (appliedOffsets.length > 0) {
		await stageEvent(
			ctx,
			paymentIntentId,
			splitsEvents.refundOffset.name,
			{
				refundId,
				paymentIntentId,
				currency,
				offsets: appliedOffsets,
			},
			{
				objectType: "refund",
				objectId: refundId,
				idempotencyKey: `split.refund_offset:${refundId}`,
			},
		);
	}

	for (const negative of negativeBalances) {
		await stageEvent(
			ctx,
			paymentIntentId,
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
}
