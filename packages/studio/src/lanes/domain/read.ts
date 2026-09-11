/**
 * The domain lane's reads.
 *
 * Two rules shape this file:
 *
 * 1. Reads go through the booted instance's adapters, never through raw SQL.
 *    A typed `internalAdapter` method is preferred wherever one exists — it is
 *    the same code path the public API serves, so studio cannot disagree with
 *    the SDK about what a customer is. Plain counts have no typed method, so
 *    they fall back to the model-typed `adapter.count({ model, where })`.
 * 2. Writes are not this lane's business at all. Every domain mutation has to
 *    run through an SDK callable so validation, events, webhook fan-out and
 *    ledger writes fire; a lane that wrote through the adapter would silently
 *    skip all four.
 *
 * The context is described structurally — only the members the lane actually
 * calls — so studio never re-declares the shape of a `PaymentContext` and an
 * app on a different `@senly/core` release still type-checks.
 */
import {
	CUSTOMER_DETAIL_RELATED_LIMIT,
	customerIdSchema,
	OVERVIEW_WINDOW_MS,
} from "./contract";
import type {
	CustomerDetail,
	CustomerInvoice,
	CustomerList,
	CustomerListQuery,
	CustomerPaymentIntent,
	CustomerSubscription,
	CustomerSummary,
	DomainCounters,
} from "./contract";
import { StudioDomainError } from "./errors";

/** The models this lane counts. Every member is a Senly `ModelName`. */
export type CountableModel =
	| "customers"
	| "products"
	| "subscriptions"
	| "invoices"
	| "payment_intents"
	| "webhook_deliveries";

/**
 * The filter shape the lane passes to `adapter.count`: a deliberate subset of
 * Senly's own `Where` — the operators these counters need and nothing more.
 */
export type DomainWhere = {
	field: string;
	value: string | boolean | Date;
	operator?: "eq" | "gte" | undefined;
};

/** A customer as the SDK returns it. Timestamps are unix seconds. */
type SdkCustomer = {
	id: string;
	email: string | null;
	phone_number: string | null;
	first_name: string | null;
	last_name: string | null;
	external_id: string | null;
	metadata?: unknown;
	created_at: number;
};

type SdkSubscription = {
	id: string;
	status: string;
	collection_method: string;
	cancel_at_period_end: boolean;
	canceled_at: number | null;
	current_period_start: number;
	current_period_end: number;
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

type SdkInvoice = {
	id: string;
	number: string;
	status: string;
	total: number;
	amount_due: number;
	currency: string;
	due_date: number | null;
	created_at: number;
};

/** A cursor page as every SDK list method returns it. */
type SdkList<T> = { data: T[]; has_more: boolean };

/** The customer filter the SDK's `listCustomers` accepts. */
export type CustomerFilter = { email?: string; phone_number?: string };

/** The owner filter every related list on the customer detail takes. */
type CustomerOwnedFilter = { customer_id?: string };

/**
 * What the lane needs from a booted `PaymentContext`. Methods (not function
 * properties) so a real context's generic `count` stays assignable.
 */
export type DomainContext = {
	adapter: {
		count(data: {
			model: CountableModel;
			where?: DomainWhere[];
		}): Promise<number>;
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
			where?: CustomerOwnedFilter,
		): Promise<SdkList<SdkSubscription>>;
		listPaymentIntents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: CustomerOwnedFilter,
		): Promise<SdkList<SdkPaymentIntent>>;
		listInvoices(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: CustomerOwnedFilter,
		): Promise<SdkList<SdkInvoice>>;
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
	status: subscription.status,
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
	status: invoice.status,
	total: invoice.total,
	amountDue: invoice.amount_due,
	currency: invoice.currency,
	dueDate: invoice.due_date === null ? null : isoFromUnix(invoice.due_date),
	createdAt: isoFromUnix(invoice.created_at),
});

/**
 * Read the overview counters.
 *
 * Every number is a real count over a real filter — nothing here is estimated
 * or hardcoded. `customers` and `products` exclude soft-deleted rows so they
 * agree with what the SDK's list endpoints return; the `…24h` pair compares
 * `created_at` against `since`, which is the one clock the whole overview
 * shares so the six numbers describe a single instant.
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
 * One page of customers.
 *
 * The cursor and `has_more` semantics are the SDK's: `listCustomers`
 * over-fetches by one row to decide `has_more`, and its cursors compare ids
 * under a descending id sort. The lane forwards both verbatim rather than
 * re-deriving them, so the explorer pages exactly like the public API does.
 */
export const readCustomers = async (
	ctx: DomainContext,
	query: CustomerListQuery,
): Promise<CustomerList> => {
	const where: CustomerFilter = {};
	if (query.email !== undefined) where.email = query.email;
	if (query.phone !== undefined) where.phone_number = query.phone;

	const page = await ctx.internalAdapter.listCustomers(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: page.data.map(toCustomerSummary),
		hasMore: page.has_more,
	};
};

/**
 * One customer with its related lists.
 *
 * The customer is fetched first and on its own: a missing (or soft-deleted)
 * customer must answer `unknown_customer` instead of an empty detail page, and
 * three related reads against a nonexistent id would be wasted work.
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
	const [subscriptions, paymentIntents, invoices] = await Promise.all([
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
	]);

	return {
		customer: {
			...toCustomerSummary(customer),
			metadata: customer.metadata ?? null,
		},
		subscriptions: subscriptions.data.map(toSubscription),
		paymentIntents: paymentIntents.data.map(toPaymentIntent),
		invoices: invoices.data.map(toInvoice),
	};
};
