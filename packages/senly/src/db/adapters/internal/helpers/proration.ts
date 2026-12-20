import { ApiError } from "@senly/errors";
import {
	CollectionMethod,
	InvoiceBillingReason,
	InvoiceStatus,
	PaymentIntentStatus,
	ProrationBehavior,
	SubscriptionStatus,
	TaxBehavior,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import {
	addDaysToDate,
	createTimestampPair,
} from "@/core/db/adapters/internal/adapter-shared";
import type {
	InvoicePricing,
	InvoicePricingLine,
} from "@/core/db/adapters/internal/adapter-types";
import {
	type MeteredCoverage,
	NO_METERED_COVERAGE,
	storedLineMetadata,
	thresholdPricingError,
} from "@/core/db/adapters/internal/billing-thresholds";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import type { DiscountsHelpers } from "@/core/db/adapters/internal/helpers/discounts";
import type { InvoicesHelpers } from "@/core/db/adapters/internal/helpers/invoices";
import type { MeterCreditsHelpers } from "@/core/db/adapters/internal/helpers/meter-credits";
import type { SubscriptionsHelpers } from "@/core/db/adapters/internal/helpers/subscriptions";
import type { UsageHelpers } from "@/core/db/adapters/internal/helpers/usage";
import {
	checkedInvoiceTotals,
	invoiceLineTaxSubject,
	netAmountByKey,
	priceInvoiceLines,
	priceInvoiceLinesWithoutNegativeTax,
	prorateRemainingPeriod,
	roundHalfAwayFromZero,
} from "@/core/db/adapters/internal/invoice-pricing";
import { buildInvoiceResponseWithLines } from "@/core/db/adapters/internal/responses/billing";
import { withIntentPayerMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { meteredRemainder } from "@/core/db/adapters/internal/usage-math";
import { addPrefix } from "@/core/db/utils";
import {
	applyResolvedDiscountAmounts,
	requireDiscountAmountsIn,
} from "@/core/discounts/currency-options";
import {
	type DiscountStackCandidate,
	stackDiscounts,
} from "@/core/discounts/stack";
import { checkoutCodeForSubscriptionDiscount } from "@/core/discounts/trial-holds";
import { phoneNumberOfPayer } from "@/core/payments/payer-identifier";
import { assertCatalogProvider } from "@/core/payments/provider-registry";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import { billingPeriodStartBefore } from "@/core/subscriptions/billing-period";
import {
	SUBSCRIPTION_PRORATION_PURPOSE_KEY,
	SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
} from "@/core/subscriptions/proration";
import type {
	DbDiscount,
	DbInvoice,
	DbPrice,
	DbPriceTier,
	DbSubscription,
	DbSubscriptionItem,
} from "@/core/types/db/schema/db";
import { discountValue } from "@/core/utils/basis-points";
import { exactInteger } from "@/core/utils/exact-integer";
import { type Metadata } from "@/core/utils/metadata";

export const createProrationHelpers = (
	ctx: InvoicesHelpers &
		UsageHelpers &
		DiscountsHelpers &
		BaseHelpers &
		SubscriptionsHelpers &
		MeterCreditsHelpers,
) => {
	const {
		adapter,
		adjustPendingProration,
		billedPeriodDiscounts,
		billingThresholds,
		consumeMeterCreditsForInvoice,
		create,
		creditClosingProrationToBalance,
		creditPendingInvoice,
		discountEligibility,
		discountStacking,
		findAll,
		findLiveMeterCreditRemainders,
		findMany,
		findOne,
		findSubscriptionCreditProvenance,
		invoiceLineTax,
		licensedLineAmount,
		linkPendingProrationRedemptions,
		measuredMeterUsage,
		meterCreditLiveAfter,
		meterWindowsOfOtherSubscriptions,
		netPaidBackingOnInvoice,
		pricesById,
		productTaxRates,
		recordProrationRedemption,
		reportedPriceUsage,
		resolveInvoiceDiscounts,
		roundInvoiceToWholeShilling,
		update,
	} = ctx;

	const sidePricingLines = async (
		subscription: DbSubscription,
		side: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		},
		lineTax: ReturnType<typeof invoiceLineTax>,
	): Promise<{
		lines: InvoicePricingLine[];
		prices: (DbPrice | undefined)[];
	}> => {
		const taxRates = await productTaxRates([...side.priceMap.values()]);
		const prices = side.items.map((item) => side.priceMap.get(item.price_id));
		const lines: InvoicePricingLine[] = [];
		for (const [index, item] of side.items.entries()) {
			const price = prices[index];
			lines.push({
				amount:
					!price || price.type === "METERED"
						? 0
						: (
								await licensedLineAmount(
									price,
									item.quantity,
									subscription.currency,
								)
							).amount,
				taxRate: price ? (taxRates.get(price.product_id) ?? 0) : 0,
				discountable: true,
				...(price && { taxBehavior: price.tax_behavior }),
				...(lineTax &&
					price && {
						taxSubject: {
							...invoiceLineTaxSubject(price),
							currency: subscription.currency,
						},
					}),
			});
		}
		return { lines, prices };
	};

	const applyBilledDiscounts = async (
		subscription: DbSubscription,
		lines: InvoicePricingLine[],
		prices: (DbPrice | undefined)[],
	): Promise<InvoicePricingLine[]> => {
		const candidates: DiscountStackCandidate<DbDiscount>[] = [];
		for (const discount of await billedPeriodDiscounts(subscription)) {
			const resolved = await requireDiscountAmountsIn(
				adapter,
				discount,
				subscription.currency,
			);
			const pricedDiscount = applyResolvedDiscountAmounts(discount, resolved);
			const eligible = await discountEligibility(
				pricedDiscount,
				subscription.customer_id,
				prices,
				false,
			);
			if (eligible) candidates.push({ discount: pricedDiscount, eligible });
		}
		const stack = stackDiscounts(lines, candidates, discountStacking.stacking);
		return lines.map((line, index) => ({
			...line,
			lineDiscount: stack.lineDiscounts[index] ?? 0,
		}));
	};

	const upcomingPricingLines = async (
		subscription: DbSubscription,
		next: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		} | null,
		upcoming: DbSubscription,
		lineTax: ReturnType<typeof invoiceLineTax>,
	): Promise<{
		lines: InvoicePricingLine[];
		firstApplied: Array<{ discount: DbDiscount; amount: number }>;
	}> => {
		if (!next || !subscription.current_period_start) {
			return { lines: [], firstApplied: [] };
		}
		const { lines, prices } = await sidePricingLines(
			subscription,
			next,
			lineTax,
		);
		const resolved = await resolveInvoiceDiscounts(
			upcoming,
			subscription.current_period_start,
			lines,
			prices,
		);
		if (!resolved) return { lines, firstApplied: [] };
		return {
			lines: resolved.lines,
			firstApplied: resolved.applied.flatMap(
				({ discount, amount, firstApplication }) =>
					firstApplication ? [{ discount, amount }] : [],
			),
		};
	};

	const buildProrationDiffLines = (
		subscription: DbSubscription,
		beforeLines: InvoicePricingLine[],
		afterLines: InvoicePricingLine[],
		prorationAt: Date,
		lineTax: ReturnType<typeof invoiceLineTax>,
	): InvoicePricingLine[] => {
		const prorate = (amount: number) =>
			prorateRemainingPeriod(
				amount,
				subscription.current_period_start,
				subscription.current_period_end,
				prorationAt,
			);
		const lines: InvoicePricingLine[] = [];
		const keyOf = (line: InvoicePricingLine) => {
			const key = lineTax
				? (line.taxSubject?.productId ?? `rate:${line.taxRate}`)
				: String(line.taxRate);
			return line.taxBehavior === TaxBehavior.INCLUSIVE
				? `${key}:${TaxBehavior.INCLUSIVE}`
				: key;
		};
		const before = netAmountByKey(beforeLines, keyOf);
		const after = netAmountByKey(afterLines, keyOf);
		const basisOf = (key: string) =>
			after.get(key)?.line ?? before.get(key)?.line;
		const keys = [...new Set([...before.keys(), ...after.keys()])];
		for (const key of lineTax
			? keys.sort()
			: keys.sort(
					(a, b) =>
						(basisOf(a)?.taxRate ?? 0) - (basisOf(b)?.taxRate ?? 0) ||
						a.localeCompare(b),
				)) {
			const basis = basisOf(key);
			const amount = prorate(
				(after.get(key)?.net ?? 0) - (before.get(key)?.net ?? 0),
			);
			if (!basis || amount === 0) continue;
			lines.push({
				amount,
				taxRate: basis.taxRate,
				discountable: false,
				...(basis.taxBehavior === TaxBehavior.INCLUSIVE && {
					taxBehavior: basis.taxBehavior,
				}),
				...(basis.taxSubject && { taxSubject: basis.taxSubject }),
			});
		}
		return lines;
	};

	const billedBasePricingLines = async (
		subscription: DbSubscription,
		baseInvoice: DbInvoice | null,
		hasPriorCarryover: boolean,
		lineTax: ReturnType<typeof invoiceLineTax>,
	): Promise<{
		baseLines: InvoicePricingLine[];
		draftSamePeriodCredits: number;
	}> => {
		if (!baseInvoice) {
			return { baseLines: [], draftSamePeriodCredits: 0 };
		}
		const invoiceLines = await findAll("invoice_line_items", [
			{ field: "invoice_id", value: baseInvoice.id },
		]);
		let draftSamePeriodCredits = 0;
		const licensedInvoiceLines: typeof invoiceLines = [];
		for (const line of invoiceLines) {
			if (
				baseInvoice.status === InvoiceStatus.DRAFT &&
				line.price_id === null &&
				line.subscription_item_id === null &&
				line.description === "Proration credit"
			) {
				const gross = exactInteger(line.amount) + exactInteger(line.tax_amount);
				if (
					gross < 0 &&
					(!hasPriorCarryover ||
						line.created_at.getTime() > baseInvoice.created_at.getTime())
				) {
					draftSamePeriodCredits += -gross;
				}
				continue;
			}
			if (!line.price_id || line.meter_id !== null) continue;
			if (exactInteger(line.amount) <= 0) continue;
			if (
				baseInvoice.period_start &&
				line.period_end &&
				line.period_end.getTime() <= baseInvoice.period_start.getTime()
			) {
				continue;
			}
			licensedInvoiceLines.push(line);
		}
		if (licensedInvoiceLines.length === 0) {
			return { baseLines: [], draftSamePeriodCredits };
		}
		const priceMap = await pricesById(
			licensedInvoiceLines.flatMap((line) =>
				line.price_id ? [line.price_id] : [],
			),
		);
		const taxRates = await productTaxRates([...priceMap.values()]);
		const baseLines: InvoicePricingLine[] = [];
		for (const line of licensedInvoiceLines) {
			const price = line.price_id ? priceMap.get(line.price_id) : undefined;
			if (!price || price.type === "METERED") continue;
			const invoiced =
				exactInteger(line.amount) -
				exactInteger(line.discount_amount) +
				(price.tax_behavior === TaxBehavior.INCLUSIVE
					? exactInteger(line.tax_amount)
					: 0);
			const amount =
				baseInvoice.status === InvoiceStatus.DRAFT &&
				price.model !== "TIERED" &&
				price.model !== "VOLUME" &&
				subscription.trial_end?.getTime() !==
					subscription.current_period_start.getTime()
					? Math.max(
							invoiced,
							(
								await licensedLineAmount(
									price,
									line.quantity,
									subscription.currency,
								)
							).amount - exactInteger(line.discount_amount),
						)
					: invoiced;
			baseLines.push({
				amount,
				taxRate: taxRates.get(price.product_id) ?? 0,
				discountable: true,
				taxBehavior: price.tax_behavior,
				...(lineTax && {
					taxSubject: {
						...invoiceLineTaxSubject(price),
						currency: subscription.currency,
					},
				}),
			});
		}
		return { baseLines, draftSamePeriodCredits };
	};

	const currentPeriodBilledTotals = async (
		subscription: DbSubscription,
		provenance: Awaited<ReturnType<typeof findSubscriptionCreditProvenance>>,
		prorationAt: Date,
		lineTax: ReturnType<typeof invoiceLineTax>,
	) => {
		const liveBase = provenance.currentLiveBase;
		const baseUncollectible = liveBase?.status === InvoiceStatus.UNCOLLECTIBLE;
		const basePaidWhenUncollectible = baseUncollectible
			? await netPaidBackingOnInvoice(liveBase)
			: null;
		const emptyBaseLines: InvoicePricingLine[] = [];
		const { baseLines, draftSamePeriodCredits } =
			baseUncollectible && basePaidWhenUncollectible === 0
				? { baseLines: emptyBaseLines, draftSamePeriodCredits: 0 }
				: await billedBasePricingLines(
						subscription,
						liveBase,
						provenance.hasPriorCarryover,
						lineTax,
					);
		const rawBaseFullGross = priceInvoiceLines(baseLines, 0, lineTax).total;
		const baseCredited = liveBase ? exactInteger(liveBase.amount_credited) : 0;
		const baseFullGross =
			basePaidWhenUncollectible !== null
				? Math.min(
						Math.max(0, rawBaseFullGross - baseCredited),
						basePaidWhenUncollectible,
					)
				: Math.max(0, rawBaseFullGross - baseCredited);
		let prorationFullGross = 0;
		let prorationRemainingGross = 0;
		for (const invoice of provenance.currentLiveProrations) {
			const billedGross =
				invoice.status === InvoiceStatus.UNCOLLECTIBLE
					? await netPaidBackingOnInvoice(invoice)
					: Math.max(
							0,
							exactInteger(invoice.total) -
								exactInteger(invoice.amount_credited),
						);
			if (billedGross === 0) continue;
			prorationFullGross += billedGross;
			prorationRemainingGross += prorateRemainingPeriod(
				billedGross,
				invoice.period_start ?? subscription.current_period_start,
				invoice.period_end ?? subscription.current_period_end,
				prorationAt,
			);
		}
		return {
			baseLines,
			baseFullGross,
			draftSamePeriodCredits,
			prorationFullGross,
			prorationRemainingGross,
		};
	};

	const currentPeriodProrationCreditRoom = async (
		subscription: DbSubscription,
		previousLines: InvoicePricingLine[],
		upcomingLines: InvoicePricingLine[],
		prorationAt: Date,
		lineTax: ReturnType<typeof invoiceLineTax>,
	): Promise<number> => {
		const provenance = await findSubscriptionCreditProvenance(subscription);
		const billed = await currentPeriodBilledTotals(
			subscription,
			provenance,
			prorationAt,
			lineTax,
		);
		const pendingGross =
			exactInteger(subscription.pending_proration_adjustment) +
			exactInteger(subscription.pending_proration_tax);
		const positivePending = Math.max(0, pendingGross);
		const negativePending = Math.max(0, -pendingGross);
		const currentPeriodPendingCredit = provenance.hasPriorCarryover
			? Math.max(0, negativePending - provenance.priorPaidBacking)
			: negativePending;

		const baseToNextLines = buildProrationDiffLines(
			subscription,
			billed.baseLines,
			upcomingLines,
			prorationAt,
			lineTax,
		);
		const baseMinusNextRem = -priceInvoiceLines(baseToNextLines, 0, lineTax)
			.total;
		const nextRemLines = buildProrationDiffLines(
			subscription,
			[],
			upcomingLines,
			prorationAt,
			lineTax,
		);
		const nextRem = Math.max(
			0,
			priceInvoiceLines(nextRemLines, 0, lineTax).total,
		);

		const previousGross = priceInvoiceLines(previousLines, 0, lineTax).total;
		const priorCredits =
			billed.draftSamePeriodCredits + currentPeriodPendingCredit;
		const billedGross =
			billed.baseFullGross + billed.prorationFullGross + positivePending;
		const exceedsBilledBasis = previousGross + priorCredits > billedGross;
		const maxCreditRemaining = Math.max(
			0,
			baseMinusNextRem +
				billed.prorationRemainingGross +
				positivePending -
				(exceedsBilledBasis ? priorCredits : 0),
		);
		const maxCreditCumulative = Math.max(
			0,
			billedGross - priorCredits - nextRem,
		);
		return Math.min(maxCreditRemaining, maxCreditCumulative);
	};

	const reconcilePendingProrationAfterVoid = async (
		voidedInvoice: DbInvoice,
	): Promise<void> => {
		if (!voidedInvoice.subscription_id) return;
		const subscription = await findOne("subscriptions", [
			{ field: "id", value: voidedInvoice.subscription_id },
		]);
		if (!subscription) return;
		const pendingNet = exactInteger(subscription.pending_proration_adjustment);
		const pendingTax = exactInteger(subscription.pending_proration_tax);
		const pendingGross = pendingNet + pendingTax;
		if (pendingGross >= 0) return;

		const provenance = await findSubscriptionCreditProvenance(subscription);
		let openAndDraftBacking = 0;
		for (const invoice of provenance.sourceInvoices) {
			if (
				invoice.status === InvoiceStatus.DRAFT ||
				invoice.status === InvoiceStatus.OPEN
			) {
				openAndDraftBacking += Math.max(0, exactInteger(invoice.amount_due));
			}
		}
		let maxSupported = provenance.paidBacking + openAndDraftBacking;

		if (!provenance.hasPriorCarryover) {
			const lineTax = invoiceLineTax(subscription.customer_id);
			const nowAt = now();
			const billed = await currentPeriodBilledTotals(
				subscription,
				provenance,
				nowAt,
				lineTax,
			);
			if (billed.baseFullGross + billed.prorationFullGross === 0) {
				maxSupported = 0;
			} else {
				const liveItems = (
					await findMany("subscription_items", [
						{ field: "subscription_id", value: subscription.id },
					])
				).filter((item) => !item.ended_at);
				const priceMap = await pricesById(
					liveItems.map((item) => item.price_id),
				);
				const { lines: currentUpcomingLines } = await upcomingPricingLines(
					subscription,
					{ items: liveItems, priceMap },
					subscription,
					lineTax,
				);
				const baseToCurrentLines = buildProrationDiffLines(
					subscription,
					billed.baseLines,
					currentUpcomingLines,
					nowAt,
					lineTax,
				);
				const baseMinusCurrentRem = -priceInvoiceLines(
					baseToCurrentLines,
					0,
					lineTax,
				).total;
				const currentRemLines = buildProrationDiffLines(
					subscription,
					[],
					currentUpcomingLines,
					nowAt,
					lineTax,
				);
				const currentRem = Math.max(
					0,
					priceInvoiceLines(currentRemLines, 0, lineTax).total,
				);
				const currentPeriodCap =
					billed.prorationFullGross === 0 && baseMinusCurrentRem <= 0
						? 0
						: Math.max(
								0,
								billed.baseFullGross +
									billed.prorationFullGross -
									billed.draftSamePeriodCredits -
									currentRem,
							);
				maxSupported = Math.min(maxSupported, currentPeriodCap);
			}
		}

		const pendingCredit = -pendingGross;
		if (pendingCredit <= maxSupported) return;
		const keptGross = -maxSupported;
		const keptTax =
			keptGross === 0
				? 0
				: roundHalfAwayFromZero((pendingTax * keptGross) / pendingGross);
		const keptNet = keptGross - keptTax;
		await adjustPendingProration(
			subscription.id,
			keptNet - pendingNet,
			keptTax - pendingTax,
		);
	};

	const prorateSubscriptionItems = async (
		subscription: DbSubscription,
		previous: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		} | null,
		next: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		} | null,
		upcoming: DbSubscription = subscription,
	): Promise<{
		lines: InvoicePricingLine[];
		pricing: InvoicePricing;
		redemptions: Array<{ discount_id: string; amount: number }>;
	}> => {
		const lineTax = invoiceLineTax(subscription.customer_id);
		const billed = previous
			? await (async () => {
					const { lines, prices } = await sidePricingLines(
						subscription,
						previous,
						lineTax,
					);
					return applyBilledDiscounts(subscription, lines, prices);
				})()
			: [];
		const { firstApplied, lines: upcomingLines } = await upcomingPricingLines(
			subscription,
			next,
			upcoming,
			lineTax,
		);
		const prorationAt = now();
		const prorate = (amount: number) =>
			prorateRemainingPeriod(
				amount,
				subscription.current_period_start,
				subscription.current_period_end,
				prorationAt,
			);
		let lines = buildProrationDiffLines(
			subscription,
			billed,
			upcomingLines,
			prorationAt,
			lineTax,
		);
		let pricing = priceInvoiceLines(lines, 0, lineTax);
		if (pricing.total < 0) {
			const room = await currentPeriodProrationCreditRoom(
				subscription,
				billed,
				upcomingLines,
				prorationAt,
				lineTax,
			);
			const rawCredit = -pricing.total;
			if (room <= 0) {
				lines = [];
				pricing = priceInvoiceLines([], 0, lineTax);
			} else if (room < rawCredit) {
				const cappedTotal = -room;
				const cappedTax = roundHalfAwayFromZero(
					(pricing.tax * cappedTotal) / pricing.total,
				);
				const cappedNet = cappedTotal - cappedTax;
				lines = [
					{
						amount: cappedNet,
						taxRate: 0,
						discountable: false,
						fixedTax: cappedTax,
					},
				];
				pricing = priceInvoiceLines(lines, 0, lineTax);
			}
		}
		return {
			lines,
			pricing,
			redemptions: firstApplied.flatMap(({ discount, amount }) => {
				const redeemedAmount = prorate(amount);
				return redeemedAmount > 0
					? [{ discount_id: discount.id, amount: redeemedAmount }]
					: [];
			}),
		};
	};

	const createProrationLineItems = async (
		invoice: DbInvoice,
		proration: { lines: InvoicePricingLine[]; pricing: InvoicePricing },
		line: {
			description: string;
			period_start: Date;
			period_end: Date | null;
			metadata: Metadata;
		},
	) => {
		for (const [index, item] of proration.lines.entries()) {
			await create("invoice_line_items", {
				invoice_id: invoice.id,
				currency: invoice.currency,
				subscription_item_id: null,
				price_id: null,
				discount_id: null,
				description: line.description,
				quantity: 1,
				unit_amount: proration.pricing.lines[index]?.amount ?? item.amount,
				amount: proration.pricing.lines[index]?.amount ?? item.amount,
				discount_amount: 0,
				tax_amount: proration.pricing.lines[index]?.tax_amount ?? 0,
				period_start: line.period_start,
				period_end: line.period_end,
				metadata: line.metadata,
			});
		}
	};

	const createSubscriptionPeriodInvoice = async (
		subscriptionId: string,
		usagePeriod?: {
			start: Date;
			end: Date;
			creditCutoff?: Date;
			usageItems?: DbSubscriptionItem[];
		} | null,
		closing?: { endedAt: Date; usageEnd: Date },
		writer?: { apiVersion: string; requestId?: string | null },
		usageOnly?: { start: Date; end: Date },
		threshold?: { cutoff: Date; amountGte: number },
	) => {
		return runWithTransaction(
			adapter,
			async () => {
				const subscription = await findOne("subscriptions", [
					{ field: "id", value: subscriptionId },
				]);
				if (!subscription) {
					throw new Error(`Subscription ${subscriptionId} not found`);
				}
				const customer = await findOne("customers", [
					{ field: "id", value: subscription.customer_id },
				]);
				if (!customer) {
					throw new Error(`Customer ${subscription.customer_id} not found`);
				}
				const meterPeriod = closing
					? { start: subscription.current_period_start, end: closing.usageEnd }
					: (usageOnly ??
						(threshold
							? {
									start: subscription.current_period_start,
									end: threshold.cutoff,
								}
							: (usagePeriod ?? {
									start: subscription.current_period_start,
									end: subscription.current_period_end,
								})));
				const requestedCutoff = closing
					? closing.endedAt
					: usagePeriod?.creditCutoff;
				const creditCutoff =
					requestedCutoff &&
					requestedCutoff > meterPeriod.start &&
					requestedCutoff < meterPeriod.end
						? requestedCutoff
						: null;
				const items = (
					await findMany("subscription_items", [
						{ field: "subscription_id", value: subscriptionId },
					])
				).filter((item) =>
					usageOnly
						? !!item.ended_at &&
							item.ended_at > usageOnly.start &&
							item.ended_at <= usageOnly.end
						: !item.ended_at || item.ended_at > meterPeriod.start,
				);
				const usageItems =
					usagePeriod?.usageItems?.filter(
						(item) => !item.ended_at || item.ended_at > meterPeriod.start,
					) ?? items;
				const billedItems =
					usageItems === items
						? items.map((item) => ({ item, licensed: true, usage: true }))
						: [
								...items.map((item) => ({
									item,
									licensed: true,
									usage: false,
								})),
								...usageItems.map((item) => ({
									item,
									licensed: false,
									usage: true,
								})),
							];
				const billsUsage =
					closing !== undefined || usagePeriod !== null || !!usageOnly;
				const invoicePeriod = closing
					? { start: null, end: closing.endedAt }
					: usageOnly
						? { start: usageOnly.start, end: usageOnly.end }
						: threshold
							? { start: null, end: threshold.cutoff }
							: {
									start: subscription.current_period_start,
									end: subscription.current_period_end,
								};
				const adjustmentPeriodEnd =
					closing?.endedAt ?? subscription.current_period_end;
				const lineItemsData: Array<{
					price_id: string | null;
					description: string;
					quantity: number;
					unit_amount: number;
					amount: number;
					period_start: Date;
					period_end: Date;
					meter_id?: string;
					measured_usage?: number;
					late_usage?: number;
					covered?: MeteredCoverage;
					metadata?: Metadata;
					price?: DbPrice;
					tiers?: DbPriceTier[];
				}> = [];
				const reportedUsagePrices = new Set<string>();
				const liveMeterIds = new Set<string>();
				const endedMeterItems = new Map<string, DbSubscriptionItem>();
				const priceMap = await pricesById(
					billedItems.map(({ item }) => item.price_id),
				);
				for (const candidate of billsUsage ? usageItems : []) {
					const candidatePrice = priceMap.get(candidate.price_id);
					if (candidatePrice?.type !== "METERED") continue;
					const candidateMeterId =
						candidate.meter_id ?? candidatePrice.meter_id;
					if (!candidateMeterId) continue;
					if (!candidate.ended_at) {
						liveMeterIds.add(candidateMeterId);
						continue;
					}
					const latest = endedMeterItems.get(candidateMeterId);
					if (!latest?.ended_at || candidate.ended_at > latest.ended_at) {
						endedMeterItems.set(candidateMeterId, candidate);
					}
				}
				const otherMeterWindows = await meterWindowsOfOtherSubscriptions(
					subscription,
					[...new Set([...liveMeterIds, ...endedMeterItems.keys()])],
					meterPeriod,
				);
				const period =
					billsUsage || subscription.discount_id
						? await billingThresholds.periodThresholdLines(
								subscriptionId,
								meterPeriod.start,
								subscription.currency,
							)
						: undefined;
				const covered = billingThresholds.coverage(period?.lines ?? []);
				const livePriceIds = new Set(
					usageItems.flatMap((item) => (item.ended_at ? [] : [item.price_id])),
				);
				const meterIds = [
					...new Set(
						billedItems.flatMap(({ item, usage }) => {
							const price = priceMap.get(item.price_id);
							if (!billsUsage || !usage || price?.type !== "METERED") return [];
							const meterId = item.meter_id ?? price.meter_id;
							return meterId ? [meterId] : [];
						}),
					),
				];
				const meters =
					meterIds.length === 0
						? []
						: await findMany(
								"meters",
								[{ field: "id", value: meterIds, operator: "in" }],
								{ limit: meterIds.length },
							);
				const meterMap = new Map(meters.map((meter) => [meter.id, meter]));
				for (const { item, licensed, usage } of billedItems) {
					const price = priceMap.get(item.price_id);
					if (!price) continue;

					if (price.type !== "METERED") {
						if (threshold) continue;
						const quantity = item.quantity ?? 1;
						if (licensed && !closing && !usageOnly && !item.ended_at) {
							const licensed = await licensedLineAmount(
								price,
								quantity,
								subscription.currency,
							);
							const anchor = subscription.billing_cycle_anchor;
							const trialStub =
								anchor !== null &&
								subscription.trial_end?.getTime() ===
									subscription.current_period_start.getTime() &&
								subscription.current_period_end.getTime() <= anchor.getTime();
							lineItemsData.push({
								price_id: price.id,
								description: `${price.id} × ${quantity}`,
								quantity: licensed.quantity,
								unit_amount: licensed.unitAmount,
								amount: trialStub
									? prorateRemainingPeriod(
											licensed.amount,
											billingPeriodStartBefore(
												anchor,
												subscription.current_period_end,
												price.billing_interval,
												price.billing_interval_count ?? 1,
												subscription.billing_time_zone,
											),
											subscription.current_period_end,
											subscription.current_period_start,
										)
									: licensed.amount,
								period_start: subscription.current_period_start,
								period_end: subscription.current_period_end,
							});
						}
						if (!billsUsage || !usage) continue;
						if (price.model !== "TIERED" && price.model !== "VOLUME") continue;
						if (reportedUsagePrices.has(price.id)) continue;
						reportedUsagePrices.add(price.id);
						const reported = await reportedPriceUsage(
							price,
							subscriptionId,
							usageItems,
							meterPeriod.start,
							meterPeriod.end,
						);
						if (reported.readings === 0) continue;
						const reportedUsage = reported.usage;
						const usageLine = await licensedLineAmount(
							price,
							reportedUsage,
							subscription.currency,
						);
						lineItemsData.push({
							price_id: price.id,
							description: `${price.id}: ${reportedUsage} reported units`,
							quantity: usageLine.quantity,
							unit_amount: usageLine.unitAmount,
							amount: usageLine.amount,
							period_start: meterPeriod.start,
							period_end: meterPeriod.end,
						});
						continue;
					}

					if (!billsUsage || !usage) continue;
					const meterId = item.meter_id ?? price.meter_id;
					if (!meterId)
						throw new Error(`Metered price ${price.id} has no meter`);
					if (
						item.ended_at &&
						(liveMeterIds.has(meterId) ||
							endedMeterItems.get(meterId)?.id !== item.id)
					) {
						continue;
					}
					const usageEnd =
						item.ended_at && item.ended_at < meterPeriod.end
							? item.ended_at
							: meterPeriod.end;
					const billedElsewhere = otherMeterWindows.filter(
						(billed) =>
							billed.meterId === meterId &&
							(billed.end < usageEnd ||
								(billed.end.getTime() === usageEnd.getTime() &&
									billed.subscriptionId < subscription.id)),
					);
					const meter = meterMap.get(meterId);
					if (!meter) throw new Error(`Meter ${meterId} not found`);
					if (threshold) {
						const error = thresholdPricingError(
							price.model,
							`price ${addPrefix("prices", price.id)}`,
							{ id: meter.id, aggregation: meter.aggregation },
						);
						if (error && item.ended_at) continue;
						if (error) throw error;
					}
					const measuredUsage = await measuredMeterUsage(
						meter,
						subscription.customer_id,
						meterPeriod.start,
						usageEnd,
						billedElsewhere,
					);
					const lateUsage =
						creditCutoff &&
						usageEnd > creditCutoff &&
						(meter.aggregation === "SUM" || meter.aggregation === "COUNT")
							? await measuredMeterUsage(
									meter,
									subscription.customer_id,
									creditCutoff,
									usageEnd,
									billedElsewhere,
								)
							: 0;
					const resolvedMetered = await findPriceAmountIn(
						adapter,
						price.id,
						subscription.currency,
					);
					if (!resolvedMetered) {
						throw new ApiError(
							`Price '${addPrefix("prices", price.id)}' has no amount configured for currency ${subscription.currency}`,
							"CURRENCY_MISMATCH",
							400,
							{ currency: subscription.currency },
						);
					}
					const resolvedPrice: DbPrice =
						resolvedMetered.kind === "unit"
							? {
									...price,
									unit_amount: resolvedMetered.unit_amount,
									currency: subscription.currency,
								}
							: {
									...price,
									currency: subscription.currency,
								};
					const tiers: DbPriceTier[] =
						resolvedMetered.kind === "tiered"
							? resolvedMetered.tiers.map((tier) => ({
									id: tier.id,
									price_id: price.id,
									up_to: tier.up_to,
									unit_amount: tier.unit_amount,
									flat_amount: tier.flat_amount,
									currency: subscription.currency,
								}))
							: [];
					const priceWindow = covered(meterId, price.id, livePriceIds);
					const meterCoverage = priceWindow.own;
					const newUsage = Math.max(
						0,
						measuredUsage - priceWindow.coveredUsage,
					);
					const measuredLine = meteredRemainder(
						resolvedPrice,
						tiers,
						meterCoverage,
						newUsage,
						0,
					);
					lineItemsData.push({
						price_id: price.id,
						description: `${meter.name}: ${newUsage} measured units`,
						quantity: measuredLine.quantity,
						unit_amount: measuredLine.unitAmount,
						amount: measuredLine.amount,
						period_start: meterPeriod.start,
						period_end: usageEnd,
						meter_id: meterId,
						measured_usage: newUsage,
						late_usage: Math.min(lateUsage, newUsage),
						covered: meterCoverage,
						price: resolvedPrice,
						tiers,
					});
				}

				let pendingNet =
					usageOnly || threshold
						? 0
						: subscription.pending_proration_adjustment;
				let pendingTax =
					usageOnly || threshold ? 0 : subscription.pending_proration_tax;
				if (usageOnly && lineItemsData.length === 0) {
					return { invoice: null, balanceEffects: null };
				}
				if (closing && pendingNet + pendingTax < 0) {
					const credited = await creditPendingInvoice(
						subscriptionId,
						{ net: -pendingNet, tax: -pendingTax },
						{
							description: "Proration credit",
							period_start: subscription.current_period_start,
							period_end: closing.endedAt,
							metadata: {
								proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
							},
						},
					);
					if (credited) {
						await adjustPendingProration(
							subscriptionId,
							credited.appliedNet,
							credited.appliedTax,
						);
						pendingNet += credited.appliedNet;
						pendingTax += credited.appliedTax;
					}
				}
				if (
					closing &&
					lineItemsData.every((line) => line.amount === 0) &&
					((pendingNet === 0 && pendingTax === 0) ||
						pendingNet + pendingTax < 0)
				) {
					return {
						invoice: null,
						balanceEffects: await creditClosingProrationToBalance(
							subscription,
							pendingNet,
							pendingTax,
							writer,
						),
					};
				}

				if (threshold) {
					const creditsLeft = new Map<string, number>();
					let unbilled = 0;
					for (const line of lineItemsData) {
						if (
							!line.meter_id ||
							!line.price ||
							line.measured_usage === undefined
						) {
							continue;
						}
						if (!creditsLeft.has(line.meter_id)) {
							const remainders = await findLiveMeterCreditRemainders(
								subscription.customer_id,
								[line.meter_id],
							);
							creditsLeft.set(
								line.meter_id,
								remainders
									.filter((remainder) =>
										meterCreditLiveAfter(remainder, meterPeriod.end),
									)
									.reduce((sum, remainder) => sum + remainder.remaining, 0),
							);
						}
						const left = creditsLeft.get(line.meter_id) ?? 0;
						const credits = Math.min(line.measured_usage, left);
						creditsLeft.set(line.meter_id, left - credits);
						unbilled += meteredRemainder(
							line.price,
							line.tiers ?? [],
							line.covered ?? NO_METERED_COVERAGE,
							line.measured_usage,
							credits,
						).amount;
					}
					if (unbilled < threshold.amountGte) {
						return { invoice: null, balanceEffects: null };
					}
				} else if (!closing && !usageOnly) {
					const periodInvoice = await findOne("invoices", [
						{ field: "subscription_id", value: subscriptionId },
						{ field: "period_start", value: subscription.current_period_start },
						{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
						{ field: "proration_purpose", value: null },
					]);
					if (periodInvoice) {
						return { invoice: null, balanceEffects: null };
					}
				}

				const invoiceTimestamps = createTimestampPair();
				let invoice: DbInvoice = await create("invoices", {
					customer_id: subscription.customer_id,
					test_clock_id: customer.test_clock_id,
					subscription_id: subscriptionId,
					currency: subscription.currency,
					payment_method_id: subscription.payment_method_id,
					status: InvoiceStatus.DRAFT,
					subtotal: 0,
					tax: 0,
					discount: 0,
					total: 0,
					amount_paid: 0,
					amount_due: 0,
					period_start: invoicePeriod.start,
					period_end: invoicePeriod.end,
					due_date: subscription.days_until_due
						? addDaysToDate(now(), subscription.days_until_due)
						: null,
					collection_method:
						subscription.collection_method ?? CollectionMethod.SEND_INVOICE,
					auto_advance: subscription.status !== SubscriptionStatus.UNPAID,
					customer_name:
						`${customer.first_name} ${customer.last_name ?? ""}`.trim(),
					customer_email: customer.email,
					customer_phone: customer.phone_number,
					metadata: {},
					billing_reason: threshold ? InvoiceBillingReason.THRESHOLD : null,
					...invoiceTimestamps,
				});

				const meteredLines = lineItemsData.flatMap((line) =>
					line.meter_id && line.measured_usage !== undefined && line.price
						? [
								{
									line,
									meterId: line.meter_id,
									usage: line.measured_usage,
									lateUsage: line.late_usage ?? 0,
									price: line.price,
								},
							]
						: [],
				);
				const requestedByMeter = new Map<
					string,
					{ early: number; late: number }
				>();
				for (const { meterId, usage, lateUsage } of meteredLines) {
					const requested = requestedByMeter.get(meterId) ?? {
						early: 0,
						late: 0,
					};
					requested.early += usage - lateUsage;
					requested.late += lateUsage;
					requestedByMeter.set(meterId, requested);
				}
				const unallocatedCredits = new Map<string, number>();
				for (const [meterId, requested] of [...requestedByMeter].sort(
					([a], [b]) => a.localeCompare(b),
				)) {
					const early = await consumeMeterCreditsForInvoice(
						subscription.customer_id,
						meterId,
						invoice.id,
						requested.early,
						creditCutoff ?? meterPeriod.end,
					);
					const late = await consumeMeterCreditsForInvoice(
						subscription.customer_id,
						meterId,
						invoice.id,
						requested.late,
						meterPeriod.end,
						":after-period-end",
					);
					unallocatedCredits.set(meterId, early + late);
				}
				for (const { line, meterId, usage, price } of meteredLines) {
					const credits = Math.min(usage, unallocatedCredits.get(meterId) ?? 0);
					unallocatedCredits.set(
						meterId,
						(unallocatedCredits.get(meterId) ?? 0) - credits,
					);
					const billableUsage = usage - credits;
					const billableLine = meteredRemainder(
						price,
						line.tiers ?? [],
						line.covered ?? NO_METERED_COVERAGE,
						usage,
						credits,
					);
					line.quantity = billableLine.quantity;
					line.unit_amount = billableLine.unitAmount;
					line.amount = billableLine.amount;
					line.description = `${line.description}; ${credits} credited; ${billableUsage} billable`;
					if (threshold) {
						line.metadata = {
							metered_usage: usage,
							credited_usage: credits,
							metered_amount: billableLine.amount,
						};
					}
				}

				const linePriceIds = [
					...new Set(
						lineItemsData.flatMap((line) =>
							line.price_id ? [line.price_id] : [],
						),
					),
				];
				const linePrices = linePriceIds.length
					? await findMany(
							"prices",
							[{ field: "id", value: linePriceIds, operator: "in" }],
							{ limit: linePriceIds.length },
						)
					: [];
				const lineTaxRates = await productTaxRates(linePrices);
				const taxRateByPrice = new Map(
					linePrices.map((price) => [
						price.id,
						lineTaxRates.get(price.product_id) ?? 0,
					]),
				);
				const linePriceById = new Map(
					linePrices.map((price) => [price.id, price]),
				);
				const pricingLines: InvoicePricingLine[] = lineItemsData.map((line) => {
					const price = line.price_id
						? linePriceById.get(line.price_id)
						: undefined;
					return {
						amount: line.amount,
						taxRate: line.price_id
							? (taxRateByPrice.get(line.price_id) ?? 0)
							: 0,
						discountable: true,
						...(price && {
							taxBehavior: price.tax_behavior,
							taxSubject: {
								...invoiceLineTaxSubject(price),
								currency: invoice.currency,
							},
						}),
					};
				});
				const resolvedDiscount = await resolveInvoiceDiscounts(
					subscription,
					closing
						? subscription.current_period_end
						: subscription.current_period_start,
					pricingLines,
					lineItemsData.map((line) =>
						line.price_id ? linePriceById.get(line.price_id) : undefined,
					),
					(discount) =>
						billingThresholds.periodDiscountAmount(
							subscriptionId,
							meterPeriod.start,
							{
								id: discount.id,
								type: discount.type,
								value: discountValue(discount),
								maximum_discount_amount: discount.maximum_discount_amount,
							},
							Number.MAX_SAFE_INTEGER,
							period,
						),
				);
				const chargeLines = resolvedDiscount?.lines ?? pricingLines;
				const chargeLineTax = invoiceLineTax(subscription.customer_id);
				const chargeTotal = priceInvoiceLines(
					chargeLines,
					0,
					chargeLineTax,
				).total;

				const pendingGross = pendingNet + pendingTax;
				let appliedNet = 0;
				let appliedTax = 0;
				if (pendingNet !== 0 || pendingTax !== 0) {
					const appliedGross =
						pendingGross < 0
							? Math.max(pendingGross, -chargeTotal)
							: pendingGross;
					appliedTax =
						appliedGross === pendingGross
							? pendingTax
							: roundHalfAwayFromZero(
									(pendingTax * appliedGross) / pendingGross,
								);
					appliedNet = appliedGross - appliedTax;
					if (appliedNet !== 0 || appliedTax !== 0) {
						lineItemsData.push({
							price_id: null,
							description:
								appliedGross > 0 ? "Proration adjustment" : "Proration credit",
							quantity: 1,
							unit_amount: appliedNet,
							amount: appliedNet,
							period_start: subscription.current_period_start,
							period_end: adjustmentPeriodEnd,
						});
						chargeLines.push({
							amount: appliedNet,
							taxRate: 0,
							discountable: false,
							fixedTax: appliedTax,
						});
					}
				}

				const { pricing } = priceInvoiceLinesWithoutNegativeTax(
					chargeLines,
					0,
					chargeLineTax,
				);

				const updatedInvoice = await update(
					"invoices",
					[{ field: "id", value: invoice.id }],
					checkedInvoiceTotals({
						subtotal: pricing.subtotal,
						discount: pricing.discount,
						tax: pricing.tax,
						total: pricing.total,
						amount_due: pricing.total,
					}),
				);
				if (!updatedInvoice) throw new Error(`Invoice ${invoice.id} not found`);
				invoice = updatedInvoice;

				for (const [index, line] of lineItemsData.entries()) {
					const discounts = resolvedDiscount?.lineDiscounts[index] ?? [];
					await create("invoice_line_items", {
						invoice_id: invoice.id,
						currency: invoice.currency,
						price_id: line.price_id,
						meter_id:
							closing || usagePeriod || usageOnly || threshold
								? (line.meter_id ?? null)
								: null,
						discount_id: discounts[0]?.discount_id ?? null,
						description: line.description,
						quantity: line.quantity,
						unit_amount: line.price_id
							? line.unit_amount
							: (pricing.lines[index]?.amount ?? line.unit_amount),
						amount: pricing.lines[index]?.amount ?? line.amount,
						discount_amount: pricing.lines[index]?.discount_amount ?? 0,
						tax_amount: pricing.lines[index]?.tax_amount ?? 0,
						period_start: line.period_start,
						period_end: line.period_end,
						metadata: storedLineMetadata(
							line.metadata ?? {},
							discounts.length > 1 ? discounts : [],
						),
					});
				}

				for (const applied of resolvedDiscount?.applied ?? []) {
					if (!applied.firstApplication) continue;
					await create("discount_redemptions", {
						discount_id: applied.discount.id,
						customer_id: subscription.customer_id,
						subscription_id: subscriptionId,
						invoice_id: invoice.id,
						currency: invoice.currency,
						discount_code_id: await checkoutCodeForSubscriptionDiscount(
							adapter,
							{ id: subscription.id, metadata: subscription.metadata },
							applied.discount.id,
						),
						discount_amount: applied.amount,
					});
				}

				if (appliedNet !== 0 || appliedTax !== 0) {
					await adjustPendingProration(
						subscriptionId,
						-appliedNet,
						-appliedTax,
					);
					await linkPendingProrationRedemptions(subscriptionId, invoice.id);
				}
				const balanceEffects = closing
					? await creditClosingProrationToBalance(
							subscription,
							pendingNet - appliedNet,
							pendingTax - appliedTax,
							writer,
						)
					: null;
				return {
					invoice: await buildInvoiceResponseWithLines(
						invoice,
						findMany,
						ctx.options.runningPaymentMode,
					),
					balanceEffects,
				};
			},
			{ requireTransaction: true },
		);
	};

	const applyItemsProration = async (
		current: DbSubscription,
		previous: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		},
		next: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		},
		billing: {
			prorationBehavior: string;
			paymentMethodId: string | null;
			collectionMethod: DbSubscription["collection_method"];
			daysUntilDue: number | null;
		},
		upcoming: DbSubscription = current,
	): Promise<number | null> => {
		const subscriptionId = current.id;
		const proration = await prorateSubscriptionItems(
			current,
			previous,
			next,
			upcoming,
		);
		const prorationAmount = proration.pricing.total;
		if (
			prorationAmount === 0 ||
			billing.prorationBehavior === ProrationBehavior.CREATE_PRORATIONS
		) {
			await recordProrationRedemption(upcoming, proration.redemptions, null);
		}
		if (prorationAmount === 0) return null;

		if (billing.prorationBehavior === ProrationBehavior.CREATE_PRORATIONS) {
			return adjustPendingProration(
				subscriptionId,
				proration.pricing.subtotal,
				proration.pricing.tax,
			);
		}

		if (prorationAmount > 0) {
			const customer = await findOne("customers", [
				{ field: "id", value: current.customer_id },
			]);
			if (!customer) {
				throw new Error(`Customer ${current.customer_id} not found`);
			}

			const invoiced = priceInvoiceLinesWithoutNegativeTax(
				proration.lines,
				0,
				invoiceLineTax(current.customer_id),
			);
			const changedAt = now();
			const invoiceTimestamps = createTimestampPair();
			const invoice = await create("invoices", {
				customer_id: current.customer_id,
				test_clock_id: customer.test_clock_id,
				subscription_id: subscriptionId,
				currency: current.currency,
				payment_method_id: billing.paymentMethodId,
				status: InvoiceStatus.DRAFT,
				...checkedInvoiceTotals({
					subtotal: invoiced.pricing.subtotal,
					tax: invoiced.pricing.tax,
					discount: 0,
					total: prorationAmount,
					amount_due: prorationAmount,
				}),
				amount_paid: 0,
				period_start: changedAt,
				period_end: current.current_period_end,
				proration_purpose: SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
				due_date:
					billing.collectionMethod === CollectionMethod.SEND_INVOICE &&
					billing.daysUntilDue
						? addDaysToDate(changedAt, billing.daysUntilDue)
						: null,
				// SAFETY: billing.collectionMethod is read from the subscription's CollectionMethod enum.
				collection_method: billing.collectionMethod as CollectionMethod,
				auto_advance: true,
				attempt_count: 0,
				customer_name: `${customer.first_name}${customer.last_name ? ` ${customer.last_name}` : ""}`,
				customer_email: customer.email,
				customer_phone: customer.phone_number,
				description: "Proration adjustment",
				metadata: {
					proration_behavior: billing.prorationBehavior,
					[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
						SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
				},
				...invoiceTimestamps,
			});

			await createProrationLineItems(invoice, invoiced, {
				description: "Proration adjustment",
				period_start: changedAt,
				period_end: current.current_period_end,
				metadata: {
					proration_behavior: billing.prorationBehavior,
					[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
						SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
				},
			});

			if (!billing.daysUntilDue && billing.paymentMethodId) {
				const paymentMethod = await findOne("payment_methods", [
					{ field: "id", value: billing.paymentMethodId },
				]);
				const chargePhone = paymentMethod
					? phoneNumberOfPayer(paymentMethod)
					: null;

				if (paymentMethod && chargePhone !== null) {
					const chargeable =
						(await roundInvoiceToWholeShilling(invoice.id))?.amount_due ??
						prorationAmount;
					if (chargeable > 0) {
						const paymentIntentTimestamps = createTimestampPair();
						assertCatalogProvider(paymentMethod.payment_provider);
						const paymentIntent = await create("payment_intents", {
							customer_id: current.customer_id,
							test_clock_id: customer.test_clock_id,
							amount: chargeable,
							status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
							subscription_id: subscriptionId,
							invoice_id: invoice.id,
							currency: invoice.currency,
							description: `Proration adjustment for subscription ${subscriptionId}`,
							metadata: withIntentPayerMetadata(
								{},
								{
									phoneNumber: chargePhone,
									provider: paymentMethod.payment_provider,
								},
							),
							...paymentIntentTimestamps,
						});

						await update("invoices", [{ field: "id", value: invoice.id }], {
							payment_intent_id: paymentIntent.id,
						});
					}
				}
			}
			await recordProrationRedemption(
				upcoming,
				proration.redemptions,
				invoice.id,
			);
			return null;
		}

		const credit = {
			net: -proration.pricing.subtotal,
			tax: -proration.pricing.tax,
		};
		const credited = await creditPendingInvoice(subscriptionId, credit, {
			description: "Proration credit",
			period_start: current.current_period_start,
			period_end: current.current_period_end,
			metadata: { proration_behavior: billing.prorationBehavior },
		});
		await recordProrationRedemption(
			upcoming,
			proration.redemptions,
			credited?.invoice.id ?? null,
		);
		const remainingNet = credit.net - (credited?.appliedNet ?? 0);
		const remainingTax = credit.tax - (credited?.appliedTax ?? 0);
		if (remainingNet === 0 && remainingTax === 0) return null;

		return adjustPendingProration(subscriptionId, -remainingNet, -remainingTax);
	};

	const prorateItemChange = async (
		subscriptionId: string,
		previousItems: readonly DbSubscriptionItem[],
		nextItems: readonly DbSubscriptionItem[],
		prorationBehavior: string | undefined,
	) => {
		if (!prorationBehavior || prorationBehavior === ProrationBehavior.NONE) {
			return;
		}
		const current = await findOne("subscriptions", [
			{ field: "id", value: subscriptionId },
		]);
		if (
			!current ||
			(current.status !== SubscriptionStatus.ACTIVE &&
				current.status !== SubscriptionStatus.PAST_DUE)
		) {
			return;
		}
		const priceIds = [
			...new Set([...previousItems, ...nextItems].map((item) => item.price_id)),
		];
		const prices = await findMany(
			"prices",
			[{ field: "id", value: priceIds, operator: "in" }],
			{ limit: priceIds.length },
		);
		const priceMap = new Map(prices.map((price) => [price.id, price]));
		await applyItemsProration(
			current,
			{ items: previousItems, priceMap },
			{ items: nextItems, priceMap },
			{
				prorationBehavior,
				paymentMethodId: current.payment_method_id,
				collectionMethod: current.collection_method,
				daysUntilDue: current.days_until_due,
			},
		);
	};

	return {
		applyItemsProration,
		createProrationLineItems,
		createSubscriptionPeriodInvoice,
		prorateItemChange,
		prorateSubscriptionItems,
		reconcilePendingProrationAfterVoid,
	};
};

export type ProrationHelpers = ReturnType<typeof createProrationHelpers>;
