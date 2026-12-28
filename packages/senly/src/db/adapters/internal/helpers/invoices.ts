import { ApiError } from "@senly/errors";
import {
	AuditActor,
	type CollectionMethod,
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
	type Currency,
	InvoiceBillingReason,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundStatus,
	TaxBehavior,
} from "@senly/shared";

import { lateCheckoutCreditTotal } from "@/core/checkout/late-payment-credit";
import { now, realClock } from "@/core/context/clock";
import { createCreditNote } from "@/core/credit-notes/credit-notes";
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
import { refundResponse } from "@/core/db/adapters/internal/responses/billing";
import { resolvedIntentProvider } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { discountAvailability } from "@/core/discounts/availability";
import {
	applyResolvedDiscountAmounts,
	requireDiscountAmountsIn,
} from "@/core/discounts/currency-options";
import { calculateDiscountAmount } from "@/core/discounts/stack";
import { countDiscountTrialHolders } from "@/core/discounts/trial-holds";
import { inclusiveLineTax } from "@/core/ledger/tax-allocation";
import {
	defaultAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import { holdsRefundableAmount } from "@/core/payments/refund-reversal-claim";
import type {
	EventResponse,
	SubscriptionProrationRefund,
} from "@/core/schemas";
import { computeRefundableAmount } from "@/core/schemas";
import {
	prorationRefundNotAvailable,
	splitCancelCredit,
} from "@/core/subscriptions/cancel-refund";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbInvoice,
	DbInvoiceInsert,
	DbInvoiceLineItem,
	DbPaymentIntent,
	DbPrice,
	DbRefund,
	DbSubscription,
} from "@/core/types/db/schema/db";
import {
	BASIS_POINTS_DENOMINATOR,
	percentToBasisPoints,
	productTaxPercent,
} from "@/core/utils/basis-points";
import { exactInteger } from "@/core/utils/exact-integer";
import { type Metadata } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";

export const createInvoicesHelpers = (ctx: BaseHelpers) => {
	const {
		INVOICE_LINE_BATCH,
		adapter,
		amountRules,
		amountRulesForProvider,
		count,
		create,
		findAll,
		findMany,
		findOne,
		internalAdapter,
		options,
		removeMany,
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
			days_until_due?: number | null;
			auto_advance?: boolean;
			metadata?: Metadata;
			payment_method_id?: string;
			payment_intent_id?: string;
		},
		guards: Where[],
	): Promise<DbInvoice | null> => {
		const { days_until_due, collection_method, metadata, ...rest } = data;
		let dueDate: Date | null | undefined;
		if (days_until_due === null) {
			dueDate = null;
		} else if (days_until_due !== undefined) {
			const existing = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!existing) return null;
			dueDate = addDaysToDate(
				invoiceIssuedAt(existing) ?? now(),
				days_until_due,
			);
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
		invoice: DbInvoice,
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
		const lineTax = invoiceLineTax(invoice.customer_id);
		const taxable = Math.max(taxableAmount, 0);
		const taxed =
			product && lineTax
				? pluginInvoiceLineTax(
						taxable,
						{ taxRate: rate, taxBehavior: price.tax_behavior },
						{ ...invoiceLineTaxSubject(price), currency: invoice.currency },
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
		context: {
			invoiceId: string;
			customerId: string;
			priceId?: string | null;
			subscriptionId?: string | null;
		},
	): Promise<{ id: string; amount: number }> => {
		const strippedId = stripPrefix(discountId);
		const at = now();
		await update("discounts", [{ field: "id", value: strippedId }], {
			updated_at: realClock.now(),
		});
		const discount = await findOne("discounts", [
			{ field: "id", value: strippedId },
			{ field: "deleted", value: false },
		]);
		if (!discount) {
			throw new ApiError(
				`Discount '${addPrefix("discounts", strippedId)}' not found`,
				"DISCOUNT_NOT_FOUND",
				404,
			);
		}
		const availability = discountAvailability(discount, at);
		if (availability === "inactive") {
			throw new ApiError(
				`Discount '${addPrefix("discounts", discount.id)}' is not active`,
				"DISCOUNT_NOT_ACTIVE",
				400,
			);
		}
		if (availability === "not_started") {
			throw new ApiError(
				`Discount '${addPrefix("discounts", discount.id)}' has not started yet`,
				"DISCOUNT_NOT_STARTED",
				400,
			);
		}
		if (availability === "expired") {
			throw new ApiError(
				`Discount '${addPrefix("discounts", discount.id)}' has expired`,
				"DISCOUNT_EXPIRED",
				400,
			);
		}
		const resolved = await requireDiscountAmountsIn(
			adapter,
			discount,
			currency,
		);
		const priced = applyResolvedDiscountAmounts(discount, resolved);
		if (priced.minimum_amount !== null && amount < priced.minimum_amount) {
			throw new ApiError(
				`Line amount ${amount} is below discount minimum of ${priced.minimum_amount}`,
				"DISCOUNT_NOT_APPLICABLE",
				400,
			);
		}
		const price = context.priceId
			? await findOne("prices", [
					{ field: "id", value: stripPrefix(context.priceId) },
				])
			: null;
		const applicability = await resolveDiscountApplicability(adapter, {
			discount_id: discount.id,
			customer_id: context.customerId,
			items: price
				? [{ price_id: price.id, product_id: price.product_id }]
				: [{ price_id: "", product_id: "" }],
		});
		if (!applicability.applicable) {
			throw new ApiError(
				applicability.message,
				applicability.code,
				applicability.code === "DISCOUNT_NOT_FOUND" ? 404 : 400,
			);
		}
		const ownedRedemption = await findOne("discount_redemptions", [
			{ field: "discount_id", value: discount.id },
			{ field: "customer_id", value: context.customerId },
			{ field: "invoice_id", value: context.invoiceId },
		]);
		const ownedBySub =
			!ownedRedemption && context.subscriptionId
				? await findOne("discount_redemptions", [
						{ field: "discount_id", value: discount.id },
						{ field: "customer_id", value: context.customerId },
						{ field: "subscription_id", value: context.subscriptionId },
					])
				: null;
		if (!ownedRedemption && !ownedBySub) {
			const heldInTrial = await countDiscountTrialHolders(
				adapter,
				discount.id,
				{ exceptSubscriptionId: context.subscriptionId ?? undefined },
			);
			const totalRedemptions = await count("discount_redemptions", [
				{ field: "discount_id", value: discount.id },
			]);
			if (
				discount.max_uses !== null &&
				totalRedemptions + heldInTrial >= discount.max_uses
			) {
				throw new ApiError(
					`Discount '${addPrefix("discounts", discount.id)}' has reached its maximum of ${discount.max_uses} redemptions`,
					"DISCOUNT_MAX_USES_REACHED",
					400,
					{ max_uses: discount.max_uses },
				);
			}
			const customerTrialHolds = await countDiscountTrialHolders(
				adapter,
				discount.id,
				{
					customerId: context.customerId,
					exceptSubscriptionId: context.subscriptionId ?? undefined,
				},
			);
			const customerRedemptions = await count("discount_redemptions", [
				{ field: "discount_id", value: discount.id },
				{ field: "customer_id", value: context.customerId },
			]);
			if (
				discount.max_uses_per_customer !== null &&
				customerRedemptions + customerTrialHolds >=
					discount.max_uses_per_customer
			) {
				throw new ApiError(
					`Customer '${addPrefix("customers", context.customerId)}' has reached the maximum of ${discount.max_uses_per_customer} redemptions of discount '${addPrefix("discounts", discount.id)}'`,
					"DISCOUNT_CUSTOMER_LIMIT_REACHED",
					400,
					{ max_uses_per_customer: discount.max_uses_per_customer },
				);
			}
		}
		return {
			id: discount.id,
			amount: calculateDiscountAmount(priced, amount),
		};
	};

	const syncStandaloneInvoiceDiscountRedemptions = async (
		invoice: DbInvoice,
	): Promise<void> => {
		if (invoice.subscription_id) return;
		const lines = await findAll("invoice_line_items", [
			{ field: "invoice_id", value: invoice.id },
		]);
		const totalsByDiscount = new Map<string, number>();
		for (const line of lines) {
			if (!line.discount_id || line.discount_amount <= 0) continue;
			totalsByDiscount.set(
				line.discount_id,
				(totalsByDiscount.get(line.discount_id) ?? 0) + line.discount_amount,
			);
		}
		const existingRedemptions = await findAll("discount_redemptions", [
			{ field: "invoice_id", value: invoice.id },
			{ field: "customer_id", value: invoice.customer_id },
		]);
		const existingByDiscount = new Map(
			existingRedemptions.map((row) => [row.discount_id, row]),
		);
		for (const [discountId, discountAmount] of totalsByDiscount) {
			const existing = existingByDiscount.get(discountId);
			if (existing) {
				if (existing.discount_amount !== discountAmount) {
					await update(
						"discount_redemptions",
						[{ field: "id", value: existing.id }],
						{ discount_amount: discountAmount },
					);
				}
			} else {
				await create("discount_redemptions", {
					discount_id: discountId,
					customer_id: invoice.customer_id,
					invoice_id: invoice.id,
					subscription_id: null,
					discount_amount: discountAmount,
					currency: invoice.currency,
				});
			}
		}
		for (const existing of existingRedemptions) {
			if (!totalsByDiscount.has(existing.discount_id)) {
				await removeMany("discount_redemptions", [
					{ field: "id", value: existing.id },
				]);
			}
		}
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
		const prices = await findAll("prices", [
			{ field: "id", value: priceIds, operator: "in" },
		]);
		const productIds = [...new Set(prices.map((price) => price.product_id))];
		const products = productIds.length
			? await findAll("products", [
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

	const roundInvoiceToPaymentStep = async (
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
		const invoices = await findAll("invoices", [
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

	const succeededIntentsForInvoice = async (
		invoice: DbInvoice,
	): Promise<DbPaymentIntent[]> => {
		const byInvoice = await findAll("payment_intents", [
			{ field: "invoice_id", value: invoice.id },
			{ field: "status", value: PaymentIntentStatus.SUCCEEDED },
		]);
		const byId = new Map(byInvoice.map((intent) => [intent.id, intent]));
		if (invoice.payment_intent_id && !byId.has(invoice.payment_intent_id)) {
			const linked = await findOne("payment_intents", [
				{ field: "id", value: invoice.payment_intent_id },
			]);
			if (linked?.status === PaymentIntentStatus.SUCCEEDED) {
				byId.set(linked.id, linked);
			}
		}
		return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
	};

	const netPaidOnInvoice = async (invoice: DbInvoice) =>
		netPaidBackingOnInvoice(invoice);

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
			.filter((invoice) => invoice.status === InvoiceStatus.PAID)
			.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
		const invoiceIntentIds = new Map<string, string[]>();
		const allIntentIds = new Set<string>();
		for (const invoice of invoices) {
			const matched = await succeededIntentsForInvoice(invoice);
			const ids = matched.map((intent) => intent.id);
			invoiceIntentIds.set(invoice.id, ids);
			for (const id of ids) allIntentIds.add(id);
		}
		const intentIds = [...allIntentIds].sort();
		const intents = intentIds.length
			? await findAll(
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
			const netPaid = await netPaidBackingOnInvoice(invoice);
			const cash =
				invoice.amount_paid -
				Math.min(invoice.amount_paid, Number(invoice.balance_applied));
			let invoiceCashRemaining = Math.min(cash, netPaid);
			if (invoiceCashRemaining <= 0) continue;
			const invoiceIntents = (invoiceIntentIds.get(invoice.id) ?? [])
				.map((id) => intentById.get(id))
				.filter((intent): intent is DbPaymentIntent => intent !== undefined)
				.sort(
					(a, b) =>
						b.created_at.getTime() - a.created_at.getTime() ||
						a.id.localeCompare(b.id),
				);
			for (const intent of invoiceIntents) {
				if (invoiceCashRemaining <= 0) break;
				if (
					intent.status !== PaymentIntentStatus.SUCCEEDED ||
					isBalanceFundingIntent(intent)
				) {
					continue;
				}
				const prior = await findAll("refunds", [
					{ field: "payment_intent_id", value: intent.id },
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
				const heldRefunds = prior
					.filter((refund) => holdsRefundableAmount(refundResponse(refund)))
					.reduce((sum, refund) => sum + exactInteger(refund.amount), 0);
				const lateCredit = await lateCheckoutCreditTotal(adapter, {
					id: intent.id,
					customer_id: intent.customer_id,
					// SAFETY: payment_intents.currency is constrained to Currency codes.
					currency: intent.currency as Currency,
				});
				const intentRemaining = computeRefundableAmount(
					intent.amount,
					heldRefunds + lateCredit + (used.get(intent.id) ?? 0),
				);
				const refundable = Math.min(invoiceCashRemaining, intentRemaining);
				if (refundable <= 0) continue;
				invoiceCashRemaining -= refundable;
				used.set(intent.id, (used.get(intent.id) ?? 0) + refundable);
				const provider = providerOfIntent(intent);
				if (provider === null) continue;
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
			const provider = providerOfIntent(intent);
			if (provider === null) throw prorationRefundNotAvailable();
			const prepared = await options.prepareRefund?.({
				intentId: addPrefix("payment_intents", intent.id),
				provider,
				amount,
			});
			refunds.push(
				await create("refunds", {
					payment_intent_id: intent.id,
					customer_id: intent.customer_id,
					amount,
					currency: intent.currency,
					reason: "OTHER",
					status: RefundStatus.PROCESSING,
					provider,
					...(prepared && {
						reference: prepared.reference,
						provider_metadata: {
							configured_refund: prepared.configured_refund,
						},
					}),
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

	const isBasePeriodInvoice = (invoice: DbInvoice): boolean =>
		!invoice.proration_purpose &&
		invoice.billing_reason !== InvoiceBillingReason.THRESHOLD &&
		invoice.period_start !== null;

	const sortPeriodInvoices = (invoices: readonly DbInvoice[]): DbInvoice[] =>
		[...invoices].sort((left, right) => {
			const leftStart = left.period_start?.getTime() ?? 0;
			const rightStart = right.period_start?.getTime() ?? 0;
			if (leftStart !== rightStart) return rightStart - leftStart;
			const leftLive = left.status === InvoiceStatus.VOID ? 1 : 0;
			const rightLive = right.status === InvoiceStatus.VOID ? 1 : 0;
			if (leftLive !== rightLive) return leftLive - rightLive;
			return right.created_at.getTime() - left.created_at.getTime();
		});

	const findCurrentPeriodBaseInvoices = (
		invoices: readonly DbInvoice[],
		subscription: DbSubscription,
	) => {
		const bases = sortPeriodInvoices(invoices.filter(isBasePeriodInvoice));
		const startMs = subscription.current_period_start.getTime();
		const endMs = subscription.current_period_end.getTime();
		const exact = bases.filter(
			(invoice) => invoice.period_start?.getTime() === startMs,
		);
		const matched =
			exact.length > 0
				? exact
				: bases.filter(
						(invoice) =>
							invoice.period_start !== null &&
							invoice.period_end !== null &&
							invoice.period_start.getTime() < endMs &&
							invoice.period_end.getTime() > startMs,
					);
		return {
			any: matched[0] ?? null,
			live:
				matched.find((invoice) => invoice.status !== InvoiceStatus.VOID) ??
				null,
		};
	};

	const findLiveProrationsForPeriod = (
		invoices: readonly DbInvoice[],
		periodStart: Date | null,
		periodEnd: Date | null,
	): DbInvoice[] => {
		if (!periodEnd) return [];
		const endMs = periodEnd.getTime();
		const startMs = periodStart?.getTime() ?? null;
		return invoices.filter(
			(invoice) =>
				invoice.status !== InvoiceStatus.VOID &&
				invoice.proration_purpose !== null &&
				invoice.period_end?.getTime() === endMs &&
				(startMs === null ||
					invoice.period_start === null ||
					invoice.period_start.getTime() >= startMs),
		);
	};

	const hasCarryoverCreditLine = async (
		invoice: DbInvoice,
	): Promise<boolean> => {
		const lines = await findAll("invoice_line_items", [
			{ field: "invoice_id", value: invoice.id },
			{ field: "price_id", value: null },
			{ field: "subscription_item_id", value: null },
			{ field: "description", value: "Proration credit" },
		]);
		return lines.some((line) => line.amount + line.tax_amount < 0);
	};

	const netPaidBackingOnInvoice = async (
		invoice: DbInvoice,
	): Promise<number> => {
		if (invoice.status === InvoiceStatus.VOID || invoice.amount_paid <= 0) {
			return 0;
		}
		const succeededIntents = await succeededIntentsForInvoice(invoice);
		const issuedNotes = await findAll("credit_notes", [
			{ field: "invoice_id", value: invoice.id },
			{ field: "status", value: CreditNoteStatus.ISSUED },
		]);
		const noteRefundIds = new Set(
			issuedNotes.flatMap((note) => (note.refund_id ? [note.refund_id] : [])),
		);
		const postPaymentNotes = issuedNotes.reduce(
			(sum, note) =>
				note.outcome === CreditNoteOutcome.REFUND ||
				note.outcome === CreditNoteOutcome.CUSTOMER_BALANCE
					? sum + exactInteger(note.amount)
					: sum,
			0,
		);
		const allIntentIds = succeededIntents.map((intent) => intent.id);
		const refunds = allIntentIds.length
			? await findAll("refunds", [
					{ field: "payment_intent_id", value: allIntentIds, operator: "in" },
				])
			: [];
		const refundedOutsideNotes = refunds.reduce(
			(sum, refund) =>
				!holdsRefundableAmount(refundResponse(refund)) ||
				noteRefundIds.has(refund.id) ||
				refund.idempotency_key === `auto_refund_${refund.payment_intent_id}`
					? sum
					: sum + exactInteger(refund.amount),
			0,
		);
		let lateCredits = 0;
		for (const intent of succeededIntents) {
			lateCredits += await lateCheckoutCreditTotal(adapter, {
				id: intent.id,
				customer_id: intent.customer_id,
				// SAFETY: payment_intents.currency is constrained to Currency codes.
				currency: intent.currency as Currency,
			});
		}
		return Math.max(
			0,
			exactInteger(invoice.amount_paid) -
				refundedOutsideNotes -
				postPaymentNotes -
				lateCredits,
		);
	};

	const findSubscriptionCreditProvenance = async (
		subscription: DbSubscription,
	): Promise<{
		currentLiveBase: DbInvoice | null;
		currentAnyBase: DbInvoice | null;
		currentLiveProrations: DbInvoice[];
		hasPriorCarryover: boolean;
		sourceInvoices: DbInvoice[];
		openSourceInvoices: DbInvoice[];
		paidSources: { invoice: DbInvoice; amount: number }[];
		paidBacking: number;
		priorPaidBacking: number;
	}> => {
		const allInvoices = await findAll("invoices", [
			{ field: "subscription_id", value: subscription.id },
			{ field: "currency", value: subscription.currency },
		]);
		const { live: currentLiveBase, any: currentAnyBase } =
			findCurrentPeriodBaseInvoices(allInvoices, subscription);
		const currentLiveProrations = findLiveProrationsForPeriod(
			allInvoices,
			subscription.current_period_start,
			subscription.current_period_end,
		);

		const sourceById = new Map<string, DbInvoice>();
		if (currentLiveBase) sourceById.set(currentLiveBase.id, currentLiveBase);
		for (const invoice of currentLiveProrations) {
			sourceById.set(invoice.id, invoice);
		}

		const priorById = new Map<string, DbInvoice>();
		let hasPriorCarryover = false;
		const sortedBases = sortPeriodInvoices(
			allInvoices.filter(isBasePeriodInvoice),
		);
		let cursor = currentAnyBase;
		const partialCarryover =
			currentLiveBase && currentLiveBase.total > 0
				? await prorationCreditOnInvoice(currentLiveBase)
				: 0;
		while (
			cursor &&
			(cursor.total === 0 ||
				(cursor === currentLiveBase && partialCarryover > 0)) &&
			(await hasCarryoverCreditLine(cursor))
		) {
			const cursorStart = cursor.period_start?.getTime();
			if (cursorStart === undefined) break;
			const previous = sortedBases.find(
				(candidate) =>
					candidate.period_start !== null &&
					candidate.period_start.getTime() < cursorStart,
			);
			if (!previous) break;
			hasPriorCarryover = true;
			const prevPeriodBases = sortedBases.filter(
				(candidate) =>
					candidate.period_start?.getTime() ===
					previous.period_start?.getTime(),
			);
			const prevLiveBase =
				prevPeriodBases.find(
					(candidate) => candidate.status !== InvoiceStatus.VOID,
				) ?? null;
			if (prevLiveBase) {
				sourceById.set(prevLiveBase.id, prevLiveBase);
				priorById.set(prevLiveBase.id, prevLiveBase);
			}
			for (const proration of findLiveProrationsForPeriod(
				allInvoices,
				previous.period_start,
				previous.period_end,
			)) {
				sourceById.set(proration.id, proration);
				priorById.set(proration.id, proration);
			}
			cursor = prevLiveBase ?? previous;
		}

		const sourceInvoices = [...sourceById.values()];
		let paidBacking = 0;
		let priorPaidBacking = 0;
		const openSourceInvoices: DbInvoice[] = [];
		const paidSources: { invoice: DbInvoice; amount: number }[] = [];
		for (const invoice of sourceInvoices) {
			const paid = await netPaidBackingOnInvoice(invoice);
			if (paid > 0) paidSources.push({ invoice, amount: paid });
			paidBacking += paid;
			if (priorById.has(invoice.id)) {
				priorPaidBacking += paid;
			}
			if (
				!priorById.has(invoice.id) &&
				invoice.status === InvoiceStatus.OPEN &&
				invoice.amount_due > 0
			) {
				openSourceInvoices.push(invoice);
			}
		}
		if (partialCarryover > 0) {
			paidBacking -= Math.max(0, priorPaidBacking - partialCarryover);
			priorPaidBacking = Math.min(priorPaidBacking, partialCarryover);
		}

		return {
			currentLiveBase,
			currentAnyBase,
			currentLiveProrations,
			hasPriorCarryover,
			sourceInvoices,
			openSourceInvoices,
			paidSources,
			paidBacking,
			priorPaidBacking,
		};
	};

	const applyProrationCreditToOpenInvoices = async (
		subscription: DbSubscription,
		wantedGross: number,
		openSourceInvoices: readonly DbInvoice[],
		effectiveWriter: { apiVersion: string; requestId?: string | null },
	): Promise<{ remainingGross: number; events: EventResponse[] }> => {
		const events: EventResponse[] = [];
		let remainingGross = wantedGross;
		const openCandidates = [...openSourceInvoices].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		for (const candidate of openCandidates) {
			if (remainingGross <= 0) break;
			const inFlight = await findOne("payment_intents", [
				{ field: "invoice_id", value: candidate.id },
				{
					field: "status",
					value: [
						PaymentIntentStatus.PROCESSING,
						PaymentIntentStatus.REQUIRES_ACTION,
					],
					operator: "in",
				},
			]);
			if (inFlight) continue;
			const fresh = await findOne("invoices", [
				{ field: "id", value: candidate.id },
			]);
			if (
				!fresh ||
				fresh.status !== InvoiceStatus.OPEN ||
				fresh.amount_due <= 0
			) {
				continue;
			}
			const priorNotes = await findAll("credit_notes", [
				{ field: "invoice_id", value: fresh.id },
				{ field: "status", value: CreditNoteStatus.ISSUED },
			]);
			const priorAmount = priorNotes.reduce(
				(sum, note) => sum + exactInteger(note.amount),
				0,
			);
			const room = Math.min(
				exactInteger(fresh.amount_due),
				Math.max(0, exactInteger(fresh.total) - priorAmount),
			);
			const due = exactInteger(fresh.amount_due);
			const remainingDue = quantizeToAmountStep(
				due - Math.min(remainingGross, room),
				amountRules(fresh.currency).step,
			);
			const applyAmount = due - remainingDue;
			if (applyAmount <= 0) continue;
			const created = await createCreditNote(
				internalAdapter,
				adapter,
				{
					invoice_id: addPrefix("invoices", fresh.id),
					outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
					reason: CreditNoteReason.ORDER_CHANGE,
					amount: applyAmount,
					memo: `Proration credit from subscription ${addPrefix("subscriptions", subscription.id)}`,
				},
				{
					apiVersion: effectiveWriter.apiVersion,
					requestId: effectiveWriter.requestId ?? undefined,
					paymentRegistry: options.paymentRegistry?.(),
					audit: {
						actor_type: AuditActor.SYSTEM,
						...(effectiveWriter.requestId && {
							metadata: { request_id: effectiveWriter.requestId },
						}),
					},
				},
			);
			events.push(...created.events);
			remainingGross -= applyAmount;
		}
		return { remainingGross, events };
	};

	const settleEndingPeriodProrationCredits = async (
		subscription: DbSubscription,
		writer?: { apiVersion: string; requestId?: string | null },
	): Promise<EventResponse[]> => {
		const pendingNet = exactInteger(subscription.pending_proration_adjustment);
		const pendingTax = exactInteger(subscription.pending_proration_tax);
		const wantedGross = -(pendingNet + pendingTax);
		if (wantedGross <= 0) return [];
		const effectiveWriter = writer ?? { apiVersion: DEFAULT_VERSION };
		const provenance = await findSubscriptionCreditProvenance(subscription);
		const { remainingGross, events } = await applyProrationCreditToOpenInvoices(
			subscription,
			wantedGross,
			provenance.openSourceInvoices,
			effectiveWriter,
		);
		const keptGross = Math.min(remainingGross, provenance.paidBacking);
		if (keptGross !== wantedGross) {
			const keptTax =
				keptGross === 0
					? 0
					: roundHalfAwayFromZero((-pendingTax * keptGross) / wantedGross);
			const keptNet = keptGross - keptTax;
			await adjustPendingProration(
				subscription.id,
				-keptNet - pendingNet,
				-keptTax - pendingTax,
			);
		}
		return events;
	};

	const creditClosingProrationToBalance = async (
		subscription: DbSubscription,
		pendingNet: number,
		pendingTax: number,
		writer: { apiVersion: string; requestId?: string | null } | undefined,
	): Promise<CustomerBalanceEffectsInput | null> => {
		const wantedGross = -(pendingNet + pendingTax);
		if (wantedGross <= 0) return null;
		const effectiveWriter = writer ?? { apiVersion: DEFAULT_VERSION };
		const provenance = await findSubscriptionCreditProvenance(subscription);
		const { remainingGross, events } = await applyProrationCreditToOpenInvoices(
			subscription,
			wantedGross,
			provenance.openSourceInvoices,
			effectiveWriter,
		);

		const paidCredit = Math.min(remainingGross, provenance.paidBacking);
		if (paidCredit > 0) {
			const paidTax =
				paidCredit === wantedGross
					? -pendingTax
					: roundHalfAwayFromZero((-pendingTax * paidCredit) / wantedGross);
			const taxSource =
				paidTax === 0
					? undefined
					: provenance.paidSources.find(
							({ invoice, amount }) =>
								amount >= paidCredit &&
								invoice.tax - invoice.tax_credited >= paidTax,
						);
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
					invoiceId: taxSource?.invoice.id,
					amount: paidCredit,
					tax: paidTax,
					description: `Proration credit from subscription ${addPrefix("subscriptions", subscription.id)}`,
				},
				effectiveWriter,
			);
			if (!credited.created) {
				await adjustPendingProration(subscription.id, -pendingNet, -pendingTax);
				return events.length > 0 ? { events } : null;
			}
			await adjustPendingProration(subscription.id, -pendingNet, -pendingTax);
			const applications = await applyBalanceToOpenInvoices(
				internalAdapter,
				adapter,
				target,
				effectiveWriter,
			);
			if (credited.event) events.push(credited.event);
			events.push(...applications.events);
			return events.length > 0 ? { events } : null;
		}

		await adjustPendingProration(subscription.id, -pendingNet, -pendingTax);
		return events.length > 0 ? { events } : null;
	};

	return {
		adjustPendingProration,
		creditClosingProrationToBalance,
		creditDraftInvoice,
		creditPendingInvoice,
		findCurrentPeriodInvoices,
		findSubscriptionCreditProvenance,
		invoiceLineTax,
		lineItemDiscount,
		lineTaxAmount,
		netPaidBackingOnInvoice,
		netPaidOnInvoice,
		productTaxRates,
		prorationCreditOnInvoice,
		recalculateInvoiceTotals,
		refundUnusedPeriod,
		retaxPricedLines,
		roundInvoiceToPaymentStep,
		settleEndingPeriodProrationCredits,
		syncStandaloneInvoiceDiscountRedemptions,
		writeInvoiceFields,
	};
};

export type InvoicesHelpers = ReturnType<typeof createInvoicesHelpers>;
