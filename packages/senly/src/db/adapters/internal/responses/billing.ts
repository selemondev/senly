import type { PaymentReceiptStatus } from "@senly/machines";
import type { Currency, SeatStatus } from "@senly/shared";
import { RefundReason } from "@senly/shared";
import * as z from "zod";

import { INVOICE_LINE_PAGE } from "@/core/db/adapters/internal/adapter-constants";
import {
	integerDecimalString,
	objectMode,
	testClockRef,
} from "@/core/db/adapters/internal/adapter-shared";
import type {
	InvoiceLineItemFinder,
	RefundResponse,
	UnknownRecord,
} from "@/core/db/adapters/internal/adapter-types";
import { visibleLineMetadata } from "@/core/db/adapters/internal/billing-thresholds";
import {
	formatPriceCurrencyOptions,
	priceResponse,
	storedDunning,
} from "@/core/db/adapters/internal/responses/catalog";
import {
	attemptLastError,
	stripIntentInternalMetadata,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import type { ReportingValue } from "@/core/db/adapters/internal/responses/reporting";
import type { CompleteRows, getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import {
	sessionDiscountRefs,
	subscriptionDiscountIds,
} from "@/core/discounts/stored-stack";
import { isConfiguredCharge } from "@/core/payments/attempts/intent-provider-state";
import type { NextActionBody } from "@/core/payments/contract";
import { payerMatchesSender } from "@/core/payments/operator-controls";
import { payerDisplayOf } from "@/core/payments/payer-identifier";
import {
	paymentLineForAttempt,
	paymentLineOptionsFor,
} from "@/core/payments/payment-line";
import {
	type PaymentErrorRegistry,
	servedPaymentError,
} from "@/core/payments/provider-errors";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import {
	type InvoiceExternalReference,
	type PaymentAttemptNextAction,
	type PaymentAttemptResponse,
	paymentAttemptNextActionSchema,
	refundScreeningResultSchema,
	type PriceResponse,
	type SubscriptionSeatResponse,
} from "@/core/schemas";
import { parsePublishedCurrency } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type { PaymentAttemptRecord } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbCheckoutSession,
	DbCheckoutSessionLineItem,
	DbInvoice,
	DbInvoiceLineItem,
	DbPaymentIntent,
	DbPaymentReceipt,
	DbPrice,
	DbPriceCurrencyOption,
	DbRefund,
	DbSubscription,
	DbSubscriptionItem,
	DbSubscriptionSeat,
	DbTransaction,
} from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";
import { type Metadata, metadataSchema } from "@/core/utils/metadata";

import type { InternalAdapterOptions } from "../helpers/base";

export type PriceCurrencyOptionsFinder = (
	model: "price_currency_options",
	where: Where[],
) => Promise<CompleteRows<DbPriceCurrencyOption>>;

export const loadPriceCurrencyOptionsMap = async (
	findAll: PriceCurrencyOptionsFinder,
	priceIds: readonly string[],
): Promise<Map<string, PriceResponse["currency_options"]>> => {
	const unique = [...new Set(priceIds)];
	if (unique.length === 0) return new Map();
	const rows = await findAll("price_currency_options", [
		{ field: "price_id", operator: "in", value: unique },
	]);
	const grouped = Map.groupBy(rows, (row) => row.price_id);
	return new Map(
		[...grouped.entries()].map(([id, list]) => [
			id,
			formatPriceCurrencyOptions(list),
		]),
	);
};

const subscriptionItemResponse = (
	result: DbSubscriptionItem,
	price: DbPrice,
	currencyOptions?: PriceResponse["currency_options"],
) => ({
	id: addPrefix("subscription_items", result.id),
	object: "subscription_item" as const,
	subscription_id: addPrefix("subscriptions", result.subscription_id),
	price: priceResponse(price, currencyOptions ?? {}),
	meter_id: result.meter_id ? addPrefix("meters", result.meter_id) : null,
	quantity: result.quantity,
	// SAFETY: subscription_items.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const subscriptionItemBasicResponse = (result: DbSubscriptionItem) => ({
	id: addPrefix("subscription_items", result.id),
	object: "subscription_item" as const,
	subscription_id: addPrefix("subscriptions", result.subscription_id),
	price_id: addPrefix("prices", result.price_id),
	meter_id: result.meter_id ? addPrefix("meters", result.meter_id) : null,
	quantity: result.quantity,
	// SAFETY: subscription_items.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? {}) as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const subscriptionSeatResponse = (
	result: DbSubscriptionSeat,
): SubscriptionSeatResponse => ({
	id: addPrefix("subscription_seats", result.id),
	object: "subscription_seat" as const,
	subscription_item_id: addPrefix(
		"subscription_items",
		result.subscription_item_id,
	),
	external_seat_id: result.external_seat_id,
	customer_id: result.customer_id
		? addPrefix("customers", result.customer_id)
		: null,
	// SAFETY: subscription_seats.status is constrained to SeatStatus enum values.
	status: result.status as SeatStatus,
	assigned_at: Math.floor(result.assigned_at.getTime() / 1000),
	revoked_at: toUnix(result.revoked_at),
	// SAFETY: subscription_seats.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? {}) as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const subscriptionResponse = (
	result: DbSubscription,
	items: readonly DbSubscriptionItem[],
	prices: readonly DbPrice[],
	runningMode?: () => "live" | "test" | "none",
	priceOptionsByPriceId?: ReadonlyMap<
		string,
		PriceResponse["currency_options"]
	>,
) => {
	const itemResponses = items.flatMap((item) => {
		const price = prices.find((p) => p.id === item.price_id);
		return price
			? [
					subscriptionItemResponse(
						item,
						price,
						priceOptionsByPriceId?.get(price.id),
					),
				]
			: [];
	});

	return {
		id: addPrefix("subscriptions", result.id),
		object: "subscription" as const,
		customer_id: addPrefix("customers", result.customer_id),
		currency: parsePublishedCurrency(result.currency),
		payment_method_id: result.payment_method_id
			? addPrefix("payment_methods", result.payment_method_id)
			: null,
		discount_id: result.discount_id
			? addPrefix("discounts", result.discount_id)
			: null,
		discounts: subscriptionDiscountIds(result).map((id) => ({
			discount_id: addPrefix("discounts", id),
		})),
		status: result.status,
		items: itemResponses,
		current_period_start: Math.floor(
			result.current_period_start.getTime() / 1000,
		),
		current_period_end: Math.floor(result.current_period_end.getTime() / 1000),
		billing_cycle_anchor: toUnix(result.billing_cycle_anchor),
		billing_time_zone: result.billing_time_zone,
		trial_start: toUnix(result.trial_start),
		trial_end: toUnix(result.trial_end),
		trial_settings: {
			end_behavior: {
				missing_payment_method: result.trial_missing_payment_method,
			},
		},
		cancel_at_period_end: result.cancel_at_period_end,
		canceled_at: toUnix(result.canceled_at),
		cancel_at: toUnix(result.cancel_at),
		collection_method: result.collection_method,
		days_until_due: result.days_until_due,
		billing_thresholds: result.billing_threshold_amount_gte
			? { amount_gte: result.billing_threshold_amount_gte }
			: null,
		ended_at: toUnix(result.ended_at),
		// SAFETY: subscriptions.metadata is validated by metadataSchema before write.
		metadata: result.metadata as Metadata,
		dunning: storedDunning(result.dunning),
		paused_at: toUnix(result.paused_at),
		resumes_at: toUnix(result.resumes_at),
		created_at: Math.floor(result.created_at.getTime() / 1000),
		updated_at: toUnix(result.updated_at),
		mode: objectMode(result.test_clock_id, runningMode),
		test_clock_id: testClockRef(result.test_clock_id),
	};
};

type InvoiceFinder = ReturnType<typeof getAdapterOperations>["findMany"];

type InvoiceOptions = Pick<
	InternalAdapterOptions,
	"runningPaymentMode" | "paymentRegistry"
>;

const promptPaymentCounts = async (
	invoices: readonly DbInvoice[],
	findMany: InvoiceFinder,
	options: InvoiceOptions,
) => {
	const catalog = options.paymentRegistry?.()?.catalog;
	const counts = new Map<string, number>();
	for (const invoice of invoices) {
		if (
			invoice.subscription_id &&
			invoice.due_date === null &&
			currencySupportsPushPrompt(invoice.currency, catalog)
		)
			counts.set(invoice.id, 0);
	}
	if (counts.size === 0) return counts;
	const invoiceIds = [...counts.keys()];
	const page = {
		limit: INVOICE_LINE_PAGE,
		sortBy: { field: "id", direction: "asc" as const },
	};
	for (let offset = 0; ; offset += page.limit) {
		const intents = await findMany(
			"payment_intents",
			[{ field: "invoice_id", operator: "in", value: invoiceIds }],
			{ ...page, offset, select: ["id", "invoice_id"] },
		);
		if (!intents.length) break;
		const byIntent = new Map(
			intents.map((intent) => [intent.id, intent.invoice_id]),
		);
		for (let start = 0; ; start += page.limit) {
			const attempts = await findMany(
				"payment_attempts",
				[
					{
						field: "payment_intent_id",
						operator: "in",
						value: [...byIntent.keys()],
					},
				],
				{
					...page,
					offset: start,
					select: ["id", "payment_intent_id", "sent_at"],
				},
			);
			for (const attempt of attempts) {
				const id = byIntent.get(attempt.payment_intent_id);
				if (id && attempt.sent_at) counts.set(id, (counts.get(id) ?? 0) + 1);
			}
			if (attempts.length < page.limit) break;
		}
		if (intents.length < page.limit) break;
	}
	return counts;
};

const invoiceResponse = (
	result: DbInvoice,
	runningMode?: () => "live" | "test" | "none",
	reporting: ReportingValue | null = null,
	paymentCount?: number,
) => ({
	id: addPrefix("invoices", result.id),
	object: "invoice" as const,
	number: result.number,
	customer_id: addPrefix("customers", result.customer_id),
	subscription_id: result.subscription_id
		? addPrefix("subscriptions", result.subscription_id)
		: null,
	payment_method_id: result.payment_method_id
		? addPrefix("payment_methods", result.payment_method_id)
		: null,
	payment_intent_id: result.payment_intent_id
		? addPrefix("payment_intents", result.payment_intent_id)
		: null,
	status: result.status,
	currency: parsePublishedCurrency(result.currency),
	subtotal: result.subtotal,
	tax: result.tax,
	discount: result.discount,
	total: result.total,
	amount_paid: result.amount_paid,
	balance_applied: result.balance_applied,
	amount_credited: result.amount_credited,
	tax_credited: result.tax_credited,
	amount_due: result.amount_due,
	amount_remaining: result.amount_due,
	partial_payments: result.partial_payments ?? null,
	period_start: toUnix(result.period_start),
	period_end: toUnix(result.period_end),
	period: {
		start: toUnix(result.period_start),
		end: toUnix(result.period_end),
	},
	lines: [],
	due_date: toUnix(result.due_date),
	collection_method: result.collection_method,
	billing_reason: result.billing_reason ?? null,
	auto_advance: result.auto_advance,
	attempt_count: paymentCount ?? result.attempt_count,
	next_payment_attempt:
		paymentCount === undefined ? toUnix(result.next_payment_attempt) : null,
	customer_name: result.customer_name,
	customer_email: result.customer_email,
	customer_phone: result.customer_phone,
	description: result.description,
	// SAFETY: invoices.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	reporting,
	// SAFETY: setInvoiceExternalReference is the only writer and always stores a namespace-keyed map.
	external_references: (result.external_references ?? {}) as Record<
		string,
		InvoiceExternalReference
	>,
	finalized_at: toUnix(result.finalized_at),
	paid_at: toUnix(result.paid_at),
	voided_at: toUnix(result.voided_at),
	marked_uncollectible_at: toUnix(result.marked_uncollectible_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	mode: objectMode(result.test_clock_id, runningMode),
	test_clock_id: testClockRef(result.test_clock_id),
});

export const isStorableLineItemId = (itemId: string): boolean =>
	Number.isSafeInteger(Number(stripPrefix(itemId)));

const publicLineMetadata = (result: DbInvoiceLineItem) => {
	// SAFETY: invoice_line_items.metadata is validated by metadataSchema before write.
	const metadata = result.metadata as Metadata;
	return visibleLineMetadata(metadata);
};

export const lineItemResponse = (result: DbInvoiceLineItem) => ({
	id: addPrefix("invoice_line_items", result.id.toString()),
	object: "invoice_item" as const,
	invoice_id: addPrefix("invoices", result.invoice_id),
	price_id: result.price_id
		? addPrefix("prices", result.price_id)
		: result.price_id,
	discount_id: result.discount_id
		? addPrefix("discounts", result.discount_id)
		: null,
	description: result.description,
	quantity: result.quantity,
	unit_amount: result.unit_amount,
	amount: result.amount,
	currency: parsePublishedCurrency(result.currency),
	discount_amount: result.discount_amount,
	tax_amount: result.tax_amount,
	invoice_period_start: toUnix(result.period_start),
	invoice_period_end: toUnix(result.period_end),
	metadata: publicLineMetadata(result),
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const invoiceEmbeddedLineItemResponse = (result: DbInvoiceLineItem) => ({
	id: addPrefix("invoice_line_items", result.id.toString()),
	object: "invoice_item" as const,
	price_id: result.price_id ? addPrefix("prices", result.price_id) : null,
	description: result.description,
	quantity: result.quantity,
	unit_amount: result.unit_amount,
	amount: result.amount,
	currency: parsePublishedCurrency(result.currency),
	period: {
		start: toUnix(result.period_start),
		end: toUnix(result.period_end),
	},
	metadata: publicLineMetadata(result),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: null,
});

export const findAllInvoiceLines = async (
	findManyFn: InvoiceLineItemFinder,
	where: Where[],
) => {
	const lines: DbInvoiceLineItem[] = [];
	for (let offset = 0; ; offset += INVOICE_LINE_PAGE) {
		const page = await findManyFn("invoice_line_items", where, {
			limit: INVOICE_LINE_PAGE,
			offset,
			sortBy: { field: "id", direction: "asc" },
		});
		lines.push(...page);
		if (page.length < INVOICE_LINE_PAGE) return lines;
	}
};

export const buildInvoiceResponseWithLines = async (
	result: DbInvoice,
	findManyFn: InvoiceFinder,
	options: InvoiceOptions,
	reporting: ReportingValue | null = null,
) => {
	const counts = await promptPaymentCounts([result], findManyFn, options);
	const invoice = invoiceResponse(
		result,
		options.runningPaymentMode,
		reporting,
		counts.get(result.id),
	);
	const lineItems = await findAllInvoiceLines(findManyFn, [
		{ field: "invoice_id", value: result.id },
	]);

	return {
		...invoice,
		lines: lineItems.map(invoiceEmbeddedLineItemResponse),
	};
};

export const buildInvoiceResponsesWithLines = async (
	results: readonly DbInvoice[],
	findManyFn: InvoiceFinder,
	options: InvoiceOptions,
	reportingById?: ReadonlyMap<string, ReportingValue>,
) => {
	if (results.length === 0) return [];

	const counts = await promptPaymentCounts(results, findManyFn, options);
	const invoiceIds = results.map((invoice) => invoice.id);
	const lineItems = await findAllInvoiceLines(findManyFn, [
		{ field: "invoice_id", value: invoiceIds, operator: "in" },
	]);

	const lineItemsByInvoiceId = new Map<
		string,
		Array<ReturnType<typeof invoiceEmbeddedLineItemResponse>>
	>();

	for (const lineItem of lineItems) {
		const existing = lineItemsByInvoiceId.get(lineItem.invoice_id) ?? [];
		existing.push(invoiceEmbeddedLineItemResponse(lineItem));
		lineItemsByInvoiceId.set(lineItem.invoice_id, existing);
	}

	return results.map((result) => ({
		...invoiceResponse(
			result,
			options.runningPaymentMode,
			reportingById?.get(result.id) ?? null,
			counts.get(result.id),
		),
		lines: lineItemsByInvoiceId.get(result.id) ?? [],
	}));
};

const LIVE_ATTEMPT_STATUSES = new Set([
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
]);

export const formatNextAction = (
	body: NextActionBody,
	expiresAt: Date | null,
): PaymentAttemptNextAction => {
	const expires_at = toUnix(expiresAt);
	switch (body.type) {
		case "approve_on_phone":
			return { type: "approve_on_phone", expires_at };
		case "pay_with_reference":
			return {
				type: "pay_with_reference",
				network: body.network,
				account: body.account,
				reference: body.reference,
				amount: body.amount,
				currency: parsePublishedCurrency(body.currency),
				expires_at,
			};
		case "send_transfer":
			return {
				type: "send_transfer",
				network: body.network,
				asset_id: body.assetId,
				recipient: body.recipient,
				amount: body.amount.toString(),
				payment_uri: body.paymentUri,
				reference: body.reference,
				expires_at,
			};
	}
};

export const attemptNextAction = (
	attempt: Pick<PaymentAttemptRecord, "next_action" | "expires_at">,
): PaymentAttemptNextAction | null => {
	if (!attempt.next_action) return null;
	const parsed = paymentAttemptNextActionSchema.safeParse(attempt.next_action);
	if (parsed.success) return parsed.data;
	const withExpiry = paymentAttemptNextActionSchema.safeParse({
		...attempt.next_action,
		expires_at: toUnix(attempt.expires_at),
	});
	return withExpiry.success ? withExpiry.data : null;
};

export const paymentAttemptResponse = (
	attempt: PaymentAttemptRecord,
	paymentRegistry?: PaymentErrorRegistry,
): PaymentAttemptResponse => {
	const rawError = attemptLastError(attempt);
	const resolvedError =
		rawError && paymentRegistry && !isConfiguredCharge(attempt)
			? servedPaymentError(
					paymentRegistry,
					{ provider: attempt.provider, network: attempt.network },
					rawError,
				)
			: rawError;
	// SAFETY: servedPaymentError and attemptLastError both return PaymentError matching lastErrorSchema.
	const lastError = resolvedError as PaymentAttemptResponse["last_error"];
	return {
		id: attempt.id,
		object: "payment_attempt" as const,
		payment_intent_id: attempt.payment_intent_id,
		network: attempt.network,
		flow: attempt.flow,
		status: attempt.status,
		amount: attempt.amount,
		currency: parsePublishedCurrency(attempt.currency),
		asset_id: attempt.asset_id,
		asset_symbol: attempt.asset_symbol,
		asset_decimals: attempt.asset_decimals,
		asset_amount: attempt.asset_amount.toString(),
		payer: payerDisplayOf(attempt),
		payer_matches_sender: payerMatchesSender(attempt.claimed_payer),
		payment_line: paymentLineForAttempt(
			attempt,
			paymentLineOptionsFor(paymentRegistry),
		),
		next_action: attemptNextAction(attempt),
		last_error: lastError,
		receipt_id: attempt.receipt_id,
		expires_at: toUnix(attempt.expires_at),
		created_at: Math.floor(attempt.created_at.getTime() / 1000),
		updated_at: toUnix(attempt.updated_at),
	};
};

export const paymentIntentResponse = (
	result: DbPaymentIntent,
	attempt?: PaymentAttemptRecord,
	runningMode?: () => "live" | "test" | "none",
	reporting: ReportingValue | null = null,
	paymentRegistry?: PaymentErrorRegistry,
) => {
	const latestAttempt = attempt
		? paymentAttemptResponse(attempt, paymentRegistry)
		: null;
	const nextAction =
		attempt && LIVE_ATTEMPT_STATUSES.has(attempt.status)
			? (latestAttempt?.next_action ?? null)
			: null;
	return {
		id: addPrefix("payment_intents", result.id),
		object: "payment_intent" as const,
		amount: result.amount,
		amount_received: exactInteger(result.amount_received ?? 0),
		// SAFETY: payment_intents.currency is validated by the ISO-4217 check constraint.
		currency: parsePublishedCurrency(result.currency),
		customer_id: addPrefix("customers", result.customer_id),
		status: result.status,
		latest_attempt: latestAttempt,
		next_action: nextAction,
		subscription_id: result.subscription_id
			? addPrefix("subscriptions", result.subscription_id)
			: null,
		invoice_id: result.invoice_id
			? addPrefix("invoices", result.invoice_id)
			: null,
		idempotency_key: result.idempotency_key,
		description: result.description,
		reporting,
		metadata: stripIntentInternalMetadata(result.metadata),
		completed_at: toUnix(result.completed_at),
		canceled_at: toUnix(result.canceled_at),
		created_at: Math.floor(result.created_at.getTime() / 1000),
		updated_at: toUnix(result.updated_at),
		mode: objectMode(result.test_clock_id, runningMode),
		test_clock_id: testClockRef(result.test_clock_id),
	};
};

const publishedRefundReason = (
	reason: DbRefund["reason"],
): RefundResponse["reason"] => {
	switch (reason) {
		case RefundReason.REQUESTED_BY_CUSTOMER:
		case RefundReason.DUPLICATE:
		case RefundReason.FRAUDULENT:
		case RefundReason.OTHER:
		case RefundReason.EXTERNAL_REVERSAL:
		case RefundReason.TRANSFER_MISSING:
			return reason;
		default:
			return RefundReason.OTHER;
	}
};

function refundMetadata(raw: DbRefund["provider_metadata"]) {
	const value = z.looseObject({ configured_refund: z.string() }).safeParse(raw);
	if (!value.success) return raw;
	const { configured_refund: _, ...rest } = value.data;
	return Object.keys(rest).length ? rest : null;
}
export const refundResponse = (
	result: DbRefund,
	runningMode?: () => "live" | "test" | "none",
	reporting: ReportingValue | null = null,
): RefundResponse => ({
	id: addPrefix("refunds", result.id),
	object: "refund" as const,
	payment_intent_id: addPrefix("payment_intents", result.payment_intent_id),
	transaction_id: result.transaction_id
		? addPrefix("transactions", result.transaction_id)
		: null,
	customer_id: addPrefix("customers", result.customer_id),
	amount: result.amount,
	from_balance: result.from_balance,
	currency: parsePublishedCurrency(result.currency),
	reason: publishedRefundReason(result.reason),
	status: result.status,
	provider: result.provider,
	provider_reference: result.provider_reference,
	provider_metadata: refundMetadata(result.provider_metadata),
	idempotency_key: result.idempotency_key,
	last_error: result.last_error,
	description: result.description,
	reporting,
	// SAFETY: refunds.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? {}) as Metadata,
	succeeded_at: toUnix(result.succeeded_at),
	failed_at: toUnix(result.failed_at),
	canceled_at: toUnix(result.canceled_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	mode: objectMode(result.test_clock_id, runningMode),
	test_clock_id: testClockRef(result.test_clock_id),
	transfer_status: result.transfer_status ?? null,
	network: result.network ?? null,
	provider_receipt: result.provider_receipt ?? null,
	destination: result.destination ?? null,
	destination_override: result.destination_override ?? false,
	source_override: result.source_override ?? false,
	sent_from: result.sent_from ?? null,
	review_required_at: toUnix(result.review_required_at),
	review_reason: result.review_reason ?? null,
	screening_result:
		refundScreeningResultSchema.safeParse(result.screening_result).data ?? null,
	screened_at: toUnix(result.screened_at),
});

export const transactionResponse = (result: DbTransaction) => ({
	id: addPrefix("transactions", result.id),
	object: "transaction" as const,
	customer_id: addPrefix("customers", result.customer_id),
	payment_intent_id: addPrefix("payment_intents", result.payment_intent_id),
	amount: result.amount,
	type: result.type,
	status: result.status,
	payment_provider: result.provider,
	provider_reference: result.provider_reference,
	// SAFETY: transactions.provider_metadata is persisted as a JSON object or null.
	provider_metadata: result.provider_metadata as UnknownRecord | null,
	description: result.description,
	// SAFETY: transactions.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const paymentReceiptResponse = (result: DbPaymentReceipt) => ({
	id: result.id,
	provider: result.provider,
	provider_transaction_id: result.provider_transaction_id,
	payment_reference: result.payment_reference,
	amount: result.amount,
	currency: result.currency,
	provider_transaction_time: result.provider_transaction_time,
	receiver_reference: result.receiver_reference,
	account_balance_snapshot: result.account_balance_snapshot,
	external_reference: result.external_reference,
	payer_phone_number: result.payer_phone_number,
	normalized_payer_phone_number: result.normalized_payer_phone_number,
	payer_is_masked: result.payer_is_masked,
	payer_first_name: result.payer_first_name,
	payer_middle_name: result.payer_middle_name,
	payer_last_name: result.payer_last_name,
	matched_invoice_id: result.matched_invoice_id,
	payment_intent_id: result.payment_intent_id,
	transaction_record_id: result.transaction_record_id,
	// SAFETY: the payment_receipt_status enum allows only PaymentReceiptStatus values.
	status: result.status as PaymentReceiptStatus,
	network: result.network,
	asset_id: result.asset_id,
	asset_amount: integerDecimalString(
		"payment_receipts",
		"asset_amount",
		result.asset_amount,
	),
	account: result.account,
	payer_type: result.payer_type,
	payer_identifier: result.payer_identifier,
	payer_removed_at: toUnix(result.payer_removed_at),
	occurred_at: toUnix(result.occurred_at)!,
	settled_at: toUnix(result.settled_at),
	settled_amount:
		result.settled_amount === null || result.settled_amount === undefined
			? null
			: exactInteger(result.settled_amount),
	// SAFETY: payment_receipts.settled_currency is validated by the ISO-4217 check constraint and written from Currency.
	settled_currency: (result.settled_currency as Currency | null) ?? null,
	review_reason: result.review_reason,
	// SAFETY: payment_receipts.raw is a NOT NULL JSON column every receipt writer fills with an object.
	raw: result.raw as UnknownRecord,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

export const checkoutSessionLineItemResponse = (
	result: DbCheckoutSessionLineItem,
) => ({
	id: result.id,
	object: "checkout_session_line_item" as const,
	session_id: addPrefix("checkout_sessions", result.session_id),
	price_id: addPrefix("prices", result.price_id),
	quantity: result.quantity,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

export const internalMetadataOf = (
	session: DbCheckoutSession | null,
): Metadata => {
	const parsed = metadataSchema.safeParse(session?.internal_metadata ?? {});
	return parsed.success ? parsed.data : {};
};

export const checkoutSessionResponse = (
	result: DbCheckoutSession,
	lineItems: DbCheckoutSessionLineItem[] = [],
	alternateCurrencies: Currency[] = [],
) => {
	const checkoutLink = result.public_token
		? {
				token: result.public_token,
				// SAFETY: checkout_path is populated whenever public_token is set.
				path: result.checkout_path as string,
				// SAFETY: checkout_url is populated whenever public_token is set.
				url: result.checkout_url as string,
			}
		: null;

	return {
		id: addPrefix("checkout_sessions", result.id),
		object: "checkout_session" as const,
		mode: result.mode,
		currency: parsePublishedCurrency(result.currency),
		alternate_currencies: alternateCurrencies.map(parsePublishedCurrency),
		customer_id: addPrefix("customers", result.customer_id),
		customer_email: result.customer_email,
		public_token: result.public_token,
		status: result.status,
		url: result.checkout_url,
		checkout_link: checkoutLink,
		success_url: result.success_url,
		cancel_url: result.cancel_url,
		payment_intent_id: result.payment_intent_id
			? addPrefix("payment_intents", result.payment_intent_id)
			: null,
		subscription_id: result.subscription_id
			? addPrefix("subscriptions", result.subscription_id)
			: null,
		payment_link_id: result.payment_link_id
			? addPrefix("payment_links", result.payment_link_id)
			: null,
		discount_id: result.discount_id
			? addPrefix("discounts", result.discount_id)
			: null,
		discount_code_id: result.discount_code_id
			? addPrefix("discount_codes", result.discount_code_id)
			: null,
		discounts: sessionDiscountRefs(result),
		allow_promotion_codes: result.allow_promotion_codes,
		trial_period_days: result.trial_period_days,
		line_items: lineItems.map(checkoutSessionLineItemResponse),
		expires_at: Math.floor(result.expires_at.getTime() / 1000),
		completed_at: toUnix(result.completed_at),
		// SAFETY: checkout_sessions.metadata is validated by metadataSchema before write.
		metadata: result.metadata as Metadata,
		created_at: Math.floor(result.created_at.getTime() / 1000),
		updated_at: toUnix(result.updated_at),
		test_clock_id: testClockRef(result.test_clock_id),
	};
};
