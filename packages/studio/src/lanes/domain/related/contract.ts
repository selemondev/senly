import * as z from "zod";

import {
	benefitFulfillmentStatusSchema,
	benefitGrantStatusSchema,
	benefitGrantSummarySchema,
	benefitSummarySchema,
	checkoutSessionStatusSchema,
	checkoutSessionSummarySchema,
	creditNoteListRowSchema,
	creditNoteOutcomeSchema,
	creditNoteStatusSchema,
	customerListRowSchema,
	deliveryStatusSchema,
	deliverySummarySchema,
	discountRedemptionSchema,
	DOMAIN_LANE_BASE,
	eventListRowSchema,
	invoiceListRowSchema,
	invoiceStatusSchema,
	paymentIntentStatusSchema,
	paymentIntentSummarySchema,
	paymentMethodSummarySchema,
	payoutStatusSchema,
	payoutSummarySchema,
	priceListRowSchema,
	priceSubscriptionSchema,
	providerCallbackListRowSchema,
	providerCallbackOutcomeSchema,
	receiptSummarySchema,
	refundSummarySchema,
	seatSummarySchema,
	subscriptionListRowSchema,
	subscriptionStatusSchema,
	testClockSubscriptionSchema,
	transactionStatusSchema,
	transactionSummarySchema,
	transactionTypeSchema,
	usageEventRowSchema,
} from "../contract";

export const RELATED_LIMIT_DEFAULT = 25;
export const RELATED_LIMIT_MAX = 100;
export const RELATED_SEARCH_MAX = 200;

export const relatedParentSchema = z.enum([
	"customers",
	"invoices",
	"subscriptions",
	"payment-intents",
	"payment-methods",
	"payouts",
	"refunds",
	"credit-notes",
	"checkout-sessions",
	"products",
	"prices",
	"meters",
	"benefits",
	"benefit-grants",
	"discounts",
	"webhooks",
	"events",
	"test-clocks",
	"callbacks",
]);
export type RelatedParent = z.infer<typeof relatedParentSchema>;

type FilterValues = Readonly<Record<string, readonly string[]>>;

type RelationMeta<
	Row extends z.ZodType,
	Sorts extends readonly string[],
	Filters extends FilterValues,
> = {
	parent: RelatedParent;
	segment: string;
	row: Row;
	sorts: Sorts;
	filters: Filters;
};

const relation = <
	Row extends z.ZodType,
	const Sorts extends readonly string[],
	const Filters extends FilterValues,
>(
	meta: RelationMeta<Row, Sorts, Filters>,
): RelationMeta<Row, Sorts, Filters> => meta;

const CREATED = ["created"] as const;
const AMOUNT_SORTS = ["created", "amount", "status"] as const;

const eventsRelation = <const Parent extends RelatedParent>(parent: Parent) =>
	relation({
		parent,
		segment: "events",
		row: eventListRowSchema,
		sorts: ["created", "type"],
		filters: {},
	});

const benefitFileRowSchema = z.object({
	id: z.string(),
	filename: z.string(),
	size: z.number().int(),
	contentType: z.string().nullable(),
	createdAt: z.string(),
});

const benefitProductRowSchema = z.object({
	id: z.string(),
	name: z.string(),
	active: z.boolean(),
	createdAt: z.string(),
});

const grantFulfillmentRowSchema = z.object({
	id: z.string(),
	provider: z.string(),
	status: benefitFulfillmentStatusSchema,
	attempts: z.number().int(),
	lastError: z.string().nullable(),
	externalRef: z.string().nullable(),
	deliveredAt: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string().nullable(),
});

const grantLicenseKeyRowSchema = z.object({
	id: z.string(),
	displayKey: z.string(),
	status: z.string(),
	expiresAt: z.string().nullable(),
	createdAt: z.string(),
});

const seatRowSchema = seatSummarySchema.extend({
	status: z.enum(["ASSIGNED", "REVOKED"]),
	revokedAt: z.string().nullable(),
});

const priceCheckoutRowSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	customerName: z.string().nullable(),
	status: checkoutSessionStatusSchema,
	quantity: z.number().int(),
	createdAt: z.string(),
});

export const RELATED = {
	"customers.subscriptions": relation({
		parent: "customers",
		segment: "subscriptions",
		row: subscriptionListRowSchema,
		sorts: ["created", "periodEnd", "status"],
		filters: { status: subscriptionStatusSchema.options },
	}),
	"customers.invoices": relation({
		parent: "customers",
		segment: "invoices",
		row: invoiceListRowSchema,
		sorts: ["created", "number", "total", "amountDue", "dueDate", "status"],
		filters: { status: invoiceStatusSchema.options },
	}),
	"customers.credit-notes": relation({
		parent: "customers",
		segment: "credit-notes",
		row: creditNoteListRowSchema,
		sorts: AMOUNT_SORTS,
		filters: {
			status: creditNoteStatusSchema.options,
			outcome: creditNoteOutcomeSchema.options,
		},
	}),
	"customers.payment-intents": relation({
		parent: "customers",
		segment: "payment-intents",
		row: paymentIntentSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: { status: paymentIntentStatusSchema.options },
	}),
	"customers.payment-methods": relation({
		parent: "customers",
		segment: "payment-methods",
		row: paymentMethodSummarySchema,
		sorts: ["created", "lastUsed"],
		filters: {},
	}),
	"customers.transactions": relation({
		parent: "customers",
		segment: "transactions",
		row: transactionSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: {
			status: transactionStatusSchema.options,
			type: transactionTypeSchema.options,
		},
	}),
	"customers.payouts": relation({
		parent: "customers",
		segment: "payouts",
		row: payoutSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: { status: payoutStatusSchema.options },
	}),
	"customers.events": eventsRelation("customers"),
	"customers.benefit-grants": relation({
		parent: "customers",
		segment: "benefit-grants",
		row: benefitGrantSummarySchema,
		sorts: ["created", "grantedAt", "status"],
		filters: { status: benefitGrantStatusSchema.options },
	}),
	"customers.checkout-sessions": relation({
		parent: "customers",
		segment: "checkout-sessions",
		row: checkoutSessionSummarySchema,
		sorts: ["created", "expiresAt", "status"],
		filters: { status: checkoutSessionStatusSchema.options },
	}),

	"invoices.payment-intents": relation({
		parent: "invoices",
		segment: "payment-intents",
		row: paymentIntentSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: { status: paymentIntentStatusSchema.options },
	}),
	"invoices.transactions": relation({
		parent: "invoices",
		segment: "transactions",
		row: transactionSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: {
			status: transactionStatusSchema.options,
			type: transactionTypeSchema.options,
		},
	}),
	"invoices.receipts": relation({
		parent: "invoices",
		segment: "receipts",
		row: receiptSummarySchema,
		sorts: ["created", "amount"],
		filters: {},
	}),
	"invoices.credit-notes": relation({
		parent: "invoices",
		segment: "credit-notes",
		row: creditNoteListRowSchema,
		sorts: AMOUNT_SORTS,
		filters: {
			status: creditNoteStatusSchema.options,
			outcome: creditNoteOutcomeSchema.options,
		},
	}),
	"invoices.events": eventsRelation("invoices"),

	"subscriptions.invoices": relation({
		parent: "subscriptions",
		segment: "invoices",
		row: invoiceListRowSchema,
		sorts: ["created", "number", "total", "amountDue", "dueDate", "status"],
		filters: { status: invoiceStatusSchema.options },
	}),
	"subscriptions.payment-intents": relation({
		parent: "subscriptions",
		segment: "payment-intents",
		row: paymentIntentSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: { status: paymentIntentStatusSchema.options },
	}),
	"subscriptions.benefit-grants": relation({
		parent: "subscriptions",
		segment: "benefit-grants",
		row: benefitGrantSummarySchema,
		sorts: ["created", "grantedAt", "status"],
		filters: { status: benefitGrantStatusSchema.options },
	}),
	"subscriptions.seats": relation({
		parent: "subscriptions",
		segment: "seats",
		row: seatRowSchema,
		sorts: ["assigned", "status"],
		filters: { status: ["ASSIGNED", "REVOKED"] },
	}),
	"subscriptions.events": eventsRelation("subscriptions"),

	"payment-intents.callbacks": relation({
		parent: "payment-intents",
		segment: "callbacks",
		row: providerCallbackListRowSchema,
		sorts: ["created", "outcome"],
		filters: { outcome: providerCallbackOutcomeSchema.options },
	}),
	"payment-intents.transactions": relation({
		parent: "payment-intents",
		segment: "transactions",
		row: transactionSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: {
			status: transactionStatusSchema.options,
			type: transactionTypeSchema.options,
		},
	}),
	"payment-intents.refunds": relation({
		parent: "payment-intents",
		segment: "refunds",
		row: refundSummarySchema,
		sorts: AMOUNT_SORTS,
		filters: {},
	}),
	"payment-intents.events": eventsRelation("payment-intents"),

	"payment-methods.subscriptions": relation({
		parent: "payment-methods",
		segment: "subscriptions",
		row: subscriptionListRowSchema,
		sorts: ["created", "periodEnd", "status"],
		filters: { status: subscriptionStatusSchema.options },
	}),
	"payment-methods.invoices": relation({
		parent: "payment-methods",
		segment: "invoices",
		row: invoiceListRowSchema,
		sorts: ["created", "number", "total", "amountDue", "dueDate", "status"],
		filters: { status: invoiceStatusSchema.options },
	}),
	"payment-methods.events": eventsRelation("payment-methods"),

	"payouts.callbacks": relation({
		parent: "payouts",
		segment: "callbacks",
		row: providerCallbackListRowSchema,
		sorts: ["created", "outcome"],
		filters: { outcome: providerCallbackOutcomeSchema.options },
	}),
	"refunds.callbacks": relation({
		parent: "refunds",
		segment: "callbacks",
		row: providerCallbackListRowSchema,
		sorts: ["created", "outcome"],
		filters: { outcome: providerCallbackOutcomeSchema.options },
	}),
	"refunds.events": eventsRelation("refunds"),
	"credit-notes.events": eventsRelation("credit-notes"),
	"checkout-sessions.events": eventsRelation("checkout-sessions"),

	"products.prices": relation({
		parent: "products",
		segment: "prices",
		row: priceListRowSchema,
		sorts: ["created", "amount", "type"],
		filters: { status: ["active", "inactive", "archived"] },
	}),
	"products.benefits": relation({
		parent: "products",
		segment: "benefits",
		row: benefitSummarySchema,
		sorts: ["created", "name"],
		filters: {},
	}),
	"products.events": eventsRelation("products"),

	"prices.subscriptions": relation({
		parent: "prices",
		segment: "subscriptions",
		row: priceSubscriptionSchema,
		sorts: CREATED,
		filters: {},
	}),
	"prices.checkout-sessions": relation({
		parent: "prices",
		segment: "checkout-sessions",
		row: priceCheckoutRowSchema,
		sorts: CREATED,
		filters: {},
	}),
	"prices.events": eventsRelation("prices"),

	"meters.events": relation({
		parent: "meters",
		segment: "events",
		row: usageEventRowSchema,
		sorts: ["timestamp", "created"],
		filters: {},
	}),
	"meters.prices": relation({
		parent: "meters",
		segment: "prices",
		row: priceListRowSchema,
		sorts: ["created", "amount"],
		filters: {},
	}),

	"benefits.products": relation({
		parent: "benefits",
		segment: "products",
		row: benefitProductRowSchema,
		sorts: ["created", "name"],
		filters: {},
	}),
	"benefits.grants": relation({
		parent: "benefits",
		segment: "grants",
		row: benefitGrantSummarySchema,
		sorts: ["created", "grantedAt", "status"],
		filters: { status: benefitGrantStatusSchema.options },
	}),
	"benefits.files": relation({
		parent: "benefits",
		segment: "files",
		row: benefitFileRowSchema,
		sorts: ["created", "filename", "size"],
		filters: {},
	}),
	"benefits.events": eventsRelation("benefits"),

	"benefit-grants.fulfillments": relation({
		parent: "benefit-grants",
		segment: "fulfillments",
		row: grantFulfillmentRowSchema,
		sorts: ["created", "status", "attempts"],
		filters: { status: benefitFulfillmentStatusSchema.options },
	}),
	"benefit-grants.license-keys": relation({
		parent: "benefit-grants",
		segment: "license-keys",
		row: grantLicenseKeyRowSchema,
		sorts: ["created", "status"],
		filters: {},
	}),
	"benefit-grants.events": eventsRelation("benefit-grants"),

	"discounts.redemptions": relation({
		parent: "discounts",
		segment: "redemptions",
		row: discountRedemptionSchema,
		sorts: ["created", "currency"],
		filters: {},
	}),
	"discounts.events": eventsRelation("discounts"),

	"webhooks.deliveries": relation({
		parent: "webhooks",
		segment: "deliveries",
		row: deliverySummarySchema,
		sorts: ["created", "status", "attempts", "responseTime"],
		filters: { status: deliveryStatusSchema.options },
	}),
	"events.deliveries": relation({
		parent: "events",
		segment: "deliveries",
		row: deliverySummarySchema,
		sorts: ["created", "status", "attempts", "responseTime"],
		filters: { status: deliveryStatusSchema.options },
	}),

	"test-clocks.customers": relation({
		parent: "test-clocks",
		segment: "customers",
		row: customerListRowSchema,
		sorts: ["created"],
		filters: {},
	}),
	"test-clocks.subscriptions": relation({
		parent: "test-clocks",
		segment: "subscriptions",
		row: testClockSubscriptionSchema,
		sorts: ["created", "periodEnd", "status"],
		filters: { status: subscriptionStatusSchema.options },
	}),

	"callbacks.same-reference": relation({
		parent: "callbacks",
		segment: "same-reference",
		row: providerCallbackListRowSchema,
		sorts: ["created", "outcome"],
		filters: { outcome: providerCallbackOutcomeSchema.options },
	}),
} as const;

export type RelatedKey = keyof typeof RELATED;
export type RelatedRow<K extends RelatedKey> = z.infer<
	(typeof RELATED)[K]["row"]
>;
export type RelatedSort<K extends RelatedKey> =
	(typeof RELATED)[K]["sorts"][number];
export type RelatedFilters<K extends RelatedKey> = {
	[Name in keyof (typeof RELATED)[K]["filters"]]?:
		| ((typeof RELATED)[K]["filters"][Name] extends readonly (infer Value)[]
				? Value
				: never)
		| undefined;
};

// SAFETY: `RELATED` is a closed `as const` record whose own enumerable keys are exactly `RelatedKey`.
export const relatedKeys = Object.keys(RELATED) as RelatedKey[];

export const relatedPath = (key: RelatedKey, parentId: string): string => {
	const { parent, segment } = RELATED[key];
	return `${DOMAIN_LANE_BASE}/${parent}/${encodeURIComponent(parentId)}/${segment}`;
};

export type RelatedOrder = "asc" | "desc";

export type RelatedQuery<K extends RelatedKey = RelatedKey> = {
	limit: number;
	offset: number;
	sort?: RelatedSort<K> | undefined;
	order?: RelatedOrder | undefined;
	q?: string | undefined;
	filters: RelatedFilters<K>;
};

export type RelatedQueryInput<K extends RelatedKey = RelatedKey> = Partial<
	Omit<RelatedQuery<K>, "filters">
> & { filters?: RelatedFilters<K> | undefined };

export const relatedPageSchema = <Row extends z.ZodType>(row: Row) =>
	z.object({
		data: z.array(row),
		hasMore: z.boolean(),
		total: z.number().int().min(0),
	});

export type RelatedPage<K extends RelatedKey> = {
	data: RelatedRow<K>[];
	hasMore: boolean;
	total: number;
};

export const relatedPageSchemaFor = <K extends RelatedKey>(key: K) =>
	relatedPageSchema(RELATED[key].row);

const filterValueSchema = z.string();

export const encodeRelatedQuery = <K extends RelatedKey>(
	query: RelatedQueryInput<K>,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.offset !== undefined && query.offset > 0) {
		params.set("offset", String(query.offset));
	}
	if (query.sort !== undefined) params.set("sort", query.sort);
	if (query.order !== undefined) params.set("order", query.order);
	if (query.q !== undefined && query.q !== "") params.set("q", query.q);
	for (const [name, value] of Object.entries(query.filters ?? {})) {
		const parsed = filterValueSchema.safeParse(value);
		if (parsed.success) params.set(name, parsed.data);
	}
	return params.toString();
};

export type RelatedQueryIssue = { param: string; message: string };

export const decodeRelatedQuery = <K extends RelatedKey>(
	key: K,
	params: URLSearchParams,
):
	| { ok: true; query: RelatedQuery<K> }
	| { ok: false; issue: RelatedQueryIssue } => {
	const meta = RELATED[key];
	const fail = (param: string, message: string) =>
		({ ok: false, issue: { param, message } }) as const;

	const limitText = params.get("limit");
	let limit: number = RELATED_LIMIT_DEFAULT;
	if (limitText !== null) {
		limit = Number(limitText);
		if (!Number.isInteger(limit) || limit < 1 || limit > RELATED_LIMIT_MAX) {
			return fail(
				"limit",
				`must be a whole number from 1 to ${RELATED_LIMIT_MAX}`,
			);
		}
	}

	const offsetText = params.get("offset");
	let offset = 0;
	if (offsetText !== null) {
		offset = Number(offsetText);
		if (!Number.isSafeInteger(offset) || offset < 0) {
			return fail("offset", "must be a whole number, 0 or more");
		}
	}

	const sortText = params.get("sort");
	let sort: RelatedSort<K> | undefined;
	if (sortText !== null) {
		const allowed: readonly string[] = meta.sorts;
		if (!allowed.includes(sortText)) {
			return fail("sort", `must be one of ${allowed.join(", ")}`);
		}
		// SAFETY: `sortText` was verified to be a member of `RELATED[key].sorts`, which defines `RelatedSort<K>`.
		sort = sortText as RelatedSort<K>;
	}

	const orderText = params.get("order");
	let order: RelatedOrder | undefined;
	if (orderText !== null) {
		if (orderText !== "asc" && orderText !== "desc") {
			return fail("order", "must be asc or desc");
		}
		order = orderText;
	}

	const qText = params.get("q")?.trim();
	if (qText !== undefined && qText.length > RELATED_SEARCH_MAX) {
		return fail("q", `must be at most ${RELATED_SEARCH_MAX} characters`);
	}

	const filters: Record<string, string> = {};
	const named: FilterValues = meta.filters;
	for (const [name, values] of Object.entries(named)) {
		const value = params.get(name);
		if (value === null || value === "") continue;
		if (!values.includes(value)) {
			return fail(name, `must be one of ${values.join(", ")}`);
		}
		filters[name] = value;
	}

	// SAFETY: Every key in `filters` comes from `RELATED[key].filters` and every value passed membership in that key's allowed list.
	const validatedFilters = filters as RelatedFilters<K>;

	return {
		ok: true,
		query: {
			limit,
			offset,
			sort,
			order,
			q: qText === undefined || qText === "" ? undefined : qText,
			filters: validatedFilters,
		},
	};
};
