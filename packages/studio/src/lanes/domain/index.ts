/**
 * The connector's domain lane: Senly objects read through a booted instance's
 * `$context` adapters and written through its `$api` callables, never SQL, so
 * studio's answers match the public API's.
 *
 * The lane owns no resource: an app whose context never boots, or whose
 * `@senly/core` exposes no `$api`, degrades to `domain_unavailable` here and
 * never takes the connector down. Routes are exported as a table
 * (`domainRoutes(lane)`) so this module stays free of `node:http`.
 */
import type * as z from "zod";

import {
	checkoutSessionListQuerySchema,
	customerListQuerySchema,
	decodeCheckoutSessionListQuery,
	decodeCustomerListQuery,
	decodeDeliveryListQuery,
	decodeDiscountListQuery,
	decodeEventListQuery,
	decodeMeterListQuery,
	decodeMeterUsageQuery,
	decodePaymentIntentListQuery,
	decodePriceListQuery,
	decodeProductListQuery,
	decodeTransactionListQuery,
	decodeUsageEventListQuery,
	decodeWebhookEndpointListQuery,
	discountListQuerySchema,
	deliveryListQuerySchema,
	DOMAIN_LANE_BASE,
	eventListQuerySchema,
	meterListQuerySchema,
	meterUsageQuerySchema,
	paymentIntentListQuerySchema,
	priceIdSchema,
	priceListQuerySchema,
	priceUpdateInputSchema,
	productListQuerySchema,
	transactionListQuerySchema,
	usageEventListQuerySchema,
	webhookEndpointListQuerySchema,
	decodeInvoiceListQuery,
	invoiceListQuerySchema,
	decodeSubscriptionListQuery,
	subscriptionListQuerySchema,
} from "./contract";
import type {
	CheckoutSessionDetail,
	CheckoutSessionList,
	CheckoutSessionListQueryInput,
	CheckoutSessionSummary,
	CustomerDeleted,
	CustomerDetail,
	CustomerList,
	CustomerListQueryInput,
	CustomerSummary,
	DeliveryList,
	DeliveryListQueryInput,
	DeliverySummary,
	DiscountDeleted,
	DiscountDetail,
	DiscountList,
	DiscountListQueryInput,
	DiscountSummary,
	DomainOp,
	DomainOverview,
	EventDetail,
	EventList,
	EventListQueryInput,
	InvoiceDetail,
	InvoiceLine,
	InvoiceLineDeleted,
	InvoiceList,
	InvoiceListQueryInput,
	InvoiceSummary,
	MeterDetail,
	MeterList,
	MeterListQueryInput,
	MeterSummary,
	MeterUsage,
	PaymentIntentDetail,
	PaymentIntentList,
	PaymentIntentListQueryInput,
	PriceArchived,
	PriceCreateResult,
	PriceDetail,
	PriceList,
	PriceListQueryInput,
	PriceSummary,
	ProductDeleted,
	ProductDetail,
	ProductList,
	ProductListQueryInput,
	ProductSummary,
	SubscriptionCancelResult,
	SubscriptionDetail,
	SubscriptionList,
	SubscriptionListQueryInput,
	SubscriptionSummary,
	TransactionDetail,
	TransactionList,
	TransactionListQueryInput,
	UsageEventList,
	UsageEventListQueryInput,
	UsageEventSummary,
	WebhookDeliveryDetail,
	WebhookEndpointDetail,
	WebhookEndpointList,
	WebhookEndpointListQueryInput,
} from "./contract";
import {
	DOMAIN_ERROR_STATUS,
	StudioDomainError,
	toDomainError,
} from "./errors";
import {
	PRICE_ID_PREFIX,
	PRODUCT_ID_PREFIX,
	readCheckoutSessionDetail,
	readCheckoutSessions,
	readCheckoutSessionSummary,
	readCounters,
	readCustomerName,
	readInvoiceDetail,
	readInvoices,
	readCustomerDetail,
	readDiscountDetail,
	readDiscounts,
	readCustomers,
	readEventDetail,
	readEvents,
	readMeterDetail,
	readMeters,
	readPaymentIntentDetail,
	readPaymentIntents,
	readPriceDetail,
	readPrices,
	readProductDetail,
	readProducts,
	readSubscriptionDetail,
	readSubscriptions,
	readSubscriptionSummary,
	readTransactionDetail,
	readTransactions,
	readUsageCustomer,
	readUsageEvents,
	readWebhookDeliveries,
	readWebhookDeliveryDetail,
	readWebhookEndpointDetail,
	readWebhookEndpoints,
} from "./read";
import type { DomainContext, UsageCustomer } from "./read";
import {
	archivePrice,
	cancelSubscription,
	createCheckoutSession,
	createDiscount,
	createCustomer,
	createInvoice,
	createInvoiceLine,
	createMeter,
	createPrice,
	createProduct,
	createUsageEvent,
	deleteDiscount,
	deleteInvoiceLine,
	keepSubscription,
	finalizeInvoice,
	deleteCustomer,
	deleteProduct,
	expireCheckoutSession,
	invalidInput,
	markInvoiceUncollectible,
	meterUsage,
	pauseSubscription,
	resumeSubscription,
	retryWebhookDelivery,
	updateDiscount,
	setProductActive,
	updateCustomer,
	updateMeter,
	updatePrice,
	updateProduct,
	updateInvoice,
	updateInvoiceLine,
	voidInvoice,
} from "./write";
import type { DomainWriteCallables } from "./write";

export type { CountableModel, DomainContext, DomainWhere } from "./read";
export type {
	CustomerDetail,
	CustomerInvoice,
	CustomerList,
	CustomerListQuery,
	CustomerListQueryInput,
	CustomerPaymentIntent,
	CustomerSubscription,
	CustomerSummary,
	DomainCounters,
	DomainErrorBody,
	DomainErrorCode,
	DomainOverview,
} from "./contract";
export {
	CUSTOMER_DETAIL_RELATED_LIMIT,
	CUSTOMERS_LIMIT_DEFAULT,
	CUSTOMERS_LIMIT_MAX,
	decodeCustomerListQuery,
	DOMAIN_LANE_BASE,
	encodeCustomerListQuery,
	OVERVIEW_WINDOW_MS,
} from "./contract";
export { DOMAIN_ERROR_STATUS, StudioDomainError } from "./errors";
export type { DomainWriteCallable, DomainWriteCallables } from "./write";
export { STUDIO_ACTOR } from "./actor";
export type {
	CustomerCreateInput,
	CustomerDeleted,
	CustomerUpdateInput,
	DomainOp,
} from "./contract";
export {
	customerCreateInputSchema,
	customerDeletedSchema,
	customerUpdateInputSchema,
	domainOpSchema,
} from "./contract";

export type DomainLane = {
	/** Counters read fresh: the overview is a live dashboard, not a snapshot. */
	overview(): Promise<DomainOverview>;
	/**
	 * Validates and defaults its own query, so callers hand over what they
	 * have: a bad cursor rejects with `invalid_query` rather than reaching a
	 * uuid comparison.
	 */
	listCustomers(query: CustomerListQueryInput): Promise<CustomerList>;
	/** Rejects with `unknown_customer` when the id resolves to nothing. */
	getCustomer(customerId: string): Promise<CustomerDetail>;
	/**
	 * Validates the payload against the SDK's own create schema before the
	 * instance is touched, then runs `POST /customers` through the callable.
	 * Answers the list row: a customer one call old has nothing related to it.
	 */
	createCustomer(input: unknown): Promise<CustomerSummary>;
	/** Rejects with `unknown_customer` when the id resolves to nothing. */
	updateCustomer(customerId: string, input: unknown): Promise<CustomerSummary>;
	/** Rejects with `invalid_input` when the customer still has subscriptions. */
	deleteCustomer(customerId: string): Promise<CustomerDeleted>;
	/**
	 * Validates and defaults its own query, like {@link listCustomers}: a bad
	 * cursor rejects with `invalid_query` before it reaches the sdk.
	 */
	listPaymentIntents(
		query: PaymentIntentListQueryInput,
	): Promise<PaymentIntentList>;
	/** Rejects with `unknown_payment_intent` when the id resolves to nothing. */
	getPaymentIntent(intentId: string): Promise<PaymentIntentDetail>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listTransactions(query: TransactionListQueryInput): Promise<TransactionList>;
	/** Rejects with `unknown_transaction` when the id resolves to nothing. */
	getTransaction(transactionId: string): Promise<TransactionDetail>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listEvents(query: EventListQueryInput): Promise<EventList>;
	/** Rejects with `unknown_event` when the id resolves to nothing. */
	getEvent(eventId: string): Promise<EventDetail>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listWebhookEndpoints(
		query: WebhookEndpointListQueryInput,
	): Promise<WebhookEndpointList>;
	/** Rejects with `unknown_webhook_endpoint` when the id is unknown. */
	getWebhookEndpoint(endpointId: string): Promise<WebhookEndpointDetail>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listWebhookDeliveries(query: DeliveryListQueryInput): Promise<DeliveryList>;
	/** Rejects with `unknown_webhook_delivery` when the id is unknown. */
	getWebhookDelivery(deliveryId: string): Promise<WebhookDeliveryDetail>;
	/**
	 * Re-queues one delivery through the sdk's replay callable. Reports
	 * `unknown_webhook_delivery` for an id that resolves to nothing and
	 * `domain_unavailable` when the instance exposes no `$api`.
	 */
	retryWebhookDelivery(deliveryId: string): Promise<DeliverySummary>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listProducts(query: ProductListQueryInput): Promise<ProductList>;
	/** Rejects with `unknown_product` when the id resolves to nothing. */
	getProduct(productId: string): Promise<ProductDetail>;
	/**
	 * Validates the payload against the SDK's own create schema, then runs
	 * `POST /products`, with the first price when the payload carries one.
	 */
	createProduct(input: unknown): Promise<ProductSummary>;
	/** Rejects with `unknown_product` when the id resolves to nothing. */
	updateProduct(productId: string, input: unknown): Promise<ProductSummary>;
	/**
	 * Deactivates the product; the SDK cascades that to every price on it.
	 * Rejects with `unknown_product` when the id resolves to nothing.
	 */
	archiveProduct(productId: string): Promise<ProductSummary>;
	/** Reactivates the product alone: its prices stay archived. */
	unarchiveProduct(productId: string): Promise<ProductSummary>;
	/** Rejects with `invalid_input` while the product has an active price. */
	deleteProduct(productId: string): Promise<ProductDeleted>;
	/**
	 * Validates and defaults its own query, like {@link listCustomers}.
	 * `status: "archived"` lists the prices every other status leaves out.
	 */
	listPrices(query: PriceListQueryInput): Promise<PriceList>;
	/**
	 * Archived prices included. Rejects with `unknown_price` when the id
	 * resolves to nothing.
	 */
	getPrice(priceId: string): Promise<PriceDetail>;
	/**
	 * Runs the create as its sequence of SDK calls. A later step failing is
	 * not a rejection: the price exists, and the answer says which step did
	 * not happen.
	 */
	createPrice(input: unknown): Promise<PriceCreateResult>;
	/**
	 * Changes `active` or `metadata`. Rejects with `unknown_price` when the
	 * id resolves to nothing.
	 */
	updatePrice(priceId: string, input: unknown): Promise<PriceSummary>;
	/** Final: an archived price can never be reactivated. */
	archivePrice(priceId: string): Promise<PriceArchived>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listMeters(query: MeterListQueryInput): Promise<MeterList>;
	/** Rejects with `unknown_meter` when the id resolves to nothing. */
	getMeter(meterId: string): Promise<MeterDetail>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listDiscounts(query: DiscountListQueryInput): Promise<DiscountList>;
	/** Rejects with `unknown_discount` when the id resolves to nothing. */
	getDiscount(discountId: string): Promise<DiscountDetail>;
	/**
	 * Validates the payload against the SDK's own create schema, then runs
	 * `POST /discounts` with the targets the payload names.
	 */
	createDiscount(input: unknown): Promise<DiscountSummary>;
	/**
	 * Changes the name, description, `active` or metadata: the code and its
	 * terms are fixed once it can be redeemed. Rejects with
	 * `unknown_discount` when the id resolves to nothing.
	 */
	updateDiscount(discountId: string, input: unknown): Promise<DiscountSummary>;
	/** Rejects with `unknown_discount` when the id resolves to nothing. */
	deleteDiscount(discountId: string): Promise<DiscountDeleted>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listInvoices(query: InvoiceListQueryInput): Promise<InvoiceList>;
	/** Rejects with `unknown_invoice` when the id resolves to nothing. */
	getInvoice(invoiceId: string): Promise<InvoiceDetail>;
	/** Creates a draft through `POST /invoices`. */
	createInvoice(input: unknown): Promise<InvoiceSummary>;
	/** Edits a draft; `invoice_not_draft` once it has left DRAFT. */
	updateInvoice(invoiceId: string, input: unknown): Promise<InvoiceSummary>;
	/** `invoice_has_no_lines` for an empty draft. */
	finalizeInvoice(invoiceId: string): Promise<InvoiceSummary>;
	/** Final. `invoice_status_changed` unless DRAFT or OPEN. */
	voidInvoice(invoiceId: string): Promise<InvoiceSummary>;
	/** Final. `invoice_status_changed` unless OPEN. */
	markInvoiceUncollectible(invoiceId: string): Promise<InvoiceSummary>;
	/** Adds a line to a draft; the SDK re-totals it. */
	createInvoiceLine(invoiceId: string, input: unknown): Promise<InvoiceLine>;
	/** `unknown_invoice_line` when the line is not on this invoice. */
	updateInvoiceLine(
		invoiceId: string,
		lineId: string,
		input: unknown,
	): Promise<InvoiceLine>;
	deleteInvoiceLine(
		invoiceId: string,
		lineId: string,
	): Promise<InvoiceLineDeleted>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listSubscriptions(
		query: SubscriptionListQueryInput,
	): Promise<SubscriptionList>;
	/** Rejects with `unknown_subscription` when the id resolves to nothing. */
	getSubscription(subscriptionId: string): Promise<SubscriptionDetail>;
	/**
	 * At period end (ACTIVE and TRIALING only) or now. `credit` names the
	 * invoice an immediate cancel credited, when it credited one.
	 */
	cancelSubscription(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionCancelResult>;
	/** Clears a scheduled cancel. */
	keepSubscription(subscriptionId: string): Promise<SubscriptionSummary>;
	/** ACTIVE → PAUSED; `subscription_status_changed` from any other status. */
	pauseSubscription(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionSummary>;
	/** PAUSED → ACTIVE; `subscription_status_changed` unless PAUSED. */
	resumeSubscription(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionSummary>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listCheckoutSessions(
		query: CheckoutSessionListQueryInput,
	): Promise<CheckoutSessionList>;
	/** Rejects with `unknown_checkout_session` when the id resolves to nothing. */
	getCheckoutSession(sessionId: string): Promise<CheckoutSessionDetail>;
	/**
	 * Always payment mode. The input's idempotency key rides as the header,
	 * so a replay answers the session the first attempt made.
	 */
	createCheckoutSession(input: unknown): Promise<CheckoutSessionSummary>;
	/** OPEN → EXPIRED; `checkout_session_not_open` from any other status. */
	expireCheckoutSession(sessionId: string): Promise<CheckoutSessionSummary>;
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listUsageEvents(query: UsageEventListQueryInput): Promise<UsageEventList>;
	/** A meter with no filter; its billing terms are fixed from here on. */
	createMeter(input: unknown): Promise<MeterSummary>;
	/** Name and active only. Rejects with `unknown_meter` for a missing id. */
	updateMeter(meterId: string, input: unknown): Promise<MeterSummary>;
	/** One customer over one period, computed by the SDK per call. */
	getMeterUsage(meterId: string, query: unknown): Promise<MeterUsage>;
	/**
	 * Refuses `customer_has_no_external_id` before the SDK is called. The
	 * input's idempotency key makes a replay answer the first event.
	 */
	createUsageEvent(input: unknown): Promise<UsageEventSummary>;
};

/** What a {@link DomainRoute} answers: a status and the body to serialize. */
export type DomainRouteResult = { status: number; body: unknown };

/** One entry of the table the connector mounts. */
export type DomainRoute = {
	method: "GET" | "POST" | "PUT" | "DELETE";
	/**
	 * What this route does, for the connector's journal. A name, not a path:
	 * it stays true if the url ever changes.
	 */
	op: DomainOp;
	/**
	 * The pathname this route answers. A `:id` segment is a placeholder, not a
	 * literal — {@link matchDomainRoute} is what resolves it.
	 */
	path: string;
	/**
	 * `body` is the parsed request body, and only the mutating routes read it;
	 * the connector owns reading and parsing it, because only the connector
	 * has the request. Answers every failure itself: this never rejects.
	 */
	handle(url: URL, body?: unknown): Promise<DomainRouteResult>;
};

/**
 * What {@link matchDomainRoute} decides. A path that exists under another verb
 * is a different answer from a path that does not exist: the first is a bug in
 * the caller's request, the second is a bug in its url.
 */
export type DomainMatch =
	| { ok: true; route: DomainRoute }
	| { ok: false; reason: "unknown_route" }
	| { ok: false; reason: "method_not_allowed"; allow: string[] };

/**
 * The first issue of a refused query, worded the way every list surface
 * reports one: the field, then the sdk's own sentence — or a whole-query
 * fallback when zod raised no positioned issue.
 */
const invalidQuery = (
	error: z.ZodError,
	whenEmpty: string,
): StudioDomainError => {
	const issue = error.issues[0];
	return new StudioDomainError(
		"invalid_query",
		issue === undefined
			? whenEmpty
			: `${issue.path.join(".") || "query"}: ${issue.message}`,
	);
};

export const createDomainLane = (input: {
	/**
	 * The booted instance's `$context`. Passed as a promise because studio
	 * resolves the instance module before its context settles, and because a
	 * context that never boots must degrade to a lane error.
	 */
	ctxPromise: Promise<DomainContext>;
	/**
	 * The instance's params-aware callable tree (`senly.$api`), or null when
	 * the app's `@senly/core` predates it. Not a promise: unlike `$context`,
	 * it exists the moment the module resolves. A lane without it reads
	 * normally and reports `domain_unavailable` on a write, rather than
	 * failing the boot of a connector whose reads are all fine.
	 */
	api: DomainWriteCallables | null;
	/**
	 * The lane's clock, for the overview's 24h window and a discount's state.
	 * Defaults to `Date`.
	 */
	now?: (() => Date) | undefined;
}): DomainLane => {
	// Fold the rejection into a value the moment the lane is built: an app that
	// cannot boot its context would otherwise leave an unhandled rejection
	// behind and kill the connector process before any request arrives.
	const settled = input.ctxPromise.then(
		(ctx) => ({ ok: true, ctx }) as const,
		(cause: unknown) =>
			({
				ok: false,
				reason:
					(cause instanceof Error ? cause.message : String(cause ?? "")).split(
						"\n",
					)[0] ?? "unknown error",
			}) as const,
	);

	const context = async (): Promise<DomainContext> => {
		const result = await settled;
		if (!result.ok) {
			throw new StudioDomainError(
				"domain_unavailable",
				`the instance's context never booted, so no domain data can be read: ${result.reason}`,
			);
		}
		return result.ctx;
	};

	const now = input.now ?? (() => new Date());

	const run = async <T>(
		read: (ctx: DomainContext) => Promise<T>,
	): Promise<T> => {
		const ctx = await context();
		try {
			return await read(ctx);
		} catch (error) {
			throw toDomainError(error);
		}
	};

	const callables = (): DomainWriteCallables => {
		if (input.api === null) {
			throw new StudioDomainError(
				"domain_unavailable",
				"this instance exposes no `$api`, so studio has no way to run a write through the sdk; upgrade the app's @senly/core to a release that exposes it.",
			);
		}
		return input.api;
	};

	const customerNameOf = (customerId: string): Promise<string | null> =>
		run((ctx) => readCustomerName(ctx, customerId));

	const subscriptionSummaryOf = (
		subscriptionId: string,
	): Promise<SubscriptionSummary> =>
		run((ctx) => readSubscriptionSummary(ctx, subscriptionId));

	const checkoutSessionSummaryOf = (
		sessionId: string,
	): Promise<CheckoutSessionSummary> =>
		run((ctx) => readCheckoutSessionSummary(ctx, sessionId, now()));

	const usageCustomerOf = (customerId: string): Promise<UsageCustomer | null> =>
		run((ctx) => readUsageCustomer(ctx, customerId));

	return {
		overview: async () => {
			const at = now();
			return {
				counters: await run((ctx) => readCounters(ctx, at)),
				generatedAt: at.toISOString(),
			};
		},
		listCustomers: (query) => {
			// The route parses the query string, but the lane is exported on its
			// own: a malformed cursor must be named here too, or it reaches a
			// uuid comparison and reports itself as the instance being down.
			const parsed = customerListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the customer query could not be parsed."),
				);
			}
			return run((ctx) => readCustomers(ctx, parsed.data));
		},
		getCustomer: (customerId) =>
			run((ctx) => readCustomerDetail(ctx, customerId)),
		createCustomer: async (payload) => createCustomer(callables(), payload),
		updateCustomer: async (customerId, payload) =>
			updateCustomer(callables(), customerId, payload),
		deleteCustomer: async (customerId) =>
			deleteCustomer(callables(), customerId),
		listPaymentIntents: (query) => {
			const parsed = paymentIntentListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the payment intent query could not be parsed.",
					),
				);
			}
			return run((ctx) => readPaymentIntents(ctx, parsed.data));
		},
		getPaymentIntent: (intentId) =>
			run((ctx) => readPaymentIntentDetail(ctx, intentId)),
		listTransactions: (query) => {
			const parsed = transactionListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the transaction query could not be parsed.",
					),
				);
			}
			return run((ctx) => readTransactions(ctx, parsed.data));
		},
		getTransaction: (transactionId) =>
			run((ctx) => readTransactionDetail(ctx, transactionId)),
		listEvents: (query) => {
			const parsed = eventListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the event query could not be parsed."),
				);
			}
			return run((ctx) => readEvents(ctx, parsed.data));
		},
		getEvent: (eventId) => run((ctx) => readEventDetail(ctx, eventId)),
		listWebhookEndpoints: (query) => {
			const parsed = webhookEndpointListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the webhook endpoint query could not be parsed.",
					),
				);
			}
			return run((ctx) =>
				readWebhookEndpoints(ctx, parsed.data, new Date()),
			);
		},
		getWebhookEndpoint: (endpointId) =>
			run((ctx) => readWebhookEndpointDetail(ctx, endpointId)),
		listWebhookDeliveries: (query) => {
			const parsed = deliveryListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the webhook delivery query could not be parsed.",
					),
				);
			}
			return run((ctx) => readWebhookDeliveries(ctx, parsed.data));
		},
		getWebhookDelivery: (deliveryId) =>
			run((ctx) => readWebhookDeliveryDetail(ctx, deliveryId)),
		retryWebhookDelivery: async (deliveryId) =>
			retryWebhookDelivery(callables(), deliveryId),
		listProducts: (query) => {
			const parsed = productListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the product query could not be parsed."),
				);
			}
			return run((ctx) => readProducts(ctx, parsed.data));
		},
		getProduct: (productId) => run((ctx) => readProductDetail(ctx, productId)),
		createProduct: async (payload) => createProduct(callables(), payload),
		updateProduct: async (productId, payload) =>
			updateProduct(callables(), productId, payload),
		archiveProduct: async (productId) =>
			setProductActive(callables(), productId, false),
		unarchiveProduct: async (productId) =>
			setProductActive(callables(), productId, true),
		deleteProduct: async (productId) => deleteProduct(callables(), productId),
		listPrices: (query) => {
			const parsed = priceListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the price query could not be parsed."),
				);
			}
			return run((ctx) => readPrices(ctx, parsed.data));
		},
		getPrice: (priceId) => run((ctx) => readPriceDetail(ctx, priceId)),
		createPrice: async (payload) => createPrice(callables(), payload),
		updatePrice: async (priceId, payload) => {
			const api = callables();
			// Judged before the context read, as every other update judges its
			// payload before touching the instance: a bad patch is the caller's
			// fault whether or not the price exists.
			const parsed = priceUpdateInputSchema.safeParse(payload);
			if (!parsed.success) throw invalidInput(parsed.error);
			const defaultPriceId = await run((ctx) =>
				readDefaultPriceId(ctx, priceId),
			);
			return updatePrice(api, priceId, payload, defaultPriceId);
		},
		archivePrice: async (priceId) => archivePrice(callables(), priceId),
		listMeters: (query) => {
			const parsed = meterListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the meter query could not be parsed."),
				);
			}
			return run((ctx) => readMeters(ctx, parsed.data));
		},
		getMeter: (meterId) => run((ctx) => readMeterDetail(ctx, meterId)),
		listDiscounts: (query) => {
			const parsed = discountListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the discount query could not be parsed."),
				);
			}
			return run((ctx) => readDiscounts(ctx, parsed.data, now()));
		},
		getDiscount: (discountId) =>
			run((ctx) => readDiscountDetail(ctx, discountId, now())),
		createDiscount: async (payload) =>
			createDiscount(callables(), payload, now()),
		updateDiscount: async (discountId, payload) =>
			updateDiscount(callables(), discountId, payload, now()),
		deleteDiscount: async (discountId) =>
			deleteDiscount(callables(), discountId),
		listInvoices: (query) => {
			const parsed = invoiceListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the invoice query could not be parsed."),
				);
			}
			return run((ctx) => readInvoices(ctx, parsed.data));
		},
		getInvoice: (invoiceId) => run((ctx) => readInvoiceDetail(ctx, invoiceId)),
		createInvoice: async (payload) =>
			createInvoice(callables(), payload, customerNameOf),
		updateInvoice: async (invoiceId, payload) =>
			updateInvoice(callables(), invoiceId, payload, customerNameOf),
		finalizeInvoice: async (invoiceId) =>
			finalizeInvoice(callables(), invoiceId, customerNameOf),
		voidInvoice: async (invoiceId) =>
			voidInvoice(callables(), invoiceId, customerNameOf),
		markInvoiceUncollectible: async (invoiceId) =>
			markInvoiceUncollectible(callables(), invoiceId, customerNameOf),
		createInvoiceLine: async (invoiceId, payload) =>
			createInvoiceLine(callables(), invoiceId, payload),
		updateInvoiceLine: async (invoiceId, lineId, payload) =>
			updateInvoiceLine(callables(), invoiceId, lineId, payload),
		deleteInvoiceLine: async (invoiceId, lineId) =>
			deleteInvoiceLine(callables(), invoiceId, lineId),
		listSubscriptions: (query) => {
			const parsed = subscriptionListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the subscription query could not be parsed.",
					),
				);
			}
			return run((ctx) => readSubscriptions(ctx, parsed.data));
		},
		getSubscription: (subscriptionId) =>
			run((ctx) => readSubscriptionDetail(ctx, subscriptionId)),
		cancelSubscription: async (subscriptionId, payload) =>
			cancelSubscription(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
			),
		keepSubscription: async (subscriptionId) =>
			keepSubscription(callables(), subscriptionId, subscriptionSummaryOf),
		pauseSubscription: async (subscriptionId, payload) =>
			pauseSubscription(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
			),
		resumeSubscription: async (subscriptionId, payload) =>
			resumeSubscription(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
			),
		listCheckoutSessions: (query) => {
			const parsed = checkoutSessionListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the checkout session query could not be parsed.",
					),
				);
			}
			return run((ctx) => readCheckoutSessions(ctx, parsed.data, now()));
		},
		getCheckoutSession: (sessionId) =>
			run((ctx) => readCheckoutSessionDetail(ctx, sessionId, now())),
		createCheckoutSession: async (payload) =>
			createCheckoutSession(callables(), payload, checkoutSessionSummaryOf),
		expireCheckoutSession: async (sessionId) =>
			expireCheckoutSession(callables(), sessionId, checkoutSessionSummaryOf),
		listUsageEvents: (query) => {
			const parsed = usageEventListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the usage event query could not be parsed.",
					),
				);
			}
			return run((ctx) => readUsageEvents(ctx, parsed.data));
		},
		createMeter: async (payload) => createMeter(callables(), payload),
		updateMeter: async (meterId, payload) =>
			updateMeter(callables(), meterId, payload),
		getMeterUsage: async (meterId, query) => {
			const api = callables();
			const parsed = meterUsageQuerySchema.safeParse(query);
			if (!parsed.success) {
				throw invalidQuery(
					parsed.error,
					"the usage query could not be parsed.",
				);
			}
			return meterUsage(api, meterId, parsed.data);
		},
		createUsageEvent: async (payload) =>
			createUsageEvent(callables(), payload, usageCustomerOf, now()),
	};
};

/**
 * The default price id of the product that owns `priceId`, for a price
 * update's answer: the update callable answers the price row alone, which
 * cannot say whether its product points at it. Archived prices are read too,
 * because the api — not this read — rules on what an archived price may
 * change.
 */
const readDefaultPriceId = async (
	ctx: DomainContext,
	priceId: string,
): Promise<string | null> => {
	// Refused here, not by the adapter: a malformed id would otherwise reach
	// a uuid comparison and report itself as the instance being down.
	if (!priceIdSchema.safeParse(priceId).success) {
		throw new StudioDomainError(
			"unknown_price",
			`"${priceId}" is not a price id.`,
		);
	}
	const price = await ctx.internalAdapter.findPriceById(
		priceId.slice(PRICE_ID_PREFIX.length),
		{ includeArchived: true },
	);
	if (price === null) {
		throw new StudioDomainError(
			"unknown_price",
			`no price "${priceId}" on this instance.`,
		);
	}
	const product = await ctx.internalAdapter.findProductById(
		price.product_id.slice(PRODUCT_ID_PREFIX.length),
	);
	// A soft-deleted product reads as null, and it defaults to nothing.
	return product?.default_price?.id ?? null;
};

/** The id placeholder in {@link domainRoutes}' detail paths. */
const ID_SEGMENT = ":id";

const CUSTOMERS_PATH = `${DOMAIN_LANE_BASE}/customers`;
const CUSTOMER_DETAIL_PATH = `${CUSTOMERS_PATH}/${ID_SEGMENT}`;

const PAYMENT_INTENTS_PATH = `${DOMAIN_LANE_BASE}/payment-intents`;
const PAYMENT_INTENT_DETAIL_PATH = `${PAYMENT_INTENTS_PATH}/${ID_SEGMENT}`;
const TRANSACTIONS_PATH = `${DOMAIN_LANE_BASE}/transactions`;
const TRANSACTION_DETAIL_PATH = `${TRANSACTIONS_PATH}/${ID_SEGMENT}`;
const EVENTS_PATH = `${DOMAIN_LANE_BASE}/events`;
const EVENT_DETAIL_PATH = `${EVENTS_PATH}/${ID_SEGMENT}`;
const WEBHOOKS_PATH = `${DOMAIN_LANE_BASE}/webhooks`;
const WEBHOOK_DETAIL_PATH = `${WEBHOOKS_PATH}/${ID_SEGMENT}`;
const WEBHOOK_DELIVERIES_PATH = `${DOMAIN_LANE_BASE}/webhook-deliveries`;
const WEBHOOK_DELIVERY_DETAIL_PATH = `${WEBHOOK_DELIVERIES_PATH}/${ID_SEGMENT}`;
const WEBHOOK_DELIVERY_RETRY_PATH = `${WEBHOOK_DELIVERY_DETAIL_PATH}/retry`;
const PRODUCTS_PATH = `${DOMAIN_LANE_BASE}/products`;
const PRODUCT_DETAIL_PATH = `${PRODUCTS_PATH}/${ID_SEGMENT}`;
const PRODUCT_ARCHIVE_PATH = `${PRODUCT_DETAIL_PATH}/archive`;
const PRODUCT_UNARCHIVE_PATH = `${PRODUCT_DETAIL_PATH}/unarchive`;
const PRICES_PATH = `${DOMAIN_LANE_BASE}/prices`;
const PRICE_DETAIL_PATH = `${PRICES_PATH}/${ID_SEGMENT}`;
const PRICE_ARCHIVE_PATH = `${PRICE_DETAIL_PATH}/archive`;
const METERS_PATH = `${DOMAIN_LANE_BASE}/meters`;
const METER_DETAIL_PATH = `${METERS_PATH}/${ID_SEGMENT}`;
const METER_USAGE_PATH = `${METER_DETAIL_PATH}/usage`;
const USAGE_EVENTS_PATH = `${DOMAIN_LANE_BASE}/usage-events`;
const DISCOUNTS_PATH = `${DOMAIN_LANE_BASE}/discounts`;
const DISCOUNT_DETAIL_PATH = `${DISCOUNTS_PATH}/${ID_SEGMENT}`;
const INVOICES_PATH = `${DOMAIN_LANE_BASE}/invoices`;
const INVOICE_DETAIL_PATH = `${INVOICES_PATH}/${ID_SEGMENT}`;
const INVOICE_FINALIZE_PATH = `${INVOICE_DETAIL_PATH}/finalize`;
const INVOICE_VOID_PATH = `${INVOICE_DETAIL_PATH}/void`;
const INVOICE_MARK_UNCOLLECTIBLE_PATH = `${INVOICE_DETAIL_PATH}/mark_uncollectible`;
const INVOICE_LINES_PATH = `${INVOICE_DETAIL_PATH}/lines`;
// Two `:id` placeholders: `pathMatches` treats each one as its own segment.
const INVOICE_LINE_DETAIL_PATH = `${INVOICE_LINES_PATH}/${ID_SEGMENT}`;
const SUBSCRIPTIONS_PATH = `${DOMAIN_LANE_BASE}/subscriptions`;
const SUBSCRIPTION_DETAIL_PATH = `${SUBSCRIPTIONS_PATH}/${ID_SEGMENT}`;
const CHECKOUT_SESSIONS_PATH = `${DOMAIN_LANE_BASE}/checkout-sessions`;
const CHECKOUT_SESSION_DETAIL_PATH = `${CHECKOUT_SESSIONS_PATH}/${ID_SEGMENT}`;

/** Translate a lane rejection into the status and body the route answers. */
const failure = (cause: unknown): DomainRouteResult => {
	const domainError = toDomainError(cause);
	return {
		status: DOMAIN_ERROR_STATUS[domainError.code],
		body: { code: domainError.code, message: domainError.message },
	};
};

const answer = async (
	read: () => Promise<unknown>,
	status = 200,
): Promise<DomainRouteResult> => {
	try {
		return { status, body: await read() };
	} catch (error) {
		return failure(error);
	}
};

/**
 * A list GET: decode this route's own query, then read — or answer
 * `invalid_query` with the first issue, the way every list surface does.
 */
const listing = <T>(
	decode: (params: URLSearchParams) => z.ZodSafeParseResult<T>,
	url: URL,
	whenEmpty: string,
	read: (query: T) => Promise<unknown>,
): Promise<DomainRouteResult> => {
	const parsed = decode(url.searchParams);
	if (!parsed.success) {
		return Promise.resolve(failure(invalidQuery(parsed.error, whenEmpty)));
	}
	return answer(() => read(parsed.data));
};

/**
 * A detail route: pull the single `<id>` segment from the path and read it,
 * or answer `invalid_query` when the segment is absent. `noun` names the
 * resource in that message; `action` is the literal tail of an action path
 * such as `/<id>/retry`.
 */
const byId = (
	base: string,
	url: URL,
	noun: string,
	read: (id: string) => Promise<unknown>,
	action?: string,
	status = 200,
): Promise<DomainRouteResult> => {
	const id = idFrom(base, url.pathname, action);
	if (id === null) {
		return Promise.resolve(
			failure(
				new StudioDomainError(
					"invalid_query",
					`a ${noun} id is required in the path.`,
				),
			),
		);
	}
	return answer(() => read(id), status);
};

/**
 * A line route: pull `<id>` and `<lineId>` from
 * `${INVOICES_PATH}/<id>/lines/<lineId>`, or answer `invalid_query`.
 */
const byLine = (
	url: URL,
	read: (invoiceId: string, lineId: string) => Promise<unknown>,
): Promise<DomainRouteResult> => {
	const ids = lineIdsFrom(url.pathname);
	if (ids === null) {
		return Promise.resolve(
			failure(
				new StudioDomainError(
					"invalid_query",
					"an invoice id and a line id are required in the path.",
				),
			),
		);
	}
	return answer(() => read(ids.invoiceId, ids.lineId));
};

/**
 * The routes the connector mounts for this lane. Each entry owns its own query
 * parsing and error translation, so the connector only has to match a route
 * with {@link matchDomainRoute}, hand `handle` the parsed body when there is
 * one, and serialize `body` at `status`.
 */
export const domainRoutes = (lane: DomainLane): DomainRoute[] => [
	{
		method: "GET",
		op: "overview.read",
		path: `${DOMAIN_LANE_BASE}/overview`,
		handle: () => answer(() => lane.overview()),
	},
	{
		method: "GET",
		op: "customers.list",
		path: CUSTOMERS_PATH,
		handle: (url) =>
			listing(
				decodeCustomerListQuery,
				url,
				"the customer query could not be parsed.",
				(query) => lane.listCustomers(query),
			),
	},
	{
		method: "GET",
		op: "customers.get",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url) =>
			byId(CUSTOMERS_PATH, url, "customer", (id) => lane.getCustomer(id)),
	},
	{
		method: "POST",
		op: "customers.create",
		path: CUSTOMERS_PATH,
		// 201, because that is what `POST /customers` answers.
		handle: (_url, body) => answer(() => lane.createCustomer(body), 201),
	},
	{
		method: "PUT",
		op: "customers.update",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url, body) =>
			byId(CUSTOMERS_PATH, url, "customer", (id) =>
				lane.updateCustomer(id, body),
			),
	},
	{
		method: "DELETE",
		op: "customers.delete",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url) =>
			byId(CUSTOMERS_PATH, url, "customer", (id) => lane.deleteCustomer(id)),
	},
	{
		method: "GET",
		op: "payment_intents.list",
		path: PAYMENT_INTENTS_PATH,
		handle: (url) =>
			listing(
				decodePaymentIntentListQuery,
				url,
				"the payment intent query could not be parsed.",
				(query) => lane.listPaymentIntents(query),
			),
	},
	{
		method: "GET",
		op: "payment_intents.get",
		path: PAYMENT_INTENT_DETAIL_PATH,
		handle: (url) =>
			byId(PAYMENT_INTENTS_PATH, url, "payment intent", (id) =>
				lane.getPaymentIntent(id),
			),
	},
	{
		method: "GET",
		op: "transactions.list",
		path: TRANSACTIONS_PATH,
		handle: (url) =>
			listing(
				decodeTransactionListQuery,
				url,
				"the transaction query could not be parsed.",
				(query) => lane.listTransactions(query),
			),
	},
	{
		method: "GET",
		op: "transactions.get",
		path: TRANSACTION_DETAIL_PATH,
		handle: (url) =>
			byId(TRANSACTIONS_PATH, url, "transaction", (id) =>
				lane.getTransaction(id),
			),
	},
	{
		method: "GET",
		op: "events.list",
		path: EVENTS_PATH,
		handle: (url) =>
			listing(
				decodeEventListQuery,
				url,
				"the event query could not be parsed.",
				(query) => lane.listEvents(query),
			),
	},
	{
		method: "GET",
		op: "events.get",
		path: EVENT_DETAIL_PATH,
		handle: (url) => byId(EVENTS_PATH, url, "event", (id) => lane.getEvent(id)),
	},
	{
		method: "GET",
		op: "webhook_endpoints.list",
		path: WEBHOOKS_PATH,
		handle: (url) =>
			listing(
				decodeWebhookEndpointListQuery,
				url,
				"the webhook endpoint query could not be parsed.",
				(query) => lane.listWebhookEndpoints(query),
			),
	},
	{
		method: "GET",
		op: "webhook_endpoints.get",
		path: WEBHOOK_DETAIL_PATH,
		handle: (url) =>
			byId(WEBHOOKS_PATH, url, "webhook endpoint", (id) =>
				lane.getWebhookEndpoint(id),
			),
	},
	{
		method: "GET",
		op: "webhook_deliveries.list",
		path: WEBHOOK_DELIVERIES_PATH,
		handle: (url) =>
			listing(
				decodeDeliveryListQuery,
				url,
				"the webhook delivery query could not be parsed.",
				(query) => lane.listWebhookDeliveries(query),
			),
	},
	{
		method: "GET",
		op: "webhook_deliveries.get",
		path: WEBHOOK_DELIVERY_DETAIL_PATH,
		handle: (url) =>
			byId(WEBHOOK_DELIVERIES_PATH, url, "webhook delivery", (id) =>
				lane.getWebhookDelivery(id),
			),
	},
	{
		method: "POST",
		op: "webhook_deliveries.retry",
		path: WEBHOOK_DELIVERY_RETRY_PATH,
		// No body: a retry names its delivery in the path and carries nothing
		// else. The connector's read-only gate and body limit already wrap it.
		handle: (url) =>
			byId(
				WEBHOOK_DELIVERIES_PATH,
				url,
				"webhook delivery",
				(id) => lane.retryWebhookDelivery(id),
				"retry",
			),
	},
	{
		method: "GET",
		op: "products.list",
		path: PRODUCTS_PATH,
		handle: (url) =>
			listing(
				decodeProductListQuery,
				url,
				"the product query could not be parsed.",
				(query) => lane.listProducts(query),
			),
	},
	{
		method: "GET",
		op: "products.get",
		path: PRODUCT_DETAIL_PATH,
		handle: (url) =>
			byId(PRODUCTS_PATH, url, "product", (id) => lane.getProduct(id)),
	},
	{
		method: "POST",
		op: "products.create",
		path: PRODUCTS_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /products`
		// answers.
		handle: (_url, body) => answer(() => lane.createProduct(body), 201),
	},
	{
		method: "PUT",
		op: "products.update",
		path: PRODUCT_DETAIL_PATH,
		handle: (url, body) =>
			byId(PRODUCTS_PATH, url, "product", (id) => lane.updateProduct(id, body)),
	},
	{
		method: "POST",
		op: "products.archive",
		path: PRODUCT_ARCHIVE_PATH,
		handle: (url) =>
			byId(
				PRODUCTS_PATH,
				url,
				"product",
				(id) => lane.archiveProduct(id),
				"archive",
			),
	},
	{
		method: "POST",
		// Journaled as the update it is: only archiving earns its own op,
		// because only archiving cascades to the product's prices.
		op: "products.update",
		path: PRODUCT_UNARCHIVE_PATH,
		handle: (url) =>
			byId(
				PRODUCTS_PATH,
				url,
				"product",
				(id) => lane.unarchiveProduct(id),
				"unarchive",
			),
	},
	{
		method: "DELETE",
		op: "products.delete",
		path: PRODUCT_DETAIL_PATH,
		handle: (url) =>
			byId(PRODUCTS_PATH, url, "product", (id) => lane.deleteProduct(id)),
	},
	{
		method: "GET",
		op: "prices.list",
		path: PRICES_PATH,
		handle: (url) =>
			listing(
				decodePriceListQuery,
				url,
				"the price query could not be parsed.",
				(query) => lane.listPrices(query),
			),
	},
	{
		method: "GET",
		op: "prices.get",
		path: PRICE_DETAIL_PATH,
		handle: (url) => byId(PRICES_PATH, url, "price", (id) => lane.getPrice(id)),
	},
	{
		method: "POST",
		op: "prices.create",
		path: PRICES_PATH,
		// 201 for both answers: a `partial` create still made the price, and
		// a status that said otherwise would invite a retry that duplicates it.
		handle: (_url, body) => answer(() => lane.createPrice(body), 201),
	},
	{
		method: "PUT",
		op: "prices.update",
		path: PRICE_DETAIL_PATH,
		handle: (url, body) =>
			byId(PRICES_PATH, url, "price", (id) => lane.updatePrice(id, body)),
	},
	{
		method: "POST",
		op: "prices.archive",
		path: PRICE_ARCHIVE_PATH,
		handle: (url) =>
			byId(PRICES_PATH, url, "price", (id) => lane.archivePrice(id), "archive"),
	},
	{
		method: "GET",
		op: "meters.list",
		path: METERS_PATH,
		handle: (url) =>
			listing(
				decodeMeterListQuery,
				url,
				"the meter query could not be parsed.",
				(query) => lane.listMeters(query),
			),
	},
	{
		method: "GET",
		op: "meters.get",
		path: METER_DETAIL_PATH,
		handle: (url) => byId(METERS_PATH, url, "meter", (id) => lane.getMeter(id)),
	},
	{
		method: "POST",
		op: "meters.create",
		path: METERS_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /meters` answers.
		handle: (_url, body) => answer(() => lane.createMeter(body), 201),
	},
	{
		method: "POST",
		op: "meters.update",
		path: METER_DETAIL_PATH,
		handle: (url, body) =>
			byId(METERS_PATH, url, "meter", (id) => lane.updateMeter(id, body)),
	},
	{
		method: "GET",
		op: "meters.usage",
		path: METER_USAGE_PATH,
		handle: (url) => {
			const parsed = decodeMeterUsageQuery(url.searchParams);
			if (!parsed.success) {
				return Promise.resolve(
					failure(
						invalidQuery(parsed.error, "the usage query could not be parsed."),
					),
				);
			}
			return byId(
				METERS_PATH,
				url,
				"meter",
				(id) => lane.getMeterUsage(id, parsed.data),
				"usage",
			);
		},
	},
	{
		method: "GET",
		op: "usage_events.list",
		path: USAGE_EVENTS_PATH,
		handle: (url) =>
			listing(
				decodeUsageEventListQuery,
				url,
				"the usage event query could not be parsed.",
				(query) => lane.listUsageEvents(query),
			),
	},
	{
		method: "POST",
		op: "usage_events.create",
		path: USAGE_EVENTS_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /meter_events` answers.
		handle: (_url, body) => answer(() => lane.createUsageEvent(body), 201),
	},
	{
		method: "GET",
		op: "discounts.list",
		path: DISCOUNTS_PATH,
		handle: (url) =>
			listing(
				decodeDiscountListQuery,
				url,
				"the discount query could not be parsed.",
				(query) => lane.listDiscounts(query),
			),
	},
	{
		method: "GET",
		op: "discounts.get",
		path: DISCOUNT_DETAIL_PATH,
		handle: (url) =>
			byId(DISCOUNTS_PATH, url, "discount", (id) => lane.getDiscount(id)),
	},
	{
		method: "POST",
		op: "discounts.create",
		path: DISCOUNTS_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /discounts`
		// answers.
		handle: (_url, body) => answer(() => lane.createDiscount(body), 201),
	},
	{
		method: "PUT",
		op: "discounts.update",
		path: DISCOUNT_DETAIL_PATH,
		// PUT like every sibling update, whatever verb the api's own route
		// takes: the callable carries that, so studio's urls stay uniform.
		handle: (url, body) =>
			byId(DISCOUNTS_PATH, url, "discount", (id) =>
				lane.updateDiscount(id, body),
			),
	},
	{
		method: "DELETE",
		op: "discounts.delete",
		path: DISCOUNT_DETAIL_PATH,
		handle: (url) =>
			byId(DISCOUNTS_PATH, url, "discount", (id) => lane.deleteDiscount(id)),
	},
	{
		method: "GET",
		op: "invoices.list",
		path: INVOICES_PATH,
		handle: (url) =>
			listing(
				decodeInvoiceListQuery,
				url,
				"the invoice query could not be parsed.",
				(query) => lane.listInvoices(query),
			),
	},
	{
		method: "GET",
		op: "invoices.get",
		path: INVOICE_DETAIL_PATH,
		handle: (url) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.getInvoice(id)),
	},
	{
		method: "POST",
		op: "invoices.create",
		path: INVOICES_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /invoices`
		// answers.
		handle: (_url, body) => answer(() => lane.createInvoice(body), 201),
	},
	{
		method: "PUT",
		op: "invoices.update",
		path: INVOICE_DETAIL_PATH,
		// PUT like every sibling update; the SDK's own route is POST.
		handle: (url, body) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.updateInvoice(id, body)),
	},
	{
		method: "POST",
		op: "invoices.finalize",
		path: INVOICE_FINALIZE_PATH,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.finalizeInvoice(id),
				"finalize",
			),
	},
	{
		method: "POST",
		op: "invoices.void",
		path: INVOICE_VOID_PATH,
		handle: (url) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.voidInvoice(id), "void"),
	},
	{
		method: "POST",
		op: "invoices.mark_uncollectible",
		path: INVOICE_MARK_UNCOLLECTIBLE_PATH,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.markInvoiceUncollectible(id),
				"mark_uncollectible",
			),
	},
	{
		method: "POST",
		op: "invoice_lines.create",
		path: INVOICE_LINES_PATH,
		handle: (url, body) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.createInvoiceLine(id, body),
				"lines",
				201,
			),
	},
	{
		method: "PUT",
		op: "invoice_lines.update",
		path: INVOICE_LINE_DETAIL_PATH,
		handle: (url, body) =>
			byLine(url, (invoiceId, lineId) =>
				lane.updateInvoiceLine(invoiceId, lineId, body),
			),
	},
	{
		method: "DELETE",
		op: "invoice_lines.delete",
		path: INVOICE_LINE_DETAIL_PATH,
		handle: (url) =>
			byLine(url, (invoiceId, lineId) =>
				lane.deleteInvoiceLine(invoiceId, lineId),
			),
	},
	{
		method: "GET",
		op: "subscriptions.list",
		path: SUBSCRIPTIONS_PATH,
		handle: (url) =>
			listing(
				decodeSubscriptionListQuery,
				url,
				"the subscription query could not be parsed.",
				(query) => lane.listSubscriptions(query),
			),
	},
	{
		method: "GET",
		op: "subscriptions.get",
		path: SUBSCRIPTION_DETAIL_PATH,
		handle: (url) =>
			byId(SUBSCRIPTIONS_PATH, url, "subscription", (id) =>
				lane.getSubscription(id),
			),
	},
	{
		method: "POST",
		op: "subscriptions.cancel",
		path: `${SUBSCRIPTION_DETAIL_PATH}/cancel`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.cancelSubscription(id, body),
				"cancel",
			),
	},
	{
		method: "POST",
		op: "subscriptions.keep",
		path: `${SUBSCRIPTION_DETAIL_PATH}/keep`,
		// The body is `{}`: keeping names its subscription in the path and
		// carries nothing else.
		handle: (url) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.keepSubscription(id),
				"keep",
			),
	},
	{
		method: "POST",
		op: "subscriptions.pause",
		path: `${SUBSCRIPTION_DETAIL_PATH}/pause`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.pauseSubscription(id, body),
				"pause",
			),
	},
	{
		method: "POST",
		op: "subscriptions.resume",
		path: `${SUBSCRIPTION_DETAIL_PATH}/resume`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.resumeSubscription(id, body),
				"resume",
			),
	},
	{
		method: "GET",
		op: "checkout_sessions.list",
		path: CHECKOUT_SESSIONS_PATH,
		handle: (url) =>
			listing(
				decodeCheckoutSessionListQuery,
				url,
				"the checkout session query could not be parsed.",
				(query) => lane.listCheckoutSessions(query),
			),
	},
	{
		method: "GET",
		op: "checkout_sessions.get",
		path: CHECKOUT_SESSION_DETAIL_PATH,
		handle: (url) =>
			byId(CHECKOUT_SESSIONS_PATH, url, "checkout session", (id) =>
				lane.getCheckoutSession(id),
			),
	},
	{
		method: "POST",
		op: "checkout_sessions.create",
		path: CHECKOUT_SESSIONS_PATH,
		// 201, for `customers.create`'s reason: it is what
		// `POST /checkout/sessions` answers.
		handle: (_url, body) => answer(() => lane.createCheckoutSession(body), 201),
	},
	{
		method: "POST",
		op: "checkout_sessions.expire",
		path: `${CHECKOUT_SESSION_DETAIL_PATH}/expire`,
		// The body is `{}`: expiring names its session in the path and
		// carries nothing else.
		handle: (url) =>
			byId(
				CHECKOUT_SESSIONS_PATH,
				url,
				"checkout session",
				(id) => lane.expireCheckoutSession(id),
				"expire",
			),
	},
];

/**
 * The single `<id>` segment of `${base}/<id>` — or of `${base}/<id>/<action>`
 * when `action` is given — or null if the path is not exactly that shape.
 */
const idFrom = (
	base: string,
	pathname: string,
	action?: string,
): string | null => {
	const prefix = `${base}/`;
	const suffix = action === undefined ? "" : `/${action}`;
	if (!pathname.startsWith(prefix) || !pathname.endsWith(suffix)) return null;
	const rest = pathname.slice(prefix.length, pathname.length - suffix.length);
	// One segment only: a nested path is a different (unmounted) route, not an
	// id with a slash in it.
	if (rest === "" || rest.includes("/")) return null;
	return decodeURIComponent(rest);
};

/**
 * The `<id>` and `<lineId>` of `${INVOICES_PATH}/<id>/lines/<lineId>`, or
 * null if the path is not exactly that shape.
 */
const lineIdsFrom = (
	pathname: string,
): { invoiceId: string; lineId: string } | null => {
	const prefix = `${INVOICES_PATH}/`;
	if (!pathname.startsWith(prefix)) return null;
	const [invoiceId, lines, lineId, ...rest] = pathname
		.slice(prefix.length)
		.split("/");
	if (
		invoiceId === undefined ||
		invoiceId === "" ||
		lines !== "lines" ||
		lineId === undefined ||
		lineId === "" ||
		rest.length > 0
	) {
		return null;
	}
	return {
		invoiceId: decodeURIComponent(invoiceId),
		lineId: decodeURIComponent(lineId),
	};
};

/**
 * Whether a route answers this url. Compared segment by segment so a `:id`
 * placeholder matches any single non-empty segment wherever it sits — which
 * is what lets `/webhook-deliveries/:id/retry` match with the id in front of
 * a fixed tail.
 */
const pathMatches = (route: DomainRoute, url: URL): boolean => {
	const want = route.path.split("/");
	const got = url.pathname.split("/");
	if (want.length !== got.length) return false;
	return want.every((segment, index) =>
		segment === ID_SEGMENT ? got[index] !== "" : segment === got[index],
	);
};

/**
 * Resolve a request against a route table, honouring the `:id` placeholder.
 * The lane owns the shape of its own urls, and the verdict tells the
 * connector whether it owes the caller a 404 or a 405.
 */
export const matchDomainRoute = (
	routes: DomainRoute[],
	url: URL,
	method: string,
): DomainMatch => {
	const onPath = routes.filter((route) => pathMatches(route, url));
	if (onPath.length === 0) return { ok: false, reason: "unknown_route" };

	const route = onPath.find((candidate) => candidate.method === method);
	if (route !== undefined) return { ok: true, route };

	return {
		ok: false,
		reason: "method_not_allowed",
		allow: onPath.map((candidate) => candidate.method),
	};
};
