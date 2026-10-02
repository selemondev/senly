/**
 * The domain lane's reads, through the booted instance's adapters and never
 * raw SQL. A typed `internalAdapter` method is preferred wherever one exists,
 * since it is the path the public API serves; plain counts fall back to
 * `adapter.count({ model, where })`. Writes skip the adapter entirely: see
 * `write.ts`.
 *
 * The context is described structurally, only the members the lane calls, so
 * an app on a different `@senly/core` release still type-checks.
 */
import * as z from "zod";

import {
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
	OVERVIEW_WINDOW_MS,
	packageDimensionsSchema,
	paymentIntentIdSchema,
	priceIdSchema,
	productIdSchema,
	transactionIdSchema,
	webhookDeliveryIdSchema,
	webhookEndpointIdSchema,
} from "./contract";
import type {
	CheckoutSessionDetail,
	CheckoutSessionLineItem,
	CheckoutSessionList,
	CheckoutSessionListQuery,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CheckoutSessionSummary,
	CustomerDetail,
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

/** The models this lane counts. Every member is a Senly `ModelName`. */
export type CountableModel =
	| "customers"
	| "products"
	| "prices"
	| "subscriptions"
	| "invoices"
	| "payment_intents"
	| "webhook_deliveries";

/**
 * The filter shape the lane passes to `adapter.count` and `adapter.findMany`:
 * a deliberate subset of Senly's own `Where` — the operators these reads need
 * and nothing more. `connector` splits the clauses into the AND-group and the
 * OR-group both shipped adapters compose as `(AND…) AND (OR…)`, which is what
 * lets the customer search OR across columns without the soft-delete filter
 * being swallowed by the disjunction.
 */
export type DomainWhere = {
	field: string;
	value: string | boolean | Date | string[];
	operator?: "eq" | "gte" | "gt" | "lt" | "contains" | "in" | undefined;
	connector?: "AND" | "OR" | undefined;
};

/** A customer as the SDK returns it. Timestamps are unix seconds. */
export type SdkCustomer = {
	id: string;
	email: string | null;
	phone_number: string | null;
	first_name: string | null;
	last_name: string | null;
	external_id: string | null;
	metadata?: unknown;
	created_at: number;
};

/**
 * A subscription item as the subscription finders embed it, with its whole
 * price. Timestamps are unix seconds.
 */
export type SdkSubscriptionItem = {
	id: string;
	price: SdkPrice;
	quantity: number;
	created_at: number;
};

/**
 * A subscription as the SDK returns it, items included. Timestamps are unix
 * seconds; `status` and `collection_method` are the Postgres enum labels.
 */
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

/** A checkout session's line as the SDK returns it. `id` is a serial. */
export type SdkCheckoutSessionLineItem = {
	id: number;
	price_id: string;
	quantity: number;
	created_at: number;
};

/**
 * A checkout session as the SDK returns it. Timestamps are unix seconds;
 * `mode` and `status` are the Postgres enum labels.
 */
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

/** What a checkout line needs from its price, keyed by the price's public id. */
export type CheckoutPrice = {
	productId: string;
	productName: string;
	unitAmount: number;
	currency: string;
};

/** A usage event as the SDK returns it. Timestamps are unix seconds. */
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

/** The filters the SDK's `listUsageEvents` accepts; ids are public ids. */
export type UsageEventFilter = {
	customer_id?: string;
	event_name?: string;
	timestamp_gte?: Date;
	timestamp_lte?: Date;
};

/** What recording a usage event needs from its customer. */
export type UsageCustomer = { name: string | null; externalId: string | null };

/** A subscription seat as the SDK returns it. Timestamps are unix seconds. */
type SdkSeat = {
	id: string;
	external_seat_id: string;
	assigned_at: number;
};

/**
 * The response schemas mark `updated_at` nullable defensively; every table
 * below declares it NOT NULL, so the mappers read it as always set.
 */

/** A payment intent as the SDK returns it. Timestamps are unix seconds. */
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

/**
 * A transaction as the SDK returns it. Timestamps are unix seconds. No
 * `currency`: the column is a `currency_type` enum with exactly one member,
 * which is why the SDK's payload omits it — see {@link TRANSACTION_CURRENCY}.
 */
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

/** A refund as the SDK returns it. Timestamps are unix seconds. */
export type SdkRefund = {
	id: string;
	payment_intent_id: string;
	amount: number;
	currency: string;
	reason: string;
	status: string;
	created_at: number;
};

/** An event as the SDK returns it. Timestamps are unix seconds. */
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

/** A webhook endpoint as the SDK returns it. Timestamps are unix seconds. */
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

/** A webhook delivery as the SDK returns it. Timestamps are unix seconds. */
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

/**
 * A price as the SDK returns it. Timestamps are unix seconds; `type`,
 * `pricing_model` and `billing_interval` are the Postgres enum labels as
 * plain strings.
 */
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

/**
 * A product as the SDK returns it. Timestamps are unix seconds. The payload
 * has no `tax`: the SDK's product response omits the column.
 */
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

/**
 * A price as `findPriceById` returns it: the summary's fields plus the
 * usage-based settings, trial and metadata. Timestamps are unix seconds.
 */
export type SdkPriceFull = SdkPrice & {
	meter_id: string | null;
	trial_period_days: number | null;
	usage_aggregation: string | null;
	transform_quantity: { divide_by: number | null; round: string | null };
	metadata: unknown;
	updated_at: number | null;
};

/** One row of a price's tier table as the SDK returns it. */
type SdkPriceTier = {
	up_to: number | null;
	unit_amount: number;
	flat_amount: number;
};

/** A meter as the SDK returns it. Timestamps are unix seconds. */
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

/**
 * A discount as the SDK returns it. Timestamps are unix seconds; `type` and
 * `duration` are the Postgres enum labels as plain strings. `times_redeemed`
 * is the SDK's count of redemption rows, not a stored column.
 */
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

/** A discount redemption as the SDK returns it. Timestamps are unix seconds. */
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

/**
 * An invoice as the SDK returns it, from the adapter and from `$api` alike
 * (the api's response schema keeps `period`, not the adapter's flat
 * `period_start`). Timestamps are unix seconds.
 */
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

/** An invoice line as the item finders and routes return it. Unix seconds. */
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

/** A cursor page as every SDK list method returns it. */
type SdkList<T> = { data: T[]; has_more: boolean };

/** The filters the SDK's `listInvoices` accepts, all as public ids. */
export type InvoiceFilter = {
	customer_id?: string;
	subscription_id?: string;
	status?: string;
};

/**
 * The customer filter the SDK's `listCustomers` accepts. The lane sends none
 * of them: the explorer's one search term is a substring across four columns,
 * which these equality filters cannot express.
 */
export type CustomerFilter = { email?: string; phone_number?: string };

/**
 * The price filter the SDK's `listPrices` accepts, less `currency`: the SDK
 * prices in `KES` only, so there is nothing to choose between.
 */
export type PriceFilter = {
	product_id?: string;
	active?: boolean;
	type?: string;
	pricing_model?: string;
};

/**
 * A `customers` row as the columns hold it: the bare uuid (not the `cus_…`
 * the SDK hands out) and a real `Date`. Only the columns the search reads or
 * answers with.
 *
 * The adapter cannot supply this type: Senly's generated row types collapse
 * to a bare string index signature, so the lane names what it reads.
 */
type CustomerRow = {
	id: string;
	email: string | null;
	phone_number: string | null;
	first_name: string | null;
	last_name: string | null;
	external_id: string | null;
	created_at: Date;
};

/**
 * A `ledger_entries` row as the columns hold it, for the one read no typed SDK
 * method serves (the ledger is internal bookkeeping, never served by the api).
 * Only the columns the transaction detail reads or answers with.
 */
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

/**
 * A `products` row as the columns hold it: bare uuids and real `Date`s.
 * Only the columns the search and the detail's `tax` read answer with.
 */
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

/**
 * A `prices` row as the columns hold it: bare uuids and real `Date`s. Only
 * the columns the archived-prices read answers with.
 */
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

/** The owner filter every related list on the customer detail takes. */
type CustomerOwnedFilter = { customer_id?: string };

/** The `subscriptions` columns the customer snapshot reads. */
type SubscriptionSnapshotRow = {
	id: string;
	customer_id: string;
	status: string;
	created_at: Date;
};
/** The `subscription_items` columns the snapshot's product read needs. */
type SubscriptionItemRow = {
	id: string;
	subscription_id: string;
	price_id: string;
	created_at: Date;
};

/**
 * What the lane needs from a booted `PaymentContext`. Methods (not function
 * properties) so a real context's generic `count` and `findMany` stay
 * assignable.
 */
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
		countBy(data: {
			model: "prices" | "webhook_deliveries";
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

/**
 * Status literals the counters filter on. Mirrors `@senly/shared`'s
 * `SubscriptionStatus.ACTIVE`, `InvoiceStatus.OPEN` and
 * `WebHookStatus.FAILED`; kept as literals because studio does not depend on
 * `@senly/shared`, and these values are the column's stored enum labels.
 */
const STATUS = {
	activeSubscription: "ACTIVE",
	openInvoice: "OPEN",
	failedWebhook: "FAILED",
} as const;

/** Unix seconds (what the SDK returns) to the wire's ISO 8601 string. */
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

/**
 * The transactions `currency` column is a one-member enum, so the SDK's
 * payload omits it; the wire carries a currency beside every amount, so the
 * lane states the column's only possible value.
 */
const TRANSACTION_CURRENCY = "KES";

/** Text with at least one visible character; a blank value reads as absent. */
const visibleText = z.string().regex(/\S/);

/** The one `provider_metadata` field the lane reads; the rest passes through. */
const receiptMetadataSchema = z.object({
	provider_receipt_number: visibleText,
});

/** The one `last_error` field the lane reads. */
const lastErrorSchema = z.object({ message: visibleText });

/** The M-Pesa receipt the worker writes when the callback confirms the push. */
export const receiptNumberOf = (providerMetadata: unknown): string | null => {
	const parsed = receiptMetadataSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data.provider_receipt_number : null;
};

/** The failure's own words, from `last_error.message`. */
export const failureMessageOf = (lastError: unknown): string | null => {
	const parsed = lastErrorSchema.safeParse(lastError);
	return parsed.success ? parsed.data.message : null;
};

/**
 * Status, type and trigger arrive as the Postgres enum labels, which the
 * column constrains, so the casts below only re-attach the wire's union.
 */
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

/**
 * The event's `type`, lifted out of the delivery payload so the queue can
 * label a row without a per-row event lookup. The payload is the instance's
 * own JSON — read it defensively: a string `type` on an object, else null.
 */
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
	// Whole seconds, like every timestamp the api serves: a row read
	// directly must not carry finer precision than the same fact read
	// through the SDK.
	createdAt: isoFromUnix(Math.floor(row.created_at.getTime() / 1000)),
});

export const toPriceSummary = (
	price: SdkPrice,
	defaultPriceId: string | null,
): PriceSummary => ({
	id: price.id,
	productId: price.product_id,
	// The tiered models keep their amounts in tiers; the column's `0` there
	// is a storage default, not a price, so it must not reach the wire as one.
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

/**
 * A discount as every discount row shows it. `state` is decided from the
 * wire fields, after the timestamps are ISO, so the lane and the contract
 * share one rule; the SDK's own `valid` cannot say why a code is dead.
 */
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

/**
 * What to call a customer on an invoice row: the customers list's own order
 * (name, then the email's local part, then the phone), less its id
 * fallback, since the row already carries the id. Null when there is none.
 */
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

/**
 * The SDK keeps no `days_until_due` on an invoice. Create and update turn it
 * into `due_date = created_at + days`, and finalize reads the interval back
 * the same way before it may re-anchor the date to its own time. Only a
 * draft still holds the setting, so every other invoice answers null.
 */
const daysUntilDueOf = (invoice: SdkInvoice): number | null =>
	invoice.status === "DRAFT" &&
	invoice.collection_method === "SEND_INVOICE" &&
	invoice.due_date !== null
		? Math.round((invoice.due_date - invoice.created_at) / SECONDS_PER_DAY)
		: null;

/**
 * Status and collection method arrive as the Postgres enum labels, which the
 * columns constrain, so the casts only re-attach the wire's unions.
 */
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

/**
 * Read the overview counters. `customers` and `products` exclude soft-deleted
 * rows to agree with the SDK's lists; the `…24h` pair shares one `since`, so
 * the six numbers describe a single instant.
 */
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
		activeSubscriptions,
		openInvoices,
		paymentIntents24h,
		failedWebhooks24h,
	] = await Promise.all([
		ctx.adapter.count({ model: "customers", where: [notDeleted] }),
		ctx.adapter.count({ model: "products", where: [notDeleted] }),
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
		activeSubscriptions,
		openInvoices,
		paymentIntents24h,
		failedWebhooks24h,
	};
};

/**
 * The prefix the SDK wraps a customer's uuid in. `listCustomers` answers
 * prefixed ids and takes prefixed cursors; `adapter.findMany` speaks the bare
 * column value, so the searched path translates in both directions.
 */
const CUSTOMER_ID_PREFIX = "cus_";

/**
 * How many rows one scan step reads. The database narrows the scan but does
 * not finish it (see {@link caseFoldedPattern}), so a step can read more rows
 * than it yields matches and the search reads on until it has a page.
 */
const SEARCH_SCAN_BATCH = 200;

/**
 * Where a cursor page sits in a newest-first (`id` descending) list, read as
 * Stripe reads its two cursors, which every SDK list method keeps.
 *
 * No cursor is the newest page. `startingAfter` is the page of rows older than
 * the cursor, walked down from it. `endingBefore` is the adjacent previous
 * page, not the newest one, so it is walked UP from the cursor (`id`
 * ascending) and turned back to newest first once it is cut
 * ({@link cursorPage}).
 */
type CursorWindow = {
	/** The scan order: `asc` walks up from an `endingBefore` cursor. */
	direction: "asc" | "desc";
	/** The bare column value the scan starts past, or null from the top. */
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

/** The clause that keeps a scan strictly past `bound`, in its own order. */
const pastBound = (
	direction: CursorWindow["direction"],
	bound: string,
): DomainWhere => ({
	field: "id",
	value: bound,
	operator: direction === "asc" ? "gt" : "lt",
});

/** A page cut from a scan: its rows newest first, and the over-fetch verdict. */
type CursorPage<T> = { rows: T[]; hasMore: boolean };

/**
 * Cut a page from rows collected in the window's scan order: the `limit`
 * nearest the cursor, newest first, with `hasMore` true when a row beyond
 * them was found in that same direction.
 */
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
 * `contains` compiles to SQL `LIKE`, which is case-SENSITIVE on Postgres, and
 * neither shipped adapter exposes `ilike` or `lower(...)`. Replacing every
 * character whose cases differ with `_` yields a pattern matching a strict
 * SUPERSET of the case-insensitive hits, so the database narrows the scan and
 * {@link includesTerm} makes the actual decision.
 *
 * `LIKE`'s own metacharacters are escaped with `\` so the term matches them
 * literally. Iterating by code point keeps one `_` per character, which is
 * what `LIKE` counts.
 */
const caseFoldedPattern = (term: string): string => {
	let pattern = "";
	for (const char of term) {
		if (char === "\\" || char === "%" || char === "_") pattern += `\\${char}`;
		else pattern += char.toLowerCase() === char.toUpperCase() ? char : "_";
	}
	return pattern;
};

/** Case-insensitive substring test; `term` is already lower-cased. */
const includesTerm = (value: string | null, term: string): boolean =>
	value !== null && value.toLowerCase().includes(term);

/** A searched row in the shape the wire wants, with the SDK's prefixed id. */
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

/**
 * Whether a customer row matches a typed term: every whitespace-separated
 * word must appear in the email, the phone (a leading `+` ignored, so
 * `+254700` and `254700` find the same E.164 number), the first name or the
 * last name. "Grace Chebet" spans two columns, which a whole-term match
 * never finds.
 */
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

/**
 * One page of customers matching a search term. `listCustomers` filters only
 * by single-column equality, so this runs through the model-typed adapter and
 * reproduces its contract: `id` descending, {@link cursorWindow}'s cursors,
 * soft-deleted rows excluded, and `hasMore` by over-fetching one row.
 *
 * Both shipped adapters compose the AND and OR groups as `(AND…) AND (OR…)`,
 * so the column disjunction cannot resurrect a deleted customer.
 */
const searchCustomers = async (
	ctx: DomainContext,
	query: CustomerListQuery,
	term: string,
): Promise<CustomerList> => {
	// The SQL narrows by one word, the longest and so the most selective: the
	// store cannot ask "every word in some column", so
	// {@link customerMatchesTerm} checks them all.
	const lead = term
		.trim()
		.split(/\s+/)
		.reduce((longest, word) => (word.length > longest.length ? word : longest));
	const phonePattern = lead.startsWith("+") ? lead.slice(1) : lead;

	// One clause per searched column, all OR-connected: the reader has one
	// term and does not know (or care) which column their person lives in.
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
	// Moves along the window as the scan consumes it: each step resumes past
	// the last row the previous step read, in the window's own order.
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
		// SAFETY: these are `customers` columns as the Senly schema declares
		// them — `id`, `first_name` and `email` NOT NULL, the rest nullable
		// text, `created_at` a timestamptz the driver hands back as a Date.
		// The narrowing is needed only because the SDK's generated row types
		// erase to untyped columns (see {@link CustomerRow}).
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

/**
 * One page of customers. Unsearched, it forwards to `listCustomers` verbatim,
 * so the explorer pages exactly like the public API; {@link searchCustomers}
 * reproduces that contract for the one read `listCustomers` cannot serve.
 */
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

/**
 * One customer with its related lists.
 *
 * The customer is fetched first and on its own: a missing (or soft-deleted)
 * customer must answer `unknown_customer` instead of an empty detail page, and
 * four related reads against a nonexistent id would be wasted work.
 */
export const readCustomerDetail = async (
	ctx: DomainContext,
	customerId: string,
): Promise<CustomerDetail> => {
	// A malformed id would otherwise reach a uuid comparison and come back as
	// a driver parse failure, which reads to the caller as "your instance is
	// unreachable" rather than "that is not an id".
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
	const [subscriptions, paymentIntents, invoices, transactions, events] =
		await Promise.all([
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
		]);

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
	};
};

/** The SDK's public-id prefixes, sliced the way {@link CUSTOMER_ID_PREFIX} is. */
const INTENT_ID_PREFIX = "pi_";
const TRANSACTION_ID_PREFIX = "txn_";
const EVENT_ID_PREFIX = "evt_";
const ENDPOINT_ID_PREFIX = "we_";
const DELIVERY_ID_PREFIX = "whd_";

/** One page of payment intents, filtered and cursor-walked by the SDK. */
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

/**
 * One payment intent with its timeline and money trail.
 *
 * The related lists key on the bare uuid: `events.object_id` stores it (the
 * api strips the public prefix on insert), while the transaction and refund
 * finders take whatever the adapter strips for themselves — both spellings
 * would work, and the bare one is what the columns hold.
 */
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
	const [events, transactions, refunds] = await Promise.all([
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "payment_intent",
			object_id: physicalId,
		}),
		ctx.internalAdapter.findTransactionsByPaymentIntent(physicalId),
		ctx.internalAdapter.findRefundsByPaymentIntent(physicalId),
	]);
	// The unpaged finders return storage order; a detail is a summary, so
	// newest first and capped, like every related list on the customer detail.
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
	};
};

/** One page of transactions, filtered and cursor-walked by the SDK. */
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

/**
 * One transaction with every ledger entry its double entry owns — all of
 * them, not a page, because a transaction's legs are few and only whole is
 * the balance readable. No typed SDK method serves the ledger, so it goes
 * through the model-typed adapter with the bare uuid the column holds.
 */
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
	const [rows, [summary]] = await Promise.all([
		ctx.adapter.findMany({
			model: "ledger_entries",
			where: [{ field: "transaction_id", value: physicalId }],
			sortBy: { field: "entry_group_id", direction: "asc" },
		}),
		toTransactionSummaries(ctx, [transaction]),
	]);
	if (summary === undefined) {
		throw new Error("a transaction mapped to no summary");
	}
	// SAFETY: these are `ledger_entries` columns as the Senly schema declares
	// them — every one the detail reads NOT NULL except `transaction_id`,
	// `description` and the nullable ones the row type carries. The narrowing
	// is needed only because the SDK's generated row types erase to untyped
	// columns (see {@link LedgerEntryRow}).
	const ledger = rows as LedgerEntryRow[];

	return {
		transaction: {
			...summary,
			providerMetadata: transaction.provider_metadata,
			metadata: transaction.metadata,
			updatedAt: isoFromUnix(transaction.updated_at as number),
		},
		ledger: ledger.map(toLedgerEntry),
	};
};

/** One page of events, filtered and cursor-walked by the SDK. */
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

/**
 * One event with its deliveries — all of them, unpaged: the fan-out is
 * endpoint-count-bounded, so the list cannot grow past the endpoints an
 * instance has.
 */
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

/** FAILED deliveries per endpoint since `since`: one grouped count for the page. */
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

/** One page of webhook endpoints, filtered and cursor-walked by the SDK. */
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

/**
 * One webhook endpoint. Its deliveries do not ride along: they page through
 * the deliveries list with the endpoint filter, on the page's own search
 * params — a detail body that grew with paging would page twice.
 */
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

/** One page of webhook deliveries, filtered and cursor-walked by the SDK. */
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

/**
 * One delivery flanked by the event it carries and the endpoint it was sent
 * to, whose ids the SDK already prefixes. Either flank may be null: the event
 * row can be gone, and a soft-deleted endpoint must not 404 its own
 * deliveries.
 */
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
			// No headers were stored for this delivery; an empty record says
			// so without inventing a shape the page would render as real.
			headers: delivery.headers ?? {},
			payload: delivery.payload,
			updatedAt: isoFromUnix(delivery.updated_at as number),
		},
		event: event === null ? null : toEventSummary(event),
		endpoint: endpoint === null ? null : toEndpointSummary(endpoint),
	};
};

/** The SDK's public-id prefixes, sliced the way {@link CUSTOMER_ID_PREFIX} is. */
export const PRODUCT_ID_PREFIX = "prod_";
export const PRICE_ID_PREFIX = "price_";
const METER_ID_PREFIX = "mtr_";

/**
 * How many archived prices the product detail carries. The count rides
 * beside them, so the toggle can state the whole history without the body
 * growing with it.
 */
const ARCHIVED_PRICES_LIMIT = 25;

/**
 * The archived test both archived reads share. `findPricesByProduct` and
 * `listPrices` leave archived prices out, so those reads go through the
 * model-typed adapter: `archived_at` after the epoch is true for every
 * archived stamp and false for null, which needs no new operator.
 */
const ARCHIVED_PRICE: DomainWhere = {
	field: "archived_at",
	value: new Date(0),
	operator: "gt",
};

/**
 * A `Date` column to unix seconds, truncated as the SDK truncates its own
 * payloads: one fact must not carry a different timestamp depending on
 * which path read it.
 */
const unixFromDate = (date: Date): number => Math.floor(date.getTime() / 1000);

/** A `products` row in the shape `listProducts` answers. */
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

/** A `prices` row in the shape the SDK's price finders answer. */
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

/**
 * One page of products whose name contains a search term. `listProducts`
 * filters on equality only, so this reproduces its contract as
 * {@link searchCustomers} does `listCustomers`': soft-deleted rows excluded,
 * `active` honoured, `id` descending with {@link cursorWindow}'s cursors, and
 * one price read for the page's default prices.
 */
const searchProducts = async (
	ctx: DomainContext,
	query: ProductListQuery,
	term: string,
): Promise<ProductList> => {
	const lowered = term.toLowerCase();
	const { direction, bound: start } = cursorWindow(query, PRODUCT_ID_PREFIX);
	// Moves along the window as the scan consumes it: each step resumes past
	// the last row the previous step read, in the window's own order.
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
		// SAFETY: these are `products` columns as the Senly schema declares
		// them — the jsonb columns parsed, the timestamptz columns Dates. The
		// narrowing is needed only because the SDK's generated row types
		// erase to untyped columns (see {@link ProductRow}).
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

/**
 * One page of products. Unsearched, the SDK filters and cursor-walks it;
 * {@link searchProducts} serves the one read `listProducts` cannot.
 */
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

/**
 * The product's package dimensions, or null when the jsonb column holds
 * another shape (a migration, seed or raw SQL can put anything there): one
 * details-card field must not fail the whole page. The edit form sends
 * dimensions only when the reader fills them, so a null never overwrites the
 * stored value.
 */
const packageDimensionsFrom = (
	value: unknown,
): ProductFull["packageDimensions"] => {
	const parsed = packageDimensionsSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
};

/**
 * One product with its prices and timeline. The archived prices are the
 * {@link ARCHIVED_PRICE} read, newest first.
 */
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
	const [prices, archivedRows, archivedPriceCount, events, productRows] =
		await Promise.all([
			ctx.internalAdapter.findPricesByProduct(physicalId),
			ctx.adapter.findMany({
				model: "prices",
				where: archivedWhere,
				limit: ARCHIVED_PRICES_LIMIT,
				sortBy: { field: "id", direction: "desc" },
			}),
			ctx.adapter.count({ model: "prices", where: archivedWhere }),
			ctx.internalAdapter.listEvents(
				DETAIL_RELATED_LIMIT,
				undefined,
				undefined,
				{ object_type: "product", object_id: physicalId },
			),
			// The SDK's product response omits `tax`, so the product's own row
			// is the only place the details card can read it from.
			ctx.adapter.findMany({
				model: "products",
				where: [{ field: "id", value: physicalId }],
				limit: 1,
			}),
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
		// The unpaged finder returns storage order; newest first, as the
		// archived read and every related list here is served.
		prices: [...prices]
			.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
			.map((price) => toPriceSummary(price, defaultPriceId)),
		// SAFETY: `prices` columns as the Senly schema declares them; the
		// narrowing only re-attaches what the generated row types erase (see
		// {@link PriceRow}).
		archivedPrices: (archivedRows as PriceRow[]).map((row) =>
			toPriceSummary(priceFromRow(row), defaultPriceId),
		),
		archivedPriceCount,
		events: events.data.map(toEventSummary),
	};
};

/**
 * One page of archived prices, in `listPrices`' own contract: equality
 * filters, `id` descending, the cursors read on `id` the way
 * {@link cursorWindow} reads them, and `hasMore` decided by one row beyond
 * the page. Every clause is one the database decides, so a single over-fetch
 * by one is the whole scan.
 */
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
	// SAFETY: `prices` columns as the Senly schema declares them; the
	// narrowing only re-attaches what the generated row types erase (see
	// {@link PriceRow}).
	const page = cursorPage(found as PriceRow[], query.limit, direction);

	return {
		data: page.rows.map(priceFromRow),
		has_more: page.hasMore,
	};
};

/**
 * Prices as list rows. `isDefault` and the product's name live on the
 * product, so the prices' distinct products are read once, together. The
 * batch leaves soft-deleted products out, which is what makes their prices'
 * `productName` null.
 */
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

/**
 * One page of prices. `archived` is its own read ({@link readArchivedPrices});
 * `active` and `inactive` are `listPrices`' `active`; no status is
 * `listPrices` unfiltered, which (as the SDK lists) leaves archived out.
 */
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

/**
 * One price with its tiers, product, meter and timeline. Archived prices
 * are included: the product detail and the list both link to them.
 *
 * `product` is null when the product was soft-deleted: the SDK deletes a
 * product whose remaining prices are all inactive, and `listPrices` still
 * lists those prices, so their rows must open a page.
 */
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

/** One page of meters, filtered and cursor-walked by the SDK. */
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

/** The SDK's discount prefix, sliced the way {@link CUSTOMER_ID_PREFIX} is. */
const DISCOUNT_ID_PREFIX = "di_";

/**
 * One page of discounts, filtered and cursor-walked by the SDK, which leaves
 * soft-deleted discounts out and matches `code` on its normalised form.
 */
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

/**
 * The first {@link DOMAIN_LIST_LIMIT_DEFAULT} of a target id list, resolved
 * in the list's own order. The join rows hold bare uuids and the finders
 * answer prefixed ids, hence `prefix`. The finders leave out soft-deleted
 * products and archived prices, so a list may come back shorter than its
 * count: the count is what the discount is scoped to.
 */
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

/** What the discount is scoped to; prices are list rows, named by product. */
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

/**
 * One discount with its targets, newest redemptions and timeline. A
 * soft-deleted discount is `unknown_discount`: the SDK's finder leaves it
 * out, as its list does.
 */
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

/** The SDK's invoice prefix, sliced the way {@link CUSTOMER_ID_PREFIX} is. */
const INVOICE_ID_PREFIX = "in_";

/** A line's row number: `il_<n>` counts up from the first line added. */
const lineNumber = (lineId: string): number =>
	Number(lineId.slice("il_".length));

/** Public ids match whatever case the caller typed the uuid in. */
const sameId = (stored: string | null, wanted: string): boolean =>
	stored !== null && stored.toLowerCase() === wanted.toLowerCase();

/**
 * The customer's display name, or null when no row exists. Reads through the
 * list's finder, so a soft-deleted customer is named on the detail as it is
 * in the list.
 */
export const readCustomerName = async (
	ctx: DomainContext,
	customerId: string,
): Promise<string | null> => {
	const [customer] = await ctx.internalAdapter.findCustomersByIds([
		customerId.slice(CUSTOMER_ID_PREFIX.length),
	]);
	return customer === undefined ? null : customerDisplayName(customer);
};

/**
 * Customers' display names by public id, read in one batch through the
 * list's finder, so soft-deleted customers are named as in the list.
 */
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

/**
 * Each listed customer's newest subscription (status and first item's
 * product) and what they have paid. Batched over the page: one grouped sum
 * for Total paid, so its cost follows the page rather than payment history,
 * and one read each for subscriptions, their items, the items' prices and
 * those prices' product names.
 */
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
	const subscriptionIds = [...newest.values()].map((row) => row.id);
	const items =
		subscriptionIds.length === 0
			? []
			: await ctx.adapter.findMany({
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

	for (const [customerUuid, row] of newest) {
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${customerUuid}`);
		if (snapshot === undefined) continue;
		const item = firstItem.get(row.id);
		const productId =
			item === undefined ? undefined : productOfPrice.get(item.price_id);
		snapshot.subscription = {
			id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
			status: row.status as SubscriptionStatus,
			productName:
				productId === undefined ? null : (productNames.get(productId) ?? null),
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

/** A page of invoices with their customers named: one customer read a page. */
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

/** A page of intents with their customers named: one customer read a page. */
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

/** A page of transactions with their customers named: one customer read a page. */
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

/**
 * The number search: one exact lookup, so at most one row and never a next
 * page. The list's other filters still apply to that row, so a number under
 * a filter it does not match is a miss like any other.
 */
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

/** One page of invoices, filtered and cursor-walked by the SDK. */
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

/**
 * One invoice with every line, its newest payment intents and its timeline.
 * Lines come from the item finder, not the invoice's embedded `lines`, which
 * carry no VAT or discount.
 */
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

/** The SDK's subscription prefixes, sliced the way {@link CUSTOMER_ID_PREFIX} is. */
const SUBSCRIPTION_ID_PREFIX = "sub_";
const SUBSCRIPTION_ITEM_ID_PREFIX = "si_";

/**
 * A subscription's items in the order they were added. The finders answer
 * in no stated order, and the plan a row shows is the first item's.
 */
const itemsInOrder = <
	Item extends { id: string; created_at: number },
>(subscription: {
	items: Item[];
}): Item[] =>
	[...subscription.items].sort(
		(a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
	);

/**
 * The product a price bills, named from the batch read beside it. The names
 * come from the rows themselves, so a product soft-deleted after the
 * subscription began is still named; the id stands in only for a row the
 * foreign key says cannot be missing.
 */
const productNameOf = (
	price: { product_id: string },
	productNames: ReadonlyMap<string, string>,
): string => productNames.get(price.product_id) ?? price.product_id;

/**
 * What a subscription's list row is built from: the finders' row carries
 * it, and so does every action callable's answer.
 */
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
 * What a subscription bills each period: every licensed item sharing the
 * anchor's currency and cadence, at its quantity. The anchor is the first
 * licensed item, or the first item when every one is metered. Metered items
 * are left out, as Senly's renewal leaves them out of the subtotal; usage is
 * invoiced on its own. A tiered price has no unit amount, so one tiered item
 * leaves the total unknown rather than short. A plan of only metered items has
 * no total either, and says so with `usageOnly`.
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

/**
 * A subscription as the list row and every action's answer show it. Status
 * and collection method arrive as the Postgres enum labels, which the columns
 * constrain, so the casts only re-attach the wire's unions.
 */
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

/**
 * Product names by public id. Read from the rows rather than through
 * `findProductsByIds`, which leaves soft-deleted products out: a
 * subscription keeps billing the product it was sold, deleted or not.
 */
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

/** Subscriptions as list rows: one customer read and one product read a page. */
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

/** One page of subscriptions, filtered and cursor-walked by the SDK. */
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

/**
 * The subscription `subscriptionId` names. A malformed id is refused here:
 * it would otherwise reach a uuid comparison and read as the instance
 * failing rather than as no such subscription.
 */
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

/**
 * One subscription as its list row shows it, for an action's answer: none
 * of the action callables name the customer or the product.
 */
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

/** An item's assigned seats: all of them counted, the newest listed. */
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

/**
 * One subscription with every item and its seats, and its newest invoices,
 * payment intents and events.
 */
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

/** The SDK's checkout session prefix, sliced the way {@link CUSTOMER_ID_PREFIX} is. */
const CHECKOUT_SESSION_ID_PREFIX = "cs_";

/** Lines in the order they were added: the first names the currency. */
const linesInOrder = (session: {
	line_items: SdkCheckoutSessionLineItem[];
}): SdkCheckoutSessionLineItem[] =>
	[...session.line_items].sort((a, b) => a.id - b.id);

/**
 * A checkout session as its list row and both writes' answers show it. A
 * line whose price is absent counts 0, which the foreign key rules out.
 * Mode and status are the Postgres enum labels, so the casts only re-attach
 * the wire's unions.
 */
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

/**
 * The sessions' prices by public id, one read for all of them. Read from
 * the rows rather than through `findPricesByIds`, which leaves archived
 * prices out: a session keeps its totals after its price is archived.
 */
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

/** One page of checkout sessions, filtered and cursor-walked by the SDK. */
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

/**
 * The checkout session `sessionId` names, with its lines. A malformed id is
 * refused here, as {@link findSubscription} does. The finder answers no
 * lines, so they are read beside it, every page of them: a session may carry
 * more lines than one page, and the list's rows embed them all.
 */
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

/** One checkout session as its list row shows it, for a write's answer. */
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

/**
 * One checkout session with its priced lines, the payment intent it made
 * and its newest events.
 */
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

/**
 * JSON that is neither a string nor a number becomes its JSON text, so each
 * property is one value in one cell and nothing is dropped.
 */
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

/** Events as rows, their customers named with one read a page. */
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

/** One page of usage events, newest event time first, filtered by the SDK. */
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

/**
 * The meter `meterId` names. A malformed id is refused here, as
 * {@link findSubscription} does.
 */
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

/**
 * One meter with the prices that bill it and its newest events. No adapter
 * finder reads prices by meter, so they come from the rows, archived ones
 * included: a retired price still billed through this meter once.
 */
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

/**
 * The customer a usage event is recorded for, or null when no live customer
 * has that id. A malformed id is no customer either.
 */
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
