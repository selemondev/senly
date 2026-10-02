/**
 * Wire contract for the domain lane: Senly objects, as opposed to the database
 * lane's raw tables. Imported by both the connector routes and the studio
 * shell, so it holds zod schemas, inferred types and constants only.
 *
 * Two conventions hold across every payload here:
 * - Timestamps are ISO 8601 strings; the lane converts the SDK's unix seconds
 *   once, at the edge, so the UI never guesses a unit.
 * - Money is an integer in the currency's minor unit, always next to its
 *   `currency`: a formatter needs both halves, and a float would lose cents.
 */
import {
	customerCreateSchema,
	customerUpdateSchema,
	discountCreateRequestSchema,
	discountUpdateRequestSchema,
	invoiceCreateRequestSchema,
	invoiceItemCreateSchema,
	invoiceItemUpdateSchema,
	invoiceUpdateRequestSchema,
	priceCreateSchema,
	priceTierCreateRequestSchema,
	priceUpdateSchema,
	productCreateRequestSchema,
	productUpdateRequestSchema,
} from "@senly/core/schemas";
import * as z from "zod";

export const DOMAIN_LANE_BASE = "/api/studio/domain";

export const CUSTOMERS_LIMIT_DEFAULT = 50;
export const CUSTOMERS_LIMIT_MAX = 100;

/**
 * How many rows each related list on the customer detail carries. The detail
 * view is a summary, not a paged explorer: the dedicated list surfaces page.
 */
export const CUSTOMER_DETAIL_RELATED_LIMIT = 10;

/** The window the overview's `…24h` counters look back over. */
export const OVERVIEW_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Page bounds the other domain lists share. */
export const DOMAIN_LIST_LIMIT_DEFAULT = 50;
export const DOMAIN_LIST_LIMIT_MAX = 100;

/** How many rows each related list on the other detail surfaces carries. */
export const DETAIL_RELATED_LIMIT = 10;

/**
 * The deliveries table inside the endpoint detail pages 25 rows where the
 * SDK's own list default is 10: that table is the reason a reader opens
 * the page, and a page that ends before the story does hides it.
 */
export const DELIVERIES_PAGE_DEFAULT = 25;

/**
 * Errors the lane reports with a stable code so the UI can explain them:
 * - `unknown_customer`: no such customer on this instance (or it is deleted).
 * - `unknown_<resource>`: no such payment intent, transaction, event,
 *   webhook endpoint, webhook delivery, product, price, discount, invoice,
 *   invoice line or subscription. A malformed id is the same verdict — a bad
 *   id is not that resource — so neither is distinguished from a row that is
 *   merely missing.
 * - `invoice_not_draft`: the write edits a draft, and the invoice has left
 *   DRAFT.
 * - `invoice_has_no_lines`: a draft cannot be finalized without a line.
 * - `invoice_status_changed`: the invoice's status no longer allows the
 *   action, because someone moved it first.
 * - `subscription_status_changed`: the subscription's status no longer allows
 *   the action, because someone moved it first.
 * - `subscription_already_canceled`: the subscription was canceled before
 *   the write reached it.
 * - `proration_credit_not_supported`: the instance cannot credit the unused
 *   part of the period for this subscription, so an immediate cancel must be
 *   sent without the credit.
 * - `unknown_checkout_session`: no such checkout session. A malformed id
 *   shares the verdict, as with every other `unknown_<resource>`.
 * - `checkout_session_not_open`: the session left OPEN (completed or expired)
 *   before the write reached it.
 * - `checkout_create_in_progress`: a create with the same idempotency key is
 *   still running, so this replay has no session to answer yet.
 * - `unknown_meter`: no such meter. A malformed id shares the verdict, as
 *   with every other `unknown_<resource>`.
 * - `customer_has_no_external_id`: a usage event names its customer by
 *   external id, and the chosen customer has none.
 * - `payment_in_progress`: a payment against the invoice, or the
 *   subscription's invoice, has not settled, so the action would race it.
 *   Nothing changed, and the payment's result can change the status the
 *   action depends on.
 * - `domain_unavailable`: the instance's `$context` never booted — or it
 *   exposes no callable surface to write through — so the request is not
 *   possible at all. Nothing the caller can fix.
 * - `invalid_query`: the request's query string did not parse.
 * - `read_only`: this connector is running read-only, so no mutation of any
 *   kind reaches the instance. A property of the connector, not the payload.
 * - `invalid_input`: the request body was refused — by the lane, against the
 *   SDK's own schema, or by the callable itself. The message says which field.
 * - `write_failed`: the callable was reached and the write did not happen for
 *   a reason the caller cannot act on. The real message is in the connector's
 *   output, never on the wire.
 */
export const domainErrorCodeSchema = z.enum([
	"unknown_customer",
	"unknown_payment_intent",
	"unknown_transaction",
	"unknown_event",
	"unknown_webhook_endpoint",
	"unknown_webhook_delivery",
	"unknown_product",
	"unknown_price",
	"unknown_discount",
	"unknown_invoice",
	"unknown_invoice_line",
	"invoice_not_draft",
	"invoice_has_no_lines",
	"invoice_status_changed",
	"unknown_subscription",
	"subscription_status_changed",
	"subscription_already_canceled",
	"proration_credit_not_supported",
	"unknown_checkout_session",
	"checkout_session_not_open",
	"checkout_create_in_progress",
	"unknown_meter",
	"customer_has_no_external_id",
	"payment_in_progress",
	"domain_unavailable",
	"invalid_query",
	"read_only",
	"invalid_input",
	"write_failed",
]);
export type DomainErrorCode = z.infer<typeof domainErrorCodeSchema>;

export const domainErrorSchema = z.object({
	code: domainErrorCodeSchema,
	message: z.string(),
});
export type DomainErrorBody = z.infer<typeof domainErrorSchema>;

/**
 * The overview's headline numbers.
 *
 * `customers` and `products` exclude soft-deleted rows, matching what the SDK
 * itself lists. The `…24h` pair counts rows created inside
 * {@link OVERVIEW_WINDOW_MS} of the moment the overview was generated.
 */
export const domainCountersSchema = z.object({
	customers: z.number().int(),
	products: z.number().int(),
	activeSubscriptions: z.number().int(),
	openInvoices: z.number().int(),
	paymentIntents24h: z.number().int(),
	failedWebhooks24h: z.number().int(),
});
export type DomainCounters = z.infer<typeof domainCountersSchema>;

export const domainOverviewSchema = z.object({
	counters: domainCountersSchema,
	/** When the counters were read, as an ISO 8601 string. */
	generatedAt: z.string(),
});
export type DomainOverview = z.infer<typeof domainOverviewSchema>;

/**
 * A customer as the explorer's grid shows it. `id` is the public, prefixed id
 * (`cus_…`) the SDK hands out — the same value the detail route and the list
 * cursors take.
 */
export const customerSummarySchema = z.object({
	id: z.string(),
	email: z.string().nullable(),
	phoneNumber: z.string().nullable(),
	firstName: z.string().nullable(),
	lastName: z.string().nullable(),
	externalId: z.string().nullable(),
	createdAt: z.string(),
});
export type CustomerSummary = z.infer<typeof customerSummarySchema>;

/**
 * Each enum mirrors the labels of the Postgres type its comment names, kept as
 * literals because studio does not depend on `@senly/shared`.
 */

/** `payment_intent_status`: an intent's lifecycle, terminal states included. */
export const paymentIntentStatusSchema = z.enum([
	"REQUIRES_CONFIRMATION",
	"PROCESSING",
	"REQUIRES_ACTION",
	"SUCCEEDED",
	"FAILED",
	"CANCELED",
]);
export type PaymentIntentStatus = z.infer<typeof paymentIntentStatusSchema>;

/** `transaction_type`: which way the money moved. */
export const transactionTypeSchema = z.enum(["PAYMENT", "REFUND"]);
export type TransactionType = z.infer<typeof transactionTypeSchema>;

/** `transaction_status`: a transaction's lifecycle, reversal included. */
export const transactionStatusSchema = z.enum([
	"PENDING",
	"COMPLETED",
	"FAILED",
	"REVERSED",
]);
export type TransactionStatus = z.infer<typeof transactionStatusSchema>;

/** `webhook_event_status`: a delivery's state, mid-retry included. */
export const deliveryStatusSchema = z.enum([
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"RETRYING",
]);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;

/** `webhook_trigger`: what caused a delivery attempt. */
export const deliveryTriggerSchema = z.enum(["SYSTEM", "MANUAL", "RETRY"]);
export type DeliveryTrigger = z.infer<typeof deliveryTriggerSchema>;

/** `InvoiceStatus` in `@senly/shared`. */
export const invoiceStatusSchema = z.enum([
	"DRAFT",
	"OPEN",
	"PAID",
	"VOID",
	"UNCOLLECTIBLE",
]);
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>;

/** `SubscriptionStatus` in `@senly/shared`. */
export const subscriptionStatusSchema = z.enum([
	"INCOMPLETE",
	"INCOMPLETE_EXPIRED",
	"TRIALING",
	"ACTIVE",
	"PAST_DUE",
	"CANCELED",
	"UNPAID",
	"PAUSED",
]);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

/** The newest subscription a customer holds, as the list's Subscription cell shows it. */
export const customerSubscriptionSnapshotSchema = z.object({
	id: z.string(),
	status: subscriptionStatusSchema,
	productName: z.string().nullable(),
});
export type CustomerSubscriptionSnapshot = z.infer<
	typeof customerSubscriptionSnapshotSchema
>;

/**
 * A customer as the list row shows it: the summary, the newest subscription,
 * and what the customer has paid, the sum of COMPLETED PAYMENT transactions in
 * minor units. Read in batches for the whole page, never per row.
 */
export const customerListRowSchema = customerSummarySchema.extend({
	subscription: customerSubscriptionSnapshotSchema.nullable(),
	totalPaid: z.object({ amount: z.number().int(), currency: z.string() }),
});
export type CustomerListRow = z.infer<typeof customerListRowSchema>;

/**
 * What `GET /api/studio/domain/customers` answers.
 *
 * `hasMore` is the SDK's own over-fetch-by-one verdict, not a total-count
 * comparison: the lane never counts a table to page it.
 */
export const customerListSchema = z.object({
	data: z.array(customerListRowSchema),
	hasMore: z.boolean(),
});
export type CustomerList = z.infer<typeof customerListSchema>;

/**
 * An event as the list shows it: what happened, the object it happened
 * to, and how the delivery fan-out is going — counters the detail's
 * Deliveries list backs row by row. `objectType`/`objectId` are null for
 * an event that carries no object reference — Senly emits those, and the
 * grid shows the event alone rather than inventing a blank object.
 */
export const eventSummarySchema = z.object({
	id: z.string(),
	type: z.string(),
	objectType: z.string().nullable(),
	objectId: z.string().nullable(),
	deliveryCount: z.number().int(),
	lastDeliveryStatus: z.string().nullable(),
	successfulDeliveries: z.number().int(),
	failedDeliveries: z.number().int(),
	createdAt: z.string(),
});
export type EventSummary = z.infer<typeof eventSummarySchema>;

export const customerSubscriptionSchema = z.object({
	id: z.string(),
	status: subscriptionStatusSchema,
	collectionMethod: z.string(),
	cancelAtPeriodEnd: z.boolean(),
	canceledAt: z.string().nullable(),
	currentPeriodStart: z.string(),
	currentPeriodEnd: z.string(),
	createdAt: z.string(),
});
export type CustomerSubscription = z.infer<typeof customerSubscriptionSchema>;

export const customerPaymentIntentSchema = z.object({
	id: z.string(),
	status: z.string(),
	provider: z.string(),
	/** Minor units of {@link customerPaymentIntentSchema.shape.currency}. */
	amount: z.number().int(),
	currency: z.string(),
	createdAt: z.string(),
});
export type CustomerPaymentIntent = z.infer<typeof customerPaymentIntentSchema>;

export const customerInvoiceSchema = z.object({
	id: z.string(),
	number: z.string(),
	status: invoiceStatusSchema,
	/** Minor units of {@link customerInvoiceSchema.shape.currency}. */
	total: z.number().int(),
	/** Minor units, and what a "pay now" action would charge. */
	amountDue: z.number().int(),
	currency: z.string(),
	dueDate: z.string().nullable(),
	createdAt: z.string(),
});
export type CustomerInvoice = z.infer<typeof customerInvoiceSchema>;

/**
 * A transaction on the customer detail's Transactions list; the row links out
 * to the transaction detail for the ledger behind it.
 */
export const customerTransactionSchema = z.object({
	id: z.string(),
	type: transactionTypeSchema,
	status: transactionStatusSchema,
	/** Minor units of {@link customerTransactionSchema.shape.currency}. */
	amount: z.number().int(),
	currency: z.string(),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type CustomerTransaction = z.infer<typeof customerTransactionSchema>;

/**
 * What `GET /api/studio/domain/customers/<id>` answers: the customer plus
 * the four related lists and the events that reference the customer, each
 * capped at {@link CUSTOMER_DETAIL_RELATED_LIMIT} and newest first.
 * `events` defaults to empty because the hosted UI also reads connector
 * releases that predate it.
 */
export const customerDetailSchema = z.object({
	customer: customerSummarySchema.extend({ metadata: z.unknown() }),
	subscriptions: z.array(customerSubscriptionSchema),
	paymentIntents: z.array(customerPaymentIntentSchema),
	invoices: z.array(customerInvoiceSchema),
	transactions: z.array(customerTransactionSchema),
	events: z.array(eventSummarySchema).default([]),
});
export type CustomerDetail = z.infer<typeof customerDetailSchema>;

/**
 * A customer's public id: the `cus_` prefix the SDK issues wrapped around the
 * row's uuid. Cursors and the detail path are matched against this shape so a
 * mistyped id is a caller error the lane names, rather than a uuid parse
 * failure deep in the driver that surfaces as "the instance is unreachable".
 */
export const customerIdSchema = z
	.string()
	.regex(
		/^cus_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a customer id of the form cus_<uuid>",
	);

/**
 * The customer list's query. The cursors and their semantics are the SDK's
 * (Stripe's): ids sort DESCENDING over uuidv7, so the newest customer is first.
 *
 * - `startingAfter: <last id on this page>` is the next page, the `limit` rows
 *   older than the cursor. `hasMore` says older rows remain.
 * - `endingBefore: <first id on this page>` is the previous page, the `limit`
 *   rows immediately newer than the cursor, still newest first. `hasMore` says
 *   newer rows remain.
 *
 * The two cursors are mutually exclusive. `search` is one trimmed term matched
 * as a case-insensitive substring of the email, phone number, first or last
 * name; a whitespace-only term is a caller error, not "match everything".
 */
export const customerListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(CUSTOMERS_LIMIT_MAX)
			.default(CUSTOMERS_LIMIT_DEFAULT),
		startingAfter: customerIdSchema.optional(),
		endingBefore: customerIdSchema.optional(),
		search: z.string().trim().min(1).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type CustomerListQueryInput = z.input<typeof customerListQuerySchema>;

/** Serialize a customer list query into the query string the route accepts. */
export const encodeCustomerListQuery = (
	query: CustomerListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.search !== undefined) params.set("search", query.search);
	return params.toString();
};

/** Parse the query string produced by {@link encodeCustomerListQuery}. */
export const decodeCustomerListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<CustomerListQuery> => {
	const limit = params.get("limit");
	return customerListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		search: params.get("search") ?? undefined,
	});
};

/**
 * What a create form may send. Derived from the SDK's `customerCreateSchema`,
 * never re-typed, so studio cannot accept a customer the API then refuses.
 * `id` is dropped: pinning the stored uuid has no form field, and a pinned one
 * could collide with an existing row.
 */
export const customerCreateInputSchema = customerCreateSchema.omit({
	id: true,
});
export type CustomerCreateInput = z.infer<typeof customerCreateInputSchema>;

/**
 * What an edit form may send: the SDK's schema unchanged, so the form follows
 * any rule the SDK tightens. A null `external_id` unlinks the customer from
 * the external system.
 */
export const customerUpdateInputSchema = customerUpdateSchema;
export type CustomerUpdateInput = z.infer<typeof customerUpdateInputSchema>;

/**
 * What a delete answers. The SDK's own delete response also carries
 * `object: "customer"`, which tells the UI nothing it does not already know
 * from the route it called.
 */
export const customerDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type CustomerDeleted = z.infer<typeof customerDeletedSchema>;

/**
 * The other resources' public ids, matched like {@link customerIdSchema} so a
 * mistyped id is a caller error rather than a driver-side uuid parse failure.
 */
export const paymentIntentIdSchema = z
	.string()
	.regex(
		/^pi_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a payment intent id of the form pi_<uuid>",
	);

export const transactionIdSchema = z
	.string()
	.regex(
		/^txn_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a transaction id of the form txn_<uuid>",
	);

export const eventIdSchema = z
	.string()
	.regex(
		/^evt_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected an event id of the form evt_<uuid>",
	);

export const webhookEndpointIdSchema = z
	.string()
	.regex(
		/^we_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a webhook endpoint id of the form we_<uuid>",
	);

export const webhookDeliveryIdSchema = z
	.string()
	.regex(
		/^whd_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a webhook delivery id of the form whd_<uuid>",
	);

/**
 * A payment intent as the list grid shows it. `customerId` is null for an
 * intent that belongs to no customer; the grid then shows the intent alone.
 */
export const paymentIntentSummarySchema = z.object({
	id: z.string(),
	status: paymentIntentStatusSchema,
	provider: z.string(),
	/** Minor units of {@link paymentIntentSummarySchema.shape.currency}. */
	amount: z.number().int(),
	currency: z.string(),
	customerId: z.string().nullable(),
	/** The customer's display name, null when the row names nobody. */
	customerName: z.string().nullable(),
	/** The M-Pesa MSISDN the push went to. */
	phoneNumber: z.string().nullable(),
	/** `provider_metadata.provider_receipt_number`, set once M-Pesa confirms. */
	receiptNumber: z.string().nullable(),
	/** `last_error.message`, for a FAILED intent's status tooltip. */
	failureMessage: z.string().nullable(),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type PaymentIntentSummary = z.infer<typeof paymentIntentSummarySchema>;

/** What `GET …/payment-intents` answers. */
export const paymentIntentListSchema = z.object({
	data: z.array(paymentIntentSummarySchema),
	hasMore: z.boolean(),
});
export type PaymentIntentList = z.infer<typeof paymentIntentListSchema>;

/**
 * A transaction as the list grid shows it: a movement of money, always
 * tied to the payment intent it settled or refunded.
 */
export const transactionSummarySchema = z.object({
	id: z.string(),
	type: transactionTypeSchema,
	status: transactionStatusSchema,
	customerId: z.string().nullable(),
	customerName: z.string().nullable(),
	paymentIntentId: z.string(),
	/** Minor units of {@link transactionSummarySchema.shape.currency}. */
	amount: z.number().int(),
	currency: z.string(),
	provider: z.string(),
	providerReference: z.string(),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type TransactionSummary = z.infer<typeof transactionSummarySchema>;

/** What `GET …/transactions` answers. */
export const transactionListSchema = z.object({
	data: z.array(transactionSummarySchema),
	hasMore: z.boolean(),
});
export type TransactionList = z.infer<typeof transactionListSchema>;

/** What `GET …/events` answers. */
export const eventListSchema = z.object({
	data: z.array(eventSummarySchema),
	hasMore: z.boolean(),
});
export type EventList = z.infer<typeof eventListSchema>;

/**
 * A webhook endpoint as the list shows it. `eventShape` stays a plain
 * string — the badge renders it, nothing branches on it.
 */
export const webhookEndpointSummarySchema = z.object({
	id: z.string(),
	url: z.string(),
	description: z.string().nullable(),
	isActive: z.boolean(),
	eventShape: z.string(),
	apiVersion: z.string(),
	createdAt: z.string(),
});
export type WebhookEndpointSummary = z.infer<
	typeof webhookEndpointSummarySchema
>;

/**
 * An endpoint as the list row shows it. `enabledEventCount` is the number of
 * event types the endpoint subscribes to; `failedDeliveries24h` counts FAILED
 * deliveries created in the 24 hours before the read.
 */
export const webhookEndpointListRowSchema = webhookEndpointSummarySchema.extend(
	{
		enabledEventCount: z.number().int(),
		failedDeliveries24h: z.number().int(),
	},
);
export type WebhookEndpointListRow = z.infer<
	typeof webhookEndpointListRowSchema
>;

/** What `GET …/webhook-endpoints` answers. */
export const webhookEndpointListSchema = z.object({
	data: z.array(webhookEndpointListRowSchema),
	hasMore: z.boolean(),
});
export type WebhookEndpointList = z.infer<typeof webhookEndpointListSchema>;

/**
 * A delivery as every deliveries table shows it. `statusCode` and
 * `responseTimeMs` are the LAST attempt's — the table keeps a counter and
 * the last attempt's facts, not a history, and there is no attempts table
 * to page. `nextRetryAt` is the schedule the sweeper honors.
 */
export const deliverySummarySchema = z.object({
	id: z.string(),
	endpointId: z.string(),
	eventId: z.string(),
	// The event's type, carried in the delivery payload; null when the
	// payload has none.
	eventType: z.string().nullable(),
	url: z.string(),
	status: deliveryStatusSchema,
	attempts: z.number().int(),
	statusCode: z.number().int().nullable(),
	responseTimeMs: z.number().int().nullable(),
	deliveredAt: z.string().nullable(),
	nextRetryAt: z.string().nullable(),
	trigger: deliveryTriggerSchema,
	createdAt: z.string(),
});
export type DeliverySummary = z.infer<typeof deliverySummarySchema>;

/** What `GET …/webhook-deliveries` answers. */
export const deliveryListSchema = z.object({
	data: z.array(deliverySummarySchema),
	hasMore: z.boolean(),
});
export type DeliveryList = z.infer<typeof deliveryListSchema>;

/**
 * One leg of a transaction's double entry. Rows group under their
 * `entryGroupId` in the view; the balance across a group is the writer's
 * invariant, not something the page re-derives. `direction` mirrors the
 * `ledger_direction` type.
 */
export const ledgerEntrySchema = z.object({
	id: z.string(),
	entryGroupId: z.string(),
	account: z.string(),
	direction: z.enum(["DEBIT", "CREDIT"]),
	/** Minor units of {@link ledgerEntrySchema.shape.currency}. */
	amount: z.number().int(),
	currency: z.string(),
	sourceType: z.string(),
	sourceId: z.string(),
	transactionId: z.string().nullable(),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

/**
 * A refund against a payment intent. `status` stays a plain string — the
 * refund lifecycle is the SDK's to word; studio displays it.
 */
export const refundSummarySchema = z.object({
	id: z.string(),
	paymentIntentId: z.string(),
	status: z.string(),
	/** Minor units of {@link refundSummarySchema.shape.currency}. */
	amount: z.number().int(),
	currency: z.string(),
	reason: z.string().nullable(),
	createdAt: z.string(),
});
export type RefundSummary = z.infer<typeof refundSummarySchema>;

/**
 * A payment intent as the detail route answers it: the summary plus the
 * provider's side of the story and the timestamps of its terminal states.
 * `providerMetadata`, `lastError` and `metadata` cross as passthrough
 * JSON — the provider's words are displayed, never interpreted.
 */
export const paymentIntentFullSchema = paymentIntentSummarySchema.extend({
	subscriptionId: z.string().nullable(),
	invoiceId: z.string().nullable(),
	providerTransactionId: z.string().nullable(),
	providerMetadata: z.unknown(),
	idempotencyKey: z.string().nullable(),
	lastError: z.unknown(),
	metadata: z.unknown(),
	completedAt: z.string().nullable(),
	canceledAt: z.string().nullable(),
	updatedAt: z.string(),
});
export type PaymentIntentFull = z.infer<typeof paymentIntentFullSchema>;

/**
 * What `GET …/payment-intents/<id>` answers: the intent, the events whose
 * object it is (the timeline), and its transactions and refunds — each
 * related list capped at {@link DETAIL_RELATED_LIMIT}, newest first.
 */
export const paymentIntentDetailSchema = z.object({
	intent: paymentIntentFullSchema,
	events: z.array(eventSummarySchema),
	transactions: z.array(transactionSummarySchema),
	refunds: z.array(refundSummarySchema),
});
export type PaymentIntentDetail = z.infer<typeof paymentIntentDetailSchema>;

/**
 * A transaction as the detail route answers it: the summary plus the
 * provider's reference and both metadata blobs, as passthrough JSON.
 */
export const transactionFullSchema = transactionSummarySchema.extend({
	providerMetadata: z.unknown(),
	metadata: z.unknown(),
	updatedAt: z.string(),
});
export type TransactionFull = z.infer<typeof transactionFullSchema>;

/**
 * What `GET …/transactions/<id>` answers: the transaction and every ledger
 * entry its double entry owns — all of them, not a page, because a
 * transaction's legs are few and only whole is the balance readable.
 */
export const transactionDetailSchema = z.object({
	transaction: transactionFullSchema,
	ledger: z.array(ledgerEntrySchema),
});
export type TransactionDetail = z.infer<typeof transactionDetailSchema>;

/**
 * An event as the detail route answers it: the summary plus the stored
 * `data` JSON verbatim and the delivery bookkeeping around it.
 */
export const eventFullSchema = eventSummarySchema.extend({
	data: z.unknown(),
	apiVersion: z.string(),
	idempotencyKey: z.string().nullable(),
	requestId: z.string().nullable(),
	lastDeliveredAt: z.string().nullable(),
});
export type EventFull = z.infer<typeof eventFullSchema>;

/**
 * What `GET …/events/<id>` answers: the event and its deliveries, newest
 * first.
 */
export const eventDetailSchema = z.object({
	event: eventFullSchema,
	deliveries: z.array(deliverySummarySchema),
});
export type EventDetail = z.infer<typeof eventDetailSchema>;

/**
 * A webhook endpoint as the detail route answers it: the summary plus the
 * events it subscribed to and its metadata, as passthrough JSON.
 */
export const webhookEndpointFullSchema = webhookEndpointSummarySchema.extend({
	enabledEvents: z.array(z.string()),
	metadata: z.unknown(),
	updatedAt: z.string(),
});
export type WebhookEndpointFull = z.infer<typeof webhookEndpointFullSchema>;

/**
 * What `GET …/webhook-endpoints/<id>` answers: the endpoint alone — its
 * deliveries page through the deliveries list with the endpoint filter,
 * on this route's own search params, not inside this body.
 */
export const webhookEndpointDetailSchema = z.object({
	endpoint: webhookEndpointFullSchema,
});
export type WebhookEndpointDetail = z.infer<typeof webhookEndpointDetailSchema>;

/**
 * A delivery as the detail route answers it: the summary plus the last
 * attempt's response body and error, and the exact payload and headers
 * that were sent.
 */
export const deliveryFullSchema = deliverySummarySchema.extend({
	responseBody: z.string().nullable(),
	error: z.string().nullable(),
	headers: z.record(z.string(), z.string()),
	payload: z.record(z.string(), z.unknown()),
	updatedAt: z.string(),
});
export type DeliveryFull = z.infer<typeof deliveryFullSchema>;

/**
 * What `GET …/webhook-deliveries/<id>` answers: the delivery flanked by
 * the event it carries and the endpoint it was sent to — the two rows
 * every link on that page needs. Either flank may be null: the event row
 * can be gone, and endpoints are soft-deleted while their deliveries
 * stay — a deleted endpoint must not 404 its own deliveries.
 */
export const webhookDeliveryDetailSchema = z.object({
	delivery: deliveryFullSchema,
	event: eventSummarySchema.nullable(),
	endpoint: webhookEndpointSummarySchema.nullable(),
});
export type WebhookDeliveryDetail = z.infer<typeof webhookDeliveryDetailSchema>;

/**
 * The other list queries mirror {@link customerListQuerySchema}: the same
 * cursors under their snake_case wire names, and only filters the instance's
 * list method understands.
 */
export const paymentIntentListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: paymentIntentIdSchema.optional(),
		endingBefore: paymentIntentIdSchema.optional(),
		customer: customerIdSchema.optional(),
		status: paymentIntentStatusSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type PaymentIntentListQuery = z.infer<
	typeof paymentIntentListQuerySchema
>;
/** The query a caller supplies: every field optional. */
export type PaymentIntentListQueryInput = z.input<
	typeof paymentIntentListQuerySchema
>;

/** Serialize a payment intent list query into the query string it accepts. */
export const encodePaymentIntentListQuery = (
	query: PaymentIntentListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.status !== undefined) params.set("status", query.status);
	return params.toString();
};

/** Parse the query string produced by {@link encodePaymentIntentListQuery}. */
export const decodePaymentIntentListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<PaymentIntentListQuery> => {
	const limit = params.get("limit");
	return paymentIntentListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		status: params.get("status") ?? undefined,
	});
};

/** The transactions list's query — the customer pair plus `type`. */
export const transactionListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: transactionIdSchema.optional(),
		endingBefore: transactionIdSchema.optional(),
		customer: customerIdSchema.optional(),
		status: transactionStatusSchema.optional(),
		type: transactionTypeSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type TransactionListQuery = z.infer<typeof transactionListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type TransactionListQueryInput = z.input<
	typeof transactionListQuerySchema
>;

/** Serialize a transaction list query into the query string it accepts. */
export const encodeTransactionListQuery = (
	query: TransactionListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.status !== undefined) params.set("status", query.status);
	if (query.type !== undefined) params.set("type", query.type);
	return params.toString();
};

/** Parse the query string produced by {@link encodeTransactionListQuery}. */
export const decodeTransactionListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<TransactionListQuery> => {
	const limit = params.get("limit");
	return transactionListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		status: params.get("status") ?? undefined,
		type: params.get("type") ?? undefined,
	});
};

/**
 * The events list's query. `type` is free text, not a registry lookup —
 * plugin events are unknowable to studio, so an unknown type answers an
 * empty list, never an error. `objectType`/`objectId` narrow to one
 * object's history. Each is trimmed, and a whitespace-only term is a
 * caller error rather than a silent "match everything".
 */
export const eventListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: eventIdSchema.optional(),
		endingBefore: eventIdSchema.optional(),
		type: z.string().trim().min(1).optional(),
		objectType: z.string().trim().min(1).optional(),
		objectId: z.string().trim().min(1).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type EventListQuery = z.infer<typeof eventListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type EventListQueryInput = z.input<typeof eventListQuerySchema>;

/** Serialize an events list query into the query string it accepts. */
export const encodeEventListQuery = (query: EventListQueryInput): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.type !== undefined) params.set("type", query.type);
	if (query.objectType !== undefined) {
		params.set("object_type", query.objectType);
	}
	if (query.objectId !== undefined) params.set("object_id", query.objectId);
	return params.toString();
};

/** Parse the query string produced by {@link encodeEventListQuery}. */
export const decodeEventListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<EventListQuery> => {
	const limit = params.get("limit");
	return eventListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		type: params.get("type") ?? undefined,
		objectType: params.get("object_type") ?? undefined,
		objectId: params.get("object_id") ?? undefined,
	});
};

/**
 * The endpoints list's query. `active` rides the wire as `true`/`false`;
 * anything else is a refused query, not a filter that silently disappears.
 */
export const webhookEndpointListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: webhookEndpointIdSchema.optional(),
		endingBefore: webhookEndpointIdSchema.optional(),
		active: z.boolean().optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type WebhookEndpointListQuery = z.infer<
	typeof webhookEndpointListQuerySchema
>;
/** The query a caller supplies: every field optional. */
export type WebhookEndpointListQueryInput = z.input<
	typeof webhookEndpointListQuerySchema
>;

/** Serialize an endpoints list query into the query string it accepts. */
export const encodeWebhookEndpointListQuery = (
	query: WebhookEndpointListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.active !== undefined) params.set("active", String(query.active));
	return params.toString();
};

/**
 * `true`/`false` on the wire to a boolean; anything else is handed back
 * for the schema to refuse, so no filter disappears silently.
 */
const activeParam = (value: string): boolean | string => {
	if (value === "true") return true;
	if (value === "false") return false;
	return value;
};

/** Parse the query string produced by {@link encodeWebhookEndpointListQuery}. */
export const decodeWebhookEndpointListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<WebhookEndpointListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return webhookEndpointListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
	});
};

/** The deliveries list's query, scoped to one endpoint or one status. */
export const deliveryListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: webhookDeliveryIdSchema.optional(),
		endingBefore: webhookDeliveryIdSchema.optional(),
		endpointId: webhookEndpointIdSchema.optional(),
		status: deliveryStatusSchema.optional(),
		createdAfter: z.iso.datetime().optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type DeliveryListQuery = z.infer<typeof deliveryListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type DeliveryListQueryInput = z.input<typeof deliveryListQuerySchema>;

/** Serialize a deliveries list query into the query string it accepts. */
export const encodeDeliveryListQuery = (
	query: DeliveryListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.endpointId !== undefined) {
		params.set("endpoint_id", query.endpointId);
	}
	if (query.status !== undefined) params.set("status", query.status);
	if (query.createdAfter !== undefined)
		params.set("created_after", query.createdAfter);
	return params.toString();
};

/** Parse the query string produced by {@link encodeDeliveryListQuery}. */
export const decodeDeliveryListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<DeliveryListQuery> => {
	const limit = params.get("limit");
	return deliveryListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		endpointId: params.get("endpoint_id") ?? undefined,
		status: params.get("status") ?? undefined,
		createdAfter: params.get("created_after") ?? undefined,
	});
};

/**
 * The catalog's public ids, each {@link customerIdSchema}'s verdict for its
 * own prefix.
 */
export const productIdSchema = z
	.string()
	.regex(
		/^prod_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a product id of the form prod_<uuid>",
	);

export const priceIdSchema = z
	.string()
	.regex(
		/^price_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a price id of the form price_<uuid>",
	);

/**
 * The price enums. Each mirrors a `@senly/shared` enum by value, restated
 * because studio does not depend on `@senly/shared`.
 */

/** `Price` in `@senly/shared`: how a price bills. */
export const priceTypeSchema = z.enum(["ONE_TIME", "RECURRING", "METERED"]);
export type PriceType = z.infer<typeof priceTypeSchema>;

/** `Model` in `@senly/shared`: how quantity becomes an amount. */
export const pricingModelSchema = z.enum([
	"FLAT",
	"PER_UNIT",
	"TIERED",
	"VOLUME",
	"PACKAGE",
]);
export type PricingModel = z.infer<typeof pricingModelSchema>;

/** `BillingInterval` in `@senly/shared`: a recurring price's period. */
export const billingIntervalSchema = z.enum(["DAY", "WEEK", "MONTH", "YEAR"]);
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

/**
 * A price as every price row shows it. `unitAmount` is null for the tiered
 * models, whose amounts live in their tiers; `billingInterval` and its count
 * are null for a price that does not recur.
 */
export const priceSummarySchema = z.object({
	id: z.string(),
	productId: z.string(),
	unitAmount: z.number().int().nullable(),
	currency: z.string(),
	type: priceTypeSchema,
	model: pricingModelSchema,
	billingInterval: billingIntervalSchema.nullable(),
	billingIntervalCount: z.number().int().nullable(),
	active: z.boolean(),
	archivedAt: z.string().nullable(),
	isDefault: z.boolean(),
	createdAt: z.string(),
});
export type PriceSummary = z.infer<typeof priceSummarySchema>;

/**
 * A product as the list shows it, with its default price inline so the row
 * can state what the product costs without a second read.
 */
export const productSummarySchema = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	type: z.enum(["service", "good"]).nullable(),
	active: z.boolean(),
	defaultPrice: priceSummarySchema.nullable(),
	createdAt: z.string(),
});
export type ProductSummary = z.infer<typeof productSummarySchema>;

/** A product as the list row shows it: the summary and its active price count. */
export const productListRowSchema = productSummarySchema.extend({
	priceCount: z.number().int(),
});
export type ProductListRow = z.infer<typeof productListRowSchema>;

/** What `GET …/products` answers. */
export const productListSchema = z.object({
	data: z.array(productListRowSchema),
	hasMore: z.boolean(),
});
export type ProductList = z.infer<typeof productListSchema>;

/** A good's package: the SDK's four flat numbers. */
export const packageDimensionsSchema = z.object({
	height: z.number(),
	length: z.number(),
	weight: z.number(),
	width: z.number(),
});

/**
 * A product as the detail route answers it: the summary plus every field the
 * details card shows, metadata as passthrough JSON.
 */
export const productFullSchema = productSummarySchema.extend({
	images: z.array(z.string()),
	url: z.string().nullable(),
	shippable: z.boolean().nullable(),
	packageDimensions: packageDimensionsSchema.nullable(),
	tax: z.number().nullable(),
	marketingFeatures: z.array(z.object({ name: z.string() })),
	metadata: z.unknown(),
	updatedAt: z.string().nullable(),
});
export type ProductFull = z.infer<typeof productFullSchema>;

/**
 * What `GET …/products/<id>` answers: the product, every price that is not
 * archived, the newest archived prices with their total beside them (the
 * "Show archived (N)" toggle needs the count, not the whole history), and
 * the timeline capped at {@link DETAIL_RELATED_LIMIT}.
 */
export const productDetailSchema = z.object({
	product: productFullSchema,
	prices: z.array(priceSummarySchema),
	archivedPrices: z.array(priceSummarySchema),
	archivedPriceCount: z.number().int(),
	events: z.array(eventSummarySchema),
});
export type ProductDetail = z.infer<typeof productDetailSchema>;

/**
 * The products list's query — the customer pair plus `active`. `search`
 * matches the name case-insensitively; its cap keeps a pasted paragraph
 * from becoming a scan pattern.
 */
export const productListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: productIdSchema.optional(),
		endingBefore: productIdSchema.optional(),
		active: z.boolean().optional(),
		search: z.string().trim().min(1).max(100).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type ProductListQuery = z.infer<typeof productListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type ProductListQueryInput = z.input<typeof productListQuerySchema>;

/** Serialize a products list query into the query string it accepts. */
export const encodeProductListQuery = (
	query: ProductListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.active !== undefined) params.set("active", String(query.active));
	if (query.search !== undefined) params.set("search", query.search);
	return params.toString();
};

/** Parse the query string produced by {@link encodeProductListQuery}. */
export const decodeProductListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<ProductListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return productListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		search: params.get("search") ?? undefined,
	});
};

/**
 * What a product form may send: the SDK's own request schemas, aliased
 * rather than narrowed, for {@link customerUpdateInputSchema}'s reason —
 * the callable parses these very schemas, so a copy could only drift.
 */
export const productCreateInputSchema = productCreateRequestSchema;
export type ProductCreateInput = z.infer<typeof productCreateInputSchema>;

export const productUpdateInputSchema = productUpdateRequestSchema;
export type ProductUpdateInput = z.infer<typeof productUpdateInputSchema>;

/** What a product delete answers, trimmed as {@link customerDeletedSchema}. */
export const productDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type ProductDeleted = z.infer<typeof productDeletedSchema>;

/** A meter's public id, {@link customerIdSchema}'s verdict for `mtr_`. */
export const meterIdSchema = z
	.string()
	.regex(
		/^mtr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a meter id of the form mtr_<uuid>",
	);

/**
 * A meter as its list, its detail and the usage-based price form show it.
 * `aggregation` stays a plain string: the price form copies it, nothing
 * branches on it. `aggregationProperty` is null for COUNT.
 */
export const meterSummarySchema = z.object({
	id: z.string(),
	name: z.string(),
	slug: z.string(),
	eventName: z.string(),
	aggregation: z.string(),
	aggregationProperty: z.string().nullable(),
	active: z.boolean(),
	createdAt: z.string(),
});
export type MeterSummary = z.infer<typeof meterSummarySchema>;

/** What `GET …/meters` answers. */
export const meterListSchema = z.object({
	data: z.array(meterSummarySchema),
	hasMore: z.boolean(),
});
export type MeterList = z.infer<typeof meterListSchema>;

/**
 * One row of a graduated or volume price's tier table. `upTo` is null on the
 * last tier, which runs unbounded.
 */
export const priceTierSchema = z.object({
	upTo: z.number().int().nullable(),
	unitAmount: z.number().int(),
	flatAmount: z.number().int(),
});
export type PriceTier = z.infer<typeof priceTierSchema>;

/**
 * A price as the detail route answers it: the summary plus the usage-based
 * settings and trial, metadata as passthrough JSON. `transformQuantity`
 * is always present, its halves null when the price does not transform.
 */
export const priceFullSchema = priceSummarySchema.extend({
	meterId: z.string().nullable(),
	trialPeriodDays: z.number().int().nullable(),
	usageAggregation: z.string().nullable(),
	transformQuantity: z.object({
		divideBy: z.number().nullable(),
		round: z.string().nullable(),
	}),
	metadata: z.unknown(),
	updatedAt: z.string().nullable(),
});
export type PriceFull = z.infer<typeof priceFullSchema>;

/**
 * What `GET …/prices/<id>` answers: the price, its tier table (empty for
 * the models that have none), the product that owns it, the meter a
 * metered price reads, and the timeline capped at
 * {@link DETAIL_RELATED_LIMIT}.
 */
export const priceDetailSchema = z.object({
	price: priceFullSchema,
	tiers: z.array(priceTierSchema),
	// A product can be soft-deleted while its inactive prices remain.
	product: productSummarySchema.nullable(),
	meter: meterSummarySchema.nullable(),
	events: z.array(eventSummarySchema),
});
export type PriceDetail = z.infer<typeof priceDetailSchema>;

/**
 * A price's state as the list filters it. Archived is its own state, not a
 * flavour of inactive: an archived price can never be reactivated, an
 * inactive one can.
 */
export const priceStatusSchema = z.enum(["active", "inactive", "archived"]);
export type PriceStatus = z.infer<typeof priceStatusSchema>;

/**
 * A price as the prices list shows it: the summary plus its product's name,
 * so a cross-product index says whose each price is. `productName` is null
 * when the product was soft-deleted while its prices remain.
 */
export const priceListRowSchema = priceSummarySchema.extend({
	productName: z.string().nullable(),
});
export type PriceListRow = z.infer<typeof priceListRowSchema>;

/** What `GET …/prices` answers. */
export const priceListSchema = z.object({
	data: z.array(priceListRowSchema),
	hasMore: z.boolean(),
});
export type PriceList = z.infer<typeof priceListSchema>;

/** The prices list's query — the customer pair plus the four filters. */
export const priceListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: priceIdSchema.optional(),
		endingBefore: priceIdSchema.optional(),
		product: productIdSchema.optional(),
		status: priceStatusSchema.optional(),
		type: priceTypeSchema.optional(),
		model: pricingModelSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type PriceListQuery = z.infer<typeof priceListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type PriceListQueryInput = z.input<typeof priceListQuerySchema>;

/** Serialize a prices list query into the query string it accepts. */
export const encodePriceListQuery = (query: PriceListQueryInput): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.product !== undefined) params.set("product", query.product);
	if (query.status !== undefined) params.set("status", query.status);
	if (query.type !== undefined) params.set("type", query.type);
	if (query.model !== undefined) params.set("model", query.model);
	return params.toString();
};

/** Parse the query string produced by {@link encodePriceListQuery}. */
export const decodePriceListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<PriceListQuery> => {
	const limit = params.get("limit");
	return priceListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		product: params.get("product") ?? undefined,
		status: params.get("status") ?? undefined,
		type: params.get("type") ?? undefined,
		model: params.get("model") ?? undefined,
	});
};

/**
 * What the price form sends: the SDK's create schema, its own refinements
 * intact, plus the two things the SDK takes as separate calls — the tier
 * table and "make this the default". The lane sequences those calls; the
 * refine below is the one rule that spans them. Tier ordering stays the
 * tiers route's to enforce, so its sentence is the one a violation shows.
 */
export const priceCreateInputSchema = priceCreateSchema
	.extend({
		tiers: z.array(priceTierCreateRequestSchema).min(1).max(50).optional(),
		makeDefault: z.boolean().optional(),
	})
	.refine(
		(input) =>
			(input.pricing_model === "TIERED" || input.pricing_model === "VOLUME") ===
			(input.tiers !== undefined),
		{
			message:
				"Graduated and volume prices need a tier table; other models take none.",
			path: ["tiers"],
		},
	);
/** The parsed create the lane runs: the SDK's defaults filled in. */
export type PriceCreateInput = z.infer<typeof priceCreateInputSchema>;
/** What a form supplies: the defaulted fields optional. */
export type PriceCreateInputDraft = z.input<typeof priceCreateInputSchema>;

/**
 * The closing sentences of a price create's error when the instance refused
 * the tier table after the price was made. They say the price exists, which
 * a caller must not report as "nothing was saved": either it was archived,
 * or (the second, after the price's id) archiving it failed too.
 */
export const TIERS_REFUSED_ARCHIVED =
	"The new price was archived, so nothing is live.";
export const TIERS_REFUSED_UNARCHIVED =
	"could not be archived; archive it from its page.";

/**
 * What a price form may change once the price exists: the SDK's own update
 * schema, aliased for {@link customerUpdateInputSchema}'s reason.
 */
export const priceUpdateInputSchema = priceUpdateSchema;
export type PriceUpdateInput = z.infer<typeof priceUpdateInputSchema>;

/**
 * What a price archive answers. Archiving is the SDK's delete for a price,
 * and it is final, so the verdict is named for what actually happened.
 */
export const priceArchivedSchema = z.object({
	id: z.string(),
	archived: z.literal(true),
});
export type PriceArchived = z.infer<typeof priceArchivedSchema>;

/**
 * What a price create answers. The create is a sequence of SDK calls, and
 * the steps after the first can fail with the price already made: `partial`
 * names the price that exists and the step that did not happen, so the UI
 * can say so instead of offering a retry that would duplicate it.
 */
export const priceCreateResultSchema = z.union([
	z.object({ price: priceSummarySchema }),
	z.object({
		partial: z.object({
			priceId: z.string(),
			failedStep: z.enum(["activate", "make_default"]),
			message: z.string(),
		}),
	}),
]);
export type PriceCreateResult = z.infer<typeof priceCreateResultSchema>;

// Discounts: the SDK's coupon and promotion code in one resource.

/** A discount's public id, {@link customerIdSchema}'s verdict for `di_`. */
export const discountIdSchema = z
	.string()
	.regex(
		/^di_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a discount id of the form di_<uuid>",
	);

/** `Discount` in `@senly/shared`: what `value` counts. */
export const discountTypeSchema = z.enum(["PERCENTAGE", "FIXED_AMOUNT"]);
export type DiscountType = z.infer<typeof discountTypeSchema>;

/** `DiscountDuration` in `@senly/shared`: how many periods it applies to. */
export const discountDurationSchema = z.enum(["ONCE", "FOREVER", "REPEATING"]);
export type DiscountDuration = z.infer<typeof discountDurationSchema>;

/**
 * Whether a code would be accepted right now, and if not the first reason
 * why. The SDK's own `valid` is one boolean; the list badge has to say
 * which of these a dead code is, so studio decides it in
 * {@link discountStateFrom}.
 */
export const discountStateSchema = z.enum([
	"valid",
	"scheduled",
	"expired",
	"used_up",
	"inactive",
]);
export type DiscountState = z.infer<typeof discountStateSchema>;

/**
 * A discount as every discount row shows it. A fixed amount is KES minor
 * units: the SDK's discount carries no currency, and KES is its only one.
 */
export const discountSummarySchema = z.object({
	id: z.string(),
	code: z.string(),
	name: z.string().nullable(),
	type: discountTypeSchema,
	value: z.number().int(),
	duration: discountDurationSchema,
	durationInMonths: z.number().int().nullable(),
	maxUses: z.number().int().nullable(),
	timesRedeemed: z.number().int(),
	state: discountStateSchema,
	active: z.boolean(),
	startsAt: z.string().nullable(),
	expiresAt: z.string().nullable(),
	createdAt: z.string(),
});
export type DiscountSummary = z.infer<typeof discountSummarySchema>;

/**
 * A discount's state from the fields that decide it, first reason wins: a
 * switched-off code is inactive whatever else holds, and a spent one is used
 * up even inside its window. A window edge equal to `now` counts as reached.
 */
export const discountStateFrom = (
	row: Pick<
		DiscountSummary,
		"active" | "maxUses" | "timesRedeemed" | "startsAt" | "expiresAt"
	>,
	now: Date,
): DiscountState => {
	if (!row.active) return "inactive";
	if (row.maxUses !== null && row.timesRedeemed >= row.maxUses) {
		return "used_up";
	}
	const at = now.getTime();
	if (row.startsAt !== null && Date.parse(row.startsAt) > at) {
		return "scheduled";
	}
	if (row.expiresAt !== null && Date.parse(row.expiresAt) <= at) {
		return "expired";
	}
	return "valid";
};

/** What `GET …/discounts` answers. */
export const discountListSchema = z.object({
	data: z.array(discountSummarySchema),
	hasMore: z.boolean(),
});
export type DiscountList = z.infer<typeof discountListSchema>;

/**
 * A discount as the detail route answers it: the summary plus the terms and
 * targeting flags, metadata as passthrough JSON.
 */
export const discountFullSchema = discountSummarySchema.extend({
	description: z.string().nullable(),
	minimumAmount: z.number().int(),
	maximumDiscountAmount: z.number().int(),
	maxUsesPerCustomer: z.number().int(),
	firstTimeCustomerOnly: z.boolean(),
	appliesToAllProducts: z.boolean(),
	appliesToAllPrices: z.boolean(),
	appliesToAllCustomers: z.boolean(),
	metadata: z.unknown(),
	updatedAt: z.string().nullable(),
});
export type DiscountFull = z.infer<typeof discountFullSchema>;

/**
 * What a discount is scoped to, each list resolved to summaries and capped
 * at {@link DOMAIN_LIST_LIMIT_DEFAULT} with the full count beside it. A list
 * is empty when its `appliesToAll…` flag is set. Prices are list rows, so
 * two prices of the same amount still say whose each one is.
 */
export const discountTargetsSchema = z.object({
	products: z.array(productSummarySchema),
	productCount: z.number().int(),
	prices: z.array(priceListRowSchema),
	priceCount: z.number().int(),
	customers: z.array(customerSummarySchema),
	customerCount: z.number().int(),
});
export type DiscountTargets = z.infer<typeof discountTargetsSchema>;

/**
 * One use of a discount, read-only: checkout and invoicing make these.
 * `discountAmount` is what it took off, in the discount's minor units.
 */
export const discountRedemptionSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	discountAmount: z.number().int(),
	createdAt: z.string(),
});
export type DiscountRedemption = z.infer<typeof discountRedemptionSchema>;

/**
 * What `GET …/discounts/<id>` answers: the discount, its targets, the newest
 * redemptions and the timeline, both capped at {@link DETAIL_RELATED_LIMIT}.
 */
export const discountDetailSchema = z.object({
	discount: discountFullSchema,
	targets: discountTargetsSchema,
	redemptions: z.array(discountRedemptionSchema),
	events: z.array(eventSummarySchema),
});
export type DiscountDetail = z.infer<typeof discountDetailSchema>;

/**
 * The discounts list's query — the customer pair plus the SDK list's own
 * two filters. `code` is capped at the SDK's own code length.
 */
export const discountListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: discountIdSchema.optional(),
		endingBefore: discountIdSchema.optional(),
		code: z.string().trim().min(1).max(50).optional(),
		active: z.boolean().optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type DiscountListQuery = z.infer<typeof discountListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type DiscountListQueryInput = z.input<typeof discountListQuerySchema>;

/** Serialize a discounts list query into the query string it accepts. */
export const encodeDiscountListQuery = (
	query: DiscountListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.code !== undefined) params.set("code", query.code);
	if (query.active !== undefined) params.set("active", String(query.active));
	return params.toString();
};

/** Parse the query string produced by {@link encodeDiscountListQuery}. */
export const decodeDiscountListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<DiscountListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return discountListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		code: params.get("code") ?? undefined,
		active: active === null ? undefined : activeParam(active),
	});
};

/**
 * What a discount form may send: the SDK's own request schemas, aliased for
 * {@link customerUpdateInputSchema}'s reason. The update schema has no code,
 * type, value or duration: those are fixed once a code can be redeemed.
 */
export const discountCreateInputSchema = discountCreateRequestSchema;
/** The parsed create the lane runs: the SDK's defaults filled in. */
export type DiscountCreateInput = z.infer<typeof discountCreateInputSchema>;
/** What a form supplies: the defaulted fields optional. */
export type DiscountCreateInputDraft = z.input<
	typeof discountCreateInputSchema
>;

export const discountUpdateInputSchema = discountUpdateRequestSchema;
export type DiscountUpdateInput = z.infer<typeof discountUpdateInputSchema>;

/** What a discount delete answers, trimmed as {@link customerDeletedSchema}. */
export const discountDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type DiscountDeleted = z.infer<typeof discountDeletedSchema>;

// Invoices: drafts written through the SDK, statuses moved by its machine.

/** An invoice's public id, {@link customerIdSchema}'s verdict for `in_`. */
export const invoiceIdSchema = z
	.string()
	.regex(
		/^in_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected an invoice id of the form in_<uuid>",
	);

/** A line's public id: the SDK's bigint row id behind `il_`, not a uuid. */
export const invoiceLineIdSchema = z
	.string()
	.regex(
		/^il_[1-9]\d*$/,
		"Expected an invoice line id of the form il_<number>",
	);

/** A subscription's public id, {@link customerIdSchema}'s verdict for `sub_`. */
export const subscriptionIdSchema = z
	.string()
	.regex(
		/^sub_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a subscription id of the form sub_<uuid>",
	);

/** `CollectionMethod` in `@senly/shared`. */
export const invoiceCollectionMethodSchema = z.enum([
	"CHARGE_AUTOMATICALLY",
	"SEND_INVOICE",
]);
export type InvoiceCollectionMethod = z.infer<
	typeof invoiceCollectionMethodSchema
>;

/**
 * An invoice as every invoice row shows it. `customerName` is read from the
 * customer row, never the invoice's snapshot columns, which api-created
 * invoices leave empty; null when the row is gone or names nobody.
 */
export const invoiceSummarySchema = z.object({
	id: z.string(),
	number: z.string(),
	status: invoiceStatusSchema,
	customerId: z.string(),
	customerName: z.string().nullable(),
	collectionMethod: invoiceCollectionMethodSchema,
	currency: z.string(),
	total: z.number().int(),
	amountDue: z.number().int(),
	dueDate: z.string().nullable(),
	paidAt: z.string().nullable(),
	createdAt: z.string(),
});
export type InvoiceSummary = z.infer<typeof invoiceSummarySchema>;

/** What `GET …/invoices` answers. */
export const invoiceListSchema = z.object({
	data: z.array(invoiceSummarySchema),
	hasMore: z.boolean(),
});
export type InvoiceList = z.infer<typeof invoiceListSchema>;

/** One line of an invoice, in the invoice's currency. */
export const invoiceLineSchema = z.object({
	id: z.string(),
	description: z.string(),
	quantity: z.number().int(),
	unitAmount: z.number().int(),
	amount: z.number().int(),
	taxAmount: z.number().int(),
	discountAmount: z.number().int(),
	priceId: z.string().nullable(),
	periodStart: z.string().nullable(),
	periodEnd: z.string().nullable(),
});
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

/**
 * An invoice as the detail route answers it. `daysUntilDue` is a draft's
 * send-invoice setting; the SDK keeps only the due date it produced, so the
 * lane reads the setting back from it and answers null once finalize may
 * have moved that date.
 */
export const invoiceFullSchema = invoiceSummarySchema.extend({
	description: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	subtotal: z.number().int(),
	tax: z.number().int(),
	discount: z.number().int(),
	amountPaid: z.number().int(),
	daysUntilDue: z.number().int().nullable(),
	periodStart: z.string().nullable(),
	periodEnd: z.string().nullable(),
	finalizedAt: z.string().nullable(),
	voidedAt: z.string().nullable(),
	markedUncollectibleAt: z.string().nullable(),
});
export type InvoiceFull = z.infer<typeof invoiceFullSchema>;

/**
 * What `GET …/invoices/<id>` answers: the invoice, every line in the order
 * it was added, and its newest payment intents and events, each capped at
 * {@link DETAIL_RELATED_LIMIT}.
 */
export const invoiceDetailSchema = z.object({
	invoice: invoiceFullSchema,
	lines: z.array(invoiceLineSchema),
	paymentIntents: z.array(paymentIntentSummarySchema),
	timeline: z.array(eventSummarySchema),
});
export type InvoiceDetail = z.infer<typeof invoiceDetailSchema>;

/**
 * The invoices list's query: the SDK list's three filters plus an exact
 * number. Numbers are `INV-` and upper-case hex, so case is folded.
 */
export const invoiceListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: invoiceIdSchema.optional(),
		endingBefore: invoiceIdSchema.optional(),
		status: invoiceStatusSchema.optional(),
		customer: customerIdSchema.optional(),
		subscription: subscriptionIdSchema.optional(),
		number: z.string().trim().toUpperCase().min(1).max(20).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type InvoiceListQueryInput = z.input<typeof invoiceListQuerySchema>;

/** Serialize an invoices list query into the query string it accepts. */
export const encodeInvoiceListQuery = (
	query: InvoiceListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.status !== undefined) params.set("status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.subscription !== undefined) {
		params.set("subscription", query.subscription);
	}
	if (query.number !== undefined) params.set("number", query.number);
	return params.toString();
};

/** Parse the query string produced by {@link encodeInvoiceListQuery}. */
export const decodeInvoiceListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<InvoiceListQuery> => {
	const limit = params.get("limit");
	return invoiceListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: params.get("status") ?? undefined,
		customer: params.get("customer") ?? undefined,
		subscription: params.get("subscription") ?? undefined,
		number: params.get("number") ?? undefined,
	});
};

/**
 * What an invoice form may send: the SDK's own request schemas, aliased for
 * {@link customerUpdateInputSchema}'s reason.
 */
export const invoiceCreateInputSchema = invoiceCreateRequestSchema;
/** The parsed create the lane runs: the SDK's defaults filled in. */
export type InvoiceCreateInput = z.infer<typeof invoiceCreateInputSchema>;
/** What a form supplies: the defaulted fields optional. */
export type InvoiceCreateInputDraft = z.input<typeof invoiceCreateInputSchema>;

export const invoiceUpdateInputSchema = invoiceUpdateRequestSchema;
export type InvoiceUpdateInput = z.infer<typeof invoiceUpdateInputSchema>;

// zod refuses `.omit()` on a refined object, so the shape is rebuilt without
// `invoice_id`. The SDK's period refinement still runs: the item route
// validates the full request the lane sends.
const { invoice_id: _invoiceId, ...invoiceLineCreateShape } =
	invoiceItemCreateSchema.shape;

/** A line create without its invoice: the lane fills that in from the path. */
export const invoiceLineCreateInputSchema = z.object(invoiceLineCreateShape);
export type InvoiceLineCreateInput = z.infer<
	typeof invoiceLineCreateInputSchema
>;
export type InvoiceLineCreateInputDraft = z.input<
	typeof invoiceLineCreateInputSchema
>;

export const invoiceLineUpdateInputSchema = invoiceItemUpdateSchema;
export type InvoiceLineUpdateInput = z.infer<
	typeof invoiceLineUpdateInputSchema
>;

/** What a line delete answers, trimmed as {@link customerDeletedSchema}. */
export const invoiceLineDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type InvoiceLineDeleted = z.infer<typeof invoiceLineDeletedSchema>;

// Subscriptions: read, and moved between statuses through the SDK's actions.

/**
 * What a subscription bills each period. `productName`, `unitAmount` and
 * `quantity` are the anchor item's: the first licensed item in
 * `itemsInOrder`, or the first item when every one is metered. `amount` sums
 * unit amount × quantity over every licensed item whose price shares the
 * anchor's currency and cadence; `itemCount` counts the items it sums.
 * `amount` is null when one of those prices is tiered, and when there is no
 * licensed item at all, which `usageOnly` marks: usage is invoiced on its
 * own, so the plan has no fixed amount. `unitAmount` is null for a tiered
 * price; the interval pair for a price that does not recur.
 *
 * The hosted UI also reads connector releases that predate `quantity`,
 * `amount`, `itemCount` and `usageOnly`; their plan parses as it read then,
 * the first item's unit amount at quantity 1.
 */
export const subscriptionPlanSchema = z
	.object({
		productName: z.string(),
		unitAmount: z.number().int().nullable(),
		quantity: z.number().int().default(1),
		amount: z.number().int().nullable().optional(),
		itemCount: z.number().int().default(1),
		usageOnly: z.boolean().default(false),
		currency: z.string(),
		interval: z.string().nullable(),
		intervalCount: z.number().int().nullable(),
	})
	.transform(({ amount, ...plan }) => ({
		...plan,
		amount: amount === undefined ? plan.unitAmount : amount,
	}));
export type SubscriptionPlan = z.infer<typeof subscriptionPlanSchema>;

/**
 * A subscription as the list row and every action's answer show it.
 * `customerName` is read from the customer row, as invoices do; `plan` is
 * null for a subscription without items.
 */
export const subscriptionSummarySchema = z.object({
	id: subscriptionIdSchema,
	customerId: customerIdSchema,
	customerName: z.string().nullable(),
	status: subscriptionStatusSchema,
	plan: subscriptionPlanSchema.nullable(),
	collectionMethod: invoiceCollectionMethodSchema,
	cancelAtPeriodEnd: z.boolean(),
	canceledAt: z.string().nullable(),
	currentPeriodStart: z.string().nullable(),
	currentPeriodEnd: z.string().nullable(),
	trialEnd: z.string().nullable(),
	createdAt: z.string(),
});
export type SubscriptionSummary = z.infer<typeof subscriptionSummarySchema>;

/** A subscription as the detail route answers it. */
export const subscriptionFullSchema = subscriptionSummarySchema.extend({
	trialStart: z.string().nullable(),
	endedAt: z.string().nullable(),
	pausedAt: z.string().nullable(),
	resumesAt: z.string().nullable(),
	daysUntilDue: z.number().int().nullable(),
});
export type SubscriptionFull = z.infer<typeof subscriptionFullSchema>;

/** An assigned seat on a subscription item. */
export const seatSummarySchema = z.object({
	id: z.string(),
	externalSeatId: z.string(),
	assignedAt: z.string(),
});
export type SeatSummary = z.infer<typeof seatSummarySchema>;

/**
 * One item of a subscription with its price and product. `seats.assigned`
 * counts every assigned seat; `seats.list` holds the first
 * {@link DETAIL_RELATED_LIMIT} of them.
 */
export const subscriptionItemSchema = z.object({
	id: z.string(),
	priceId: z.string(),
	productId: z.string(),
	productName: z.string(),
	unitAmount: z.number().int().nullable(),
	currency: z.string(),
	interval: z.string().nullable(),
	intervalCount: z.number().int().nullable(),
	quantity: z.number().int(),
	seats: z.object({
		assigned: z.number().int(),
		list: z.array(seatSummarySchema),
	}),
});
export type SubscriptionItem = z.infer<typeof subscriptionItemSchema>;

/**
 * What `GET …/subscriptions/<id>` answers: the subscription, every item, and
 * its newest invoices, payment intents and events.
 */
export const subscriptionDetailSchema = z.object({
	subscription: subscriptionFullSchema,
	items: z.array(subscriptionItemSchema),
	invoices: z.array(invoiceSummarySchema),
	paymentIntents: z.array(paymentIntentSummarySchema),
	timeline: z.array(eventSummarySchema),
});
export type SubscriptionDetail = z.infer<typeof subscriptionDetailSchema>;

/** What `GET …/subscriptions` answers. */
export const subscriptionListSchema = z.object({
	data: z.array(subscriptionSummarySchema),
	hasMore: z.boolean(),
});
export type SubscriptionList = z.infer<typeof subscriptionListSchema>;

/** The subscriptions list's query: the adapter's only two filters. */
export const subscriptionListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: subscriptionIdSchema.optional(),
		endingBefore: subscriptionIdSchema.optional(),
		status: subscriptionStatusSchema.optional(),
		customer: customerIdSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type SubscriptionListQuery = z.infer<typeof subscriptionListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type SubscriptionListQueryInput = z.input<
	typeof subscriptionListQuerySchema
>;

/** Serialize a subscriptions list query into the query string it accepts. */
export const encodeSubscriptionListQuery = (
	query: SubscriptionListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.status !== undefined) params.set("status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	return params.toString();
};

/** Parse the query string produced by {@link encodeSubscriptionListQuery}. */
export const decodeSubscriptionListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<SubscriptionListQuery> => {
	const limit = params.get("limit");
	return subscriptionListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: params.get("status") ?? undefined,
		customer: params.get("customer") ?? undefined,
	});
};

/**
 * Cancel's body. `prorate` asks for the unused part of the period as a
 * credit; the lane drops it for a period-end cancel, which has nothing
 * unused to credit.
 */
export const subscriptionCancelInputSchema = z.object({
	atPeriodEnd: z.boolean(),
	prorate: z.boolean(),
});
export type SubscriptionCancelInput = z.infer<
	typeof subscriptionCancelInputSchema
>;

/**
 * Pause's body: what happens to the invoices the subscription raises while
 * paused. No resume date: the SDK stores one but nothing acts on it.
 */
export const subscriptionPauseInputSchema = z.object({
	invoices: z.enum(["draft", "void", "uncollectible"]),
});
export type SubscriptionPauseInput = z.infer<
	typeof subscriptionPauseInputSchema
>;

/**
 * Resume's body. `billRestOfPeriod` prorates the rest of the period onto the
 * next invoice; it never invoices at once.
 */
export const subscriptionResumeInputSchema = z.object({
	billRestOfPeriod: z.boolean(),
});
export type SubscriptionResumeInput = z.infer<
	typeof subscriptionResumeInputSchema
>;

/**
 * The credit an immediate cancel wrote: a positive amount in minor units, on
 * the invoice that absorbed it.
 */
export const subscriptionCreditSchema = z.object({
	invoiceId: invoiceIdSchema,
	invoiceNumber: z.string().nullable(),
	amount: z.number().int(),
	currency: z.string(),
});
export type SubscriptionCredit = z.infer<typeof subscriptionCreditSchema>;

/** What a cancel answers: `credit` is null when nothing was credited. */
export const subscriptionCancelResultSchema = z.object({
	subscription: subscriptionSummarySchema,
	credit: subscriptionCreditSchema.nullable(),
});
export type SubscriptionCancelResult = z.infer<
	typeof subscriptionCancelResultSchema
>;

/** A checkout session's public id, {@link customerIdSchema}'s verdict for `cs_`. */
export const checkoutSessionIdSchema = z
	.string()
	.regex(
		/^cs_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a checkout session id of the form cs_<uuid>",
	);

/** `CheckoutSessionStatus` in `@senly/shared`. */
export const checkoutSessionStatusSchema = z.enum([
	"OPEN",
	"COMPLETE",
	"EXPIRED",
]);
export type CheckoutSessionStatus = z.infer<typeof checkoutSessionStatusSchema>;

/** `CheckoutSessionMode` in `@senly/shared`. */
export const checkoutSessionModeSchema = z.enum(["PAYMENT", "SUBSCRIPTION"]);
export type CheckoutSessionMode = z.infer<typeof checkoutSessionModeSchema>;

/**
 * A checkout session as a list row. `amount` sums each line's unit amount
 * times its quantity, `itemCount` counts the lines, and `currency` is the
 * first line's (null only with no lines). `pastExpiry` is an OPEN session
 * whose `expiresAt` has passed: nothing expires it until a write touches it.
 */
export const checkoutSessionSummarySchema = z.object({
	id: checkoutSessionIdSchema,
	customerId: customerIdSchema,
	customerName: z.string().nullable(),
	customerEmail: z.string(),
	mode: checkoutSessionModeSchema,
	status: checkoutSessionStatusSchema,
	pastExpiry: z.boolean(),
	amount: z.number().int(),
	currency: z.string().nullable(),
	itemCount: z.number().int(),
	linkUrl: z.string().nullable(),
	paymentIntentId: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	expiresAt: z.string(),
	completedAt: z.string().nullable(),
	createdAt: z.string(),
});
export type CheckoutSessionSummary = z.infer<
	typeof checkoutSessionSummarySchema
>;

/** One line of a checkout session, priced from its price row. */
export const checkoutSessionLineItemSchema = z.object({
	priceId: z.string(),
	productId: z.string(),
	productName: z.string(),
	unitAmount: z.number().int(),
	currency: z.string(),
	quantity: z.number().int(),
	amount: z.number().int(),
});
export type CheckoutSessionLineItem = z.infer<
	typeof checkoutSessionLineItemSchema
>;

/**
 * What `GET …/checkout-sessions/<id>` answers: the session, its lines, the
 * payment intent it produced and its newest events.
 */
export const checkoutSessionDetailSchema = z.object({
	session: checkoutSessionSummarySchema,
	successPath: z.string().nullable(),
	cancelPath: z.string().nullable(),
	metadata: z.unknown(),
	lineItems: z.array(checkoutSessionLineItemSchema),
	paymentIntent: paymentIntentSummarySchema.nullable(),
	timeline: z.array(eventSummarySchema),
});
export type CheckoutSessionDetail = z.infer<typeof checkoutSessionDetailSchema>;

/** What `GET …/checkout-sessions` answers. */
export const checkoutSessionListSchema = z.object({
	data: z.array(checkoutSessionSummarySchema),
	hasMore: z.boolean(),
});
export type CheckoutSessionList = z.infer<typeof checkoutSessionListSchema>;

/** The checkout sessions list's query: the adapter's only two filters. */
export const checkoutSessionListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: checkoutSessionIdSchema.optional(),
		endingBefore: checkoutSessionIdSchema.optional(),
		status: checkoutSessionStatusSchema.optional(),
		customer: customerIdSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type CheckoutSessionListQuery = z.infer<
	typeof checkoutSessionListQuerySchema
>;
/** The query a caller supplies: every field optional. */
export type CheckoutSessionListQueryInput = z.input<
	typeof checkoutSessionListQuerySchema
>;

/** Serialize a checkout sessions list query into the query string it accepts. */
export const encodeCheckoutSessionListQuery = (
	query: CheckoutSessionListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.status !== undefined) params.set("status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	return params.toString();
};

/** Parse the query string produced by {@link encodeCheckoutSessionListQuery}. */
export const decodeCheckoutSessionListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<CheckoutSessionListQuery> => {
	const limit = params.get("limit");
	return checkoutSessionListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: params.get("status") ?? undefined,
		customer: params.get("customer") ?? undefined,
	});
};

/**
 * The SDK's `RedirectPathSchema`: an app-relative path. A second leading
 * slash would make it protocol-relative, a redirect off the app.
 */
const appPathSchema = z
	.string()
	.regex(/^\/(?!\/)/, "Expected a path starting with a single /");

/**
 * Create's body. Studio only creates PAYMENT sessions, so there is no mode.
 * `idempotencyKey` travels as the `idempotency-key` header, minted by the UI
 * so a retried submit replays rather than creating a second session.
 */
export const checkoutSessionCreateInputSchema = z.object({
	customerId: customerIdSchema,
	lineItems: z
		.array(
			z.object({
				priceId: priceIdSchema,
				quantity: z.number().int().min(1),
			}),
		)
		.min(1),
	successPath: appPathSchema,
	cancelPath: appPathSchema,
	linkBaseUrl: z.url({ protocol: /^https?$/ }).optional(),
	idempotencyKey: z.string().min(1),
});
export type CheckoutSessionCreateInput = z.input<
	typeof checkoutSessionCreateInputSchema
>;

/**
 * An instant with its offset. The SDK filters and bills on instants, so a
 * bare date would leave the time zone to whoever parses it.
 */
const isoInstantSchema = z.iso.datetime({ offset: true });

/** `UsageAggregation` in `@senly/shared`: how a meter adds up its events. */
export const meterAggregationSchema = z.enum([
	"COUNT",
	"SUM",
	"MAX",
	"LAST_DURING_PERIOD",
	"LAST_EVER",
]);
export type MeterAggregation = z.infer<typeof meterAggregationSchema>;

/** The meters list's query: the adapter's two filters. */
export const meterListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: meterIdSchema.optional(),
		endingBefore: meterIdSchema.optional(),
		active: z.boolean().optional(),
		eventName: z.string().trim().min(1).max(255).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
/** The parsed query the lane runs: `limit` resolved to its default. */
export type MeterListQuery = z.infer<typeof meterListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type MeterListQueryInput = z.input<typeof meterListQuerySchema>;

/** Serialize a meters list query into the query string it accepts. */
export const encodeMeterListQuery = (query: MeterListQueryInput): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.active !== undefined) params.set("active", String(query.active));
	if (query.eventName !== undefined) params.set("event_name", query.eventName);
	return params.toString();
};

/** Parse the query string produced by {@link encodeMeterListQuery}. */
export const decodeMeterListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<MeterListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return meterListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		eventName: params.get("event_name") ?? undefined,
	});
};

/** A usage event's public id, {@link customerIdSchema}'s verdict for `uev_`. */
export const usageEventIdSchema = z
	.string()
	.regex(
		/^uev_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a usage event id of the form uev_<uuid>",
	);

/**
 * A usage event as a row shows it. `customerId` is null only for an event
 * whose customer row is gone. A property that is neither a string nor a
 * number arrives as its JSON text, so every cell holds one value.
 */
export const usageEventSummarySchema = z.object({
	id: usageEventIdSchema,
	customerId: z.string().nullable(),
	customerName: z.string().nullable(),
	externalCustomerId: z.string(),
	eventName: z.string(),
	properties: z.record(z.string(), z.union([z.string(), z.number()])),
	timestamp: z.string(),
	createdAt: z.string(),
});
export type UsageEventSummary = z.infer<typeof usageEventSummarySchema>;

/** What `GET …/usage-events` answers, newest event time first. */
export const usageEventListSchema = z.object({
	data: z.array(usageEventSummarySchema),
	hasMore: z.boolean(),
});
export type UsageEventList = z.infer<typeof usageEventListSchema>;

/** The usage events list's query. `from` and `to` bound the event time, inclusive. */
export const usageEventListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: usageEventIdSchema.optional(),
		endingBefore: usageEventIdSchema.optional(),
		customer: customerIdSchema.optional(),
		eventName: z.string().trim().min(1).max(255).optional(),
		from: isoInstantSchema.optional(),
		to: isoInstantSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	)
	.refine(
		(query) =>
			query.from === undefined ||
			query.to === undefined ||
			Date.parse(query.from) <= Date.parse(query.to),
		{ message: "from must not be after to", path: ["to"] },
	);
export type UsageEventListQuery = z.infer<typeof usageEventListQuerySchema>;
export type UsageEventListQueryInput = z.input<
	typeof usageEventListQuerySchema
>;

/** Serialize a usage events list query into the query string it accepts. */
export const encodeUsageEventListQuery = (
	query: UsageEventListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.eventName !== undefined) params.set("event_name", query.eventName);
	if (query.from !== undefined) params.set("from", query.from);
	if (query.to !== undefined) params.set("to", query.to);
	return params.toString();
};

/** Parse the query string produced by {@link encodeUsageEventListQuery}. */
export const decodeUsageEventListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<UsageEventListQuery> => {
	const limit = params.get("limit");
	return usageEventListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		eventName: params.get("event_name") ?? undefined,
		from: params.get("from") ?? undefined,
		to: params.get("to") ?? undefined,
	});
};

/**
 * What `GET …/meters/<id>` answers. `filter` is the meter's event filter as
 * stored, null when it has none. `prices` are every price on the meter,
 * archived ones too, newest first, capped at {@link DOMAIN_LIST_LIMIT_MAX};
 * `recentEvents` are the newest {@link DETAIL_RELATED_LIMIT} events with the
 * meter's event name.
 */
export const meterDetailSchema = z.object({
	meter: meterSummarySchema,
	filter: z.unknown(),
	updatedAt: z.string().nullable(),
	prices: z.array(priceListRowSchema),
	recentEvents: z.array(usageEventSummarySchema),
});
export type MeterDetail = z.infer<typeof meterDetailSchema>;

/** One customer over one period: the SDK computes usage per call. */
export const meterUsageQuerySchema = z
	.object({
		customer: customerIdSchema,
		start: isoInstantSchema,
		end: isoInstantSchema,
	})
	.refine((query) => Date.parse(query.start) < Date.parse(query.end), {
		message: "end must be after start",
		path: ["end"],
	});
export type MeterUsageQuery = z.infer<typeof meterUsageQuerySchema>;

/** Serialize a usage query into the query string it accepts. */
export const encodeMeterUsageQuery = (query: MeterUsageQuery): string =>
	new URLSearchParams({
		customer: query.customer,
		start: query.start,
		end: query.end,
	}).toString();

/** Parse the query string produced by {@link encodeMeterUsageQuery}. */
export const decodeMeterUsageQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<MeterUsageQuery> =>
	meterUsageQuerySchema.safeParse({
		customer: params.get("customer") ?? undefined,
		start: params.get("start") ?? undefined,
		end: params.get("end") ?? undefined,
	});

/**
 * What `GET …/meters/<id>/usage` answers: the SDK's `measured_usage`,
 * `available_credits` and `billable_usage`, in the meter's own units.
 */
export const meterUsageSchema = z.object({
	meterId: z.string(),
	customerId: z.string(),
	periodStart: z.string(),
	periodEnd: z.string(),
	measured: z.number().int(),
	credited: z.number().int(),
	billable: z.number().int(),
});
export type MeterUsage = z.infer<typeof meterUsageSchema>;

/**
 * A new meter, without a filter. The slug rule and the COUNT rule are the
 * SDK's (`meterCreateSchema`), checked here so the form can name the field.
 */
export const meterCreateInputSchema = z
	.object({
		name: z.string().trim().min(1).max(255),
		slug: z
			.string()
			.min(1)
			.max(255)
			.regex(
				/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/,
				"Use lowercase letters and digits, joined by single - or _",
			),
		eventName: z.string().trim().min(1).max(255),
		aggregation: meterAggregationSchema,
		aggregationProperty: z.string().trim().min(1).max(255).optional(),
	})
	.refine(
		(input) =>
			input.aggregation === "COUNT"
				? input.aggregationProperty === undefined
				: input.aggregationProperty !== undefined,
		{
			message:
				"COUNT takes no aggregation property; every other aggregation needs one",
			path: ["aggregationProperty"],
		},
	);
export type MeterCreateInput = z.input<typeof meterCreateInputSchema>;

/**
 * Name and active only. A billing term sent here is refused, not dropped:
 * changing one would silently change how every price on the meter bills.
 */
export const meterUpdateInputSchema = z
	.strictObject({
		name: z.string().trim().min(1).max(255).optional(),
		active: z.boolean().optional(),
	})
	.refine((input) => input.name !== undefined || input.active !== undefined, {
		message: "Send a name, the active flag or both",
	});
export type MeterUpdateInput = z.input<typeof meterUpdateInputSchema>;

/**
 * A usage event to record. `idempotencyKey` is minted by the UI, so a
 * double submit records one event; the lane reads the customer's external
 * id, which is how the SDK finds the customer.
 */
export const usageEventCreateInputSchema = z.object({
	customerId: customerIdSchema,
	eventName: z.string().trim().min(1).max(255),
	properties: z.record(z.string().min(1), z.union([z.string(), z.number()])),
	timestamp: isoInstantSchema.optional(),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type UsageEventCreateInput = z.input<typeof usageEventCreateInputSchema>;

/**
 * What a route does, as one dotted name. The connector journals this, so it
 * has to survive a path change: `customers.update` stays true whether the row
 * is addressed by path segment or by query.
 */
export const domainOpSchema = z.enum([
	"overview.read",
	"customers.list",
	"customers.get",
	"customers.create",
	"customers.update",
	"customers.delete",
	"payment_intents.list",
	"payment_intents.get",
	"transactions.list",
	"transactions.get",
	"events.list",
	"events.get",
	"webhook_endpoints.list",
	"webhook_endpoints.get",
	"webhook_deliveries.list",
	"webhook_deliveries.get",
	"webhook_deliveries.retry",
	"products.list",
	"products.get",
	"products.create",
	"products.update",
	"products.archive",
	"products.delete",
	"prices.list",
	"prices.get",
	"prices.create",
	"prices.update",
	"prices.archive",
	"meters.list",
	"meters.get",
	"meters.create",
	"meters.update",
	"meters.usage",
	"usage_events.list",
	"usage_events.create",
	"discounts.list",
	"discounts.get",
	"discounts.create",
	"discounts.update",
	"discounts.delete",
	"invoices.list",
	"invoices.get",
	"invoices.create",
	"invoices.update",
	"invoices.finalize",
	"invoices.void",
	"invoices.mark_uncollectible",
	"invoice_lines.create",
	"invoice_lines.update",
	"invoice_lines.delete",
	"subscriptions.list",
	"subscriptions.get",
	"subscriptions.cancel",
	"subscriptions.keep",
	"subscriptions.pause",
	"subscriptions.resume",
	"checkout_sessions.list",
	"checkout_sessions.get",
	"checkout_sessions.create",
	"checkout_sessions.expire",
]);
export type DomainOp = z.infer<typeof domainOpSchema>;
