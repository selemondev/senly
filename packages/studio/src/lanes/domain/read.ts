/**
 * Domain lane reads go through the instance's adapters, never raw SQL.
 * The context is typed structurally so other `@senly/core` releases still type-check.
 */
import * as z from "zod";

import {
	benefitGrantIdSchema,
	benefitGrantStatusSchema,
	benefitIdSchema,
	checkoutSessionIdSchema,
	CUSTOMER_DETAIL_RELATED_LIMIT,
	customerIdSchema,
	DETAIL_RELATED_LIMIT,
	discountIdSchema,
	discountStateFrom,
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
	eventIdSchema,
	invoiceIdSchema,
	meterIdSchema,
	subscriptionIdSchema,
	subscriptionStatusSchema,
	OVERVIEW_WINDOW_MS,
	packageDimensionsSchema,
	paymentIntentIdSchema,
	paymentMethodIdSchema,
	priceIdSchema,
	productIdSchema,
	receiptIdSchema,
	TEST_CLOCK_TIMELINE_LIMIT,
	transactionIdSchema,
	webhookDeliveryIdSchema,
	webhookEndpointIdSchema,
} from "./contract";
import type {
	BenefitDetail,
	BenefitFulfillmentStatus,
	BenefitGrantDetail,
	BenefitGrantList,
	BenefitGrantListQuery,
	BenefitGrantSummary,
	BenefitList,
	BenefitListQuery,
	BenefitState,
	BenefitSummary,
	BenefitType,
	CheckoutSessionDetail,
	CheckoutSessionLineItem,
	CheckoutSessionList,
	CheckoutSessionListQuery,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CheckoutSessionSummary,
	CustomerDetail,
	TestClockDetail,
	CustomerInvoice,
	CustomerList,
	CustomerListQuery,
	CustomerListRow,
	CustomerPaymentIntent,
	CustomerSubscription,
	CustomerSummary,
	CustomerTransaction,
	DeliveryList,
	DeliveryListQuery,
	DeliverySummary,
	DiscountDetail,
	DiscountFull,
	DiscountList,
	DiscountListQuery,
	DiscountRedemption,
	DiscountSummary,
	DiscountTargets,
	DomainCounters,
	EventDetail,
	EventList,
	EventListQuery,
	EventSummary,
	InvoiceCollectionMethod,
	InvoiceDetail,
	InvoiceFull,
	InvoiceLine,
	InvoiceList,
	InvoiceListQuery,
	InvoiceStatus,
	InvoiceSummary,
	LedgerEntry,
	MeterDetail,
	MeterList,
	MeterListQuery,
	MeterSummary,
	PaymentIntentDetail,
	PaymentIntentList,
	PaymentIntentListQuery,
	PaymentIntentSummary,
	PaymentMethodDetail,
	PaymentMethodList,
	PaymentMethodListQuery,
	PaymentMethodState,
	PaymentMethodSummary,
	PriceDetail,
	PriceFull,
	PriceList,
	PriceListQuery,
	PriceListRow,
	PriceSummary,
	PriceTier,
	ProductDetail,
	ProductFull,
	ProductList,
	ProductListQuery,
	ProductListRow,
	ProductSummary,
	ReceiptDetail,
	ReceiptList,
	ReceiptListQuery,
	ReceiptMatch,
	ReceiptSummary,
	RefundSummary,
	SeatSummary,
	SubscriptionDetail,
	SubscriptionFull,
	SubscriptionItem,
	SubscriptionList,
	SubscriptionListQuery,
	SubscriptionPlan,
	SubscriptionStatus,
	SubscriptionSummary,
	TransactionDetail,
	TransactionList,
	TransactionListQuery,
	TransactionSummary,
	UsageEventList,
	UsageEventListQuery,
	UsageEventSummary,
	WebhookDeliveryDetail,
	WebhookEndpointDetail,
	WebhookEndpointList,
	WebhookEndpointListQuery,
	WebhookEndpointSummary,
} from "./contract";
import { StudioDomainError } from "./errors";

export type CountableModel =
	| "customers"
	| "products"
	| "prices"
	| "discounts"
	| "subscriptions"
	| "invoices"
	| "payment_intents"
	| "webhook_deliveries";

/** A subset of Senly's `Where`; `connector` splits AND and OR groups so a search's OR cannot swallow the soft-delete filter. */
export type DomainWhere = {
	field: string;
	value: string | boolean | Date | string[] | null;
	operator?: "eq" | "ne" | "gte" | "gt" | "lt" | "contains" | "in" | undefined;
	connector?: "AND" | "OR" | undefined;
};

export type SdkCustomer = {
	id: string;
	email: string | null;
	phone_number: string | null;
	first_name: string | null;
	last_name: string | null;
	external_id: string | null;
	metadata?: unknown;
	/** Absent on a @senly/core without test clocks. */
	test_clock_id?: string | null;
	created_at: number;
};

export type SdkSubscriptionItem = {
	id: string;
	price: SdkPrice;
	quantity: number;
	created_at: number;
};

export type SdkSubscription = {
	id: string;
	customer_id: string;
	status: string;
	items: SdkSubscriptionItem[];
	collection_method: string;
	cancel_at_period_end: boolean;
	canceled_at: number | null;
	current_period_start: number;
	current_period_end: number;
	trial_start: number | null;
	trial_end: number | null;
	ended_at: number | null;
	paused_at: number | null;
	resumes_at: number | null;
	days_until_due: number | null;
	created_at: number;
};

export type SdkCheckoutSessionLineItem = {
	id: number;
	price_id: string;
	quantity: number;
	created_at: number;
};

export type SdkCheckoutSession = {
	id: string;
	mode: string;
	customer_id: string;
	customer_email: string;
	status: string;
	url: string | null;
	success_url: string | null;
	cancel_url: string | null;
	payment_intent_id: string | null;
	subscription_id: string | null;
	line_items: SdkCheckoutSessionLineItem[];
	expires_at: number;
	completed_at: number | null;
	metadata?: unknown;
	created_at: number;
};

export type CheckoutPrice = {
	productId: string;
	productName: string;
	unitAmount: number;
	currency: string;
};

export type SdkUsageEvent = {
	id: string;
	external_customer_id: string;
	customer_id: string | null;
	event_name: string;
	properties: Record<string, unknown>;
	idempotency_key: string;
	timestamp: number;
	created_at: number;
};

export type UsageEventFilter = {
	customer_id?: string;
	event_name?: string;
	timestamp_gte?: Date;
	timestamp_lte?: Date;
};

export type UsageCustomer = { name: string | null; externalId: string | null };

type SdkSeat = {
	id: string;
	external_seat_id: string;
	assigned_at: number;
};

// The schemas mark `updated_at` nullable, but every table below declares it NOT NULL.

export type SdkPaymentIntentFull = {
	id: string;
	status: string;
	provider: string;
	amount: number;
	currency: string;
	customer_id: string;
	phone_number: string;
	subscription_id: string | null;
	invoice_id: string | null;
	provider_transaction_id: string | null;
	provider_metadata: unknown;
	idempotency_key: string | null;
	description: string | null;
	last_error: unknown;
	metadata: unknown;
	completed_at: number | null;
	canceled_at: number | null;
	created_at: number;
	updated_at: number | null;
};

/** A transaction as the SDK returns it, without `currency` (see {@link TRANSACTION_CURRENCY}). Unix seconds. */
export type SdkTransactionFull = {
	id: string;
	customer_id: string;
	payment_intent_id: string;
	amount: number;
	type: string;
	status: string;
	payment_provider: string;
	provider_reference: string;
	provider_metadata: unknown;
	description: string | null;
	metadata: unknown;
	created_at: number;
	updated_at: number | null;
};

export type SdkRefund = {
	id: string;
	payment_intent_id: string;
	amount: number;
	currency: string;
	reason: string;
	status: string;
	created_at: number;
};

export type SdkEventFull = {
	id: string;
	type: string;
	data: unknown;
	object_type: string | null;
	object_id: string | null;
	api_version: string;
	idempotency_key: string;
	delivery_count: number;
	last_delivered_at: number | null;
	last_delivery_status: string | null;
	successful_deliveries: number;
	failed_deliveries: number;
	request_id: string | null;
	created_at: number;
};

export type SdkWebhookEndpoint = {
	id: string;
	url: string;
	description: string | null;
	enabled_events: string[];
	is_active: boolean;
	event_shape: string;
	api_version: string;
	metadata: unknown;
	created_at: number;
	updated_at: number | null;
};

export type SdkWebhookDeliveryFull = {
	id: string;
	endpoint_id: string;
	event_id: string;
	url: string;
	payload: Record<string, unknown>;
	headers: Record<string, string> | null;
	status_code: number | null;
	response_body: string | null;
	response_time_ms: number | null;
	error: string | null;
	status: string;
	attempts: number;
	next_retry_at: number | null;
	delivered_at: number | null;
	trigger: string;
	created_at: number;
	updated_at: number | null;
};

export type SdkPrice = {
	id: string;
	product_id: string;
	unit_amount: number | null;
	currency: string;
	type: string;
	pricing_model: string;
	billing_interval: string | null;
	billing_interval_count: number | null;
	active: boolean;
	archived_at: number | null;
	created_at: number;
};

/** A product as the SDK returns it, without `tax`, which the SDK omits. Unix seconds. */
export type SdkProduct = {
	id: string;
	name: string;
	description: string | null;
	type: string | null;
	images: string[];
	active: boolean;
	metadata: unknown;
	marketing_features: Array<{ name: string }> | null;
	package_dimensions: {
		height: number;
		length: number;
		weight: number;
		width: number;
	} | null;
	shippable: boolean;
	url: string | null;
	default_price: SdkPrice | null;
	created_at: number;
	updated_at: number | null;
};

export type SdkPriceFull = SdkPrice & {
	meter_id: string | null;
	trial_period_days: number | null;
	usage_aggregation: string | null;
	transform_quantity: { divide_by: number | null; round: string | null };
	metadata: unknown;
	updated_at: number | null;
};

type SdkPriceTier = {
	up_to: number | null;
	unit_amount: number;
	flat_amount: number;
};

export type SdkMeter = {
	id: string;
	name: string;
	slug: string;
	event_name: string;
	filter: unknown;
	aggregation: string;
	aggregation_property: string | null;
	active: boolean;
	created_at: number;
	updated_at: number | null;
};

/** A discount as the SDK returns it; `times_redeemed` counts redemption rows and is not a column. */
export type SdkDiscount = {
	id: string;
	code: string;
	name: string | null;
	description: string | null;
	type: string;
	value: number;
	minimum_amount: number;
	maximum_discount_amount: number;
	max_uses: number | null;
	max_uses_per_customer: number;
	times_redeemed: number;
	duration: string;
	duration_in_months: number | null;
	starts_at: number | null;
	expires_at: number | null;
	applies_to_all_products: boolean;
	applies_to_all_prices: boolean;
	applies_to_all_customers: boolean;
	first_time_customer_only: boolean;
	active: boolean;
	metadata: unknown;
	created_at: number;
	updated_at: number | null;
};

type SdkDiscountRedemption = {
	id: string;
	customer_id: string;
	discount_amount: number;
	created_at: number;
};

type SdkPaymentIntent = {
	id: string;
	status: string;
	provider: string;
	amount: number;
	currency: string;
	created_at: number;
};

export type SdkInvoice = {
	id: string;
	number: string;
	status: string;
	customer_id: string;
	subscription_id: string | null;
	collection_method: string;
	currency: string;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_paid: number;
	amount_due: number;
	description: string | null;
	period: { start: number | null; end: number | null };
	due_date: number | null;
	finalized_at: number | null;
	paid_at: number | null;
	voided_at: number | null;
	marked_uncollectible_at: number | null;
	created_at: number;
};

export type SdkInvoiceLine = {
	id: string;
	invoice_id: string;
	price_id: string | null;
	description: string;
	quantity: number;
	unit_amount: number;
	amount: number;
	discount_amount: number;
	tax_amount: number;
	invoice_period_start: number | null;
	invoice_period_end: number | null;
	created_at: number;
};

type SdkList<T> = { data: T[]; has_more: boolean };

export type InvoiceFilter = {
	customer_id?: string;
	subscription_id?: string;
	status?: string;
};

/** The lane sends none of these: the explorer's search is a substring across four columns, which equality cannot express. */
export type CustomerFilter = { email?: string; phone_number?: string };

/** `listPrices` filters minus `currency`, since the SDK prices in KES only. */
export type PriceFilter = {
	product_id?: string;
	active?: boolean;
	type?: string;
	pricing_model?: string;
};

/** A `customers` row as stored; Senly's generated row types erase columns, so the lane names what it reads. */
type CustomerRow = {
	id: string;
	email: string | null;
	phone_number: string | null;
	first_name: string | null;
	last_name: string | null;
	external_id: string | null;
	created_at: Date;
};

/** A `ledger_entries` row; no typed SDK method serves the ledger. */
export type LedgerEntryRow = {
	id: string;
	entry_group_id: string;
	account: string;
	direction: string;
	amount: number;
	currency: string;
	source_type: string;
	source_id: string;
	transaction_id: string | null;
	description: string | null;
	created_at: Date;
};

/** A `payment_receipts` row; the link columns hold bare uuids and no typed SDK method lists receipts. */
export type PaymentReceiptRow = {
	id: string;
	payment_provider: string;
	provider_transaction_id: string;
	payment_reference: string;
	amount: number;
	currency: string;
	provider_transaction_time: string;
	provider_recorded_at: Date;
	receiver_account_id: string;
	receiver_reference: string | null;
	account_balance_snapshot: string | null;
	external_reference: string | null;
	payer_phone_number: string;
	normalized_payer_phone_number: string | null;
	payer_phone_number_is_masked: boolean;
	payer_first_name: string | null;
	payer_middle_name: string | null;
	payer_last_name: string | null;
	matched_invoice_id: string | null;
	payment_intent_id: string | null;
	transaction_record_id: string | null;
	raw_payload: unknown;
	created_at: Date;
	updated_at: Date;
};

/** The two `invoices` columns a receipt page reads. */
type InvoiceNumberRow = { id: string; number: string };

/** A `payment_methods` row; the SDK finders skip soft-deleted methods, which the `deleted` filter lists. */
export type PaymentMethodRow = {
	id: string;
	customer_id: string | null;
	payment_provider: string;
	phone_number: string;
	is_default: boolean;
	last_used_at: Date | null;
	metadata: unknown;
	deleted: boolean;
	deleted_at: Date | null;
	created_at: Date;
	updated_at: Date | null;
};

/** The `invoices` columns a payment method page lists. */
type InvoiceChargeRow = {
	id: string;
	number: string;
	status: string;
	amount_due: number;
	currency: string;
	due_date: Date | null;
};

/** The `subscriptions` columns a payment method page lists. */
type SubscriptionChargeRow = {
	id: string;
	status: string;
	current_period_end: Date;
};

/** A `benefits` row; the SDK finders skip soft-deleted benefits, which the `deleted` filter lists and a detail opens. */
type BenefitRow = {
	id: string;
	type: string;
	name: string;
	slug: string;
	description: string | null;
	properties: unknown;
	active: boolean;
	metadata: unknown;
	deleted: boolean;
	deleted_at: Date | null;
	created_at: Date;
	updated_at: Date | null;
};

/** A `product_benefits` link; its bigint id only orders links by when they were attached. */
type ProductBenefitRow = {
	id: number;
	product_id: string;
	benefit_id: string;
	created_at: Date;
};

/** A `benefit_grants` row; no typed SDK method lists grants. */
type BenefitGrantRow = {
	id: string;
	benefit_id: string;
	customer_id: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
	status: string;
	granted_at: Date | null;
	revoked_at: Date | null;
	properties: unknown;
	error: string | null;
	created_at: Date;
	updated_at: Date | null;
};

type BenefitFulfillmentRow = {
	id: string;
	benefit_grant_id: string;
	provider: string;
	status: string;
	external_ref: string | null;
	attempts: number;
	last_error: string | null;
	delivered_at: Date | null;
	created_at: Date;
	updated_at: Date | null;
};

/** `size` is a bigint, which some drivers answer as a string. */
type BenefitFileRow = {
	id: string;
	benefit_id: string;
	filename: string;
	size: number | string;
	content_type: string | null;
	created_at: Date;
};

/** The `license_keys` columns a grant page shows; the raw `key` column is never read into an answer. */
type LicenseKeyRow = {
	id: string;
	display_key: string;
	status: string;
	expires_at: Date | null;
	created_at: Date;
};

type ProductRow = {
	id: string;
	name: string;
	description: string | null;
	type: string | null;
	images: string[];
	active: boolean;
	metadata: unknown;
	marketing_features: Array<{ name: string }> | null;
	package_dimensions: SdkProduct["package_dimensions"];
	shippable: boolean;
	url: string | null;
	default_price_id: string | null;
	tax: number;
	created_at: Date;
	updated_at: Date;
};

type PriceRow = {
	id: string;
	product_id: string;
	unit_amount: number;
	currency: string;
	type: string;
	model: string;
	billing_interval: string | null;
	billing_interval_count: number | null;
	active: boolean;
	archived_at: Date | null;
	created_at: Date;
};

type CustomerOwnedFilter = { customer_id?: string };

type SubscriptionSnapshotRow = {
	id: string;
	customer_id: string;
	status: string;
	created_at: Date;
};
type SubscriptionItemRow = {
	id: string;
	subscription_id: string;
	price_id: string;
	created_at: Date;
};

/** Methods, not function properties, so a real context's generic `count` and `findMany` stay assignable. */
export type DomainContext = {
	adapter: {
		count(data: {
			model: CountableModel;
			where?: DomainWhere[];
		}): Promise<number>;
		findMany(data: {
			model: "customers";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<CustomerRow>>>;
		findMany(data: {
			model: "ledger_entries";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<LedgerEntryRow>>>;
		findMany(data: {
			model: "payment_receipts";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PaymentReceiptRow>>>;
		findMany(data: {
			model: "payment_methods";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PaymentMethodRow>>>;
		findMany(data: {
			model: "products";
			where?: DomainWhere[];
			limit?: number;
			offset?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<ProductRow>>>;
		findMany(data: {
			model: "prices";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PriceRow>>>;
		findMany(data: {
			model: "benefits";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitRow>>>;
		findMany(data: {
			model: "product_benefits";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<ProductBenefitRow>>>;
		findMany(data: {
			model: "benefit_grants";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitGrantRow>>>;
		findMany(data: {
			model: "benefit_fulfillments";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitFulfillmentRow>>>;
		findMany(data: {
			model: "benefit_files";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitFileRow>>>;
		findMany(data: {
			model: "license_keys";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<LicenseKeyRow>>>;
		countBy(data: {
			model: "prices" | "webhook_deliveries" | "benefit_grants";
			groupBy: string;
			where?: DomainWhere[];
		}): Promise<Array<{ key: string | number; count: number }>>;
		sumBy(data: {
			model: "transactions";
			groupBy: string;
			field: string;
			where?: DomainWhere[];
		}): Promise<Array<{ key: string | number; sum: number }>>;
		findMany(data: {
			model: "subscriptions";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<SubscriptionSnapshotRow>>>;
		findMany(data: {
			model: "subscription_items";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<SubscriptionItemRow>>>;
		findMany(data: {
			model: "invoices" | "payment_intents" | "checkout_sessions" | "refunds";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<{ id: string }>>>;
		findMany(data: {
			model: "events";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<EventRow>>>;
	};
	internalAdapter: {
		findCustomerById(customerId: string): Promise<SdkCustomer | null>;
		listCustomers(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: CustomerFilter,
		): Promise<SdkList<SdkCustomer>>;
		listSubscriptions(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { customer_id?: string; status?: string },
		): Promise<SdkList<SdkSubscription>>;
		findSubscriptionById(
			subscriptionId: string,
		): Promise<SdkSubscription | null>;
		findPaymentIntentsBySubscription(
			subscriptionId: string,
		): Promise<SdkPaymentIntentFull[]>;
		countAssignedSubscriptionSeats(subscriptionItemId: string): Promise<number>;
		listSubscriptionSeats(
			subscriptionItemId: string,
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { status?: "ASSIGNED" | "REVOKED" },
		): Promise<SdkList<SdkSeat>>;
		listPaymentIntents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { customer_id?: string; status?: string },
		): Promise<SdkList<SdkPaymentIntentFull>>;
		listInvoices(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: InvoiceFilter,
		): Promise<SdkList<SdkInvoice>>;
		findPaymentIntentById(
			intentId: string,
		): Promise<SdkPaymentIntentFull | null>;
		findTransactionById(
			transactionId: string,
		): Promise<SdkTransactionFull | null>;
		listTransactions(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { customer_id?: string; status?: string; type?: string },
		): Promise<SdkList<SdkTransactionFull>>;
		findTransactionsByPaymentIntent(
			paymentIntentId: string,
		): Promise<SdkTransactionFull[]>;
		findRefundsByPaymentIntent(paymentIntentId: string): Promise<SdkRefund[]>;
		findEventById(eventId: string): Promise<SdkEventFull | null>;
		listEvents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: {
				type?: string;
				object_type?: string;
				object_id?: string;
			},
		): Promise<SdkList<SdkEventFull>>;
		findWebhookEndpointById(
			endpointId: string,
		): Promise<SdkWebhookEndpoint | null>;
		listWebhookEndpoints(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { is_active?: boolean },
		): Promise<SdkList<SdkWebhookEndpoint>>;
		findWebhookDeliveryById(
			deliveryId: string,
		): Promise<SdkWebhookDeliveryFull | null>;
		listWebhookDeliveries(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: {
				endpoint_id?: string;
				event_id?: string;
				status?: string;
			},
		): Promise<SdkList<SdkWebhookDeliveryFull>>;
		findWebhookDeliveriesByEvent(
			eventId: string,
		): Promise<SdkWebhookDeliveryFull[]>;
		listProducts(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { active?: boolean },
		): Promise<SdkList<SdkProduct>>;
		findProductById(productId: string): Promise<SdkProduct | null>;
		findPricesByProduct(productId: string): Promise<SdkPrice[]>;
		findPricesByIds(priceIds: string[]): Promise<SdkPrice[]>;
		listPrices(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: PriceFilter,
		): Promise<SdkList<SdkPrice>>;
		findPriceById(
			priceId: string,
			options?: { includeArchived?: boolean },
		): Promise<SdkPriceFull | null>;
		findPriceTiersByPrice(priceId: string): Promise<{ data: SdkPriceTier[] }>;
		findProductsByIds(productIds: string[]): Promise<SdkProduct[]>;
		listMeters(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { active?: boolean; event_name?: string },
		): Promise<SdkList<SdkMeter>>;
		findMeterById(meterId: string): Promise<SdkMeter | null>;
		findCustomersByIds(customerIds: string[]): Promise<SdkCustomer[]>;
		listDiscounts(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { code?: string; active?: boolean },
		): Promise<SdkList<SdkDiscount>>;
		findDiscountById(discountId: string): Promise<SdkDiscount | null>;
		findDiscountProductIds(discountId: string): Promise<string[]>;
		findDiscountPriceIds(discountId: string): Promise<string[]>;
		findDiscountCustomerIds(discountId: string): Promise<string[]>;
		listDiscountRedemptions(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { discount_id?: string },
		): Promise<SdkList<SdkDiscountRedemption>>;
		findInvoiceById(invoiceId: string): Promise<SdkInvoice | null>;
		findInvoiceByNumber(number: string): Promise<SdkInvoice | null>;
		findInvoiceItemsByInvoice(invoiceId: string): Promise<SdkInvoiceLine[]>;
		findPaymentIntentsByInvoice(
			invoiceId: string,
		): Promise<SdkPaymentIntentFull[]>;
		listCheckoutSessions(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { customer_id?: string; status?: string },
		): Promise<SdkList<SdkCheckoutSession>>;
		findCheckoutSessionById(
			sessionId: string,
		): Promise<SdkCheckoutSession | null>;
		findCheckoutSessionLineItemsBySession(
			sessionId: string,
			limit?: number,
			startingAfter?: number,
			endingBefore?: number,
		): Promise<SdkList<SdkCheckoutSessionLineItem>>;
		listUsageEvents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: UsageEventFilter,
		): Promise<SdkList<SdkUsageEvent>>;
	};
};

/** Literals mirror `@senly/shared`'s enums because studio does not depend on that package. */
const STATUS = {
	activeSubscription: "ACTIVE",
	openInvoice: "OPEN",
	failedWebhook: "FAILED",
} as const;

const isoFromUnix = (seconds: number): string =>
	new Date(seconds * 1000).toISOString();

const isoOrNull = (seconds: number | null): string | null =>
	seconds === null ? null : isoFromUnix(seconds);

export const toCustomerSummary = (customer: SdkCustomer): CustomerSummary => ({
	id: customer.id,
	email: customer.email,
	phoneNumber: customer.phone_number,
	firstName: customer.first_name,
	lastName: customer.last_name,
	externalId: customer.external_id,
	createdAt: isoFromUnix(customer.created_at),
});

const toSubscription = (
	subscription: SdkSubscription,
): CustomerSubscription => ({
	id: subscription.id,
	status: subscription.status as SubscriptionStatus,
	collectionMethod: subscription.collection_method,
	cancelAtPeriodEnd: subscription.cancel_at_period_end,
	canceledAt:
		subscription.canceled_at === null
			? null
			: isoFromUnix(subscription.canceled_at),
	currentPeriodStart: isoFromUnix(subscription.current_period_start),
	currentPeriodEnd: isoFromUnix(subscription.current_period_end),
	createdAt: isoFromUnix(subscription.created_at),
});

const toPaymentIntent = (intent: SdkPaymentIntent): CustomerPaymentIntent => ({
	id: intent.id,
	status: intent.status,
	provider: intent.provider,
	amount: intent.amount,
	currency: intent.currency,
	createdAt: isoFromUnix(intent.created_at),
});

const toInvoice = (invoice: SdkInvoice): CustomerInvoice => ({
	id: invoice.id,
	number: invoice.number,
	status: invoice.status as InvoiceStatus,
	total: invoice.total,
	amountDue: invoice.amount_due,
	currency: invoice.currency,
	dueDate: invoice.due_date === null ? null : isoFromUnix(invoice.due_date),
	createdAt: isoFromUnix(invoice.created_at),
});

/** The `currency` column is a one-member enum the SDK omits, so the lane states its only value. */
const TRANSACTION_CURRENCY = "KES";

/** Text with at least one visible character; a blank value reads as absent. */
const visibleText = z.string().regex(/\S/);

const receiptMetadataSchema = z.object({
	provider_receipt_number: visibleText,
});

const lastErrorSchema = z.object({ message: visibleText });

export const receiptNumberOf = (providerMetadata: unknown): string | null => {
	const parsed = receiptMetadataSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data.provider_receipt_number : null;
};

export const failureMessageOf = (lastError: unknown): string | null => {
	const parsed = lastErrorSchema.safeParse(lastError);
	return parsed.success ? parsed.data.message : null;
};

/** Status, type and trigger are column-constrained enum labels, so the casts only re-attach the wire's unions. */
export const toPaymentIntentSummary = (
	intent: SdkPaymentIntentFull,
	customerName: string | null,
): PaymentIntentSummary => ({
	id: intent.id,
	status: intent.status as PaymentIntentSummary["status"],
	provider: intent.provider,
	amount: intent.amount,
	currency: intent.currency,
	customerId: intent.customer_id,
	customerName,
	phoneNumber: intent.phone_number === "" ? null : intent.phone_number,
	receiptNumber: receiptNumberOf(intent.provider_metadata),
	failureMessage: failureMessageOf(intent.last_error),
	description: intent.description,
	createdAt: isoFromUnix(intent.created_at),
});

export const toTransactionSummary = (
	transaction: SdkTransactionFull,
	customerName: string | null,
): TransactionSummary => ({
	id: transaction.id,
	type: transaction.type as TransactionSummary["type"],
	status: transaction.status as TransactionSummary["status"],
	customerId: transaction.customer_id,
	customerName,
	paymentIntentId: transaction.payment_intent_id,
	amount: transaction.amount,
	currency: TRANSACTION_CURRENCY,
	provider: transaction.payment_provider,
	providerReference: transaction.provider_reference,
	description: transaction.description,
	createdAt: isoFromUnix(transaction.created_at),
});

export const toCustomerTransaction = (
	transaction: SdkTransactionFull,
): CustomerTransaction => ({
	id: transaction.id,
	type: transaction.type as CustomerTransaction["type"],
	status: transaction.status as CustomerTransaction["status"],
	amount: transaction.amount,
	currency: TRANSACTION_CURRENCY,
	description: transaction.description,
	createdAt: isoFromUnix(transaction.created_at),
});

const toRefundSummary = (refund: SdkRefund): RefundSummary => ({
	id: refund.id,
	paymentIntentId: refund.payment_intent_id,
	status: refund.status,
	amount: refund.amount,
	currency: refund.currency,
	reason: refund.reason,
	createdAt: isoFromUnix(refund.created_at),
});

export const toEventSummary = (event: SdkEventFull): EventSummary => ({
	id: event.id,
	type: event.type,
	objectType: event.object_type,
	objectId: event.object_id,
	deliveryCount: event.delivery_count,
	lastDeliveryStatus: event.last_delivery_status,
	successfulDeliveries: event.successful_deliveries,
	failedDeliveries: event.failed_deliveries,
	createdAt: isoFromUnix(event.created_at),
});

export const toEndpointSummary = (
	endpoint: SdkWebhookEndpoint,
): WebhookEndpointSummary => ({
	id: endpoint.id,
	url: endpoint.url,
	description: endpoint.description,
	isActive: endpoint.is_active,
	eventShape: endpoint.event_shape,
	apiVersion: endpoint.api_version,
	createdAt: isoFromUnix(endpoint.created_at),
});

/** Reads `type` from the delivery payload to avoid a per-row event lookup; null unless it is a string. */
export const eventTypeFromPayload = (payload: unknown): string | null =>
	typeof payload === "object" &&
	payload !== null &&
	typeof (payload as Record<string, unknown>).type === "string"
		? ((payload as Record<string, unknown>).type as string)
		: null;

export const toDeliverySummary = (
	delivery: SdkWebhookDeliveryFull,
): DeliverySummary => ({
	id: delivery.id,
	endpointId: delivery.endpoint_id,
	eventId: delivery.event_id,
	eventType: eventTypeFromPayload(delivery.payload),
	url: delivery.url,
	status: delivery.status as DeliverySummary["status"],
	attempts: delivery.attempts,
	statusCode: delivery.status_code,
	responseTimeMs: delivery.response_time_ms,
	deliveredAt:
		delivery.delivered_at === null ? null : isoFromUnix(delivery.delivered_at),
	nextRetryAt:
		delivery.next_retry_at === null
			? null
			: isoFromUnix(delivery.next_retry_at),
	trigger: delivery.trigger as DeliverySummary["trigger"],
	createdAt: isoFromUnix(delivery.created_at),
});

export const toLedgerEntry = (row: LedgerEntryRow): LedgerEntry => ({
	id: row.id,
	entryGroupId: row.entry_group_id,
	account: row.account,
	direction: row.direction as LedgerEntry["direction"],
	amount: row.amount,
	currency: row.currency,
	sourceType: row.source_type,
	sourceId: row.source_id,
	transactionId: row.transaction_id,
	description: row.description,
	// Whole seconds, so a row read directly matches the same fact read through the SDK.
	createdAt: isoFromUnix(Math.floor(row.created_at.getTime() / 1000)),
});

export const toPriceSummary = (
	price: SdkPrice,
	defaultPriceId: string | null,
): PriceSummary => ({
	id: price.id,
	productId: price.product_id,
	// Tiered models store a default `0` amount, which is not a price.
	unitAmount:
		price.pricing_model === "TIERED" || price.pricing_model === "VOLUME"
			? null
			: price.unit_amount,
	currency: price.currency,
	// SAFETY: a `price_type` enum label; the column constrains membership.
	type: price.type as PriceSummary["type"],
	// SAFETY: a `model_type` enum label; the column constrains membership.
	model: price.pricing_model as PriceSummary["model"],
	// SAFETY: a `billing_interval_type` label or null, column-constrained.
	billingInterval: price.billing_interval as PriceSummary["billingInterval"],
	billingIntervalCount: price.billing_interval_count,
	active: price.active,
	archivedAt:
		price.archived_at === null ? null : isoFromUnix(price.archived_at),
	isDefault: price.id === defaultPriceId,
	createdAt: isoFromUnix(price.created_at),
});

export const toProductSummary = (product: SdkProduct): ProductSummary => ({
	id: product.id,
	name: product.name,
	description: product.description,
	// SAFETY: a `product_type` enum label or null; the column constrains it.
	type: product.type as ProductSummary["type"],
	active: product.active,
	defaultPrice:
		product.default_price === null
			? null
			: toPriceSummary(product.default_price, product.default_price.id),
	createdAt: isoFromUnix(product.created_at),
});

export const toPriceFull = (
	price: SdkPriceFull,
	defaultPriceId: string | null,
): PriceFull => ({
	...toPriceSummary(price, defaultPriceId),
	meterId: price.meter_id,
	trialPeriodDays: price.trial_period_days,
	usageAggregation: price.usage_aggregation,
	transformQuantity: {
		divideBy: price.transform_quantity.divide_by,
		round: price.transform_quantity.round,
	},
	metadata: price.metadata,
	updatedAt: price.updated_at === null ? null : isoFromUnix(price.updated_at),
});

const toPriceTier = (tier: SdkPriceTier): PriceTier => ({
	upTo: tier.up_to,
	unitAmount: tier.unit_amount,
	flatAmount: tier.flat_amount,
});

export const toMeterSummary = (meter: SdkMeter): MeterSummary => ({
	id: meter.id,
	name: meter.name,
	slug: meter.slug,
	eventName: meter.event_name,
	aggregation: meter.aggregation,
	aggregationProperty: meter.aggregation_property,
	active: meter.active,
	createdAt: isoFromUnix(meter.created_at),
});

/** `state` is derived from the wire fields so the lane and the contract share one rule. */
export const toDiscountSummary = (
	discount: SdkDiscount,
	now: Date,
): DiscountSummary => {
	const fields = {
		id: discount.id,
		code: discount.code,
		name: discount.name,
		// SAFETY: a `discount_type` enum label; the column constrains it.
		type: discount.type as DiscountSummary["type"],
		value: discount.value,
		// SAFETY: a `discount_duration` enum label; the column constrains it.
		duration: discount.duration as DiscountSummary["duration"],
		durationInMonths: discount.duration_in_months,
		maxUses: discount.max_uses,
		timesRedeemed: discount.times_redeemed,
		active: discount.active,
		startsAt:
			discount.starts_at === null ? null : isoFromUnix(discount.starts_at),
		expiresAt:
			discount.expires_at === null ? null : isoFromUnix(discount.expires_at),
		createdAt: isoFromUnix(discount.created_at),
	};
	return { ...fields, state: discountStateFrom(fields, now) };
};

const toDiscountFull = (discount: SdkDiscount, now: Date): DiscountFull => ({
	...toDiscountSummary(discount, now),
	description: discount.description,
	minimumAmount: discount.minimum_amount,
	maximumDiscountAmount: discount.maximum_discount_amount,
	maxUsesPerCustomer: discount.max_uses_per_customer,
	firstTimeCustomerOnly: discount.first_time_customer_only,
	appliesToAllProducts: discount.applies_to_all_products,
	appliesToAllPrices: discount.applies_to_all_prices,
	appliesToAllCustomers: discount.applies_to_all_customers,
	metadata: discount.metadata,
	updatedAt:
		discount.updated_at === null ? null : isoFromUnix(discount.updated_at),
});

const toDiscountRedemption = (
	redemption: SdkDiscountRedemption,
): DiscountRedemption => ({
	id: redemption.id,
	customerId: redemption.customer_id,
	discountAmount: redemption.discount_amount,
	createdAt: isoFromUnix(redemption.created_at),
});

/** The customers list's naming order without its id fallback, since the row already carries the id. */
export const customerDisplayName = (customer: SdkCustomer): string | null => {
	const name = [customer.first_name, customer.last_name]
		.filter((part): part is string => part !== null && part !== "")
		.join(" ");
	if (name !== "") return name;
	if (customer.email !== null && customer.email !== "") {
		const at = customer.email.indexOf("@");
		return at === -1 ? customer.email : customer.email.slice(0, at);
	}
	return customer.phone_number === "" ? null : customer.phone_number;
};

const SECONDS_PER_DAY = 86_400;

/** The SDK stores only `due_date`, which finalize may re-anchor, so only a draft's interval is recoverable. */
const daysUntilDueOf = (invoice: SdkInvoice): number | null =>
	invoice.status === "DRAFT" &&
	invoice.collection_method === "SEND_INVOICE" &&
	invoice.due_date !== null
		? Math.round((invoice.due_date - invoice.created_at) / SECONDS_PER_DAY)
		: null;

/** Status and collection method are column-constrained enum labels, so the casts only re-attach the wire's unions. */
export const toInvoiceSummary = (
	invoice: SdkInvoice,
	customerName: string | null,
): InvoiceSummary => ({
	id: invoice.id,
	number: invoice.number,
	status: invoice.status as InvoiceStatus,
	customerId: invoice.customer_id,
	customerName,
	collectionMethod: invoice.collection_method as InvoiceCollectionMethod,
	currency: invoice.currency,
	total: invoice.total,
	amountDue: invoice.amount_due,
	dueDate: isoOrNull(invoice.due_date),
	paidAt: isoOrNull(invoice.paid_at),
	createdAt: isoFromUnix(invoice.created_at),
});

export const toInvoiceFull = (
	invoice: SdkInvoice,
	customerName: string | null,
): InvoiceFull => ({
	...toInvoiceSummary(invoice, customerName),
	description: invoice.description,
	subscriptionId: invoice.subscription_id,
	subtotal: invoice.subtotal,
	tax: invoice.tax,
	discount: invoice.discount,
	amountPaid: invoice.amount_paid,
	daysUntilDue: daysUntilDueOf(invoice),
	periodStart: isoOrNull(invoice.period.start),
	periodEnd: isoOrNull(invoice.period.end),
	finalizedAt: isoOrNull(invoice.finalized_at),
	voidedAt: isoOrNull(invoice.voided_at),
	markedUncollectibleAt: isoOrNull(invoice.marked_uncollectible_at),
});

export const toInvoiceLine = (line: SdkInvoiceLine): InvoiceLine => ({
	id: line.id,
	description: line.description,
	quantity: line.quantity,
	unitAmount: line.unit_amount,
	amount: line.amount,
	taxAmount: line.tax_amount,
	discountAmount: line.discount_amount,
	priceId: line.price_id,
	periodStart: isoOrNull(line.invoice_period_start),
	periodEnd: isoOrNull(line.invoice_period_end),
});

/** Soft-deleted rows are excluded to match the SDK's lists; the 24h pair shares one `since` so the counts describe one instant. */
export const readCounters = async (
	ctx: DomainContext,
	now: Date,
): Promise<DomainCounters> => {
	const since = new Date(now.getTime() - OVERVIEW_WINDOW_MS);
	const createdSince: DomainWhere = {
		field: "created_at",
		value: since,
		operator: "gte",
	};
	const notDeleted: DomainWhere = { field: "deleted", value: false };

	const [
		customers,
		products,
		allPrices,
		archivedPrices,
		discounts,
		activeSubscriptions,
		openInvoices,
		paymentIntents24h,
		failedWebhooks24h,
	] = await Promise.all([
		ctx.adapter.count({ model: "customers", where: [notDeleted] }),
		ctx.adapter.count({ model: "products", where: [notDeleted] }),
		// Live prices are every price less the archived ones, using the SDK finders' archive test (see {@link ARCHIVED_PRICE}).
		ctx.adapter.count({ model: "prices" }),
		ctx.adapter.count({ model: "prices", where: [ARCHIVED_PRICE] }),
		ctx.adapter.count({ model: "discounts", where: [notDeleted] }),
		ctx.adapter.count({
			model: "subscriptions",
			where: [{ field: "status", value: STATUS.activeSubscription }],
		}),
		ctx.adapter.count({
			model: "invoices",
			where: [{ field: "status", value: STATUS.openInvoice }],
		}),
		ctx.adapter.count({ model: "payment_intents", where: [createdSince] }),
		ctx.adapter.count({
			model: "webhook_deliveries",
			where: [{ field: "status", value: STATUS.failedWebhook }, createdSince],
		}),
	]);

	return {
		customers,
		products,
		prices: allPrices - archivedPrices,
		discounts,
		activeSubscriptions,
		openInvoices,
		paymentIntents24h,
		failedWebhooks24h,
	};
};

/** `listCustomers` uses prefixed ids but `adapter.findMany` uses bare uuids, so the search translates both ways. */
const CUSTOMER_ID_PREFIX = "cus_";

/** The database only narrows the search (see {@link caseFoldedPattern}), so it scans in batches until a page fills. */
const SEARCH_SCAN_BATCH = 200;

type CursorWindow = {
	direction: "asc" | "desc";
	bound: string | null;
};

const cursorWindow = (
	query: {
		startingAfter?: string | undefined;
		endingBefore?: string | undefined;
	},
	prefix: string,
): CursorWindow => {
	if (query.endingBefore !== undefined) {
		return { direction: "asc", bound: query.endingBefore.slice(prefix.length) };
	}
	return {
		direction: "desc",
		bound:
			query.startingAfter === undefined
				? null
				: query.startingAfter.slice(prefix.length),
	};
};

const pastBound = (
	direction: CursorWindow["direction"],
	bound: string,
): DomainWhere => ({
	field: "id",
	value: bound,
	operator: direction === "asc" ? "gt" : "lt",
});

type CursorPage<T> = { rows: T[]; hasMore: boolean };

const cursorPage = <T>(
	rows: T[],
	limit: number,
	direction: CursorWindow["direction"],
): CursorPage<T> => {
	const page = rows.slice(0, limit);
	if (direction === "asc") page.reverse();
	return { rows: page, hasMore: rows.length > limit };
};

/**
 * Postgres `LIKE` is case-sensitive and the adapters lack `ilike`, so cased characters become `_` and {@link includesTerm} decides.
 * `LIKE` metacharacters are escaped, and iterating by code point keeps one `_` per character.
 */
const caseFoldedPattern = (term: string): string => {
	let pattern = "";
	for (const char of term) {
		if (char === "\\" || char === "%" || char === "_") pattern += `\\${char}`;
		else pattern += char.toLowerCase() === char.toUpperCase() ? char : "_";
	}
	return pattern;
};

const includesTerm = (value: string | null, term: string): boolean =>
	value !== null && value.toLowerCase().includes(term);

const rowToCustomerSummary = (row: CustomerRow): CustomerSummary => ({
	id: `${CUSTOMER_ID_PREFIX}${row.id}`,
	email: row.email,
	phoneNumber: row.phone_number,
	firstName: row.first_name,
	lastName: row.last_name,
	externalId: row.external_id,
	// The SDK truncates `created_at` to whole seconds, so the searched path
	// does too: a customer's timestamp must not depend on how it was found.
	createdAt: isoFromUnix(Math.floor(row.created_at.getTime() / 1000)),
});

/** Every word must appear in the email, phone (leading `+` ignored), first or last name, so a full name can span columns. */
export const customerMatchesTerm = (
	row: Pick<CustomerRow, "email" | "phone_number" | "first_name" | "last_name">,
	term: string,
): boolean =>
	term
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
		.every((word) => {
			const phoneWord = word.startsWith("+") ? word.slice(1) : word;
			return (
				includesTerm(row.email, word) ||
				includesTerm(row.phone_number, phoneWord) ||
				includesTerm(row.first_name, word) ||
				includesTerm(row.last_name, word)
			);
		});

/** `listCustomers` filters only by equality, so search reproduces its paging contract through the adapter. */
const searchCustomers = async (
	ctx: DomainContext,
	query: CustomerListQuery,
	term: string,
): Promise<CustomerList> => {
	// The store cannot ask "every word in some column", so SQL narrows by the longest word and {@link customerMatchesTerm} checks all.
	const lead = term
		.trim()
		.split(/\s+/)
		.reduce((longest, word) => (word.length > longest.length ? word : longest));
	const phonePattern = lead.startsWith("+") ? lead.slice(1) : lead;

	const or: DomainWhere[] = [
		{ field: "email", value: caseFoldedPattern(lead) },
		{ field: "phone_number", value: caseFoldedPattern(phonePattern) },
		{ field: "first_name", value: caseFoldedPattern(lead) },
		{ field: "last_name", value: caseFoldedPattern(lead) },
	].map((clause) => ({
		...clause,
		operator: "contains" as const,
		connector: "OR" as const,
	}));

	const { direction, bound: start } = cursorWindow(query, CUSTOMER_ID_PREFIX);
	let bound = start;

	const matched: CustomerRow[] = [];
	for (;;) {
		const and: DomainWhere[] = [{ field: "deleted", value: false }];
		if (bound !== null) and.push(pastBound(direction, bound));

		const page = await ctx.adapter.findMany({
			model: "customers",
			where: [...and, ...or],
			limit: SEARCH_SCAN_BATCH,
			sortBy: { field: "id", direction },
		});
		// SAFETY: `customers` columns per the Senly schema; generated row types erase them (see {@link CustomerRow}).
		const rows = page as CustomerRow[];

		for (const row of rows) {
			if (customerMatchesTerm(row, term)) matched.push(row);
		}

		// One row past the page is all `hasMore` needs, and a short batch means
		// the window is exhausted.
		if (matched.length > query.limit || rows.length < SEARCH_SCAN_BATCH) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(matched, query.limit, direction);
	return {
		data: await withSnapshots(ctx, cut.rows.map(rowToCustomerSummary)),
		hasMore: cut.hasMore,
	};
};

export const readCustomers = async (
	ctx: DomainContext,
	query: CustomerListQuery,
): Promise<CustomerList> => {
	if (query.search !== undefined) {
		return searchCustomers(ctx, query, query.search);
	}

	const page = await ctx.internalAdapter.listCustomers(
		query.limit,
		query.startingAfter,
		query.endingBefore,
	);

	return {
		data: await withSnapshots(ctx, page.data.map(toCustomerSummary)),
		hasMore: page.has_more,
	};
};

/** Fetches the customer first so a missing one answers `unknown_customer` instead of an empty page. */
export const readCustomerDetail = async (
	ctx: DomainContext,
	customerId: string,
	/** Resolves the customer's test clock; the clock lives behind `$api`, not the adapter. */
	clockOf: (
		testClockId: string,
	) => Promise<CustomerDetail["testClock"]> = async () => null,
): Promise<CustomerDetail> => {
	// A malformed id would fail as a uuid parse error, which reads as "instance unreachable".
	if (!customerIdSchema.safeParse(customerId).success) {
		throw new StudioDomainError(
			"unknown_customer",
			`"${customerId}" is not a customer id.`,
		);
	}

	const customer = await ctx.internalAdapter.findCustomerById(customerId);
	if (customer === null) {
		throw new StudioDomainError(
			"unknown_customer",
			`no customer "${customerId}" on this instance.`,
		);
	}

	const where = { customer_id: customer.id };
	const [
		subscriptions,
		paymentIntents,
		invoices,
		transactions,
		events,
		paymentMethods,
		benefitGrants,
	] = await Promise.all([
		ctx.internalAdapter.listSubscriptions(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listPaymentIntents(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listInvoices(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listTransactions(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listEvents(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{
				object_type: "customer",
				object_id: customer.id,
			},
		),
		readCustomerPaymentMethods(
			ctx,
			customer.id.slice(CUSTOMER_ID_PREFIX.length),
		),
		readCustomerBenefitGrants(
			ctx,
			customer.id.slice(CUSTOMER_ID_PREFIX.length),
		),
	]);
	const testClock =
		customer.test_clock_id === null || customer.test_clock_id === undefined
			? null
			: await clockOf(customer.test_clock_id);

	return {
		customer: {
			...toCustomerSummary(customer),
			metadata: customer.metadata ?? null,
		},
		subscriptions: subscriptions.data.map(toSubscription),
		paymentIntents: paymentIntents.data.map(toPaymentIntent),
		invoices: invoices.data.map(toInvoice),
		transactions: transactions.data.map(toCustomerTransaction),
		events: events.data.map(toEventSummary),
		paymentMethods,
		benefitGrants,
		testClock,
	};
};

const INTENT_ID_PREFIX = "pi_";
const TRANSACTION_ID_PREFIX = "txn_";
const EVENT_ID_PREFIX = "evt_";
const ENDPOINT_ID_PREFIX = "we_";
const DELIVERY_ID_PREFIX = "whd_";

export const readPaymentIntents = async (
	ctx: DomainContext,
	query: PaymentIntentListQuery,
): Promise<PaymentIntentList> => {
	const where: { customer_id?: string; status?: string } = {};
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.status !== undefined) where.status = query.status;

	const page = await ctx.internalAdapter.listPaymentIntents(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: await toPaymentIntentSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

/** The bare uuid of the paybill receipt linked by `field`; STK charges have none. */
const findPaybillReceiptId = async (
	ctx: DomainContext,
	field: "payment_intent_id" | "transaction_record_id",
	physicalId: string,
): Promise<string | null> => {
	const [receipt] = await ctx.adapter.findMany({
		model: "payment_receipts",
		where: [{ field, value: physicalId }],
		limit: 1,
	});
	return receipt?.id ?? null;
};

/** Related lists key on the bare uuid, which is what `events.object_id` stores. */
export const readPaymentIntentDetail = async (
	ctx: DomainContext,
	intentId: string,
): Promise<PaymentIntentDetail> => {
	if (!paymentIntentIdSchema.safeParse(intentId).success) {
		throw new StudioDomainError(
			"unknown_payment_intent",
			`"${intentId}" is not a payment intent id.`,
		);
	}

	const intent = await ctx.internalAdapter.findPaymentIntentById(intentId);
	if (intent === null) {
		throw new StudioDomainError(
			"unknown_payment_intent",
			`no payment intent "${intentId}" on this instance.`,
		);
	}

	const physicalId = intent.id.slice(INTENT_ID_PREFIX.length);
	const [events, transactions, refunds, paybillReceiptId] = await Promise.all([
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "payment_intent",
			object_id: physicalId,
		}),
		ctx.internalAdapter.findTransactionsByPaymentIntent(physicalId),
		ctx.internalAdapter.findRefundsByPaymentIntent(physicalId),
		findPaybillReceiptId(ctx, "payment_intent_id", physicalId),
	]);
	// Unpaged finders return storage order, so sort newest first and cap.
	const newestTransactions = [...transactions]
		.sort((a, b) => b.created_at - a.created_at)
		.slice(0, DETAIL_RELATED_LIMIT);
	const [[summary], transactionSummaries] = await Promise.all([
		toPaymentIntentSummaries(ctx, [intent]),
		toTransactionSummaries(ctx, newestTransactions),
	]);
	if (summary === undefined) {
		throw new Error("a payment intent mapped to no summary");
	}

	return {
		intent: {
			...summary,
			subscriptionId: intent.subscription_id,
			invoiceId: intent.invoice_id,
			providerTransactionId: intent.provider_transaction_id,
			providerMetadata: intent.provider_metadata,
			idempotencyKey: intent.idempotency_key,
			lastError: intent.last_error,
			metadata: intent.metadata,
			completedAt:
				intent.completed_at === null ? null : isoFromUnix(intent.completed_at),
			canceledAt:
				intent.canceled_at === null ? null : isoFromUnix(intent.canceled_at),
			updatedAt: isoFromUnix(intent.updated_at as number),
		},
		events: events.data.map(toEventSummary),
		transactions: transactionSummaries,
		refunds: [...refunds]
			.sort((a, b) => b.created_at - a.created_at)
			.slice(0, DETAIL_RELATED_LIMIT)
			.map(toRefundSummary),
		paybillReceiptId,
	};
};

export const readTransactions = async (
	ctx: DomainContext,
	query: TransactionListQuery,
): Promise<TransactionList> => {
	const where: { customer_id?: string; status?: string; type?: string } = {};
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.status !== undefined) where.status = query.status;
	if (query.type !== undefined) where.type = query.type;

	const page = await ctx.internalAdapter.listTransactions(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: await toTransactionSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

/** Returns every ledger entry unpaged, since a balance is readable only whole; no typed SDK method serves the ledger. */
export const readTransactionDetail = async (
	ctx: DomainContext,
	transactionId: string,
): Promise<TransactionDetail> => {
	if (!transactionIdSchema.safeParse(transactionId).success) {
		throw new StudioDomainError(
			"unknown_transaction",
			`"${transactionId}" is not a transaction id.`,
		);
	}

	const transaction =
		await ctx.internalAdapter.findTransactionById(transactionId);
	if (transaction === null) {
		throw new StudioDomainError(
			"unknown_transaction",
			`no transaction "${transactionId}" on this instance.`,
		);
	}

	const physicalId = transaction.id.slice(TRANSACTION_ID_PREFIX.length);
	const [rows, [summary], paybillReceiptId] = await Promise.all([
		ctx.adapter.findMany({
			model: "ledger_entries",
			where: [{ field: "transaction_id", value: physicalId }],
			sortBy: { field: "entry_group_id", direction: "asc" },
		}),
		toTransactionSummaries(ctx, [transaction]),
		findPaybillReceiptId(ctx, "transaction_record_id", physicalId),
	]);
	if (summary === undefined) {
		throw new Error("a transaction mapped to no summary");
	}
	// SAFETY: `ledger_entries` columns per the Senly schema; generated row types erase them (see {@link LedgerEntryRow}).
	const ledger = rows as LedgerEntryRow[];

	return {
		transaction: {
			...summary,
			providerMetadata: transaction.provider_metadata,
			metadata: transaction.metadata,
			updatedAt: isoFromUnix(transaction.updated_at as number),
		},
		ledger: ledger.map(toLedgerEntry),
		paybillReceiptId,
	};
};

/** Mirrors {@link receiptMatchOf}: the links a receipt stores decide its match. */
const RECEIPT_MATCH_WHERE: Record<ReceiptMatch, DomainWhere[]> = {
	matched: [{ field: "matched_invoice_id", value: null, operator: "ne" }],
	claimed: [
		{ field: "matched_invoice_id", value: null },
		{ field: "payment_intent_id", value: null, operator: "ne" },
	],
	unmatched: [
		{ field: "matched_invoice_id", value: null },
		{ field: "payment_intent_id", value: null },
	],
};

const receiptMatchOf = (
	row: Pick<PaymentReceiptRow, "matched_invoice_id" | "payment_intent_id">,
): ReceiptMatch => {
	if (row.matched_invoice_id !== null) return "matched";
	return row.payment_intent_id === null ? "unmatched" : "claimed";
};

/** M-Pesa sends absent optional fields as empty strings. */
const blankToNull = (value: string | null): string | null =>
	value === null || value.trim() === "" ? null : value;

const receiptPayerName = (row: PaymentReceiptRow): string | null => {
	const name = [
		row.payer_first_name,
		row.payer_middle_name,
		row.payer_last_name,
	]
		.flatMap((part) => {
			const trimmed = part?.trim() ?? "";
			return trimmed === "" ? [] : [trimmed];
		})
		.join(" ");
	return name === "" ? null : name;
};

/** Every word must appear in the receipt number, account number, payer phone (leading `+` ignored) or a payer name part. */
const receiptMatchesTerm = (row: PaymentReceiptRow, term: string): boolean =>
	term
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
		.every((word) => {
			const phoneWord = word.startsWith("+") ? word.slice(1) : word;
			return (
				includesTerm(row.provider_transaction_id, word) ||
				includesTerm(row.payment_reference, word) ||
				includesTerm(row.payer_phone_number, phoneWord) ||
				includesTerm(row.normalized_payer_phone_number, phoneWord) ||
				includesTerm(row.payer_first_name, word) ||
				includesTerm(row.payer_middle_name, word) ||
				includesTerm(row.payer_last_name, word)
			);
		});

/** SQL narrows by the longest word; {@link receiptMatchesTerm} checks them all. */
const receiptSearchClauses = (term: string): DomainWhere[] => {
	const lead = term
		.trim()
		.split(/\s+/)
		.reduce((longest, word) => (word.length > longest.length ? word : longest));
	const pattern = caseFoldedPattern(lead);
	const phonePattern = caseFoldedPattern(
		lead.startsWith("+") ? lead.slice(1) : lead,
	);
	return [
		{ field: "provider_transaction_id", value: pattern },
		{ field: "payment_reference", value: pattern },
		{ field: "payer_phone_number", value: phonePattern },
		{ field: "normalized_payer_phone_number", value: phonePattern },
		{ field: "payer_first_name", value: pattern },
		{ field: "payer_middle_name", value: pattern },
		{ field: "payer_last_name", value: pattern },
	].map((clause) => ({
		...clause,
		operator: "contains" as const,
		connector: "OR" as const,
	}));
};

const toReceiptSummary = (
	row: PaymentReceiptRow,
	invoiceNumber: string | null,
): ReceiptSummary => ({
	id: row.id,
	match: receiptMatchOf(row),
	provider: row.payment_provider,
	receiptNumber: row.provider_transaction_id,
	accountReference: row.payment_reference,
	amount: row.amount,
	currency: row.currency,
	payerName: receiptPayerName(row),
	payerPhone: row.payer_phone_number,
	payerPhoneMasked: row.payer_phone_number_is_masked,
	paybill: row.receiver_account_id,
	invoiceId:
		row.matched_invoice_id === null
			? null
			: `${INVOICE_ID_PREFIX}${row.matched_invoice_id}`,
	invoiceNumber,
	paymentIntentId:
		row.payment_intent_id === null
			? null
			: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
	transactionId:
		row.transaction_record_id === null
			? null
			: `${TRANSACTION_ID_PREFIX}${row.transaction_record_id}`,
	receivedAt: isoFromUnix(unixFromDate(row.provider_recorded_at)),
	createdAt: isoFromUnix(unixFromDate(row.created_at)),
});

/** One invoice read per page names every matched receipt's invoice. */
const toReceiptSummaries = async (
	ctx: DomainContext,
	rows: PaymentReceiptRow[],
): Promise<ReceiptSummary[]> => {
	const invoiceIds = [
		...new Set(
			rows.flatMap((row) =>
				row.matched_invoice_id === null ? [] : [row.matched_invoice_id],
			),
		),
	];
	const invoices =
		invoiceIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "invoices",
					where: [{ field: "id", value: invoiceIds, operator: "in" }],
					limit: invoiceIds.length,
				});
	// SAFETY: `invoices` columns per the Senly schema (see {@link InvoiceNumberRow}).
	const numbers = new Map(
		(invoices as InvoiceNumberRow[]).map((invoice) => [
			invoice.id,
			invoice.number,
		]),
	);
	return rows.map((row) =>
		toReceiptSummary(
			row,
			row.matched_invoice_id === null
				? null
				: (numbers.get(row.matched_invoice_id) ?? null),
		),
	);
};

/** Receipts have no SDK list, so the lane pages rows newest first by their uuidv7 id. */
export const readReceipts = async (
	ctx: DomainContext,
	query: ReceiptListQuery,
): Promise<ReceiptList> => {
	const { direction, bound: start } = cursorWindow(query, "");
	const filters =
		query.match === undefined ? [] : RECEIPT_MATCH_WHERE[query.match];
	const term = query.search;
	const or = term === undefined ? [] : receiptSearchClauses(term);
	const batch = term === undefined ? query.limit + 1 : SEARCH_SCAN_BATCH;

	let bound = start;
	const kept: PaymentReceiptRow[] = [];
	for (;;) {
		const and = [...filters];
		if (bound !== null) and.push(pastBound(direction, bound));

		const page = await ctx.adapter.findMany({
			model: "payment_receipts",
			where: [...and, ...or],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: `payment_receipts` columns per the Senly schema (see {@link PaymentReceiptRow}).
		const rows = page as PaymentReceiptRow[];

		for (const row of rows) {
			if (term === undefined || receiptMatchesTerm(row, term)) kept.push(row);
		}

		if (term === undefined || kept.length > query.limit) break;
		if (rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, direction);
	return {
		data: await toReceiptSummaries(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

/** The customer comes from the matched invoice, else from the claiming payment intent. */
export const readReceiptDetail = async (
	ctx: DomainContext,
	receiptId: string,
): Promise<ReceiptDetail> => {
	if (!receiptIdSchema.safeParse(receiptId).success) {
		throw new StudioDomainError(
			"unknown_receipt",
			`"${receiptId}" is not a receipt id.`,
		);
	}

	const [found] = await ctx.adapter.findMany({
		model: "payment_receipts",
		where: [{ field: "id", value: receiptId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_receipt",
			`no receipt "${receiptId}" on this instance.`,
		);
	}
	// SAFETY: `payment_receipts` columns per the Senly schema (see {@link PaymentReceiptRow}).
	const row = found as PaymentReceiptRow;

	const invoice =
		row.matched_invoice_id === null
			? null
			: await ctx.internalAdapter.findInvoiceById(row.matched_invoice_id);
	const intent =
		invoice === null && row.payment_intent_id !== null
			? await ctx.internalAdapter.findPaymentIntentById(
					`${INTENT_ID_PREFIX}${row.payment_intent_id}`,
				)
			: null;
	const customerId = invoice?.customer_id ?? intent?.customer_id ?? null;
	const customerName =
		customerId === null ? null : await readCustomerName(ctx, customerId);

	return {
		receipt: {
			...toReceiptSummary(row, invoice?.number ?? null),
			receiverReference: blankToNull(row.receiver_reference),
			externalReference: blankToNull(row.external_reference),
			balanceAfter: blankToNull(row.account_balance_snapshot),
			providerTime: row.provider_transaction_time,
			customerId,
			customerName,
			updatedAt: isoFromUnix(unixFromDate(row.updated_at)),
		},
		rawPayload: row.raw_payload,
	};
};

const PAYMENT_METHOD_ID_PREFIX = "pm_";

/** Mirrors {@link paymentMethodStateOf}; `attached` includes the default method, and only `deleted` lists deleted rows. */
const PAYMENT_METHOD_STATE_WHERE: Record<PaymentMethodState, DomainWhere[]> = {
	default: [
		{ field: "deleted", value: false },
		{ field: "is_default", value: true },
	],
	attached: [
		{ field: "deleted", value: false },
		{ field: "customer_id", value: null, operator: "ne" },
	],
	detached: [
		{ field: "deleted", value: false },
		{ field: "customer_id", value: null },
	],
	deleted: [{ field: "deleted", value: true }],
};

const LIVE_PAYMENT_METHODS: DomainWhere[] = [
	{ field: "deleted", value: false },
];

const paymentMethodStateOf = (
	row: Pick<PaymentMethodRow, "deleted" | "customer_id" | "is_default">,
): PaymentMethodState => {
	if (row.deleted) return "deleted";
	if (row.customer_id === null) return "detached";
	return row.is_default ? "default" : "attached";
};

/**
 * The local part of a Kenyan number, so `0712…`, `712…`, `254712…` and `+254712…` search alike.
 * A term without digits is matched as typed, case-folded.
 */
const phoneSearchKey = (term: string): string => {
	const digits = term.replace(/\D/g, "");
	if (digits === "") return term.trim().toLowerCase();
	const local = digits.startsWith("254")
		? digits.slice("254".length)
		: digits.startsWith("0")
			? digits.slice(1)
			: digits;
	return local === "" ? digits : local;
};

const isoFromDate = (date: Date | null): string | null =>
	date === null ? null : isoFromUnix(unixFromDate(date));

const toPaymentMethodSummary = (
	row: PaymentMethodRow,
	customerName: string | null,
): PaymentMethodSummary => ({
	id: `${PAYMENT_METHOD_ID_PREFIX}${row.id}`,
	state: paymentMethodStateOf(row),
	provider: row.payment_provider,
	phoneNumber: row.phone_number,
	customerId:
		row.customer_id === null ? null : `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
	customerName,
	lastUsedAt: isoFromDate(row.last_used_at),
	createdAt: isoFromUnix(unixFromDate(row.created_at)),
});

/** One customer read per page names every attached method's customer. */
const toPaymentMethodSummaries = async (
	ctx: DomainContext,
	rows: PaymentMethodRow[],
): Promise<PaymentMethodSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		rows.flatMap((row) =>
			row.customer_id === null
				? []
				: [`${CUSTOMER_ID_PREFIX}${row.customer_id}`],
		),
	);
	return rows.map((row) =>
		toPaymentMethodSummary(
			row,
			row.customer_id === null
				? null
				: (names.get(`${CUSTOMER_ID_PREFIX}${row.customer_id}`) ?? null),
		),
	);
};

/** The SDK list cannot search or list deleted methods, so the lane pages rows newest first by their uuidv7 id. */
export const readPaymentMethods = async (
	ctx: DomainContext,
	query: PaymentMethodListQuery,
): Promise<PaymentMethodList> => {
	const { direction, bound: start } = cursorWindow(
		query,
		PAYMENT_METHOD_ID_PREFIX,
	);
	const filters = [
		...(query.state === undefined
			? LIVE_PAYMENT_METHODS
			: PAYMENT_METHOD_STATE_WHERE[query.state]),
	];
	if (query.customer !== undefined) {
		filters.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	const key =
		query.search === undefined ? undefined : phoneSearchKey(query.search);
	// SQL narrows (see {@link caseFoldedPattern}); {@link includesTerm} decides.
	if (key !== undefined) {
		filters.push({
			field: "phone_number",
			value: caseFoldedPattern(key),
			operator: "contains",
		});
	}
	const batch = key === undefined ? query.limit + 1 : SEARCH_SCAN_BATCH;

	let bound = start;
	const kept: PaymentMethodRow[] = [];
	for (;;) {
		const page = await ctx.adapter.findMany({
			model: "payment_methods",
			where:
				bound === null ? filters : [...filters, pastBound(direction, bound)],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: `payment_methods` columns per the Senly schema (see {@link PaymentMethodRow}).
		const rows = page as PaymentMethodRow[];

		for (const row of rows) {
			if (key === undefined || includesTerm(row.phone_number, key)) {
				kept.push(row);
			}
		}

		if (key === undefined || kept.length > query.limit) break;
		if (rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, direction);
	return {
		data: await toPaymentMethodSummaries(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

/** Every status but the two that end a subscription for good. */
const LIVE_SUBSCRIPTION_STATUSES = subscriptionStatusSchema.options.filter(
	(status) => status !== "CANCELED" && status !== "INCOMPLETE_EXPIRED",
);

const UNSETTLED_INVOICE_STATUSES: InvoiceStatus[] = ["DRAFT", "OPEN"];

const readSubscriptionsCharging = async (
	ctx: DomainContext,
	physicalId: string,
): Promise<PaymentMethodDetail["subscriptions"]> => {
	const found = await ctx.adapter.findMany({
		model: "subscriptions",
		where: [
			{ field: "payment_method_id", value: physicalId },
			{ field: "status", value: LIVE_SUBSCRIPTION_STATUSES, operator: "in" },
		],
		limit: DETAIL_RELATED_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});
	// SAFETY: `subscriptions` columns per the Senly schema (see {@link SubscriptionChargeRow}).
	const rows = found as SubscriptionChargeRow[];
	const planNames = await readPlanNames(
		ctx,
		rows.map((row) => row.id),
	);
	return rows.map((row) => ({
		id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
		status: row.status,
		productName: planNames.get(row.id) ?? null,
		currentPeriodEnd: isoFromDate(row.current_period_end),
	}));
};

const readInvoicesCharging = async (
	ctx: DomainContext,
	physicalId: string,
): Promise<PaymentMethodDetail["invoices"]> => {
	const found = await ctx.adapter.findMany({
		model: "invoices",
		where: [
			{ field: "payment_method_id", value: physicalId },
			{ field: "status", value: UNSETTLED_INVOICE_STATUSES, operator: "in" },
		],
		limit: DETAIL_RELATED_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});
	// SAFETY: `invoices` columns per the Senly schema (see {@link InvoiceChargeRow}).
	return (found as InvoiceChargeRow[]).map((row) => ({
		id: `${INVOICE_ID_PREFIX}${row.id}`,
		number: row.number,
		status: row.status,
		amountDue: row.amount_due,
		currency: row.currency,
		dueDate: isoFromDate(row.due_date),
	}));
};

/** Reads the row directly, so a deleted method still opens. */
export const readPaymentMethodDetail = async (
	ctx: DomainContext,
	paymentMethodId: string,
): Promise<PaymentMethodDetail> => {
	if (!paymentMethodIdSchema.safeParse(paymentMethodId).success) {
		throw new StudioDomainError(
			"unknown_payment_method",
			`"${paymentMethodId}" is not a payment method id.`,
		);
	}

	const physicalId = paymentMethodId.slice(PAYMENT_METHOD_ID_PREFIX.length);
	const [found] = await ctx.adapter.findMany({
		model: "payment_methods",
		where: [{ field: "id", value: physicalId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_payment_method",
			`no payment method "${paymentMethodId}" on this instance.`,
		);
	}
	// SAFETY: `payment_methods` columns per the Senly schema (see {@link PaymentMethodRow}).
	const row = found as PaymentMethodRow;

	const [customerName, subscriptions, invoices, events] = await Promise.all([
		row.customer_id === null
			? null
			: readCustomerName(ctx, `${CUSTOMER_ID_PREFIX}${row.customer_id}`),
		readSubscriptionsCharging(ctx, row.id),
		readInvoicesCharging(ctx, row.id),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "payment_method",
			object_id: row.id,
		}),
	]);

	return {
		paymentMethod: {
			...toPaymentMethodSummary(row, customerName),
			metadata: row.metadata ?? null,
			deletedAt: isoFromDate(row.deleted_at),
			updatedAt: isoFromDate(row.updated_at),
		},
		subscriptions,
		invoices,
		events: events.data.map(toEventSummary),
	};
};

/** The default first, then the newest; two reads so the default survives the cap. */
const readCustomerPaymentMethods = async (
	ctx: DomainContext,
	customerUuid: string,
): Promise<CustomerDetail["paymentMethods"]> => {
	const owned: DomainWhere[] = [
		{ field: "customer_id", value: customerUuid },
		...LIVE_PAYMENT_METHODS,
	];
	const [defaults, newest] = await Promise.all([
		ctx.adapter.findMany({
			model: "payment_methods",
			where: [...owned, { field: "is_default", value: true }],
			limit: 1,
		}),
		ctx.adapter.findMany({
			model: "payment_methods",
			where: owned,
			limit: CUSTOMER_DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
	]);
	// SAFETY: `payment_methods` columns per the Senly schema (see {@link PaymentMethodRow}).
	const [first] = defaults as PaymentMethodRow[];
	const rows = [
		...(first === undefined ? [] : [first]),
		...(newest as PaymentMethodRow[]).filter((row) => row.id !== first?.id),
	].slice(0, CUSTOMER_DETAIL_RELATED_LIMIT);
	return rows.map((row) => ({
		id: `${PAYMENT_METHOD_ID_PREFIX}${row.id}`,
		phoneNumber: row.phone_number,
		provider: row.payment_provider,
		isDefault: row.is_default,
		lastUsedAt: isoFromDate(row.last_used_at),
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	}));
};

const BENEFIT_ID_PREFIX = "ben_";
const BENEFIT_GRANT_ID_PREFIX = "bgr_";
const BENEFIT_FULFILLMENT_ID_PREFIX = "bfl_";
const BENEFIT_FILE_ID_PREFIX = "bfi_";
const LICENSE_KEY_ID_PREFIX = "lk_";

const LIVE_BENEFITS: DomainWhere[] = [{ field: "deleted", value: false }];

/** Mirrors {@link benefitStateOf}; only `deleted` lists deleted rows. */
const BENEFIT_STATE_WHERE: Record<BenefitState, DomainWhere[]> = {
	active: [...LIVE_BENEFITS, { field: "active", value: true }],
	inactive: [...LIVE_BENEFITS, { field: "active", value: false }],
	deleted: [{ field: "deleted", value: true }],
};

const benefitStateOf = (
	row: Pick<BenefitRow, "deleted" | "active">,
): BenefitState => {
	if (row.deleted) return "deleted";
	return row.active ? "active" : "inactive";
};

/** The only types Discord, GitHub or Slack deliver; local types never get a fulfillment row. */
const DELIVERED_BENEFIT_TYPES: BenefitType[] = [
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
];

const FULFILLMENT_SEVERITY: Record<BenefitFulfillmentStatus, number> = {
	DELIVERED: 0,
	PENDING: 1,
	FAILED: 2,
};

/** A grant's delivery reads as its worst: FAILED, then PENDING, then DELIVERED. */
const worseFulfillment = (
	current: BenefitFulfillmentStatus | null,
	next: BenefitFulfillmentStatus,
): BenefitFulfillmentStatus =>
	current === null || FULFILLMENT_SEVERITY[next] > FULFILLMENT_SEVERITY[current]
		? next
		: current;

/** A GRANTED grant of a delivered type with no delivery row yet reads PENDING, as the customer portal shows it. */
const grantFulfillment = (
	grantStatus: string,
	delivered: boolean,
	worst: BenefitFulfillmentStatus | null,
): BenefitFulfillmentStatus | null =>
	worst ?? (delivered && grantStatus === "GRANTED" ? "PENDING" : null);

/** Every grant's worst delivery in one read; a grant without deliveries maps to null. */
const readWorstFulfillments = async (
	ctx: DomainContext,
	grantIds: string[],
): Promise<Map<string, BenefitFulfillmentStatus | null>> => {
	const worst = new Map<string, BenefitFulfillmentStatus | null>(
		grantIds.map((id) => [id, null]),
	);
	if (grantIds.length === 0) return worst;
	const found = await ctx.adapter.findMany({
		model: "benefit_fulfillments",
		where: [{ field: "benefit_grant_id", value: grantIds, operator: "in" }],
		limit: UNCAPPED,
	});
	// SAFETY: `benefit_fulfillments` columns per the Senly schema (see {@link BenefitFulfillmentRow}).
	for (const row of found as BenefitFulfillmentRow[]) {
		worst.set(
			row.benefit_grant_id,
			worseFulfillment(
				worst.get(row.benefit_grant_id) ?? null,
				row.status as BenefitFulfillmentStatus,
			),
		);
	}
	return worst;
};

/** Deleted benefits included, since their grants and links outlive them. */
const readBenefitsById = async (
	ctx: DomainContext,
	benefitIds: string[],
): Promise<Map<string, BenefitRow>> => {
	const unique = [...new Set(benefitIds)];
	if (unique.length === 0) return new Map();
	const found = await ctx.adapter.findMany({
		model: "benefits",
		where: [{ field: "id", value: unique, operator: "in" }],
		limit: unique.length,
	});
	// SAFETY: `benefits` columns per the Senly schema (see {@link BenefitRow}).
	return new Map((found as BenefitRow[]).map((row) => [row.id, row]));
};

/** Live products per benefit in the order they were attached; a soft-deleted product keeps its link, so it is left out here. */
const readBenefitProducts = async (
	ctx: DomainContext,
	benefitIds: string[],
): Promise<Map<string, ProductRow[]>> => {
	const linked = new Map(benefitIds.map((id) => [id, [] as ProductRow[]]));
	if (benefitIds.length === 0) return linked;
	const found = await ctx.adapter.findMany({
		model: "product_benefits",
		where: [{ field: "benefit_id", value: benefitIds, operator: "in" }],
		limit: UNCAPPED,
		sortBy: { field: "id", direction: "asc" },
	});
	// SAFETY: `product_benefits` columns per the Senly schema (see {@link ProductBenefitRow}).
	const links = found as ProductBenefitRow[];
	const productIds = [...new Set(links.map((link) => link.product_id))];
	const products =
		productIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "products",
					where: [
						{ field: "id", value: productIds, operator: "in" },
						{ field: "deleted", value: false },
					],
					limit: productIds.length,
				});
	// SAFETY: `products` columns per the Senly schema (see {@link ProductRow}).
	const live = new Map(
		(products as ProductRow[]).map((product) => [product.id, product]),
	);
	for (const link of links) {
		const product = live.get(link.product_id);
		if (product !== undefined) linked.get(link.benefit_id)?.push(product);
	}
	return linked;
};

/** `GRANTED` grants per benefit on the page: one grouped count. */
const readGrantedCounts = async (
	ctx: DomainContext,
	benefitIds: string[],
): Promise<Map<string, number>> => {
	if (benefitIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "benefit_grants",
		groupBy: "benefit_id",
		where: [
			{ field: "benefit_id", value: benefitIds, operator: "in" },
			{ field: "status", value: "GRANTED" },
		],
	});
	return new Map(groups.map((group) => [String(group.key), group.count]));
};

const toBenefitSummary = (
	row: BenefitRow,
	productCount: number,
	grantedCount: number,
): BenefitSummary => ({
	id: `${BENEFIT_ID_PREFIX}${row.id}`,
	name: row.name,
	slug: row.slug,
	type: row.type as BenefitType,
	state: benefitStateOf(row),
	description: row.description,
	productCount,
	grantedCount,
	createdAt: isoFromUnix(unixFromDate(row.created_at)),
});

const toBenefitSummaries = async (
	ctx: DomainContext,
	rows: BenefitRow[],
): Promise<BenefitSummary[]> => {
	const ids = rows.map((row) => row.id);
	const [products, granted] = await Promise.all([
		readBenefitProducts(ctx, ids),
		readGrantedCounts(ctx, ids),
	]);
	return rows.map((row) =>
		toBenefitSummary(
			row,
			products.get(row.id)?.length ?? 0,
			granted.get(row.id) ?? 0,
		),
	);
};

/** The SDK list cannot search or list deleted benefits, so the lane pages rows newest first by their uuidv7 id. */
export const readBenefits = async (
	ctx: DomainContext,
	query: BenefitListQuery,
): Promise<BenefitList> => {
	const { direction, bound: start } = cursorWindow(query, BENEFIT_ID_PREFIX);
	const filters = [
		...(query.state === undefined
			? LIVE_BENEFITS
			: BENEFIT_STATE_WHERE[query.state]),
	];
	if (query.type !== undefined) {
		filters.push({ field: "type", value: query.type });
	}
	const term = query.search?.toLowerCase();
	// SQL narrows (see {@link caseFoldedPattern}); {@link includesTerm} decides.
	const or: DomainWhere[] =
		term === undefined
			? []
			: ["name", "slug"].map((field) => ({
					field,
					value: caseFoldedPattern(term),
					operator: "contains" as const,
					connector: "OR" as const,
				}));
	const batch = term === undefined ? query.limit + 1 : SEARCH_SCAN_BATCH;

	let bound = start;
	const kept: BenefitRow[] = [];
	for (;;) {
		const and =
			bound === null ? filters : [...filters, pastBound(direction, bound)];
		const page = await ctx.adapter.findMany({
			model: "benefits",
			where: [...and, ...or],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: `benefits` columns per the Senly schema (see {@link BenefitRow}).
		const rows = page as BenefitRow[];

		for (const row of rows) {
			if (
				term === undefined ||
				includesTerm(row.name, term) ||
				includesTerm(row.slug, term)
			) {
				kept.push(row);
			}
		}

		if (term === undefined || kept.length > query.limit) break;
		if (rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, direction);
	return {
		data: await toBenefitSummaries(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

type GrantLookups = {
	benefits: ReadonlyMap<string, BenefitRow>;
	customerNames: ReadonlyMap<string, string | null>;
	fulfillments: ReadonlyMap<string, BenefitFulfillmentStatus | null>;
};

/** One read each for the grants' benefits, customers and deliveries; `known` skips what the caller already holds. */
const readGrantLookups = async (
	ctx: DomainContext,
	rows: BenefitGrantRow[],
	known: Partial<Pick<GrantLookups, "benefits" | "fulfillments">> = {},
): Promise<GrantLookups> => {
	const [benefits, customerNames, fulfillments] = await Promise.all([
		known.benefits ??
			readBenefitsById(
				ctx,
				rows.map((row) => row.benefit_id),
			),
		readCustomerNames(
			ctx,
			rows.map((row) => `${CUSTOMER_ID_PREFIX}${row.customer_id}`),
		),
		known.fulfillments ??
			readWorstFulfillments(
				ctx,
				rows.map((row) => row.id),
			),
	]);
	return { benefits, customerNames, fulfillments };
};

const toBenefitGrantSummary = (
	row: BenefitGrantRow,
	lookups: GrantLookups,
): BenefitGrantSummary => {
	const benefit = lookups.benefits.get(row.benefit_id);
	// `benefit_grants.benefit_id` restricts deletes and benefits are only soft-deleted, so the row exists.
	if (benefit === undefined) {
		throw new Error(
			`benefit grant ${row.id} names benefit ${row.benefit_id}, which has no row`,
		);
	}
	return {
		id: `${BENEFIT_GRANT_ID_PREFIX}${row.id}`,
		status: row.status as BenefitGrantSummary["status"],
		benefitId: `${BENEFIT_ID_PREFIX}${row.benefit_id}`,
		benefitName: benefit.name,
		benefitType: benefit.type as BenefitType,
		customerId: `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
		customerName:
			lookups.customerNames.get(`${CUSTOMER_ID_PREFIX}${row.customer_id}`) ??
			null,
		subscriptionId:
			row.subscription_id === null
				? null
				: `${SUBSCRIPTION_ID_PREFIX}${row.subscription_id}`,
		paymentIntentId:
			row.payment_intent_id === null
				? null
				: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
		fulfillmentStatus: grantFulfillment(
			row.status,
			DELIVERED_BENEFIT_TYPES.includes(benefit.type as BenefitType),
			lookups.fulfillments.get(row.id) ?? null,
		),
		grantedAt: isoFromDate(row.granted_at),
		revokedAt: isoFromDate(row.revoked_at),
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	};
};

const toBenefitGrantSummaries = async (
	ctx: DomainContext,
	rows: BenefitGrantRow[],
	known: Partial<Pick<GrantLookups, "benefits" | "fulfillments">> = {},
): Promise<BenefitGrantSummary[]> => {
	const lookups = await readGrantLookups(ctx, rows, known);
	return rows.map((row) => toBenefitGrantSummary(row, lookups));
};

/** Bare ids of every benefit, deleted ones included, whose grants can have deliveries. */
const readDeliveredBenefitIds = async (
	ctx: DomainContext,
): Promise<string[]> => {
	const found = await ctx.adapter.findMany({
		model: "benefits",
		where: [{ field: "type", value: DELIVERED_BENEFIT_TYPES, operator: "in" }],
		limit: UNCAPPED,
	});
	return found.flatMap((row) => (row.id === undefined ? [] : [row.id]));
};

/**
 * Grants have no SDK list, so the lane pages rows newest first by their uuidv7 id.
 * The delivery filter is derived per grant, so it scans in batches until a page fills.
 */
export const readBenefitGrants = async (
	ctx: DomainContext,
	query: BenefitGrantListQuery,
): Promise<BenefitGrantList> => {
	const { direction, bound: start } = cursorWindow(
		query,
		BENEFIT_GRANT_ID_PREFIX,
	);
	const filters: DomainWhere[] = [];
	if (query.status !== undefined) {
		filters.push({ field: "status", value: query.status });
	}
	if (query.benefit !== undefined) {
		filters.push({
			field: "benefit_id",
			value: query.benefit.slice(BENEFIT_ID_PREFIX.length),
		});
	}
	if (query.customer !== undefined) {
		filters.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	const wanted = query.fulfillment;
	if (wanted !== undefined) {
		const delivered = await readDeliveredBenefitIds(ctx);
		if (delivered.length === 0) return { data: [], hasMore: false };
		filters.push({ field: "benefit_id", value: delivered, operator: "in" });
	}
	const batch = wanted === undefined ? query.limit + 1 : SEARCH_SCAN_BATCH;

	let bound = start;
	const kept: BenefitGrantRow[] = [];
	const fulfillments = new Map<string, BenefitFulfillmentStatus | null>();
	for (;;) {
		const page = await ctx.adapter.findMany({
			model: "benefit_grants",
			where:
				bound === null ? filters : [...filters, pastBound(direction, bound)],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: `benefit_grants` columns per the Senly schema (see {@link BenefitGrantRow}).
		const rows = page as BenefitGrantRow[];

		if (wanted === undefined) {
			kept.push(...rows);
			break;
		}
		const worst = await readWorstFulfillments(
			ctx,
			rows.map((row) => row.id),
		);
		for (const row of rows) {
			// The benefit filter above already keeps delivered types only.
			const status = grantFulfillment(
				row.status,
				true,
				worst.get(row.id) ?? null,
			);
			if (status === wanted) {
				kept.push(row);
				fulfillments.set(row.id, wanted);
			}
		}

		if (kept.length > query.limit || rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, direction);
	return {
		data: await toBenefitGrantSummaries(
			ctx,
			cut.rows,
			wanted === undefined ? {} : { fulfillments },
		),
		hasMore: cut.hasMore,
	};
};

/** Reads the row directly, so a deleted benefit still opens. */
export const readBenefitDetail = async (
	ctx: DomainContext,
	benefitId: string,
): Promise<BenefitDetail> => {
	if (!benefitIdSchema.safeParse(benefitId).success) {
		throw new StudioDomainError(
			"unknown_benefit",
			`"${benefitId}" is not a benefit id.`,
		);
	}

	const physicalId = benefitId.slice(BENEFIT_ID_PREFIX.length);
	const [found] = await ctx.adapter.findMany({
		model: "benefits",
		where: [{ field: "id", value: physicalId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_benefit",
			`no benefit "${benefitId}" on this instance.`,
		);
	}
	// SAFETY: `benefits` columns per the Senly schema (see {@link BenefitRow}).
	const row = found as BenefitRow;

	const ofBenefit: DomainWhere[] = [{ field: "benefit_id", value: row.id }];
	const [products, groups, grantRows, fileRows, events] = await Promise.all([
		readBenefitProducts(ctx, [row.id]),
		ctx.adapter.countBy({
			model: "benefit_grants",
			groupBy: "status",
			where: ofBenefit,
		}),
		ctx.adapter.findMany({
			model: "benefit_grants",
			where: ofBenefit,
			limit: DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
		row.type === "FILE_DOWNLOADS"
			? ctx.adapter.findMany({
					model: "benefit_files",
					where: ofBenefit,
					limit: UNCAPPED,
					sortBy: { field: "created_at", direction: "asc" },
				})
			: [],
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "benefit",
			object_id: row.id,
		}),
	]);

	const grantCounts: BenefitDetail["grantCounts"] = {
		PENDING: 0,
		GRANTED: 0,
		FAILED: 0,
		REVOKED: 0,
	};
	for (const group of groups) {
		const status = benefitGrantStatusSchema.safeParse(group.key);
		if (status.success) grantCounts[status.data] = group.count;
	}
	const linked = products.get(row.id) ?? [];

	return {
		benefit: {
			...toBenefitSummary(row, linked.length, grantCounts.GRANTED),
			properties: row.properties,
			metadata: row.metadata ?? null,
			updatedAt: isoFromDate(row.updated_at),
			deletedAt: isoFromDate(row.deleted_at),
		},
		products: linked.map((product) => ({
			id: `${PRODUCT_ID_PREFIX}${product.id}`,
			name: product.name,
			active: product.active,
		})),
		grantCounts,
		// SAFETY: `benefit_grants` columns per the Senly schema (see {@link BenefitGrantRow}).
		grants: await toBenefitGrantSummaries(ctx, grantRows as BenefitGrantRow[], {
			benefits: new Map([[row.id, row]]),
		}),
		// SAFETY: `benefit_files` columns per the Senly schema (see {@link BenefitFileRow}).
		files: (fileRows as BenefitFileRow[]).map((file) => ({
			id: `${BENEFIT_FILE_ID_PREFIX}${file.id}`,
			filename: file.filename,
			size: Number(file.size),
			contentType: file.content_type,
			createdAt: isoFromUnix(unixFromDate(file.created_at)),
		})),
		events: events.data.map(toEventSummary),
	};
};

/** The grant's own events, newest first; delivery history lives on the deliveries themselves. */
const readGrantEvents = async (
	ctx: DomainContext,
	grantId: string,
): Promise<EventSummary[]> => {
	const found = await ctx.adapter.findMany({
		model: "events",
		where: [
			{ field: "object_type", value: "benefit_grant" },
			{ field: "object_id", value: grantId },
		],
		limit: DETAIL_RELATED_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});
	// SAFETY: `events` columns per the Senly schema (see {@link EventRow}).
	return (found as EventRow[]).map((event) => ({
		id: `${EVENT_ID_PREFIX}${event.id}`,
		type: event.type,
		objectType: event.object_type,
		objectId: event.object_id,
		deliveryCount: event.delivery_count,
		lastDeliveryStatus: event.last_delivery_status,
		successfulDeliveries: event.successful_deliveries,
		failedDeliveries: event.failed_deliveries,
		// Whole seconds, like {@link toEventSummary}, so a timeline does not depend on the read path.
		createdAt: isoFromUnix(unixFromDate(event.created_at)),
	}));
};

/** License keys answer their masked display key only; the raw key never leaves the instance. */
export const readBenefitGrantDetail = async (
	ctx: DomainContext,
	grantId: string,
): Promise<BenefitGrantDetail> => {
	if (!benefitGrantIdSchema.safeParse(grantId).success) {
		throw new StudioDomainError(
			"unknown_benefit_grant",
			`"${grantId}" is not a benefit grant id.`,
		);
	}

	const physicalId = grantId.slice(BENEFIT_GRANT_ID_PREFIX.length);
	const [found] = await ctx.adapter.findMany({
		model: "benefit_grants",
		where: [{ field: "id", value: physicalId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_benefit_grant",
			`no benefit grant "${grantId}" on this instance.`,
		);
	}
	// SAFETY: `benefit_grants` columns per the Senly schema (see {@link BenefitGrantRow}).
	const row = found as BenefitGrantRow;

	const ofGrant: DomainWhere[] = [{ field: "benefit_grant_id", value: row.id }];
	const [fulfillmentRows, keyRows] = await Promise.all([
		ctx.adapter.findMany({
			model: "benefit_fulfillments",
			where: ofGrant,
			limit: UNCAPPED,
			sortBy: { field: "created_at", direction: "asc" },
		}),
		ctx.adapter.findMany({
			model: "license_keys",
			where: ofGrant,
			limit: UNCAPPED,
			sortBy: { field: "created_at", direction: "desc" },
		}),
	]);
	// SAFETY: `benefit_fulfillments` columns per the Senly schema (see {@link BenefitFulfillmentRow}).
	const fulfillments = fulfillmentRows as BenefitFulfillmentRow[];

	const [lookups, events] = await Promise.all([
		readGrantLookups(ctx, [row], {
			fulfillments: new Map([
				[
					row.id,
					fulfillments.reduce<BenefitFulfillmentStatus | null>(
						(worst, fulfillment) =>
							worseFulfillment(
								worst,
								fulfillment.status as BenefitFulfillmentStatus,
							),
						null,
					),
				],
			]),
		}),
		readGrantEvents(ctx, row.id),
	]);

	return {
		grant: {
			...toBenefitGrantSummary(row, lookups),
			error: row.error,
			properties: row.properties,
			updatedAt: isoFromDate(row.updated_at),
		},
		fulfillments: fulfillments.map((fulfillment) => ({
			id: `${BENEFIT_FULFILLMENT_ID_PREFIX}${fulfillment.id}`,
			provider: fulfillment.provider,
			status: fulfillment.status as BenefitFulfillmentStatus,
			attempts: fulfillment.attempts,
			lastError: fulfillment.last_error,
			externalRef: fulfillment.external_ref,
			deliveredAt: isoFromDate(fulfillment.delivered_at),
			createdAt: isoFromUnix(unixFromDate(fulfillment.created_at)),
			updatedAt: isoFromDate(fulfillment.updated_at),
		})),
		// SAFETY: `license_keys` columns per the Senly schema (see {@link LicenseKeyRow}).
		licenseKeys: (keyRows as LicenseKeyRow[]).map((key) => ({
			id: `${LICENSE_KEY_ID_PREFIX}${key.id}`,
			displayKey: key.display_key,
			status: key.status,
			expiresAt: isoFromDate(key.expires_at),
			createdAt: isoFromUnix(unixFromDate(key.created_at)),
		})),
		events,
	};
};

/** Newest first, capped like the customer page's other cards. */
const readCustomerBenefitGrants = async (
	ctx: DomainContext,
	customerUuid: string,
): Promise<CustomerDetail["benefitGrants"]> => {
	const found = await ctx.adapter.findMany({
		model: "benefit_grants",
		where: [{ field: "customer_id", value: customerUuid }],
		limit: CUSTOMER_DETAIL_RELATED_LIMIT,
		sortBy: { field: "id", direction: "desc" },
	});
	// SAFETY: `benefit_grants` columns per the Senly schema (see {@link BenefitGrantRow}).
	return toBenefitGrantSummaries(ctx, found as BenefitGrantRow[]);
};

/** Live benefits attached to the product, in the order they were attached. */
const readProductBenefits = async (
	ctx: DomainContext,
	productUuid: string,
): Promise<ProductDetail["benefits"]> => {
	const found = await ctx.adapter.findMany({
		model: "product_benefits",
		where: [{ field: "product_id", value: productUuid }],
		limit: UNCAPPED,
		sortBy: { field: "id", direction: "asc" },
	});
	// SAFETY: `product_benefits` columns per the Senly schema (see {@link ProductBenefitRow}).
	const links = found as ProductBenefitRow[];
	const benefits = await readBenefitsById(
		ctx,
		links.map((link) => link.benefit_id),
	);
	return links.flatMap((link) => {
		const benefit = benefits.get(link.benefit_id);
		return benefit === undefined || benefit.deleted
			? []
			: [
					{
						id: `${BENEFIT_ID_PREFIX}${benefit.id}`,
						name: benefit.name,
						type: benefit.type as BenefitType,
						state: benefitStateOf(benefit),
					},
				];
	});
};

export const readEvents = async (
	ctx: DomainContext,
	query: EventListQuery,
): Promise<EventList> => {
	const where: {
		type?: string;
		object_type?: string;
		object_id?: string;
	} = {};
	if (query.type !== undefined) where.type = query.type;
	if (query.objectType !== undefined) where.object_type = query.objectType;
	if (query.objectId !== undefined) where.object_id = query.objectId;

	const page = await ctx.internalAdapter.listEvents(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: page.data.map(toEventSummary),
		hasMore: page.has_more,
	};
};

/** Deliveries are unpaged because their count is bounded by the instance's endpoints. */
export const readEventDetail = async (
	ctx: DomainContext,
	eventId: string,
): Promise<EventDetail> => {
	if (!eventIdSchema.safeParse(eventId).success) {
		throw new StudioDomainError(
			"unknown_event",
			`"${eventId}" is not an event id.`,
		);
	}

	const event = await ctx.internalAdapter.findEventById(eventId);
	if (event === null) {
		throw new StudioDomainError(
			"unknown_event",
			`no event "${eventId}" on this instance.`,
		);
	}

	const physicalId = event.id.slice(EVENT_ID_PREFIX.length);
	const deliveries =
		await ctx.internalAdapter.findWebhookDeliveriesByEvent(physicalId);

	return {
		event: {
			...toEventSummary(event),
			data: event.data,
			apiVersion: event.api_version,
			idempotencyKey: event.idempotency_key,
			requestId: event.request_id,
			lastDeliveredAt:
				event.last_delivered_at === null
					? null
					: isoFromUnix(event.last_delivered_at),
		},
		deliveries: [...deliveries]
			.sort((a, b) => b.created_at - a.created_at)
			.map(toDeliverySummary),
	};
};

const readFailedDeliveryCounts = async (
	ctx: DomainContext,
	endpointIds: string[],
	since: Date,
): Promise<Map<string, number>> => {
	if (endpointIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "webhook_deliveries",
		groupBy: "endpoint_id",
		where: [
			{
				field: "endpoint_id",
				value: endpointIds.map((id) => id.slice(ENDPOINT_ID_PREFIX.length)),
				operator: "in",
			},
			{ field: "status", value: STATUS.failedWebhook },
			{ field: "created_at", value: since, operator: "gte" },
		],
	});
	return new Map(
		groups.map((group) => [
			`${ENDPOINT_ID_PREFIX}${String(group.key)}`,
			group.count,
		]),
	);
};

export const readWebhookEndpoints = async (
	ctx: DomainContext,
	query: WebhookEndpointListQuery,
	now: Date,
): Promise<WebhookEndpointList> => {
	const where: { is_active?: boolean } = {};
	if (query.active !== undefined) where.is_active = query.active;

	const page = await ctx.internalAdapter.listWebhookEndpoints(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	const failed = await readFailedDeliveryCounts(
		ctx,
		page.data.map((endpoint) => endpoint.id),
		new Date(now.getTime() - OVERVIEW_WINDOW_MS),
	);
	return {
		data: page.data.map((endpoint) => ({
			...toEndpointSummary(endpoint),
			enabledEventCount: endpoint.enabled_events.length,
			failedDeliveries24h: failed.get(endpoint.id) ?? 0,
		})),
		hasMore: page.has_more,
	};
};

/** Deliveries page separately through the deliveries list, so this body does not grow with paging. */
export const readWebhookEndpointDetail = async (
	ctx: DomainContext,
	endpointId: string,
): Promise<WebhookEndpointDetail> => {
	if (!webhookEndpointIdSchema.safeParse(endpointId).success) {
		throw new StudioDomainError(
			"unknown_webhook_endpoint",
			`"${endpointId}" is not a webhook endpoint id.`,
		);
	}

	const endpoint =
		await ctx.internalAdapter.findWebhookEndpointById(endpointId);
	if (endpoint === null) {
		throw new StudioDomainError(
			"unknown_webhook_endpoint",
			`no webhook endpoint "${endpointId}" on this instance.`,
		);
	}

	return {
		endpoint: {
			...toEndpointSummary(endpoint),
			enabledEvents: endpoint.enabled_events,
			metadata: endpoint.metadata,
			updatedAt: isoFromUnix(endpoint.updated_at as number),
		},
	};
};

export const readWebhookDeliveries = async (
	ctx: DomainContext,
	query: DeliveryListQuery,
): Promise<DeliveryList> => {
	const where: { endpoint_id?: string; status?: string } = {};
	if (query.endpointId !== undefined) where.endpoint_id = query.endpointId;
	if (query.status !== undefined) where.status = query.status;

	const createdAfter =
		query.createdAfter === undefined ? null : Date.parse(query.createdAfter);
	// Forward pages over-fetch one row: ids are uuidv7, so creation order is id
	// order, and a row past the window proves nothing older belongs to it.
	const forward = query.endingBefore === undefined;
	const pageSize =
		createdAfter !== null && forward ? query.limit + 1 : query.limit;
	const page = await ctx.internalAdapter.listWebhookDeliveries(
		pageSize,
		query.startingAfter,
		query.endingBefore,
		where,
	);
	if (createdAfter === null) {
		return { data: page.data.map(toDeliverySummary), hasMore: page.has_more };
	}
	const kept = page.data.filter(
		(delivery) => delivery.created_at * 1000 >= createdAfter,
	);
	if (!forward) {
		return { data: kept.map(toDeliverySummary), hasMore: page.has_more };
	}
	return {
		data: kept.slice(0, query.limit).map(toDeliverySummary),
		hasMore: kept.length > query.limit,
	};
};

/** Either flank may be null: the event row can be gone, and a soft-deleted endpoint must not 404 its deliveries. */
export const readWebhookDeliveryDetail = async (
	ctx: DomainContext,
	deliveryId: string,
): Promise<WebhookDeliveryDetail> => {
	if (!webhookDeliveryIdSchema.safeParse(deliveryId).success) {
		throw new StudioDomainError(
			"unknown_webhook_delivery",
			`"${deliveryId}" is not a webhook delivery id.`,
		);
	}

	const delivery =
		await ctx.internalAdapter.findWebhookDeliveryById(deliveryId);
	if (delivery === null) {
		throw new StudioDomainError(
			"unknown_webhook_delivery",
			`no webhook delivery "${deliveryId}" on this instance.`,
		);
	}

	const [event, endpoint] = await Promise.all([
		ctx.internalAdapter.findEventById(delivery.event_id),
		ctx.internalAdapter.findWebhookEndpointById(delivery.endpoint_id),
	]);

	return {
		delivery: {
			...toDeliverySummary(delivery),
			responseBody: delivery.response_body,
			error: delivery.error,
			// No headers were stored; an empty record avoids inventing a shape.
			headers: delivery.headers ?? {},
			payload: delivery.payload,
			updatedAt: isoFromUnix(delivery.updated_at as number),
		},
		event: event === null ? null : toEventSummary(event),
		endpoint: endpoint === null ? null : toEndpointSummary(endpoint),
	};
};

export const PRODUCT_ID_PREFIX = "prod_";
export const PRICE_ID_PREFIX = "price_";
const METER_ID_PREFIX = "mtr_";

/** The full count is returned beside them, so the body does not grow with history. */
const ARCHIVED_PRICES_LIMIT = 25;

/** The SDK's price finders skip archived prices; `archived_at` after the epoch matches every archived stamp. */
const ARCHIVED_PRICE: DomainWhere = {
	field: "archived_at",
	value: new Date(0),
	operator: "gt",
};

/** Truncates to whole seconds like the SDK, so a timestamp does not depend on the read path. */
const unixFromDate = (date: Date): number => Math.floor(date.getTime() / 1000);

const productFromRow = (
	row: ProductRow,
	defaultPrice: SdkPrice | null,
): SdkProduct => ({
	id: `${PRODUCT_ID_PREFIX}${row.id}`,
	name: row.name,
	description: row.description,
	type: row.type,
	images: row.images,
	active: row.active,
	metadata: row.metadata,
	marketing_features: row.marketing_features,
	package_dimensions: row.package_dimensions,
	shippable: row.shippable,
	url: row.url,
	default_price: defaultPrice,
	created_at: unixFromDate(row.created_at),
	updated_at: unixFromDate(row.updated_at),
});

const priceFromRow = (row: PriceRow): SdkPrice => ({
	id: `${PRICE_ID_PREFIX}${row.id}`,
	product_id: `${PRODUCT_ID_PREFIX}${row.product_id}`,
	unit_amount: row.unit_amount,
	currency: row.currency,
	type: row.type,
	pricing_model: row.model,
	billing_interval: row.billing_interval,
	billing_interval_count: row.billing_interval_count,
	active: row.active,
	archived_at: row.archived_at === null ? null : unixFromDate(row.archived_at),
	created_at: unixFromDate(row.created_at),
});

/** Active prices per product on the page: one grouped count. Archive sets `active = false`. */
const readPriceCounts = async (
	ctx: DomainContext,
	productIds: string[],
): Promise<Map<string, number>> => {
	if (productIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "prices",
		groupBy: "product_id",
		where: [
			{
				field: "product_id",
				value: productIds.map((id) => id.slice(PRODUCT_ID_PREFIX.length)),
				operator: "in",
			},
			{ field: "active", value: true },
		],
	});
	return new Map(
		groups.map((group) => [
			`${PRODUCT_ID_PREFIX}${String(group.key)}`,
			group.count,
		]),
	);
};

const withPriceCounts = async (
	ctx: DomainContext,
	products: ProductSummary[],
): Promise<ProductListRow[]> => {
	const counts = await readPriceCounts(
		ctx,
		products.map((product) => product.id),
	);
	return products.map((product) => ({
		...product,
		priceCount: counts.get(product.id) ?? 0,
	}));
};

/** `listProducts` filters only by equality, so name search reproduces its contract as {@link searchCustomers} does. */
const searchProducts = async (
	ctx: DomainContext,
	query: ProductListQuery,
	term: string,
): Promise<ProductList> => {
	const lowered = term.toLowerCase();
	const { direction, bound: start } = cursorWindow(query, PRODUCT_ID_PREFIX);
	let bound = start;

	const filters: DomainWhere[] = [
		{ field: "deleted", value: false },
		{ field: "name", value: caseFoldedPattern(term), operator: "contains" },
	];
	if (query.active !== undefined) {
		filters.push({ field: "active", value: query.active });
	}

	const matched: ProductRow[] = [];
	for (;;) {
		const where =
			bound === null ? filters : [...filters, pastBound(direction, bound)];
		const page = await ctx.adapter.findMany({
			model: "products",
			where,
			limit: SEARCH_SCAN_BATCH,
			sortBy: { field: "id", direction },
		});
		// SAFETY: `products` columns per the Senly schema; generated row types erase them (see {@link ProductRow}).
		const rows = page as ProductRow[];
		for (const row of rows) {
			if (includesTerm(row.name, lowered)) matched.push(row);
		}

		if (matched.length > query.limit || rows.length < SEARCH_SCAN_BATCH) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const { rows: pageRows, hasMore } = cursorPage(
		matched,
		query.limit,
		direction,
	);
	const defaultIds = pageRows.flatMap((row) =>
		row.default_price_id === null ? [] : [row.default_price_id],
	);
	const defaults =
		defaultIds.length === 0
			? []
			: await ctx.internalAdapter.findPricesByIds(defaultIds);
	const defaultById = new Map(defaults.map((price) => [price.id, price]));

	return {
		data: await withPriceCounts(
			ctx,
			pageRows.map((row) =>
				toProductSummary(
					productFromRow(
						row,
						row.default_price_id === null
							? null
							: (defaultById.get(`${PRICE_ID_PREFIX}${row.default_price_id}`) ??
									null),
					),
				),
			),
		),
		hasMore,
	};
};

export const readProducts = async (
	ctx: DomainContext,
	query: ProductListQuery,
): Promise<ProductList> => {
	if (query.search !== undefined) {
		return searchProducts(ctx, query, query.search);
	}

	const where = query.active === undefined ? {} : { active: query.active };

	const page = await ctx.internalAdapter.listProducts(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: await withPriceCounts(ctx, page.data.map(toProductSummary)),
		hasMore: page.has_more,
	};
};

/** Null when the jsonb holds another shape, so one bad field does not fail the page. */
const packageDimensionsFrom = (
	value: unknown,
): ProductFull["packageDimensions"] => {
	const parsed = packageDimensionsSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
};

export const readProductDetail = async (
	ctx: DomainContext,
	productId: string,
): Promise<ProductDetail> => {
	if (!productIdSchema.safeParse(productId).success) {
		throw new StudioDomainError(
			"unknown_product",
			`"${productId}" is not a product id.`,
		);
	}

	const physicalId = productId.slice(PRODUCT_ID_PREFIX.length);
	const product = await ctx.internalAdapter.findProductById(physicalId);
	if (product === null) {
		throw new StudioDomainError(
			"unknown_product",
			`no product "${productId}" on this instance.`,
		);
	}

	const archivedWhere: DomainWhere[] = [
		{ field: "product_id", value: physicalId },
		ARCHIVED_PRICE,
	];
	const [
		prices,
		archivedRows,
		archivedPriceCount,
		events,
		productRows,
		benefits,
	] = await Promise.all([
		ctx.internalAdapter.findPricesByProduct(physicalId),
		ctx.adapter.findMany({
			model: "prices",
			where: archivedWhere,
			limit: ARCHIVED_PRICES_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
		ctx.adapter.count({ model: "prices", where: archivedWhere }),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "product",
			object_id: physicalId,
		}),
		// The SDK's product response omits `tax`, so the product's own row
		// is the only place the details card can read it from.
		ctx.adapter.findMany({
			model: "products",
			where: [{ field: "id", value: physicalId }],
			limit: 1,
		}),
		readProductBenefits(ctx, physicalId),
	]);

	const defaultPriceId = product.default_price?.id ?? null;
	return {
		product: {
			...toProductSummary(product),
			images: product.images,
			url: product.url,
			shippable: product.shippable,
			packageDimensions: packageDimensionsFrom(product.package_dimensions),
			tax: productRows[0]?.tax ?? null,
			marketingFeatures: product.marketing_features ?? [],
			metadata: product.metadata,
			updatedAt:
				product.updated_at === null ? null : isoFromUnix(product.updated_at),
		},
		// The unpaged finder returns storage order, so sort newest first.
		prices: [...prices]
			.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
			.map((price) => toPriceSummary(price, defaultPriceId)),
		// SAFETY: `prices` columns per the Senly schema (see {@link PriceRow}).
		archivedPrices: (archivedRows as PriceRow[]).map((row) =>
			toPriceSummary(priceFromRow(row), defaultPriceId),
		),
		archivedPriceCount,
		events: events.data.map(toEventSummary),
		benefits,
	};
};

/** Reproduces `listPrices`' contract for archived prices; SQL decides every clause, so one over-fetch suffices. */
const readArchivedPrices = async (
	ctx: DomainContext,
	query: PriceListQuery,
): Promise<SdkList<SdkPrice>> => {
	const where: DomainWhere[] = [ARCHIVED_PRICE];
	if (query.product !== undefined) {
		where.push({
			field: "product_id",
			value: query.product.slice(PRODUCT_ID_PREFIX.length),
		});
	}
	if (query.type !== undefined) {
		where.push({ field: "type", value: query.type });
	}
	if (query.model !== undefined) {
		where.push({ field: "model", value: query.model });
	}
	const { direction, bound } = cursorWindow(query, PRICE_ID_PREFIX);
	if (bound !== null) where.push(pastBound(direction, bound));

	const found = await ctx.adapter.findMany({
		model: "prices",
		where,
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	});
	// SAFETY: `prices` columns per the Senly schema (see {@link PriceRow}).
	const page = cursorPage(found as PriceRow[], query.limit, direction);

	return {
		data: page.rows.map(priceFromRow),
		has_more: page.hasMore,
	};
};

/** Reads the prices' products in one batch; soft-deleted products are left out, so their `productName` is null. */
const toPriceListRows = async (
	ctx: DomainContext,
	prices: SdkPrice[],
): Promise<PriceListRow[]> => {
	const productIds = [...new Set(prices.map((price) => price.product_id))];
	const products =
		productIds.length === 0
			? []
			: await ctx.internalAdapter.findProductsByIds(productIds);
	const productById = new Map(products.map((product) => [product.id, product]));

	return prices.map((price) => {
		const product = productById.get(price.product_id);
		return {
			...toPriceSummary(price, product?.default_price?.id ?? null),
			productName: product?.name ?? null,
		};
	});
};

/** `archived` uses {@link readArchivedPrices}; other statuses map to `listPrices`, which skips archived prices. */
export const readPrices = async (
	ctx: DomainContext,
	query: PriceListQuery,
): Promise<PriceList> => {
	let page: SdkList<SdkPrice>;
	if (query.status === "archived") {
		page = await readArchivedPrices(ctx, query);
	} else {
		const where: PriceFilter = {};
		if (query.product !== undefined) where.product_id = query.product;
		if (query.status !== undefined) where.active = query.status === "active";
		if (query.type !== undefined) where.type = query.type;
		if (query.model !== undefined) where.pricing_model = query.model;

		page = await ctx.internalAdapter.listPrices(
			query.limit,
			query.startingAfter,
			query.endingBefore,
			where,
		);
	}

	return {
		data: await toPriceListRows(ctx, page.data),
		hasMore: page.has_more,
	};
};

/** Includes archived prices; `product` is null when soft-deleted, since `listPrices` still lists its prices. */
export const readPriceDetail = async (
	ctx: DomainContext,
	priceId: string,
): Promise<PriceDetail> => {
	if (!priceIdSchema.safeParse(priceId).success) {
		throw new StudioDomainError(
			"unknown_price",
			`"${priceId}" is not a price id.`,
		);
	}

	const physicalId = priceId.slice(PRICE_ID_PREFIX.length);
	const price = await ctx.internalAdapter.findPriceById(physicalId, {
		includeArchived: true,
	});
	if (price === null) {
		throw new StudioDomainError(
			"unknown_price",
			`no price "${priceId}" on this instance.`,
		);
	}

	const [tiers, product, meter, events] = await Promise.all([
		ctx.internalAdapter.findPriceTiersByPrice(physicalId),
		ctx.internalAdapter.findProductById(
			price.product_id.slice(PRODUCT_ID_PREFIX.length),
		),
		price.meter_id === null
			? null
			: ctx.internalAdapter.findMeterById(
					price.meter_id.slice(METER_ID_PREFIX.length),
				),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "price",
			object_id: physicalId,
		}),
	]);

	return {
		price: toPriceFull(price, product?.default_price?.id ?? null),
		// Already `up_to` ascending with the unbounded tier last: the SDK
		// sorts them, and the order is the table's meaning.
		tiers: tiers.data.map(toPriceTier),
		product: product === null ? null : toProductSummary(product),
		meter: meter === null ? null : toMeterSummary(meter),
		events: events.data.map(toEventSummary),
	};
};

export const readMeters = async (
	ctx: DomainContext,
	query: MeterListQuery,
): Promise<MeterList> => {
	const where: { active?: boolean; event_name?: string } = {};
	if (query.active !== undefined) where.active = query.active;
	if (query.eventName !== undefined) where.event_name = query.eventName;

	const page = await ctx.internalAdapter.listMeters(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);
	return { data: page.data.map(toMeterSummary), hasMore: page.has_more };
};

const DISCOUNT_ID_PREFIX = "di_";

/** The SDK leaves soft-deleted discounts out and matches `code` on its normalised form. */
export const readDiscounts = async (
	ctx: DomainContext,
	query: DiscountListQuery,
	now: Date,
): Promise<DiscountList> => {
	const where: { code?: string; active?: boolean } = {};
	if (query.code !== undefined) where.code = query.code;
	if (query.active !== undefined) where.active = query.active;

	const page = await ctx.internalAdapter.listDiscounts(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: page.data.map((discount) => toDiscountSummary(discount, now)),
		hasMore: page.has_more,
	};
};

/** The finders skip soft-deleted products and archived prices, so a list may be shorter than its count. */
const resolveTargets = async <T extends { id: string }>(
	ids: string[],
	prefix: string,
	find: (ids: string[]) => Promise<T[]>,
): Promise<T[]> => {
	const capped = ids.slice(0, DOMAIN_LIST_LIMIT_DEFAULT);
	if (capped.length === 0) return [];
	const byId = new Map((await find(capped)).map((row) => [row.id, row]));
	return capped.flatMap((id) => {
		const row = byId.get(`${prefix}${id}`);
		return row === undefined ? [] : [row];
	});
};

const readDiscountTargets = async (
	ctx: DomainContext,
	physicalId: string,
): Promise<DiscountTargets> => {
	const [productIds, priceIds, customerIds] = await Promise.all([
		ctx.internalAdapter.findDiscountProductIds(physicalId),
		ctx.internalAdapter.findDiscountPriceIds(physicalId),
		ctx.internalAdapter.findDiscountCustomerIds(physicalId),
	]);
	const [products, prices, customers] = await Promise.all([
		resolveTargets(productIds, PRODUCT_ID_PREFIX, (ids) =>
			ctx.internalAdapter.findProductsByIds(ids),
		),
		resolveTargets(priceIds, PRICE_ID_PREFIX, (ids) =>
			ctx.internalAdapter.findPricesByIds(ids),
		),
		resolveTargets(customerIds, CUSTOMER_ID_PREFIX, (ids) =>
			ctx.internalAdapter.findCustomersByIds(ids),
		),
	]);

	return {
		products: products.map(toProductSummary),
		productCount: productIds.length,
		prices: await toPriceListRows(ctx, prices),
		priceCount: priceIds.length,
		customers: customers.map(toCustomerSummary),
		customerCount: customerIds.length,
	};
};

/** A soft-deleted discount is `unknown_discount`, since the SDK's finder leaves it out. */
export const readDiscountDetail = async (
	ctx: DomainContext,
	discountId: string,
	now: Date,
): Promise<DiscountDetail> => {
	if (!discountIdSchema.safeParse(discountId).success) {
		throw new StudioDomainError(
			"unknown_discount",
			`"${discountId}" is not a discount id.`,
		);
	}

	const physicalId = discountId.slice(DISCOUNT_ID_PREFIX.length);
	const discount = await ctx.internalAdapter.findDiscountById(physicalId);
	if (discount === null) {
		throw new StudioDomainError(
			"unknown_discount",
			`no discount "${discountId}" on this instance.`,
		);
	}

	const [targets, redemptions, events] = await Promise.all([
		readDiscountTargets(ctx, physicalId),
		ctx.internalAdapter.listDiscountRedemptions(
			DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{ discount_id: physicalId },
		),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "discount",
			object_id: physicalId,
		}),
	]);

	return {
		discount: toDiscountFull(discount, now),
		targets,
		redemptions: redemptions.data.map(toDiscountRedemption),
		events: events.data.map(toEventSummary),
	};
};

const INVOICE_ID_PREFIX = "in_";

/** A line's row number: `il_<n>` counts up from the first line added. */
const lineNumber = (lineId: string): number =>
	Number(lineId.slice("il_".length));

/** Public ids match whatever case the caller typed the uuid in. */
const sameId = (stored: string | null, wanted: string): boolean =>
	stored !== null && stored.toLowerCase() === wanted.toLowerCase();

/** Null when no row exists; reads through the list's finder so names match the list. */
export const readCustomerName = async (
	ctx: DomainContext,
	customerId: string,
): Promise<string | null> => {
	const [customer] = await ctx.internalAdapter.findCustomersByIds([
		customerId.slice(CUSTOMER_ID_PREFIX.length),
	]);
	return customer === undefined ? null : customerDisplayName(customer);
};

/** Reads through the list's finder in one batch, so names match the list. */
const readCustomerNames = async (
	ctx: DomainContext,
	customerIds: string[],
): Promise<Map<string, string | null>> => {
	const unique = [...new Set(customerIds)];
	const customers =
		unique.length === 0
			? []
			: await ctx.internalAdapter.findCustomersByIds(
					unique.map((id) => id.slice(CUSTOMER_ID_PREFIX.length)),
				);
	return new Map(
		customers.map((customer) => [customer.id, customerDisplayName(customer)]),
	);
};

/** What counts as paid: money that arrived, not refunds or pending pushes. */
const PAID_TRANSACTION = { status: "COMPLETED", type: "PAYMENT" } as const;

// The adapter caps a `findMany` without a limit at 100 rows, which would
// silently miss subscriptions.
const UNCAPPED = Number.MAX_SAFE_INTEGER;

type CustomerSnapshot = Pick<CustomerListRow, "subscription" | "totalPaid">;

/** Each subscription's plan name, keyed by bare subscription uuid, in three batched reads. */
const readPlanNames = async (
	ctx: DomainContext,
	subscriptionIds: string[],
): Promise<Map<string, string>> => {
	if (subscriptionIds.length === 0) return new Map();
	const items = await ctx.adapter.findMany({
		model: "subscription_items",
		where: [
			{
				field: "subscription_id",
				value: subscriptionIds,
				operator: "in",
			},
		],
		limit: UNCAPPED,
	});
	// The plan a row shows is the first item's, as `itemsInOrder` decides it.
	const firstItem = new Map<string, SubscriptionItemRow>();
	for (const item of items) {
		if (
			item.id === undefined ||
			item.subscription_id === undefined ||
			item.price_id === undefined ||
			item.created_at === undefined
		) {
			continue;
		}
		const current = firstItem.get(item.subscription_id);
		const candidate = item as SubscriptionItemRow;
		if (
			current === undefined ||
			candidate.created_at.getTime() < current.created_at.getTime() ||
			(candidate.created_at.getTime() === current.created_at.getTime() &&
				candidate.id.localeCompare(current.id) < 0)
		) {
			firstItem.set(item.subscription_id, candidate);
		}
	}
	const priceIds = [
		...new Set([...firstItem.values()].map((item) => item.price_id)),
	];
	const prices =
		priceIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "prices",
					where: [{ field: "id", value: priceIds, operator: "in" }],
					limit: priceIds.length,
				});
	const productOfPrice = new Map(
		prices.flatMap((price) =>
			price.id === undefined || price.product_id === undefined
				? []
				: [[price.id, `${PRODUCT_ID_PREFIX}${price.product_id}`] as const],
		),
	);
	const productNames = await readProductNames(ctx, [
		...productOfPrice.values(),
	]);

	const names = new Map<string, string>();
	for (const [subscriptionId, item] of firstItem) {
		const productId = productOfPrice.get(item.price_id);
		const name =
			productId === undefined ? undefined : productNames.get(productId);
		if (name !== undefined) names.set(subscriptionId, name);
	}
	return names;
};

/** Batched over the page so Total paid costs one grouped sum, not a read per payment. */
const readCustomerSnapshots = async (
	ctx: DomainContext,
	customerIds: string[],
): Promise<Map<string, CustomerSnapshot>> => {
	const snapshots = new Map<string, CustomerSnapshot>(
		customerIds.map((id) => [
			id,
			{
				subscription: null,
				totalPaid: { amount: 0, currency: TRANSACTION_CURRENCY },
			},
		]),
	);
	if (customerIds.length === 0) return snapshots;
	const bare = customerIds.map((id) => id.slice(CUSTOMER_ID_PREFIX.length));
	const owned: DomainWhere = {
		field: "customer_id",
		value: bare,
		operator: "in",
	};

	const [paid, subscriptions] = await Promise.all([
		ctx.adapter.sumBy({
			model: "transactions",
			groupBy: "customer_id",
			field: "amount",
			where: [
				owned,
				{ field: "status", value: PAID_TRANSACTION.status },
				{ field: "type", value: PAID_TRANSACTION.type },
			],
		}),
		ctx.adapter.findMany({
			model: "subscriptions",
			where: [owned],
			limit: UNCAPPED,
			sortBy: { field: "created_at", direction: "desc" },
		}),
	]);

	for (const { key, sum } of paid) {
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${key}`);
		if (snapshot !== undefined) snapshot.totalPaid.amount = sum;
	}

	// Rows arrive newest first, so the first one per customer is its newest.
	const newest = new Map<string, SubscriptionSnapshotRow>();
	for (const row of subscriptions) {
		if (
			row.id === undefined ||
			row.customer_id === undefined ||
			row.status === undefined
		)
			continue;
		if (row.created_at === undefined || newest.has(row.customer_id)) continue;
		newest.set(row.customer_id, row as SubscriptionSnapshotRow);
	}
	const planNames = await readPlanNames(
		ctx,
		[...newest.values()].map((row) => row.id),
	);

	for (const [customerUuid, row] of newest) {
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${customerUuid}`);
		if (snapshot === undefined) continue;
		snapshot.subscription = {
			id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
			status: row.status as SubscriptionStatus,
			productName: planNames.get(row.id) ?? null,
		};
	}
	return snapshots;
};

const withSnapshots = async (
	ctx: DomainContext,
	customers: CustomerSummary[],
): Promise<CustomerListRow[]> => {
	const snapshots = await readCustomerSnapshots(
		ctx,
		customers.map((customer) => customer.id),
	);
	return customers.map((customer) => ({
		...customer,
		subscription: snapshots.get(customer.id)?.subscription ?? null,
		totalPaid: snapshots.get(customer.id)?.totalPaid ?? {
			amount: 0,
			currency: TRANSACTION_CURRENCY,
		},
	}));
};

const toInvoiceSummaries = async (
	ctx: DomainContext,
	invoices: SdkInvoice[],
): Promise<InvoiceSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		invoices.map((invoice) => invoice.customer_id),
	);
	return invoices.map((invoice) =>
		toInvoiceSummary(invoice, names.get(invoice.customer_id) ?? null),
	);
};

const toPaymentIntentSummaries = async (
	ctx: DomainContext,
	intents: SdkPaymentIntentFull[],
): Promise<PaymentIntentSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		intents.map((intent) => intent.customer_id),
	);
	return intents.map((intent) =>
		toPaymentIntentSummary(intent, names.get(intent.customer_id) ?? null),
	);
};

const toTransactionSummaries = async (
	ctx: DomainContext,
	transactions: SdkTransactionFull[],
): Promise<TransactionSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		transactions.map((transaction) => transaction.customer_id),
	);
	return transactions.map((transaction) =>
		toTransactionSummary(
			transaction,
			names.get(transaction.customer_id) ?? null,
		),
	);
};

/** One exact lookup, so never a next page; the list's other filters still apply. */
const readInvoiceByNumber = async (
	ctx: DomainContext,
	query: InvoiceListQuery,
	number: string,
): Promise<InvoiceList> => {
	const invoice = await ctx.internalAdapter.findInvoiceByNumber(number);
	const matches =
		invoice !== null &&
		(query.status === undefined || invoice.status === query.status) &&
		(query.customer === undefined ||
			sameId(invoice.customer_id, query.customer)) &&
		(query.subscription === undefined ||
			sameId(invoice.subscription_id, query.subscription));
	return {
		data: matches ? await toInvoiceSummaries(ctx, [invoice]) : [],
		hasMore: false,
	};
};

export const readInvoices = async (
	ctx: DomainContext,
	query: InvoiceListQuery,
): Promise<InvoiceList> => {
	if (query.number !== undefined) {
		return readInvoiceByNumber(ctx, query, query.number);
	}

	const where: InvoiceFilter = {};
	if (query.status !== undefined) where.status = query.status;
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.subscription !== undefined) {
		where.subscription_id = query.subscription;
	}

	const page = await ctx.internalAdapter.listInvoices(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: await toInvoiceSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

/** Lines come from the item finder because the embedded `lines` carry no VAT or discount. */
export const readInvoiceDetail = async (
	ctx: DomainContext,
	invoiceId: string,
): Promise<InvoiceDetail> => {
	if (!invoiceIdSchema.safeParse(invoiceId).success) {
		throw new StudioDomainError(
			"unknown_invoice",
			`"${invoiceId}" is not an invoice id.`,
		);
	}

	const physicalId = invoiceId.slice(INVOICE_ID_PREFIX.length);
	const invoice = await ctx.internalAdapter.findInvoiceById(physicalId);
	if (invoice === null) {
		throw new StudioDomainError(
			"unknown_invoice",
			`no invoice "${invoiceId}" on this instance.`,
		);
	}

	const [customerName, lines, intents, events] = await Promise.all([
		readCustomerName(ctx, invoice.customer_id),
		ctx.internalAdapter.findInvoiceItemsByInvoice(physicalId),
		ctx.internalAdapter.findPaymentIntentsByInvoice(physicalId),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "invoice",
			object_id: physicalId,
		}),
	]);

	return {
		invoice: toInvoiceFull(invoice, customerName),
		// The finder answers in no stated order.
		lines: [...lines]
			.sort((a, b) => lineNumber(a.id) - lineNumber(b.id))
			.map(toInvoiceLine),
		paymentIntents: await toPaymentIntentSummaries(
			ctx,
			[...intents]
				.sort((a, b) => b.created_at - a.created_at)
				.slice(0, DETAIL_RELATED_LIMIT),
		),
		timeline: events.data.map(toEventSummary),
	};
};

const SUBSCRIPTION_ID_PREFIX = "sub_";
const SUBSCRIPTION_ITEM_ID_PREFIX = "si_";

/** The finders answer in no stated order, and a row's plan is the first item's. */
const itemsInOrder = <
	Item extends { id: string; created_at: number },
>(subscription: {
	items: Item[];
}): Item[] =>
	[...subscription.items].sort(
		(a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
	);

/** Names come from the rows, so a product soft-deleted after the subscription began is still named. */
const productNameOf = (
	price: { product_id: string },
	productNames: ReadonlyMap<string, string>,
): string => productNames.get(price.product_id) ?? price.product_id;

export type SdkSubscriptionRow = Pick<
	SdkSubscription,
	| "id"
	| "customer_id"
	| "status"
	| "collection_method"
	| "cancel_at_period_end"
	| "canceled_at"
	| "current_period_start"
	| "current_period_end"
	| "trial_end"
	| "created_at"
> & {
	items: Array<
		Pick<SdkSubscriptionItem, "id" | "created_at" | "quantity"> & {
			price: Pick<
				SdkPrice,
				| "product_id"
				| "type"
				| "unit_amount"
				| "currency"
				| "billing_interval"
				| "billing_interval_count"
			>;
		}
	>;
};

type ItemPrice = SdkSubscriptionRow["items"][number]["price"];

const sameCadence = (a: ItemPrice, b: ItemPrice): boolean =>
	a.currency === b.currency &&
	a.billing_interval === b.billing_interval &&
	(a.billing_interval_count ?? 1) === (b.billing_interval_count ?? 1);

/**
 * Licensed items matching the anchor's currency and cadence; metered items are left out as Senly's renewal does.
 * A tiered item leaves the total unknown rather than short, and a metered-only plan sets `usageOnly`.
 */
export const planOf = (
	items: SdkSubscriptionRow["items"],
	productNames: ReadonlyMap<string, string>,
): SubscriptionPlan | null => {
	const ordered = itemsInOrder({ items });
	const anchor =
		ordered.find((item) => item.price.type !== "METERED") ?? ordered[0];
	if (anchor === undefined) return null;
	const billed = ordered.filter(
		(item) =>
			item.price.type !== "METERED" && sameCadence(item.price, anchor.price),
	);
	let amount: number | null = billed.length === 0 ? null : 0;
	for (const item of billed) {
		amount =
			amount === null || item.price.unit_amount === null
				? null
				: amount + item.price.unit_amount * item.quantity;
	}
	return {
		productName: productNameOf(anchor.price, productNames),
		unitAmount: anchor.price.unit_amount,
		quantity: anchor.quantity,
		amount,
		itemCount: billed.length,
		usageOnly: billed.length === 0,
		currency: anchor.price.currency,
		interval: anchor.price.billing_interval,
		intervalCount: anchor.price.billing_interval_count,
	};
};

/** Status and collection method are column-constrained enum labels, so the casts only re-attach the wire's unions. */
export const toSubscriptionSummary = (
	subscription: SdkSubscriptionRow,
	customerName: string | null,
	productNames: ReadonlyMap<string, string>,
): SubscriptionSummary => ({
	id: subscription.id,
	customerId: subscription.customer_id,
	customerName,
	status: subscription.status as SubscriptionStatus,
	plan: planOf(subscription.items, productNames),
	collectionMethod: subscription.collection_method as InvoiceCollectionMethod,
	cancelAtPeriodEnd: subscription.cancel_at_period_end,
	canceledAt: isoOrNull(subscription.canceled_at),
	currentPeriodStart: isoFromUnix(subscription.current_period_start),
	currentPeriodEnd: isoFromUnix(subscription.current_period_end),
	trialEnd: isoOrNull(subscription.trial_end),
	createdAt: isoFromUnix(subscription.created_at),
});

/** Read from rows because `findProductsByIds` skips soft-deleted products a subscription still bills. */
const readProductNames = async (
	ctx: DomainContext,
	productIds: string[],
): Promise<Map<string, string>> => {
	const unique = [...new Set(productIds)];
	if (unique.length === 0) return new Map();
	const rows = await ctx.adapter.findMany({
		model: "products",
		where: [
			{
				field: "id",
				value: unique.map((id) => id.slice(PRODUCT_ID_PREFIX.length)),
				operator: "in",
			},
		],
		limit: unique.length,
	});
	return new Map(
		rows.flatMap((row) =>
			row.id === undefined || row.name === undefined
				? []
				: [[`${PRODUCT_ID_PREFIX}${row.id}`, row.name] as const],
		),
	);
};

const toSubscriptionSummaries = async (
	ctx: DomainContext,
	subscriptions: SdkSubscription[],
): Promise<SubscriptionSummary[]> => {
	const [names, productNames] = await Promise.all([
		readCustomerNames(
			ctx,
			subscriptions.map((subscription) => subscription.customer_id),
		),
		readProductNames(
			ctx,
			subscriptions.flatMap((subscription) => {
				const [first] = itemsInOrder(subscription);
				return first === undefined ? [] : [first.price.product_id];
			}),
		),
	]);
	return subscriptions.map((subscription) =>
		toSubscriptionSummary(
			subscription,
			names.get(subscription.customer_id) ?? null,
			productNames,
		),
	);
};

export const readSubscriptions = async (
	ctx: DomainContext,
	query: SubscriptionListQuery,
): Promise<SubscriptionList> => {
	const where: { customer_id?: string; status?: string } = {};
	if (query.status !== undefined) where.status = query.status;
	if (query.customer !== undefined) where.customer_id = query.customer;

	const page = await ctx.internalAdapter.listSubscriptions(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: await toSubscriptionSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

/** Refuses a malformed id, which would otherwise fail as a uuid parse error and read as an instance failure. */
const findSubscription = async (
	ctx: DomainContext,
	subscriptionId: string,
): Promise<SdkSubscription> => {
	if (!subscriptionIdSchema.safeParse(subscriptionId).success) {
		throw new StudioDomainError(
			"unknown_subscription",
			`"${subscriptionId}" is not a subscription id.`,
		);
	}
	const subscription = await ctx.internalAdapter.findSubscriptionById(
		subscriptionId.slice(SUBSCRIPTION_ID_PREFIX.length),
	);
	if (subscription === null) {
		throw new StudioDomainError(
			"unknown_subscription",
			`no subscription "${subscriptionId}" on this instance.`,
		);
	}
	return subscription;
};

/** For an action's answer, since no action callable names the customer or the product. */
export const readSubscriptionSummary = async (
	ctx: DomainContext,
	subscriptionId: string,
): Promise<SubscriptionSummary> => {
	const subscription = await findSubscription(ctx, subscriptionId);
	const [first] = itemsInOrder(subscription);
	const [customerName, productNames] = await Promise.all([
		readCustomerName(ctx, subscription.customer_id),
		readProductNames(ctx, first === undefined ? [] : [first.price.product_id]),
	]);
	return toSubscriptionSummary(subscription, customerName, productNames);
};

const readSeats = async (
	ctx: DomainContext,
	itemId: string,
): Promise<SubscriptionItem["seats"]> => {
	const physicalId = itemId.slice(SUBSCRIPTION_ITEM_ID_PREFIX.length);
	const [assigned, page] = await Promise.all([
		ctx.internalAdapter.countAssignedSubscriptionSeats(physicalId),
		ctx.internalAdapter.listSubscriptionSeats(
			physicalId,
			DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{ status: "ASSIGNED" },
		),
	]);
	return {
		assigned,
		list: page.data.map((seat): SeatSummary => ({
			id: seat.id,
			externalSeatId: seat.external_seat_id,
			assignedAt: isoFromUnix(seat.assigned_at),
		})),
	};
};

const toSubscriptionFull = (
	subscription: SdkSubscription,
	customerName: string | null,
	productNames: ReadonlyMap<string, string>,
): SubscriptionFull => ({
	...toSubscriptionSummary(subscription, customerName, productNames),
	trialStart: isoOrNull(subscription.trial_start),
	endedAt: isoOrNull(subscription.ended_at),
	pausedAt: isoOrNull(subscription.paused_at),
	resumesAt: isoOrNull(subscription.resumes_at),
	daysUntilDue: subscription.days_until_due,
});

export const readSubscriptionDetail = async (
	ctx: DomainContext,
	subscriptionId: string,
): Promise<SubscriptionDetail> => {
	const subscription = await findSubscription(ctx, subscriptionId);
	const physicalId = subscriptionId.slice(SUBSCRIPTION_ID_PREFIX.length);

	const [customerName, productNames, items, invoices, intents, events] =
		await Promise.all([
			readCustomerName(ctx, subscription.customer_id),
			readProductNames(
				ctx,
				subscription.items.map((item) => item.price.product_id),
			),
			Promise.all(
				itemsInOrder(subscription).map(async (item) => ({
					item,
					seats: await readSeats(ctx, item.id),
				})),
			),
			ctx.internalAdapter.listInvoices(
				DETAIL_RELATED_LIMIT,
				undefined,
				undefined,
				{ subscription_id: subscription.id },
			),
			ctx.internalAdapter.findPaymentIntentsBySubscription(physicalId),
			ctx.internalAdapter.listEvents(
				DETAIL_RELATED_LIMIT,
				undefined,
				undefined,
				{ object_type: "subscription", object_id: physicalId },
			),
		]);

	return {
		subscription: toSubscriptionFull(subscription, customerName, productNames),
		items: items.map(({ item, seats }): SubscriptionItem => ({
			id: item.id,
			priceId: item.price.id,
			productId: item.price.product_id,
			productName: productNameOf(item.price, productNames),
			unitAmount: item.price.unit_amount,
			currency: item.price.currency,
			interval: item.price.billing_interval,
			intervalCount: item.price.billing_interval_count,
			quantity: item.quantity,
			seats,
		})),
		invoices: await toInvoiceSummaries(ctx, invoices.data),
		paymentIntents: await toPaymentIntentSummaries(
			ctx,
			[...intents]
				.sort((a, b) => b.created_at - a.created_at)
				.slice(0, DETAIL_RELATED_LIMIT),
		),
		timeline: events.data.map(toEventSummary),
	};
};

const CHECKOUT_SESSION_ID_PREFIX = "cs_";

/** Lines in the order they were added: the first names the currency. */
const linesInOrder = (session: {
	line_items: SdkCheckoutSessionLineItem[];
}): SdkCheckoutSessionLineItem[] =>
	[...session.line_items].sort((a, b) => a.id - b.id);

/** Mode and status are column-constrained enum labels, so the casts only re-attach the wire's unions. */
export const toCheckoutSessionSummary = (
	session: SdkCheckoutSession,
	customerName: string | null,
	prices: ReadonlyMap<string, CheckoutPrice>,
	now: Date,
): CheckoutSessionSummary => {
	const lines = linesInOrder(session);
	const [first] = lines;
	return {
		id: session.id,
		customerId: session.customer_id,
		customerName,
		customerEmail: session.customer_email,
		mode: session.mode as CheckoutSessionMode,
		status: session.status as CheckoutSessionStatus,
		pastExpiry:
			session.status === "OPEN" && session.expires_at * 1000 < now.getTime(),
		amount: lines.reduce(
			(total, line) =>
				total + (prices.get(line.price_id)?.unitAmount ?? 0) * line.quantity,
			0,
		),
		currency:
			first === undefined
				? null
				: (prices.get(first.price_id)?.currency ?? null),
		itemCount: lines.length,
		linkUrl: session.url,
		paymentIntentId: session.payment_intent_id,
		subscriptionId: session.subscription_id,
		expiresAt: isoFromUnix(session.expires_at),
		completedAt: isoOrNull(session.completed_at),
		createdAt: isoFromUnix(session.created_at),
	};
};

/** Read from rows because `findPricesByIds` skips archived prices, and a session keeps its totals. */
const readCheckoutPrices = async (
	ctx: DomainContext,
	sessions: SdkCheckoutSession[],
): Promise<Map<string, CheckoutPrice>> => {
	const unique = [
		...new Set(
			sessions.flatMap((session) =>
				session.line_items.map((line) => line.price_id),
			),
		),
	];
	if (unique.length === 0) return new Map();
	const found = await ctx.adapter.findMany({
		model: "prices",
		where: [
			{
				field: "id",
				value: unique.map((id) => id.slice(PRICE_ID_PREFIX.length)),
				operator: "in",
			},
		],
		limit: unique.length,
	});
	// SAFETY: `prices` columns as the Senly schema declares them; the
	// narrowing only re-attaches what the generated row types erase (see
	// {@link PriceRow}).
	const rows = found as PriceRow[];
	const productNames = await readProductNames(
		ctx,
		rows.map((row) => `${PRODUCT_ID_PREFIX}${row.product_id}`),
	);
	return new Map(
		rows.map((row) => {
			const productId = `${PRODUCT_ID_PREFIX}${row.product_id}`;
			return [
				`${PRICE_ID_PREFIX}${row.id}`,
				{
					productId,
					productName: productNameOf({ product_id: productId }, productNames),
					unitAmount: row.unit_amount,
					currency: row.currency,
				},
			] as const;
		}),
	);
};

export const readCheckoutSessions = async (
	ctx: DomainContext,
	query: CheckoutSessionListQuery,
	now: Date,
): Promise<CheckoutSessionList> => {
	const where: { customer_id?: string; status?: string } = {};
	if (query.status !== undefined) where.status = query.status;
	if (query.customer !== undefined) where.customer_id = query.customer;

	const page = await ctx.internalAdapter.listCheckoutSessions(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);
	const [names, prices] = await Promise.all([
		readCustomerNames(
			ctx,
			page.data.map((session) => session.customer_id),
		),
		readCheckoutPrices(ctx, page.data),
	]);

	return {
		data: page.data.map((session) =>
			toCheckoutSessionSummary(
				session,
				names.get(session.customer_id) ?? null,
				prices,
				now,
			),
		),
		hasMore: page.has_more,
	};
};

/** Reads every page of lines because the finder answers none and the list's rows embed them all. */
const findCheckoutSession = async (
	ctx: DomainContext,
	sessionId: string,
): Promise<SdkCheckoutSession> => {
	if (!checkoutSessionIdSchema.safeParse(sessionId).success) {
		throw new StudioDomainError(
			"unknown_checkout_session",
			`"${sessionId}" is not a checkout session id.`,
		);
	}
	const physicalId = sessionId.slice(CHECKOUT_SESSION_ID_PREFIX.length);
	const session = await ctx.internalAdapter.findCheckoutSessionById(physicalId);
	if (session === null) {
		throw new StudioDomainError(
			"unknown_checkout_session",
			`no checkout session "${sessionId}" on this instance.`,
		);
	}
	const lines: SdkCheckoutSessionLineItem[] = [];
	let cursor: number | undefined;
	for (;;) {
		const page =
			await ctx.internalAdapter.findCheckoutSessionLineItemsBySession(
				physicalId,
				DOMAIN_LIST_LIMIT_MAX,
				cursor,
			);
		lines.push(...page.data);
		const last = page.data.at(-1);
		if (!page.has_more || last === undefined) break;
		cursor = last.id;
	}
	return { ...session, line_items: linesInOrder({ line_items: lines }) };
};

export const readCheckoutSessionSummary = async (
	ctx: DomainContext,
	sessionId: string,
	now: Date,
): Promise<CheckoutSessionSummary> => {
	const session = await findCheckoutSession(ctx, sessionId);
	const [customerName, prices] = await Promise.all([
		readCustomerName(ctx, session.customer_id),
		readCheckoutPrices(ctx, [session]),
	]);
	return toCheckoutSessionSummary(session, customerName, prices, now);
};

export const readCheckoutSessionDetail = async (
	ctx: DomainContext,
	sessionId: string,
	now: Date,
): Promise<CheckoutSessionDetail> => {
	const session = await findCheckoutSession(ctx, sessionId);
	const physicalId = sessionId.slice(CHECKOUT_SESSION_ID_PREFIX.length);
	const intentId = session.payment_intent_id;

	const [customerName, prices, intent, events] = await Promise.all([
		readCustomerName(ctx, session.customer_id),
		readCheckoutPrices(ctx, [session]),
		intentId === null
			? null
			: ctx.internalAdapter.findPaymentIntentById(
					intentId.slice(INTENT_ID_PREFIX.length),
				),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "checkout_session",
			object_id: physicalId,
		}),
	]);

	return {
		session: toCheckoutSessionSummary(session, customerName, prices, now),
		successPath: session.success_url,
		cancelPath: session.cancel_url,
		metadata: session.metadata ?? null,
		// A line whose price is absent is left out, which the foreign key
		// rules out.
		lineItems: session.line_items.flatMap((line): CheckoutSessionLineItem[] => {
			const price = prices.get(line.price_id);
			return price === undefined
				? []
				: [
						{
							priceId: line.price_id,
							productId: price.productId,
							productName: price.productName,
							unitAmount: price.unitAmount,
							currency: price.currency,
							quantity: line.quantity,
							amount: price.unitAmount * line.quantity,
						},
					];
		}),
		paymentIntent:
			intent === null
				? null
				: ((await toPaymentIntentSummaries(ctx, [intent]))[0] ?? null),
		timeline: events.data.map(toEventSummary),
	};
};

/** Other JSON becomes its text, so each property fills one cell and nothing is dropped. */
const propertyValue = (value: unknown): string | number =>
	typeof value === "string" || typeof value === "number"
		? value
		: JSON.stringify(value);

export const toUsageEventSummary = (
	event: SdkUsageEvent,
	customerName: string | null,
): UsageEventSummary => ({
	id: event.id,
	customerId: event.customer_id,
	customerName,
	externalCustomerId: event.external_customer_id,
	eventName: event.event_name,
	properties: Object.fromEntries(
		Object.entries(event.properties).map(([key, value]) => [
			key,
			propertyValue(value),
		]),
	),
	timestamp: isoFromUnix(event.timestamp),
	createdAt: isoFromUnix(event.created_at),
});

const toUsageEventSummaries = async (
	ctx: DomainContext,
	events: SdkUsageEvent[],
): Promise<UsageEventSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		events.flatMap((event) =>
			event.customer_id === null ? [] : [event.customer_id],
		),
	);
	return events.map((event) =>
		toUsageEventSummary(
			event,
			event.customer_id === null
				? null
				: (names.get(event.customer_id) ?? null),
		),
	);
};

export const readUsageEvents = async (
	ctx: DomainContext,
	query: UsageEventListQuery,
): Promise<UsageEventList> => {
	const where: UsageEventFilter = {};
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.eventName !== undefined) where.event_name = query.eventName;
	if (query.from !== undefined) where.timestamp_gte = new Date(query.from);
	if (query.to !== undefined) where.timestamp_lte = new Date(query.to);

	const page = await ctx.internalAdapter.listUsageEvents(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);
	return {
		data: await toUsageEventSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

/** Refuses a malformed id, as {@link findSubscription} does. */
const findMeter = async (
	ctx: DomainContext,
	meterId: string,
): Promise<SdkMeter> => {
	if (!meterIdSchema.safeParse(meterId).success) {
		throw new StudioDomainError(
			"unknown_meter",
			`"${meterId}" is not a meter id.`,
		);
	}
	const meter = await ctx.internalAdapter.findMeterById(
		meterId.slice(METER_ID_PREFIX.length),
	);
	if (meter === null) {
		throw new StudioDomainError(
			"unknown_meter",
			`no meter "${meterId}" on this instance.`,
		);
	}
	return meter;
};

/** No finder reads prices by meter, so they come from the rows, archived ones included. */
export const readMeterDetail = async (
	ctx: DomainContext,
	meterId: string,
): Promise<MeterDetail> => {
	const meter = await findMeter(ctx, meterId);
	const [priceRows, events] = await Promise.all([
		ctx.adapter.findMany({
			model: "prices",
			where: [
				{ field: "meter_id", value: meterId.slice(METER_ID_PREFIX.length) },
			],
			limit: DOMAIN_LIST_LIMIT_MAX,
			sortBy: { field: "id", direction: "desc" },
		}),
		ctx.internalAdapter.listUsageEvents(
			DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{ event_name: meter.event_name },
		),
	]);
	// SAFETY: `prices` columns as the Senly schema declares them; the
	// narrowing only re-attaches what the generated row types erase (see
	// {@link PriceRow}).
	const prices = (priceRows as PriceRow[]).map(priceFromRow);
	const [priceList, recentEvents] = await Promise.all([
		toPriceListRows(ctx, prices),
		toUsageEventSummaries(ctx, events.data),
	]);
	return {
		meter: toMeterSummary(meter),
		filter: meter.filter ?? null,
		updatedAt: isoOrNull(meter.updated_at),
		prices: priceList,
		recentEvents,
	};
};

export const readUsageCustomer = async (
	ctx: DomainContext,
	customerId: string,
): Promise<UsageCustomer | null> => {
	if (!customerIdSchema.safeParse(customerId).success) return null;
	const customer = await ctx.internalAdapter.findCustomerById(
		customerId.slice(CUSTOMER_ID_PREFIX.length),
	);
	return customer === null
		? null
		: { name: customerDisplayName(customer), externalId: customer.external_id };
};

/** Core's public test clock id prefix; the `test_clock_id` columns hold the bare uuid. */
const TEST_CLOCK_ID_PREFIX = "clock_";

/** A test clock holds at most 100 customers, so one read lists them all. */
const TEST_CLOCK_CUSTOMER_LIMIT = 100;

const onClock = (testClockId: string): DomainWhere => ({
	field: "test_clock_id",
	value: testClockId.startsWith(TEST_CLOCK_ID_PREFIX)
		? testClockId.slice(TEST_CLOCK_ID_PREFIX.length)
		: testClockId,
});

/** An `events` row; `findMany` answers bare ids and `Date` stamps. */
type EventRow = {
	id: string;
	type: string;
	object_type: string | null;
	object_id: string | null;
	delivery_count: number;
	last_delivery_status: string | null;
	successful_deliveries: number;
	failed_deliveries: number;
	created_at: Date;
};

export const readTestClockCustomerCounts = (
	ctx: DomainContext,
	testClockIds: ReadonlyArray<string>,
): Promise<number[]> =>
	Promise.all(
		testClockIds.map((id) =>
			ctx.adapter.count({
				model: "customers",
				where: [onClock(id), { field: "deleted", value: false }],
			}),
		),
	);

/**
 * The clock's customers and the newest events on any record it owns. Events
 * carry no clock, so they are found through the object ids of the clock's
 * rows; the advance job runs due events in clock order, so `created_at`
 * order is clock order.
 */
export const readTestClockRecords = async (
	ctx: DomainContext,
	testClockId: string,
): Promise<Pick<TestClockDetail, "customers" | "timeline">> => {
	const clock = onClock(testClockId);
	const [customers, subscriptions, invoices, intents, sessions, refunds] =
		await Promise.all([
			ctx.adapter.findMany({
				model: "customers",
				where: [clock, { field: "deleted", value: false }],
				limit: TEST_CLOCK_CUSTOMER_LIMIT,
				sortBy: { field: "created_at", direction: "desc" },
			}),
			ctx.adapter.findMany({
				model: "subscriptions",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "invoices",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "payment_intents",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "checkout_sessions",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "refunds",
				where: [clock],
				limit: UNCAPPED,
			}),
		]);

	// Core writes `object_id` bare in most places and prefixed in a few, so both forms are matched.
	// The clock's own `test_clock.*` events mark where each advance started and ended.
	const owned: Array<[string, ReadonlyArray<Partial<{ id: string }>>]> = [
		[TEST_CLOCK_ID_PREFIX, [{ id: String(clock.value) }]],
		[CUSTOMER_ID_PREFIX, customers],
		["sub_", subscriptions],
		["in_", invoices],
		[INTENT_ID_PREFIX, intents],
		["cs_", sessions],
		["ref_", refunds],
	];
	const objectIds = owned.flatMap(([prefix, rows]) =>
		rows.flatMap((row) =>
			row.id === undefined ? [] : [row.id, `${prefix}${row.id}`],
		),
	);

	const events = await ctx.adapter.findMany({
		model: "events",
		where: [{ field: "object_id", value: objectIds, operator: "in" }],
		limit: TEST_CLOCK_TIMELINE_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});

	return {
		// SAFETY: `customers` columns per the Senly schema; generated row types erase them (see {@link CustomerRow}).
		customers: (customers as CustomerRow[]).map(rowToCustomerSummary),
		// SAFETY: `events` columns per the Senly schema (see {@link EventRow}).
		timeline: (events as EventRow[]).map((row) => ({
			id: `${EVENT_ID_PREFIX}${row.id}`,
			type: row.type,
			objectType: row.object_type,
			objectId: row.object_id,
			deliveryCount: row.delivery_count,
			lastDeliveryStatus: row.last_delivery_status,
			successfulDeliveries: row.successful_deliveries,
			failedDeliveries: row.failed_deliveries,
			createdAt: row.created_at.toISOString(),
		})),
	};
};
