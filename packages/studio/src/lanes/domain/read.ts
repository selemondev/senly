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
 * 2. Writes do not go through the adapter either, and for a stronger reason:
 *    a mutation has to fire validation, the event, the audit row and the
 *    webhook fan-out, and only the SDK's own endpoint does all four. They live
 *    in `write.ts`, which invokes `senly.$api.customers.*` — the same endpoint
 *    the http router serves — and never touches the members declared here.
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
 * The filter shape the lane passes to `adapter.count` and `adapter.findMany`:
 * a deliberate subset of Senly's own `Where` — the operators these reads need
 * and nothing more. `connector` splits the clauses into the AND-group and the
 * OR-group both shipped adapters compose as `(AND…) AND (OR…)`, which is what
 * lets the customer search OR across columns without the soft-delete filter
 * being swallowed by the disjunction.
 */
export type DomainWhere = {
	field: string;
	value: string | boolean | Date;
	operator?: "eq" | "gte" | "gt" | "lt" | "contains" | undefined;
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

/**
 * The customer filter the SDK's `listCustomers` accepts. The lane sends none
 * of them: the explorer's one search term is a substring across four columns,
 * which these equality filters cannot express.
 */
export type CustomerFilter = { email?: string; phone_number?: string };

/**
 * A `customers` row as the columns hold it: the bare uuid (not the `cus_…`
 * the SDK hands out) and a real `Date`. Only the columns the search reads or
 * answers with.
 *
 * The adapter cannot supply this type. Senly's generated row types come from
 * drizzle's `InferSelectModel` over the generated schema, which collapses to
 * a bare string index signature over untyped columns, so `findMany` is
 * declared below as returning untyped rows and the lane names what it reads.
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

/** The owner filter every related list on the customer detail takes. */
type CustomerOwnedFilter = { customer_id?: string };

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
 * `contains` compiles to SQL `LIKE`, which is case-SENSITIVE on Postgres, and
 * neither shipped adapter exposes `ilike` or any way to wrap a column in
 * `lower(...)`. What `LIKE` does offer is `_`, the any-single-character
 * wildcard: replacing every character whose upper- and lower-case forms
 * differ with `_` yields a pattern that matches a strict SUPERSET of the
 * case-insensitive hits — widening a position can never drop a row. So the
 * database narrows the scan on the characters that carry no case (digits,
 * `+`, `@`, `.`, `-`), and {@link includesTerm} makes the actual decision.
 *
 * Iterating by code point keeps one `_` per character, which is what `LIKE`
 * counts.
 */
const caseFoldedPattern = (term: string): string => {
	let pattern = "";
	for (const char of term) {
		pattern += char.toLowerCase() === char.toUpperCase() ? char : "_";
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
	// The SDK's own customer payload truncates `created_at` to whole seconds
	// before studio ever sees it, so the searched path truncates too: the same
	// customer must not carry a different timestamp depending on how it was
	// found.
	createdAt: isoFromUnix(Math.floor(row.created_at.getTime() / 1000)),
});

/**
 * One page of customers matching a search term.
 *
 * `listCustomers` cannot express this read — its filters are equality on a
 * single column — so the lane runs it through the model-typed adapter and
 * reproduces `listCustomers`' contract exactly: `id` descending over
 * time-ordered uuids, the cursors compared as `id > startingAfter` /
 * `id < endingBefore`, soft-deleted rows excluded, and `hasMore` decided by
 * finding one row beyond the page rather than by counting the table.
 *
 * The soft-delete and cursor clauses are AND-connected and the four column
 * matches OR-connected; both shipped adapters compose those two groups as
 * `(AND…) AND (OR…)`, so the disjunction cannot resurrect a deleted customer.
 */
const searchCustomers = async (
	ctx: DomainContext,
	query: CustomerListQuery,
	term: string,
): Promise<CustomerList> => {
	const lowered = term.toLowerCase();
	const phoneTerm = lowered.startsWith("+") ? lowered.slice(1) : lowered;
	const phonePattern = term.startsWith("+") ? term.slice(1) : term;

	// One clause per searched column, all OR-connected: the reader has one
	// term and does not know (or care) which column their person lives in.
	const or: DomainWhere[] = [
		{ field: "email", value: caseFoldedPattern(term) },
		{ field: "phone_number", value: caseFoldedPattern(phonePattern) },
		{ field: "first_name", value: caseFoldedPattern(term) },
		{ field: "last_name", value: caseFoldedPattern(term) },
	].map((clause) => ({
		...clause,
		operator: "contains" as const,
		connector: "OR" as const,
	}));

	const after =
		query.startingAfter === undefined
			? null
			: query.startingAfter.slice(CUSTOMER_ID_PREFIX.length);
	// Walks down the window as the scan consumes it: each step resumes below
	// the last row the previous step read, which is the same descending order
	// the page is served in.
	let before =
		query.endingBefore === undefined
			? null
			: query.endingBefore.slice(CUSTOMER_ID_PREFIX.length);

	const matched: CustomerRow[] = [];
	for (;;) {
		const and: DomainWhere[] = [{ field: "deleted", value: false }];
		if (after !== null) {
			and.push({ field: "id", value: after, operator: "gt" });
		}
		if (before !== null) {
			and.push({ field: "id", value: before, operator: "lt" });
		}

		const page = await ctx.adapter.findMany({
			model: "customers",
			where: [...and, ...or],
			limit: SEARCH_SCAN_BATCH,
			sortBy: { field: "id", direction: "desc" },
		});
		// SAFETY: these are `customers` columns as the Senly schema declares
		// them — `id`, `first_name` and `email` NOT NULL, the rest nullable
		// text, `created_at` a timestamptz the driver hands back as a Date.
		// The narrowing is needed only because the SDK's generated row types
		// erase to untyped columns (see {@link CustomerRow}).
		const rows = page as CustomerRow[];

		for (const row of rows) {
			// `phoneTerm` drops a leading `+`, so a reader who types `+254700`
			// and one who types `254700` find the same E.164 number.
			if (
				includesTerm(row.email, lowered) ||
				includesTerm(row.phone_number, phoneTerm) ||
				includesTerm(row.first_name, lowered) ||
				includesTerm(row.last_name, lowered)
			) {
				matched.push(row);
			}
		}

		// One row past the page is all `hasMore` needs, and a short batch means
		// the window is exhausted.
		if (matched.length > query.limit || rows.length < SEARCH_SCAN_BATCH) break;
		before = rows[rows.length - 1]?.id ?? null;
	}

	return {
		data: matched.slice(0, query.limit).map(rowToCustomerSummary),
		hasMore: matched.length > query.limit,
	};
};

/**
 * One page of customers.
 *
 * Unsearched, the cursor and `has_more` semantics are the SDK's:
 * `listCustomers` over-fetches by one row to decide `has_more`, and its
 * cursors compare ids under a descending id sort. The lane forwards both
 * verbatim rather than re-deriving them, so the explorer pages exactly like
 * the public API does — and {@link searchCustomers} reproduces that same
 * contract for the one read `listCustomers` cannot serve.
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
