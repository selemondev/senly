import { ApiError } from "@senly/errors";
import {
	CollectionMethod,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundStatus,
	TaxBehavior,
} from "@senly/shared";

import { now, realClock } from "@/core/context/clock";
import {
	applyBalanceToOpenInvoices,
	creditBalance,
	type CustomerBalanceEffectsInput,
	isBalanceFundingIntent,
	lockOpenInvoicesForBalance,
} from "@/core/customer-balance";
import {
	INVOICE_ROUNDING_DESCRIPTION,
	LINE_TAX_LIMIT_MESSAGE,
} from "@/core/db/adapters/internal/adapter-constants";
import {
	addDaysToDate,
	createTimestampPair,
	invoiceIssuedAt,
} from "@/core/db/adapters/internal/adapter-shared";
import type { InvoiceLineTax } from "@/core/db/adapters/internal/adapter-types";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import {
	bodyValidationError,
	checkedInvoiceTotals,
	invoiceLineTaxSubject,
	pluginInvoiceLineTax,
	priceInvoiceLines,
	roundHalfAwayFromZero,
} from "@/core/db/adapters/internal/invoice-pricing";
import { latestAttemptsOf } from "@/core/db/adapters/internal/payment-attempts";
import { resolvedIntentProvider } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { discountAvailability } from "@/core/discounts/availability";
import {
	applyResolvedDiscountAmounts,
	requireDiscountAmountsIn,
} from "@/core/discounts/currency-options";
import { calculateDiscountAmount } from "@/core/discounts/stack";
import { inclusiveLineTax } from "@/core/ledger/tax-allocation";
import { defaultAmountStep } from "@/core/payments/money-scale";
import type { SubscriptionProrationRefund } from "@/core/schemas";
import {
	computeRefundableAmount,
	REFUND_CONSUMING_STATUSES,
} from "@/core/schemas";
import {
	prorationRefundNotAvailable,
	splitCancelCredit,
} from "@/core/subscriptions/cancel-refund";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbInvoice,
	DbInvoiceInsert,
	DbInvoiceLineItem,
	DbPrice,
	DbRefund,
	DbSubscription,
} from "@/core/types/db/schema/db";
import {
	BASIS_POINTS_DENOMINATOR,
	percentToBasisPoints,
	productTaxPercent,
} from "@/core/utils/basis-points";
import { type Metadata } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";

export const createInvoicesHelpers = (ctx: BaseHelpers) => {
	const {
		INVOICE_LINE_BATCH,
		adapter,
		amountRules,
		amountRulesForProvider,
		create,
		findAll,
		findMany,
		findOne,
		internalAdapter,
		options,
		update,
	} = ctx;

	const adjustPendingProration = async (
		subscriptionId: string,
		deltaMinorUnits: number,
		taxDeltaMinorUnits = 0,
	): Promise<number> => {
		const maxAttempts = 5;
		for (let attempt = 0; attempt < maxAttempts; attempt++) {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) {
				throw new Error(`Subscription ${subscriptionId} not found`);
			}
			if (deltaMinorUnits === 0 && taxDeltaMinorUnits === 0) {
				return current.pending_proration_adjustment;
			}
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "pending_proration_adjustment",
						value: current.pending_proration_adjustment,
					},
					{
						field: "pending_proration_tax",
						value: current.pending_proration_tax,
					},
				],
				{
					pending_proration_adjustment:
						current.pending_proration_adjustment + deltaMinorUnits,
					pending_proration_tax:
						current.pending_proration_tax + taxDeltaMinorUnits,
				},
			);
			if (result) return result.pending_proration_adjustment;
		}
		throw new Error(
			`Subscription ${subscriptionId} pending proration accumulator contended after ${maxAttempts} attempts`,
		);
	};

	const productTaxRates = async (
		prices: readonly DbPrice[],
	): Promise<Map<string, number>> => {
		const productIds = [...new Set(prices.map((price) => price.product_id))];
		const products = productIds.length
			? await findMany(
					"products",
					[{ field: "id", value: productIds, operator: "in" }],
					{ limit: productIds.length },
				)
			: [];
		return new Map(
			products.map((product) => [product.id, productTaxPercent(product)]),
		);
	};

	const writeInvoiceFields = async (
		invoiceId: string,
		data: {
			description?: string;
			collection_method?: string;
			days_until_due?: number;
			auto_advance?: boolean;
			metadata?: Metadata;
			payment_method_id?: string;
			payment_intent_id?: string;
		},
		guards: Where[],
	): Promise<DbInvoice | null> => {
		const { days_until_due, collection_method, metadata, ...rest } = data;
		let dueDate: Date | null | undefined =
			collection_method === CollectionMethod.CHARGE_AUTOMATICALLY
				? null
				: undefined;
		if (days_until_due !== undefined) {
			const existing = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!existing) return null;
			const resolvedCollectionMethod =
				collection_method ?? existing.collection_method;
			if (resolvedCollectionMethod === CollectionMethod.SEND_INVOICE) {
				dueDate = addDaysToDate(
					invoiceIssuedAt(existing) ?? now(),
					days_until_due,
				);
			}
		}
		const patch: Partial<DbInvoiceInsert> = {
			...rest,
			due_date: dueDate,
		};
		if (metadata !== undefined) {
			patch.metadata = metadata;
		}
		if (collection_method !== undefined) {
			// SAFETY: invoice update request validates collection_method against CollectionMethod.
			patch.collection_method = collection_method as CollectionMethod;
		}
		return update(
			"invoices",
			[{ field: "id", value: invoiceId }, ...guards],
			patch,
		);
	};

	const invoiceLineTax = (customerId: string): InvoiceLineTax | undefined =>
		options.calculateLineTax
			? {
					calculator: options.calculateLineTax,
					customerId: addPrefix("customers", customerId),
				}
			: undefined;

	const lineTaxAmount = async (
		priceId: string | null | undefined,
		taxableAmount: number,
		customerId: string,
	): Promise<{ tax: number; net?: number }> => {
		if (!priceId) return { tax: 0 };
		const price = await findOne("prices", [{ field: "id", value: priceId }]);
		if (!price) {
			throw new ApiError(
				`Price '${addPrefix("prices", priceId)}' not found`,
				"PRICE_NOT_FOUND",
				404,
			);
		}
		const product = await findOne("products", [
			{ field: "id", value: price.product_id },
		]);
		const rate = productTaxPercent(product);
		const lineTax = invoiceLineTax(customerId);
		const taxable = Math.max(taxableAmount, 0);
		const taxed =
			product && lineTax
				? pluginInvoiceLineTax(
						taxable,
						{ taxRate: rate, taxBehavior: price.tax_behavior },
						invoiceLineTaxSubject(price),
						lineTax,
					)
				: price.tax_behavior === TaxBehavior.INCLUSIVE
					? inclusiveLineTax(taxable, rate)
					: undefined;
		if (taxed) {
			return taxableAmount < 0
				? { tax: taxed.taxAmount }
				: { tax: taxed.taxAmount, net: taxed.amount };
		}
		if (rate <= 0) return { tax: 0 };
		const tax = Number(
			(BigInt(Math.max(taxableAmount, 0)) * BigInt(percentToBasisPoints(rate)) +
				BigInt(BASIS_POINTS_DENOMINATOR) / 2n) /
				BigInt(BASIS_POINTS_DENOMINATOR),
		);
		if (!Number.isSafeInteger(tax)) {
			throw bodyValidationError(LINE_TAX_LIMIT_MESSAGE);
		}
		return { tax };
	};

	const lineItemDiscount = async (
		discountId: string,
		amount: number,
		currency: string,
	): Promise<{ id: string; amount: number }> => {
		const discount = await findOne("discounts", [
			{ field: "id", value: stripPrefix(discountId) },
			{ field: "deleted", value: false },
		]);
		if (!discount) {
			throw new ApiError(
				`Discount '${addPrefix("discounts", stripPrefix(discountId))}' not found`,
				"DISCOUNT_NOT_FOUND",
				404,
			);
		}
		if (discountAvailability(discount, now()) !== "available") {
			throw new ApiError(
				`Discount '${addPrefix("discounts", discount.id)}' is not active`,
				"DISCOUNT_NOT_ACTIVE",
				400,
			);
		}
		const resolved = await requireDiscountAmountsIn(
			adapter,
			discount,
			currency,
		);
		const priced = applyResolvedDiscountAmounts(discount, resolved);
		return {
			id: discount.id,
			amount: calculateDiscountAmount(priced, amount),
		};
	};

	const retaxPricedLines = async (invoiceId: string): Promise<void> => {
		if (options.calculateLineTax) return;
		const lines: DbInvoiceLineItem[] = [];
		for (let offset = 0; ; offset += INVOICE_LINE_BATCH) {
			const page = await findMany(
				"invoice_line_items",
				[
					{ field: "invoice_id", value: invoiceId },
					{ field: "price_id", value: null, operator: "ne" },
				],
				{
					limit: INVOICE_LINE_BATCH,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			lines.push(...page);
			if (page.length < INVOICE_LINE_BATCH) break;
		}
		if (lines.length === 0) return;

		const priceIds = [...new Set(lines.map((line) => line.price_id!))];
		const prices = await findMany("prices", [
			{ field: "id", value: priceIds, operator: "in" },
		]);
		const productIds = [...new Set(prices.map((price) => price.product_id))];
		const products = productIds.length
			? await findMany("products", [
					{ field: "id", value: productIds, operator: "in" },
				])
			: [];
		const rateByProduct = new Map(
			products.map((product) => [product.id, productTaxPercent(product)]),
		);
		const rateByPrice = new Map(
			prices.map((price) => [
				price.id,
				rateByProduct.get(price.product_id) ?? 0,
			]),
		);
		const inclusivePrices = new Set(
			prices
				.filter((price) => price.tax_behavior === TaxBehavior.INCLUSIVE)
				.map((price) => price.id),
		);

		const pricing = priceInvoiceLines(
			lines.map((line) => {
				const rate = rateByPrice.get(line.price_id!);
				return {
					amount: Math.max(line.amount - line.discount_amount, 0),
					taxRate: rate ?? 0,
					discountable: false,
					...((rate === undefined || inclusivePrices.has(line.price_id!)) && {
						fixedTax: line.tax_amount,
					}),
				};
			}),
			0,
		);
		for (const [index, line] of lines.entries()) {
			const taxAmount = pricing.lines[index]?.tax_amount ?? line.tax_amount;
			if (taxAmount === line.tax_amount) continue;
			await update("invoice_line_items", [{ field: "id", value: line.id }], {
				tax_amount: taxAmount,
			});
		}
	};

	const recalculateInvoiceTotals = async (
		invoice: DbInvoice,
	): Promise<void> => {
		let subtotal = 0n;
		let tax = 0n;
		let discount = 0n;
		for (let offset = 0; ; offset += INVOICE_LINE_BATCH) {
			const lines = await findMany(
				"invoice_line_items",
				[{ field: "invoice_id", value: invoice.id }],
				{
					limit: INVOICE_LINE_BATCH,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			for (const line of lines) {
				subtotal += BigInt(line.amount);
				tax += BigInt(line.tax_amount);
				discount += BigInt(line.discount_amount);
			}
			if (lines.length < INVOICE_LINE_BATCH) break;
		}
		const total = subtotal + tax - discount;
		const amountDue =
			total - BigInt(invoice.amount_paid) - BigInt(invoice.amount_credited);
		if (subtotal < 0n || total < 0n || amountDue < 0n) {
			throw new ApiError(
				"This change would make the invoice total negative.",
				"INVOICE_TOTAL_NEGATIVE",
				400,
			);
		}
		await update(
			"invoices",
			[{ field: "id", value: invoice.id }],
			checkedInvoiceTotals({
				subtotal: Number(subtotal),
				tax: Number(tax),
				discount: Number(discount),
				total: Number(total),
				amount_due: Number(amountDue),
			}),
		);
	};

	const roundInvoiceToWholeShilling = async (
		invoiceId: string,
	): Promise<DbInvoice | null> => {
		const invoice = await findOne("invoices", [
			{ field: "id", value: invoiceId },
		]);
		if (!invoice) return null;
		const step = amountRules(invoice.currency).step;
		const part = invoice.amount_due % step;
		if (invoice.amount_due <= 0 || part === 0) {
			return invoice;
		}
		const roundsUp = part * 2 >= step;
		const netPart = roundsUp ? part - step : Math.min(part, invoice.subtotal);
		const taxPart = roundsUp ? 0 : part - netPart;
		await create("invoice_line_items", {
			invoice_id: invoice.id,
			currency: invoice.currency,
			subscription_item_id: null,
			price_id: null,
			discount_id: null,
			description: INVOICE_ROUNDING_DESCRIPTION,
			quantity: 1,
			unit_amount: -netPart,
			amount: -netPart,
			discount_amount: 0,
			tax_amount: -taxPart,
			period_start: invoice.period_start,
			period_end: invoice.period_end,
			metadata: {},
		});
		await recalculateInvoiceTotals(invoice);
		return findOne("invoices", [{ field: "id", value: invoiceId }]);
	};

	const creditDraftInvoice = async (
		invoiceId: string,
		credit: { net: number; tax: number },
		line: {
			description: string;
			period_start: Date;
			period_end: Date;
			metadata: Metadata;
		},
	): Promise<{
		invoice: DbInvoice;
		applied: number;
		appliedNet: number;
		appliedTax: number;
	} | null> => {
		if (credit.net + credit.tax <= 0) return null;
		await update("invoices", [{ field: "id", value: invoiceId }], {
			updated_at: realClock.now(),
		});
		const invoice = await findOne("invoices", [
			{ field: "id", value: invoiceId },
		]);
		if (
			!invoice ||
			invoice.status !== InvoiceStatus.DRAFT ||
			!invoice.auto_advance ||
			invoice.amount_due <= 0
		) {
			return null;
		}

		const netShare = Math.min(credit.net, invoice.subtotal);
		const taxShare = Math.min(credit.tax, invoice.tax);
		const placeable = netShare + taxShare;
		const applied = Math.min(placeable, invoice.amount_due);
		if (applied <= 0) return null;
		const appliedTax =
			applied === placeable
				? taxShare
				: roundHalfAwayFromZero((taxShare * applied) / placeable);
		const appliedNet = applied - appliedTax;
		await create("invoice_line_items", {
			invoice_id: invoice.id,
			currency: invoice.currency,
			subscription_item_id: null,
			price_id: null,
			discount_id: null,
			description: line.description,
			quantity: 1,
			unit_amount: -appliedNet,
			amount: -appliedNet,
			discount_amount: 0,
			tax_amount: -appliedTax,
			period_start: line.period_start,
			period_end: line.period_end,
			metadata: line.metadata,
		});
		await recalculateInvoiceTotals(invoice);
		return { invoice, applied, appliedNet, appliedTax };
	};

	const creditPendingInvoice = async (
		subscriptionId: string,
		credit: { net: number; tax: number },
		line: Parameters<typeof creditDraftInvoice>[2],
	) => {
		if (credit.net + credit.tax <= 0) return null;
		const [latest] = await findMany(
			"invoices",
			[
				{ field: "subscription_id", value: subscriptionId },
				{ field: "status", value: InvoiceStatus.DRAFT },
				{ field: "auto_advance", value: true },
			],
			{ sortBy: { field: "created_at", direction: "desc" }, limit: 1 },
		);
		return latest ? creditDraftInvoice(latest.id, credit, line) : null;
	};

	const findCurrentPeriodInvoices = async (subscription: DbSubscription) => {
		const invoices = await findMany("invoices", [
			{ field: "subscription_id", value: subscription.id },
			{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
		]);
		const proratedFor = (invoice: DbInvoice) => invoice.proration_purpose;
		const base =
			invoices
				.filter(
					(invoice) =>
						!proratedFor(invoice) &&
						subscription.current_period_start !== null &&
						invoice.period_start?.getTime() ===
							subscription.current_period_start.getTime(),
				)
				.sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0] ??
			null;
		const prorations = invoices.filter(
			(invoice) =>
				proratedFor(invoice) &&
				subscription.current_period_end !== null &&
				invoice.period_end?.getTime() ===
					subscription.current_period_end.getTime(),
		);
		return { base, prorations };
	};

	const netPaidOnInvoice = async (invoice: DbInvoice) => {
		if (invoice.amount_paid <= 0) return 0;
		const fromBalance = Math.min(
			invoice.amount_paid,
			Number(invoice.balance_applied),
		);
		if (!invoice.payment_intent_id) return fromBalance;
		const intent = await findOne("payment_intents", [
			{ field: "id", value: invoice.payment_intent_id },
		]);
		if (intent?.status !== PaymentIntentStatus.SUCCEEDED) return fromBalance;
		const refunds = await findAll("refunds", [
			{ field: "payment_intent_id", value: intent.id },
			{
				field: "status",
				value: [
					RefundStatus.PENDING,
					RefundStatus.PROCESSING,
					RefundStatus.SUCCEEDED,
				],
				operator: "in",
			},
		]);
		return Math.min(
			invoice.amount_paid,
			fromBalance +
				intent.amount -
				refunds.reduce((sum, refund) => sum + refund.amount, 0),
		);
	};

	const prorationCreditOnInvoice = async (invoice: DbInvoice) => {
		if (invoice.status !== InvoiceStatus.PAID) return 0;
		const lines = await findAll("invoice_line_items", [
			{ field: "invoice_id", value: invoice.id },
			{ field: "price_id", value: null },
			{ field: "subscription_item_id", value: null },
			{ field: "description", value: "Proration credit" },
		]);
		return -lines.reduce(
			(sum, line) => sum + Math.min(0, line.amount + line.tax_amount),
			0,
		);
	};

	const refundUnusedPeriod = async (
		subscription: DbSubscription,
		paidInvoices: DbInvoice[],
		owed: number,
	): Promise<SubscriptionProrationRefund> => {
		const invoices = paidInvoices
			.filter(
				(invoice) =>
					invoice.status === InvoiceStatus.PAID && invoice.payment_intent_id,
			)
			.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
		const intentIds = [
			...new Set(invoices.map((invoice) => invoice.payment_intent_id!)),
		].sort();
		const intents = intentIds.length
			? await findMany(
					"payment_intents",
					[{ field: "id", value: intentIds, operator: "in" }],
					{ lock: "update", sortBy: { field: "id", direction: "asc" } },
				)
			: [];
		const intentById = new Map(intents.map((intent) => [intent.id, intent]));
		const latestAttempts = await latestAttemptsOf(findMany, intents);
		const providerOfIntent = (intent: (typeof intents)[number]) =>
			resolvedIntentProvider(
				intent.metadata,
				latestAttempts.get(addPrefix("payment_intents", intent.id)),
			);
		const sources = [];
		const used = new Map<string, number>();
		for (const invoice of invoices) {
			const intent = intentById.get(invoice.payment_intent_id!);
			if (
				!intent ||
				intent.status !== PaymentIntentStatus.SUCCEEDED ||
				isBalanceFundingIntent(intent)
			) {
				continue;
			}
			const prior = await findAll("refunds", [
				{ field: "payment_intent_id", value: intent.id },
				{ field: "status", value: REFUND_CONSUMING_STATUSES, operator: "in" },
			]);
			if (
				prior.some(
					(refund) =>
						refund.status === RefundStatus.PENDING ||
						refund.status === RefundStatus.PROCESSING,
				)
			) {
				continue;
			}
			const cash =
				invoice.amount_paid -
				Math.min(invoice.amount_paid, Number(invoice.balance_applied));
			const intentRemaining = computeRefundableAmount(
				intent.amount,
				prior.reduce((sum, refund) => sum + refund.amount, 0) +
					(used.get(intent.id) ?? 0),
			);
			const refundable = Math.min(cash, intentRemaining);
			if (refundable <= 0) continue;
			used.set(intent.id, (used.get(intent.id) ?? 0) + refundable);
			const provider = providerOfIntent(intent);
			sources.push({
				paymentIntentId: intent.id,
				provider,
				refundable,
				intentRemaining,
				step:
					amountRulesForProvider(provider, intent.currency)?.step ??
					defaultAmountStep(intent.currency),
			});
		}

		const split = splitCancelCredit(owed, sources);
		if (split.refunded <= 0) throw prorationRefundNotAvailable();

		const totals = new Map<string, number>();
		for (const part of split.refunds) {
			totals.set(
				part.paymentIntentId,
				(totals.get(part.paymentIntentId) ?? 0) + part.amount,
			);
		}
		const refunds: DbRefund[] = [];
		for (const [paymentIntentId, amount] of totals) {
			const intent = intentById.get(paymentIntentId)!;
			refunds.push(
				await create("refunds", {
					payment_intent_id: intent.id,
					customer_id: intent.customer_id,
					amount,
					currency: intent.currency,
					reason: "OTHER",
					status: RefundStatus.PROCESSING,
					provider: providerOfIntent(intent),
					description: `Unused time on canceled subscription ${addPrefix("subscriptions", subscription.id)}`,
					idempotency_key: `subscription_cancel:${subscription.id}:${intent.id}`,
					test_clock_id: intent.test_clock_id,
					metadata: {
						subscription_id: addPrefix("subscriptions", subscription.id),
					},
					...createTimestampPair(),
				}),
			);
		}

		return {
			amount: split.refunded,
			currency: refunds[0]!.currency,
			refunds: refunds.map((refund) => ({
				id: addPrefix("refunds", refund.id),
				payment_intent_id: addPrefix(
					"payment_intents",
					refund.payment_intent_id,
				),
				amount: refund.amount,
				status: refund.status,
			})),
		};
	};

	const creditClosingProrationToBalance = async (
		subscription: DbSubscription,
		pendingNet: number,
		pendingTax: number,
		writer: { apiVersion: string; requestId?: string | null } | undefined,
	): Promise<CustomerBalanceEffectsInput | null> => {
		if (pendingNet + pendingTax >= 0) return null;
		const effectiveWriter = writer ?? { apiVersion: DEFAULT_VERSION };
		const target = {
			customerId: subscription.customer_id,
			subscriptionId: subscription.id,
		};
		await lockOpenInvoicesForBalance(internalAdapter, adapter, target);
		const credited = await creditBalance(
			internalAdapter,
			adapter,
			{
				customerId: subscription.customer_id,
				type: "PRORATION_CREDIT",
				currency: subscription.currency,
				subscriptionId: subscription.id,
				amount: -(pendingNet + pendingTax),
				tax: -pendingTax,
				description: `Proration credit from subscription ${addPrefix("subscriptions", subscription.id)}`,
			},
			effectiveWriter,
		);
		if (!credited.created) return null;
		await adjustPendingProration(subscription.id, -pendingNet, -pendingTax);
		const applications = await applyBalanceToOpenInvoices(
			internalAdapter,
			adapter,
			target,
			effectiveWriter,
		);
		const events = credited.event
			? [credited.event, ...applications.events]
			: applications.events;
		return events.length > 0 ? { events } : null;
	};

	return {
		adjustPendingProration,
		creditClosingProrationToBalance,
		creditDraftInvoice,
		creditPendingInvoice,
		findCurrentPeriodInvoices,
		invoiceLineTax,
		lineItemDiscount,
		lineTaxAmount,
		netPaidOnInvoice,
		productTaxRates,
		prorationCreditOnInvoice,
		recalculateInvoiceTotals,
		refundUnusedPeriod,
		retaxPricedLines,
		roundInvoiceToWholeShilling,
		writeInvoiceFields,
	};
};

export type InvoicesHelpers = ReturnType<typeof createInvoicesHelpers>;
