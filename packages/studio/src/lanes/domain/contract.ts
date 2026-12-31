import {
	benefitCreateSchema,
	benefitUpdateSchema,
	CheckoutSessionCreateRequestSchema,
	checkoutSessionLineItemCreateRequestSchema,
	customerCreateSchema,
	customerUpdateSchema,
	discountCreateRequestSchema,
	discountUpdateRequestSchema,
	invoiceCreateRequestSchema,
	invoiceItemCreateSchema,
	invoiceItemUpdateSchema,
	invoiceUpdateRequestSchema,
	MAX_CHECKOUT_SESSION_LINE_ITEMS,
	paymentMethodAttachRequestSchema,
	paymentMethodCreateRequestSchema,
	paymentMethodUpdateRequestSchema,
	priceCreateSchema,
	priceTierCreateRequestSchema,
	priceUpdateSchema,
	productCreateRequestSchema,
	productUpdateRequestSchema,
	publishedCurrencySchema,
	taxBehaviorSchema,
} from "@senly/core/schemas";
import { REFUND_TRANSFER_STATES } from "@senly/machines/refund_transfer/refund_transfer.machine";
import { X402_PAYMENT_STATES } from "@senly/machines/x402_payment/x402_payment.machine";
import type { PaymentMethod } from "@senly/provider";
import * as z from "zod";

export { publishedCurrencySchema };

export const DOMAIN_LANE_BASE = "/api/studio/domain";

export const CUSTOMERS_LIMIT_DEFAULT = 50;
export const CUSTOMERS_LIMIT_MAX = 100;

export const CUSTOMER_DETAIL_RELATED_LIMIT = 5;

export const OVERVIEW_WINDOW_MS = 24 * 60 * 60 * 1000;
export const OVERVIEW_MONEY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const OVERVIEW_STUCK_AFTER_MS = 60 * 60 * 1000;
export const OVERVIEW_SCAN_CAP = 1000;

export const DOMAIN_LIST_LIMIT_DEFAULT = 50;
export const DOMAIN_LIST_LIMIT_MAX = 100;

export const listOrderSchema = z.enum(["asc", "desc"]);
export type ListOrder = z.infer<typeof listOrderSchema>;

const listOrderField = listOrderSchema.optional();

const anyOf = <T extends z.ZodType<string>>(schema: T) =>
	z.union([schema.transform((value) => [value]), z.array(schema)]).optional();

const appendEach = (
	params: URLSearchParams,
	key: string,
	values: string | readonly string[] | undefined,
): void => {
	for (const value of [values ?? []].flat()) params.append(key, value);
};

const setOrder = (params: URLSearchParams, order: ListOrder | undefined) => {
	if (order === "asc") params.set("order", order);
};

const getEach = (
	params: URLSearchParams,
	key: string,
): string[] | undefined => {
	const values = params.getAll(key);
	return values.length === 0 ? undefined : values;
};

const getOrder = (params: URLSearchParams): string | undefined =>
	params.get("order") ?? undefined;

export const DETAIL_RELATED_LIMIT = 10;

export const TEST_CLOCK_TIMELINE_LIMIT = 50;

export const DELIVERIES_PAGE_DEFAULT = 25;

export const domainErrorCodeSchema = z.enum([
	"unknown_customer",
	"unknown_payment_intent",
	"unknown_transaction",
	"unknown_receipt",
	"unknown_refund",
	"refund_outcome_unknown",
	"refund_awaiting_approval",
	"operator_approval_pending",
	"refund_duplicate_reference",
	"unknown_provider_callback",
	"unknown_payment_method",
	"unknown_benefit",
	"unknown_benefit_grant",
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
	"unknown_credit_note",
	"credit_note_not_voidable",
	"credit_note_amount_exceeded",
	"credit_note_refund_unavailable",
	"credit_note_refund_not_whole",
	"unknown_payout",
	"unknown_x402_payment",
	"x402_payment_not_keepable",
	"payout_already_processing",
	"payout_outcome_unknown",
	"payout_status_changed",
	"payout_recipient_changed",
	"payout_recipient_missing",
	"payout_amount_not_whole",
	"payout_initiator_not_configured",
	"payout_balance_insufficient",
	"payout_not_authorized",
	"payout_amount_above_limit",
	"payout_daily_limit_exceeded",
	"unknown_subscription",
	"subscription_status_changed",
	"subscription_already_canceled",
	"proration_credit_not_supported",
	"customer_balance_insufficient",
	"balance_write_in_progress",
	"balance_write_reused",
	"customer_has_balance",
	"customer_has_balance_refund",
	"receipt_already_applied",
	"receipt_unverified",
	"receipt_conflicting",
	"receipt_not_reviewable",
	"receipt_competing_hints",
	"receipt_screening_blocked",
	"receipt_predates_attempt",
	"receipt_not_settled",
	"receipt_not_balance_funded",
	"receipt_same_customer",
	"unknown_payment_attempt",
	"payment_attempt_not_applicable",
	"unknown_checkout_session",
	"checkout_session_not_open",
	"checkout_create_in_progress",
	"unknown_meter",
	"customer_has_no_external_id",
	"payment_in_progress",
	"payment_method_changed",
	"unknown_test_clock",
	"test_clock_advancing",
	"test_clock_payment_in_progress",
	"test_clocks_disabled",
	"github_not_configured",
	"github_repositories_unavailable",
	"customer_state_unavailable",
	"domain_unavailable",
	"invalid_query",
	"read_only",
	"invalid_time_zone",
	"invalid_input",
	"write_failed",
]);
export type DomainErrorCode = z.infer<typeof domainErrorCodeSchema>;

export const domainErrorSchema = z.object({
	code: domainErrorCodeSchema,
	message: z.string(),
});
export type DomainErrorBody = z.infer<typeof domainErrorSchema>;

export const domainCountersSchema = z.object({
	customers: z.number().int(),
	products: z.number().int(),
	prices: z.number().int().optional(),
	discounts: z.number().int().optional(),
	activeSubscriptions: z.number().int(),
	openInvoices: z.number().int(),
	paymentIntents24h: z.number().int(),
	failedWebhooks24h: z.number().int(),
});
export type DomainCounters = z.infer<typeof domainCountersSchema>;

export const overviewMoneyTotalSchema = z.object({
	currency: z.string(),
	amount: z.number().int(),
	count: z.number().int(),
});
export type OverviewMoneyTotal = z.infer<typeof overviewMoneyTotalSchema>;

export const overviewStuckKindSchema = z.enum([
	"unfinished_payment_intents",
	"payment_intents_to_reconcile",
	"unmatched_receipts",
	"pending_payouts",
	"failed_payouts",
	"past_due_invoices",
]);
export type OverviewStuckKind = z.infer<typeof overviewStuckKindSchema>;

export const overviewStuckSchema = z.object({
	kind: overviewStuckKindSchema,
	count: z.number().int(),
	capped: z.boolean(),
	totals: z.array(overviewMoneyTotalSchema),
});
export type OverviewStuck = z.infer<typeof overviewStuckSchema>;

export const overviewMoneySchema = z.object({
	since: z.string(),
	stuckBefore: z.string(),
	received: z.array(overviewMoneyTotalSchema),
	refunded: z.array(overviewMoneyTotalSchema),
	stuck: z.array(overviewStuckSchema),
});
export type OverviewMoney = z.infer<typeof overviewMoneySchema>;

export const domainOverviewSchema = z.object({
	counters: domainCountersSchema,
	generatedAt: z.string(),
});
export type DomainOverview = z.infer<typeof domainOverviewSchema>;

export const listTotalResourceSchema = z.enum([
	"invoices",
	"subscriptions",
	"payment_intents",
	"transactions",
	"credit_notes",
	"payouts",
	"receipts",
	"payment_methods",
	"benefits",
	"benefit_grants",
	"events",
	"webhook_endpoints",
	"webhook_deliveries",
	"meters",
	"checkout_sessions",
	"payment_links",
	"usage_events",
	"promotion_codes",
]);
export type ListTotalResource = z.infer<typeof listTotalResourceSchema>;

export const listTotalQuerySchema = z.object({
	resource: listTotalResourceSchema,
});
export type ListTotalQuery = z.infer<typeof listTotalQuerySchema>;

export const decodeListTotalQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<ListTotalQuery> =>
	listTotalQuerySchema.safeParse({
		resource: params.get("resource") ?? undefined,
	});

export const listTotalSchema = z.object({
	resource: listTotalResourceSchema,
	total: z.number().int(),
});
export type ListTotal = z.infer<typeof listTotalSchema>;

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

export const paymentIntentStatusSchema = z.enum([
	"REQUIRES_CONFIRMATION",
	"PROCESSING",
	"REQUIRES_ACTION",
	"SUCCEEDED",
	"FAILED",
	"CANCELED",
]);
export type PaymentIntentStatus = z.infer<typeof paymentIntentStatusSchema>;
export const UNFINISHED_PAYMENT_INTENT_STATUSES = [
	"REQUIRES_CONFIRMATION",
	"PROCESSING",
	"REQUIRES_ACTION",
] as const satisfies readonly PaymentIntentStatus[];

export const transactionTypeSchema = z.enum(["PAYMENT"]);
export type TransactionType = z.infer<typeof transactionTypeSchema>;

export const transactionStatusSchema = z.enum([
	"PENDING",
	"COMPLETED",
	"FAILED",
	"REVERSED",
]);
export type TransactionStatus = z.infer<typeof transactionStatusSchema>;

export const deliveryStatusSchema = z.enum([
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"RETRYING",
]);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;

export const deliveryTriggerSchema = z.enum(["SYSTEM", "MANUAL", "RETRY"]);
export type DeliveryTrigger = z.infer<typeof deliveryTriggerSchema>;

export const invoiceStatusSchema = z.enum([
	"DRAFT",
	"OPEN",
	"PAID",
	"VOID",
	"UNCOLLECTIBLE",
]);
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>;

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

export const customerSubscriptionSnapshotSchema = z.object({
	id: z.string(),
	status: subscriptionStatusSchema,
	productName: z.string().nullable(),
});
export type CustomerSubscriptionSnapshot = z.infer<
	typeof customerSubscriptionSnapshotSchema
>;

export const testClockRefSchema = z.object({
	id: z.string(),
	name: z.string(),
});
export type TestClockRef = z.infer<typeof testClockRefSchema>;

export const moneyLineSchema = z.object({
	amount: z.number().int(),
	currency: z.string(),
});
export type MoneyLine = z.infer<typeof moneyLineSchema>;

export const customerListRowSchema = customerSummarySchema.extend({
	subscription: customerSubscriptionSnapshotSchema.nullable(),
	subscriptionCount: z.number().int().default(0),
	lastPayment: z
		.object({ status: paymentIntentStatusSchema, at: z.string() })
		.nullable()
		.default(null),
	totalPaid: z.array(moneyLineSchema),
	testClock: testClockRefSchema.nullable().default(null),
	metadata: z.unknown(),
});
export type CustomerListRow = z.infer<typeof customerListRowSchema>;

export const customerListSchema = z.object({
	data: z.array(customerListRowSchema),
	hasMore: z.boolean(),
});
export type CustomerList = z.infer<typeof customerListSchema>;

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
	amount: z.number().int(),
	currency: z.string(),
	createdAt: z.string(),
});
export type CustomerPaymentIntent = z.infer<typeof customerPaymentIntentSchema>;

export const customerInvoiceSchema = z.object({
	id: z.string(),
	number: z.string().nullable(),
	status: invoiceStatusSchema,
	total: z.number().int(),
	amountDue: z.number().int(),
	currency: z.string(),
	dueDate: z.string().nullable(),
	createdAt: z.string(),
});
export type CustomerInvoice = z.infer<typeof customerInvoiceSchema>;

export const customerTransactionSchema = z.object({
	id: z.string(),
	type: transactionTypeSchema,
	status: transactionStatusSchema,
	amount: z.number().int(),
	currency: z.string(),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type CustomerTransaction = z.infer<typeof customerTransactionSchema>;

export const customerIdSchema = z
	.string()
	.regex(
		/^cus_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a customer id of the form cus_<uuid>",
	);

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
		hasBalance: z.boolean().optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;
export type CustomerListQueryInput = z.input<typeof customerListQuerySchema>;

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
	if (query.hasBalance === true) params.set("has_balance", "true");
	setOrder(params, query.order);
	return params.toString();
};

export const decodeCustomerListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<CustomerListQuery> => {
	const limit = params.get("limit");
	return customerListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		search: params.get("search") ?? undefined,
		hasBalance: params.get("has_balance") === "true" ? true : undefined,
		order: getOrder(params),
	});
};

export const customerCreateInputSchema = customerCreateSchema.omit({
	id: true,
});
export type CustomerCreateInput = z.infer<typeof customerCreateInputSchema>;

export const customerUpdateInputSchema = customerUpdateSchema;
export type CustomerUpdateInput = z.infer<typeof customerUpdateInputSchema>;

export const paymentMethodIdSchema = z
	.string()
	.regex(
		/^pm_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a payment method id of the form pm_<uuid>",
	);

export const paymentMethodStateSchema = z.enum([
	"default",
	"attached",
	"detached",
	"deleted",
]);
export type PaymentMethodState = z.infer<typeof paymentMethodStateSchema>;

export const paymentMethodSummarySchema = z.object({
	id: z.string(),
	state: paymentMethodStateSchema,
	provider: z.string(),
	payerType: z.string().default("phone"),
	network: z.string().nullable().default(null),
	phoneNumber: z.string(),
	customerId: z.string().nullable(),
	customerName: z.string().nullable(),
	lastUsedAt: z.string().nullable(),
	createdAt: z.string(),
});
export type PaymentMethodSummary = z.infer<typeof paymentMethodSummarySchema>;

export const paymentMethodListSchema = z.object({
	data: z.array(paymentMethodSummarySchema),
	hasMore: z.boolean(),
});
export type PaymentMethodList = z.infer<typeof paymentMethodListSchema>;

export const paymentMethodDetailSchema = z.object({
	paymentMethod: paymentMethodSummarySchema.extend({
		metadata: z.unknown(),
		deletedAt: z.string().nullable(),
		updatedAt: z.string().nullable(),
	}),
	subscriptions: z.array(
		z.object({
			id: z.string(),
			status: z.string(),
			productName: z.string().nullable(),
			currentPeriodEnd: z.string().nullable(),
		}),
	),
	invoices: z.array(
		z.object({
			id: z.string(),
			number: z.string().nullable(),
			status: z.string(),
			amountDue: z.number().int(),
			currency: z.string(),
			dueDate: z.string().nullable(),
		}),
	),
	events: z.array(eventSummarySchema),
});
export type PaymentMethodDetail = z.infer<typeof paymentMethodDetailSchema>;

export const paymentMethodListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: paymentMethodIdSchema.optional(),
		endingBefore: paymentMethodIdSchema.optional(),
		customer: customerIdSchema.optional(),
		state: anyOf(paymentMethodStateSchema),
		order: listOrderField,
		search: z.string().trim().min(1).max(100).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type PaymentMethodListQuery = z.infer<
	typeof paymentMethodListQuerySchema
>;
export type PaymentMethodListQueryInput = z.input<
	typeof paymentMethodListQuerySchema
>;

export const encodePaymentMethodListQuery = (
	query: PaymentMethodListQueryInput,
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
	appendEach(params, "state", query.state);
	setOrder(params, query.order);
	if (query.search !== undefined && query.search.trim() !== "") {
		params.set("search", query.search);
	}
	return params.toString();
};

export const decodePaymentMethodListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<PaymentMethodListQuery> => {
	const limit = params.get("limit");
	return paymentMethodListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		state: getEach(params, "state"),
		order: getOrder(params),
		search: params.get("search") ?? undefined,
	});
};

const networkMetadataIssue = {
	message: "Choose the payment network when adding a payment method.",
	path: ["metadata", "network"],
};

export const paymentMethodCreateInputSchema = z
	.discriminatedUnion("type", [
		paymentMethodCreateRequestSchema.extend({ type: z.undefined().optional() }),
		paymentMethodCreateRequestSchema.extend({
			type: z.literal("mobile_money"),
			network: z.string().trim().min(1),
		}),
	])
	.refine(
		(input) => input.metadata?.network === undefined,
		networkMetadataIssue,
	);
export type PaymentMethodCreateInput = z.input<
	typeof paymentMethodCreateInputSchema
>;
export const paymentMethodUpdateInputSchema =
	paymentMethodUpdateRequestSchema.refine(
		(input) => input.metadata?.network === undefined,
		networkMetadataIssue,
	);
export type PaymentMethodUpdateInput = z.input<
	typeof paymentMethodUpdateInputSchema
>;
export const paymentMethodAttachInputSchema = paymentMethodAttachRequestSchema;
export type PaymentMethodAttachInput = z.input<
	typeof paymentMethodAttachInputSchema
>;

export const paymentMethodDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type PaymentMethodDeleted = z.infer<typeof paymentMethodDeletedSchema>;

export const benefitIdSchema = z
	.string()
	.regex(
		/^ben_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a benefit id of the form ben_<uuid>",
	);

export const benefitGrantIdSchema = z
	.string()
	.regex(
		/^bgr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a benefit grant id of the form bgr_<uuid>",
	);

export const benefitTypeSchema = z.enum([
	"CUSTOM",
	"CREDITS",
	"LICENSE_KEYS",
	"FEATURE_FLAG",
	"FILE_DOWNLOADS",
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
	"LIMIT",
]);
export type BenefitType = z.infer<typeof benefitTypeSchema>;

export const benefitStateSchema = z.enum(["active", "inactive", "deleted"]);
export type BenefitState = z.infer<typeof benefitStateSchema>;

export const benefitGrantStatusSchema = z.enum([
	"PENDING",
	"GRANTED",
	"FAILED",
	"REVOKED",
]);
export type BenefitGrantStatus = z.infer<typeof benefitGrantStatusSchema>;

export const benefitFulfillmentStatusSchema = z.enum([
	"PENDING",
	"DELIVERED",
	"FAILED",
	"REVOCATION_REQUIRED",
]);
export type BenefitFulfillmentStatus = z.infer<
	typeof benefitFulfillmentStatusSchema
>;

export const benefitSummarySchema = z.object({
	id: z.string(),
	name: z.string(),
	slug: z.string(),
	type: benefitTypeSchema,
	state: benefitStateSchema,
	description: z.string().nullable(),
	productCount: z.number().int(),
	grantedCount: z.number().int(),
	revokedCount: z.number().int(),
	configuration: z.string().nullable(),
	createdAt: z.string(),
});
export type BenefitSummary = z.infer<typeof benefitSummarySchema>;

export const benefitListSchema = z.object({
	data: z.array(benefitSummarySchema),
	hasMore: z.boolean(),
});
export type BenefitList = z.infer<typeof benefitListSchema>;

export const benefitGrantSummarySchema = z.object({
	id: z.string(),
	status: benefitGrantStatusSchema,
	benefitId: z.string(),
	benefitName: z.string(),
	benefitType: benefitTypeSchema,
	customerId: z.string(),
	customerName: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	paymentIntentId: z.string().nullable(),
	fulfillmentStatus: benefitFulfillmentStatusSchema.nullable(),
	grantedAt: z.string().nullable(),
	revokedAt: z.string().nullable(),
	error: z.string().nullable(),
	createdAt: z.string(),
});
export type BenefitGrantSummary = z.infer<typeof benefitGrantSummarySchema>;

export const benefitGrantListSchema = z.object({
	data: z.array(benefitGrantSummarySchema),
	hasMore: z.boolean(),
});
export type BenefitGrantList = z.infer<typeof benefitGrantListSchema>;

const customerStateGrantSchema = z.object({
	id: z.string(),
	grantedAt: z.string(),
	source: z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("subscription"),
			subscriptionId: z.string(),
			status: z.enum(["ACTIVE", "TRIALING", "PAST_DUE"]),
			currentPeriodEnd: z.string(),
			cancelAtPeriodEnd: z.boolean(),
		}),
		z.object({
			kind: z.literal("payment"),
			paymentIntentId: z.string(),
		}),
		z.object({
			kind: z.literal("manual"),
			expiresAt: z.string().nullable(),
		}),
	]),
});
export type CustomerStateGrant = z.infer<typeof customerStateGrantSchema>;

const customerStateBenefitBase = {
	benefitId: z.string(),
	slug: z.string(),
	name: z.string(),
	grants: z.array(customerStateGrantSchema),
};

export const customerStateBenefitSchema = z.discriminatedUnion("type", [
	z.object({ ...customerStateBenefitBase, type: z.literal("CUSTOM") }),
	z.object({
		...customerStateBenefitBase,
		type: z.literal("FEATURE_FLAG"),
		flag: z.string(),
	}),
	z.object({
		...customerStateBenefitBase,
		type: z.literal("CREDITS"),
		meterSlug: z.string(),
		units: z.number().int(),
		available: z.number().int(),
		credits: z.array(
			z.object({
				grantId: z.string(),
				remaining: z.number().int(),
				expiresAt: z.string().nullable(),
			}),
		),
	}),
	z.object({
		...customerStateBenefitBase,
		type: z.literal("LICENSE_KEYS"),
		licenseKeys: z.array(
			z.object({
				id: z.string(),
				grantId: z.string(),
				displayKey: z.string(),
				status: z.enum(["GRANTED", "REVOKED", "DISABLED"]),
				expiresAt: z.string().nullable(),
			}),
		),
	}),
	z.object({
		...customerStateBenefitBase,
		type: z.literal("FILE_DOWNLOADS"),
		files: z.array(
			z.object({
				id: z.string(),
				filename: z.string(),
				size: z.number().int(),
			}),
		),
	}),
	z.object({
		...customerStateBenefitBase,
		type: z.enum(["DISCORD", "GITHUB_REPOSITORY", "SLACK_CONNECT"]),
		deliveries: z.array(
			z.object({
				grantId: z.string(),
				status: benefitFulfillmentStatusSchema,
				linked: z.boolean(),
			}),
		),
	}),
	z.object({
		...customerStateBenefitBase,
		type: z.literal("LIMIT"),
		key: z.string(),
		limit: z.number().int(),
	}),
]);
export type CustomerStateBenefit = z.infer<typeof customerStateBenefitSchema>;

const customerStateLimitSchema = z.object({
	key: z.string(),
	limit: z.number().int(),
	source: z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("benefit"), benefitId: z.string() }),
		z.object({
			kind: z.literal("override"),
			subscriptionId: z.string(),
			overrideId: z.string(),
		}),
	]),
});
export type CustomerStateLimit = z.infer<typeof customerStateLimitSchema>;
export const customerStateUsageLimitSchema = z.object({
	usageAlertId: z.string(),
	meterId: z.string().nullable(),
	meterSlug: z.string().nullable(),
	subscriptionItemId: z.string().nullable(),
	limit: z.number().int().nullable(),
	usage: z.number(),
	periodStart: z.string(),
	blocked: z.boolean(),
});
export type CustomerStateUsageLimit = z.infer<
	typeof customerStateUsageLimitSchema
>;

export const customerStateSchema = z.object({
	customerId: z.string(),
	version: z.number().int(),
	generatedAt: z.string(),
	benefits: z.array(customerStateBenefitSchema),
	limits: z.array(customerStateLimitSchema).optional(),
	usageLimits: z.array(customerStateUsageLimitSchema).optional(),
});
export type CustomerState = z.infer<typeof customerStateSchema>;

export const benefitDetailSchema = z.object({
	benefit: benefitSummarySchema.extend({
		properties: z.unknown(),
		metadata: z.unknown(),
		updatedAt: z.string().nullable(),
		deletedAt: z.string().nullable(),
	}),
	products: z.array(
		z.object({ id: z.string(), name: z.string(), active: z.boolean() }),
	),
	grantCounts: z.object({
		PENDING: z.number().int(),
		GRANTED: z.number().int(),
		FAILED: z.number().int(),
		REVOKED: z.number().int(),
	}),
	grants: z.array(benefitGrantSummarySchema),
	files: z.array(
		z.object({
			id: z.string(),
			filename: z.string(),
			size: z.number().int(),
			contentType: z.string().nullable(),
			createdAt: z.string(),
		}),
	),
	events: z.array(eventSummarySchema),
});
export type BenefitDetail = z.infer<typeof benefitDetailSchema>;

export const benefitGrantDetailSchema = z.object({
	grant: benefitGrantSummarySchema.extend({
		error: z.string().nullable(),
		properties: z.unknown(),
		updatedAt: z.string().nullable(),
	}),
	fulfillments: z.array(
		z.object({
			id: z.string(),
			provider: z.string(),
			status: benefitFulfillmentStatusSchema,
			attempts: z.number().int(),
			lastError: z.string().nullable(),
			externalRef: z.string().nullable(),
			deliveredAt: z.string().nullable(),
			createdAt: z.string(),
			updatedAt: z.string().nullable(),
		}),
	),
	licenseKeys: z.array(
		z.object({
			id: z.string(),
			displayKey: z.string(),
			status: z.string(),
			expiresAt: z.string().nullable(),
			createdAt: z.string(),
		}),
	),
	chain: z.object({
		product: z.object({ id: z.string(), name: z.string() }).nullable(),
		subscription: z
			.object({
				id: z.string(),
				status: subscriptionStatusSchema,
				productName: z.string().nullable(),
			})
			.nullable(),
		paymentIntent: z
			.object({
				id: z.string(),
				status: z.string(),
				amount: z.number().int(),
				currency: z.string(),
			})
			.nullable(),
	}),
	events: z.array(eventSummarySchema),
});
export type BenefitGrantDetail = z.infer<typeof benefitGrantDetailSchema>;

export const usageAlertThresholdSchema = z.object({
	type: z.enum(["PERCENT", "UNITS"]),
	value: z.number(),
});
export type UsageAlertThreshold = z.infer<typeof usageAlertThresholdSchema>;

export const customerUsageAlertSchema = z.object({
	id: z.string(),
	meterId: z.string().nullable(),
	meterName: z.string().nullable(),
	subscriptionItemId: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	limit: z.number().int().nullable(),
	thresholds: z.array(usageAlertThresholdSchema),
	stopAtLimit: z.boolean(),
	createdAt: z.string(),
});
export type CustomerUsageAlert = z.infer<typeof customerUsageAlertSchema>;

export const customerDetailSummarySchema = z.object({
	totalPaid: z.array(moneyLineSchema),
	amountOwed: z.array(moneyLineSchema),
	activeSubscriptions: z.number().int(),
	lastPayment: z
		.object({
			transactionId: z.string(),
			amount: z.number().int(),
			currency: z.string(),
			at: z.string(),
		})
		.nullable(),
});
export type CustomerDetailSummary = z.infer<typeof customerDetailSummarySchema>;

export const customerDetailCountsSchema = z.object({
	subscriptions: z.number().int(),
	invoices: z.number().int(),
	paymentIntents: z.number().int(),
	transactions: z.number().int(),
	creditNotes: z.number().int(),
	payouts: z.number().int(),
	paymentMethods: z.number().int(),
	benefitGrants: z.number().int(),
	events: z.number().int(),
});
export type CustomerDetailCounts = z.infer<typeof customerDetailCountsSchema>;

const customerDetailBaseSchema = z.object({
	customer: customerSummarySchema.extend({
		metadata: z.unknown(),
		timeZone: z.string().nullable().default(null),
		balances: z.record(z.string(), z.number().int()).default({}),
	}),
	subscriptions: z.array(customerSubscriptionSchema),
	paymentIntents: z.array(customerPaymentIntentSchema),
	invoices: z.array(customerInvoiceSchema),
	transactions: z.array(customerTransactionSchema),
	events: z.array(eventSummarySchema).default([]),
	paymentMethods: z
		.array(
			z.object({
				id: z.string(),
				phoneNumber: z.string(),
				payerType: z.string().default("phone"),
				network: z.string().nullable().default(null),
				provider: z.string(),
				isDefault: z.boolean(),
				lastUsedAt: z.string().nullable(),
				createdAt: z.string(),
			}),
		)
		.default([]),
	benefitGrants: z.array(benefitGrantSummarySchema).default([]),
	usageAlerts: z.array(customerUsageAlertSchema).default([]),
	summary: customerDetailSummarySchema.default({
		totalPaid: [],
		amountOwed: [],
		activeSubscriptions: 0,
		lastPayment: null,
	}),
	counts: customerDetailCountsSchema.default({
		subscriptions: 0,
		invoices: 0,
		paymentIntents: 0,
		transactions: 0,
		creditNotes: 0,
		payouts: 0,
		paymentMethods: 0,
		benefitGrants: 0,
		events: 0,
	}),
	testClock: z
		.object({ id: z.string(), name: z.string(), frozenTime: z.string() })
		.nullable()
		.default(null),
});

export const BALANCE_TRANSACTION_AMOUNT_MAX = 2_147_483_647;

export const BALANCE_TRANSACTION_DESCRIPTION_MAX = 500;

export const customerBalanceTransactionIdSchema = z
	.string()
	.regex(
		/^cbt_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a balance transaction id of the form cbt_<uuid>",
	);

export const customerBalanceTransactionTypeSchema = z.enum([
	"PRORATION_CREDIT",
	"PAYMENT_RECEIPT",
	"INVOICE_APPLIED",
	"INVOICE_VOID_RETURNED",
	"REFUND",
	"REFUND_RETURNED",
	"REFUND_RECLAIMED",
	"PAYOUT",
	"PAYOUT_RETURNED",
	"PAYOUT_RECLAIMED",
	"ADJUSTMENT",
	"CREDIT_NOTE",
	"CREDIT_NOTE_VOID",
]);
export type CustomerBalanceTransactionType = z.infer<
	typeof customerBalanceTransactionTypeSchema
>;

export const customerBalanceTransactionSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	type: customerBalanceTransactionTypeSchema,
	amount: z.number().int(),
	endingBalance: z.number().int(),
	currency: z.string(),
	description: z.string().nullable(),
	invoiceId: z.string().nullable(),
	invoiceNumber: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	paymentReceiptId: z.string().nullable(),
	receiptNumber: z.string().nullable(),
	paymentIntentId: z.string().nullable(),
	refundId: z.string().nullable(),
	creditNoteId: z.string().nullable().default(null),
	creditNoteNumber: z.string().nullable().default(null),
	createdAt: z.string(),
});
export type CustomerBalanceTransaction = z.infer<
	typeof customerBalanceTransactionSchema
>;

export const customerBalanceTransactionListSchema = z.object({
	data: z.array(customerBalanceTransactionSchema),
	hasMore: z.boolean(),
});
export type CustomerBalanceTransactionList = z.infer<
	typeof customerBalanceTransactionListSchema
>;

export const customerBalanceTransactionListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: customerBalanceTransactionIdSchema.optional(),
		endingBefore: customerBalanceTransactionIdSchema.optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type CustomerBalanceTransactionListQuery = z.infer<
	typeof customerBalanceTransactionListQuerySchema
>;
export type CustomerBalanceTransactionListQueryInput = z.input<
	typeof customerBalanceTransactionListQuerySchema
>;

export const encodeCustomerBalanceTransactionListQuery = (
	query: CustomerBalanceTransactionListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	setOrder(params, query.order);
	return params.toString();
};

export const decodeCustomerBalanceTransactionListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<CustomerBalanceTransactionListQuery> => {
	const limit = params.get("limit");
	return customerBalanceTransactionListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		order: getOrder(params),
	});
};

export const customerBalanceTransactionCreateInputSchema = z.object({
	amount: z
		.number()
		.int()
		.min(-BALANCE_TRANSACTION_AMOUNT_MAX)
		.max(BALANCE_TRANSACTION_AMOUNT_MAX)
		.refine((amount) => amount !== 0, { message: "Enter an amount above 0" }),
	currency: publishedCurrencySchema,
	description: z
		.string()
		.trim()
		.min(1)
		.max(BALANCE_TRANSACTION_DESCRIPTION_MAX)
		.optional(),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type CustomerBalanceTransactionCreateInput = z.input<
	typeof customerBalanceTransactionCreateInputSchema
>;

export const benefitListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: benefitIdSchema.optional(),
		endingBefore: benefitIdSchema.optional(),
		type: anyOf(benefitTypeSchema),
		state: anyOf(benefitStateSchema),
		order: listOrderField,
		search: z.string().trim().min(1).max(100).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type BenefitListQuery = z.infer<typeof benefitListQuerySchema>;
export type BenefitListQueryInput = z.input<typeof benefitListQuerySchema>;

export const encodeBenefitListQuery = (
	query: BenefitListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	appendEach(params, "type", query.type);
	appendEach(params, "state", query.state);
	setOrder(params, query.order);
	if (query.search !== undefined && query.search.trim() !== "") {
		params.set("search", query.search);
	}
	return params.toString();
};

export const decodeBenefitListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<BenefitListQuery> => {
	const limit = params.get("limit");
	return benefitListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		type: getEach(params, "type"),
		state: getEach(params, "state"),
		order: getOrder(params),
		search: params.get("search") ?? undefined,
	});
};

export const benefitGrantListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: benefitGrantIdSchema.optional(),
		endingBefore: benefitGrantIdSchema.optional(),
		status: anyOf(benefitGrantStatusSchema),
		benefit: benefitIdSchema.optional(),
		customer: customerIdSchema.optional(),
		fulfillment: anyOf(benefitFulfillmentStatusSchema),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type BenefitGrantListQuery = z.infer<typeof benefitGrantListQuerySchema>;
export type BenefitGrantListQueryInput = z.input<
	typeof benefitGrantListQuerySchema
>;

export const encodeBenefitGrantListQuery = (
	query: BenefitGrantListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	appendEach(params, "status", query.status);
	if (query.benefit !== undefined) params.set("benefit", query.benefit);
	if (query.customer !== undefined) params.set("customer", query.customer);
	appendEach(params, "fulfillment", query.fulfillment);
	setOrder(params, query.order);
	return params.toString();
};

export const decodeBenefitGrantListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<BenefitGrantListQuery> => {
	const limit = params.get("limit");
	return benefitGrantListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: getEach(params, "status"),
		benefit: params.get("benefit") ?? undefined,
		customer: params.get("customer") ?? undefined,
		fulfillment: getEach(params, "fulfillment"),
		order: getOrder(params),
	});
};

export const benefitCreateInputSchema = benefitCreateSchema;
export type BenefitCreateInput = z.input<typeof benefitCreateInputSchema>;
export const benefitUpdateInputSchema = benefitUpdateSchema;
export type BenefitUpdateInput = z.input<typeof benefitUpdateInputSchema>;

export const benefitDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type BenefitDeleted = z.infer<typeof benefitDeletedSchema>;

export const githubRepositorySchema = z.object({
	owner: z.string(),
	name: z.string(),
	private: z.boolean(),
	ownerType: z.enum(["Organization", "User"]),
	paidPlan: z.boolean().nullable(),
});
export type GithubRepository = z.infer<typeof githubRepositorySchema>;

export const githubRepositoryListSchema = z.object({
	data: z.array(githubRepositorySchema),
});
export type GithubRepositoryList = z.infer<typeof githubRepositoryListSchema>;

export const customerDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type CustomerDeleted = z.infer<typeof customerDeletedSchema>;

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

export const receiptIdSchema = z
	.string()
	.regex(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a receipt id of the form <uuid>",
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

export const AGENT_RETRIES = [
	"same_request",
	"new_attempt",
	"new_request",
	"after_wait",
	"none",
] as const;
export const agentRetrySchema = z.enum(AGENT_RETRIES);
export type AgentRetry = z.infer<typeof agentRetrySchema>;

export const paymentErrorAgentSchema = z.object({
	retry: agentRetrySchema,
	waitSeconds: z.number().int().nullable(),
	needsCustomer: z.boolean(),
	instruction: z.string(),
});
export type PaymentErrorAgent = z.infer<typeof paymentErrorAgentSchema>;

export const paymentErrorSchema = z.object({
	code: z.string().nullable(),
	message: z.string().nullable(),
	action: z.string().nullable(),
	customerMessage: z.string().nullable(),
	providerCode: z.string().nullable(),
	url: z.string().nullable(),
	agent: paymentErrorAgentSchema.nullable(),
});
export type PaymentError = z.infer<typeof paymentErrorSchema>;

export const paymentIntentCallbackSchema = z.enum([
	"received",
	"waiting",
	"none",
]);
export type PaymentIntentCallback = z.infer<typeof paymentIntentCallbackSchema>;

export const paymentIntentSummarySchema = z.object({
	supportsRefunds: z.boolean().optional(),
	id: z.string(),
	status: paymentIntentStatusSchema,
	provider: z.string(),
	amount: z.number().int(),
	currency: z.string(),
	customerId: z.string().nullable(),
	customerName: z.string().nullable(),
	phoneNumber: z.string().nullable(),
	receiptNumber: z.string().nullable(),
	failureCode: z.string().nullable().default(null),
	providerCode: z.string().nullable().default(null),
	checkoutRequestId: z.string().nullable().default(null),
	callback: paymentIntentCallbackSchema.default("none"),
	invoiceId: z.string().nullable().default(null),
	subscriptionId: z.string().nullable().default(null),
	failureMessage: z.string().nullable(),
	needsReconciliation: z.boolean().default(false),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type PaymentIntentSummary = z.infer<typeof paymentIntentSummarySchema>;

export const paymentIntentListSchema = z.object({
	data: z.array(paymentIntentSummarySchema),
	hasMore: z.boolean(),
});
export type PaymentIntentList = z.infer<typeof paymentIntentListSchema>;

type RecordedChannel =
	| Lowercase<PaymentMethod["flow"] | "UNSOLICITED">
	| "reversal";
export const transactionChannelSchema = z.enum({
	hosted: "hosted",
	popup: "popup",
	push_prompt: "push_prompt",
	payer_transfer: "payer_transfer",
	unsolicited: "unsolicited",
	reversal: "reversal",
} satisfies { [K in RecordedChannel]: K });
export type TransactionChannel = z.infer<typeof transactionChannelSchema>;

export const transactionSummarySchema = z.object({
	id: z.string(),
	type: transactionTypeSchema,
	status: transactionStatusSchema,
	customerId: z.string().nullable(),
	customerName: z.string().nullable(),
	paymentIntentId: z.string(),
	amount: z.number().int(),
	currency: z.string(),
	provider: z.string(),
	providerReference: z.string(),
	failureCode: z.string().nullable().default(null),
	failureMessage: z.string().nullable().default(null),
	providerCode: z.string().nullable().default(null),
	channel: transactionChannelSchema.nullable().default(null),
	phoneNumber: z.string().nullable().default(null),
	receiptId: z.string().nullable().default(null),
	receiptNumber: z.string().nullable().default(null),
	invoiceId: z.string().nullable().default(null),
	invoiceNumber: z.string().nullable().default(null),
	callbackId: z.string().nullable().default(null),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type TransactionSummary = z.infer<typeof transactionSummarySchema>;

export const transactionListSchema = z.object({
	data: z.array(transactionSummarySchema),
	hasMore: z.boolean(),
});
export type TransactionList = z.infer<typeof transactionListSchema>;

export const receiptMatchReasonSchema = z.enum([
	"unverified",
	"unknown_account",
	"invoice_not_applied",
]);
export type ReceiptMatchReason = z.infer<typeof receiptMatchReasonSchema>;

export const receiptMatchSchema = z.enum([
	"matched",
	"credited",
	"claimed",
	"unmatched",
	"unverified",
	"held",
	"needs_review",
	"ignored",
]);
export type ReceiptMatch = z.infer<typeof receiptMatchSchema>;

export const receiptScreeningSchema = z.object({
	status: z.enum(["clear", "flagged", "blocked", "unknown"]),
	reason: z.string().nullable(),
	provider: z.string().nullable(),
	checkedAt: z.string().nullable(),
});
export type ReceiptScreening = z.infer<typeof receiptScreeningSchema>;

export const receiptResolutionActionSchema = z.enum([
	"apply_to_attempt",
	"credit_customer",
	"ignore",
]);
export type ReceiptResolutionAction = z.infer<
	typeof receiptResolutionActionSchema
>;

export const receiptResolutionSchema = z.object({
	action: receiptResolutionActionSchema,
	actor: z.string(),
	note: z.string(),
	resolvedAt: z.string(),
	paymentAttemptId: z.string().nullable(),
	customerId: z.string().nullable(),
	overrideScreening: z.boolean().optional(),
	confirmCompetingHints: z.boolean().optional(),
	transferPredatesAttempt: z.boolean().optional(),
});
export type ReceiptResolution = z.infer<typeof receiptResolutionSchema>;

export const receiptCandidateAttemptSchema = z.object({
	attemptId: z.string(),
	paymentIntentId: z.string(),
	customerId: z.string().nullable(),
	customerName: z.string().nullable().default(null),
	invoiceId: z.string().nullable(),
	invoiceNumber: z.string().nullable().default(null),
	status: z.string(),
	flow: z.string(),
	amount: z.number().int(),
	currency: z.string(),
	assetId: z.string(),
	assetSymbol: z.string(),
	assetDecimals: z.number().int(),
	assetAmount: z.string(),
	assetAmountReceived: z.string(),
	shortfallBaseUnits: z.string(),
	shortfallDisplay: z.string().nullable(),
	hintReference: z.string().nullable(),
	payerIdentifier: z.string().nullable(),
	payerMatchesSender: z.enum(["claimed", "none"]).default("none"),
	predatesAttempt: z.boolean().default(false),
	createdAt: z.string(),
	expiresAt: z.string().nullable(),
});
export type ReceiptCandidateAttempt = z.infer<
	typeof receiptCandidateAttemptSchema
>;

export const receiptSuggestedMatchesSchema = z.object({
	late: z.array(receiptCandidateAttemptSchema),
	short: z.array(receiptCandidateAttemptSchema),
});
export type ReceiptSuggestedMatches = z.infer<
	typeof receiptSuggestedMatchesSchema
>;

export const receiptPayerSchema = z.object({
	type: z.string(),
	display: z.string(),
});
export type ReceiptPayer = z.infer<typeof receiptPayerSchema>;

export const paymentLineSchema = z.object({
	text: z.string(),
	explorerUrl: z.string().nullable(),
});
export type PaymentLine = z.infer<typeof paymentLineSchema>;

export const receiptSummarySchema = z.object({
	id: z.string(),
	status: z.string().default("matched"),
	match: receiptMatchSchema,
	provider: z.string(),
	network: z.string().default(""),
	networkName: z.string().default(""),
	receiptNumber: z.string(),
	accountReference: z.string(),
	amount: z.number().int(),
	currency: z.string(),
	assetId: z.string().nullable().default(null),
	assetAmount: z.string().nullable().default(null),
	assetSymbol: z.string().nullable().default(null),
	assetDecimals: z.number().int().nullable().default(null),
	reviewReason: z.string().nullable().default(null),
	payer: receiptPayerSchema.nullable().default(null),
	payerIdentifier: z.string().nullable().default(null),
	screening: receiptScreeningSchema.nullable().default(null),
	paymentLine: paymentLineSchema.nullable().default(null),
	payerName: z.string().nullable(),
	payerPhone: z.string(),
	payerPhoneMasked: z.boolean(),
	paybill: z.string(),
	account: z.string().default(""),
	invoiceId: z.string().nullable(),
	invoiceNumber: z.string().nullable(),
	paymentIntentId: z.string().nullable(),
	customerId: z.string().nullable().default(null),
	customerName: z.string().nullable().default(null),
	matchReason: receiptMatchReasonSchema.nullable().default(null),
	unappliedAmount: z.number().int().default(0),
	callbackId: z.string().nullable().default(null),
	transactionId: z.string().nullable(),
	occurredAt: z.string().nullable().default(null),
	receivedAt: z.string(),
	createdAt: z.string(),
});
export type ReceiptSummary = z.infer<typeof receiptSummarySchema>;

export const receiptListSchema = z.object({
	data: z.array(receiptSummarySchema),
	hasMore: z.boolean(),
});
export type ReceiptList = z.infer<typeof receiptListSchema>;

export const receiptDetailSchema = z.object({
	receipt: receiptSummarySchema.extend({
		receiverReference: z.string().nullable(),
		externalReference: z.string().nullable(),
		balanceAfter: z.string().nullable(),
		providerTime: z.string(),
		updatedAt: z.string(),
	}),
	hintingAttempts: z.array(receiptCandidateAttemptSchema).default([]),
	suggestedMatches: receiptSuggestedMatchesSchema.default({
		late: [],
		short: [],
	}),
	resolution: receiptResolutionSchema.nullable().default(null),
	canReassignCredit: z.boolean().default(false),
	unresolvedOver7Days: z.boolean().default(false),
	raw: z.unknown(),
});
export type ReceiptDetail = z.infer<typeof receiptDetailSchema>;

export const receiptListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: receiptIdSchema.optional(),
		endingBefore: receiptIdSchema.optional(),
		match: anyOf(receiptMatchSchema),
		reviewReason: z.string().trim().min(1).max(64).optional(),
		search: z.string().trim().min(1).max(100).optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type ReceiptListQuery = z.infer<typeof receiptListQuerySchema>;
export type ReceiptListQueryInput = z.input<typeof receiptListQuerySchema>;

export const encodeReceiptListQuery = (
	query: ReceiptListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	appendEach(params, "match", query.match);
	setOrder(params, query.order);
	if (query.reviewReason !== undefined && query.reviewReason.trim() !== "") {
		params.set("review_reason", query.reviewReason);
	}
	if (query.search !== undefined && query.search.trim() !== "") {
		params.set("search", query.search);
	}
	return params.toString();
};

export const decodeReceiptListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<ReceiptListQuery> => {
	const limit = params.get("limit");
	return receiptListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		match: getEach(params, "match"),
		order: getOrder(params),
		reviewReason: params.get("review_reason") ?? undefined,
		search: params.get("search") ?? undefined,
	});
};

export const providerCallbackIdSchema = z
	.string()
	.regex(
		/^pcb_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a provider callback id of the form pcb_<uuid>",
	);

export const providerCallbackKindSchema = z.string().min(1);
export type ProviderCallbackKind = z.infer<typeof providerCallbackKindSchema>;

export const providerCallbackOutcomeSchema = z.enum([
	"received",
	"processed",
	"duplicate",
	"unmatched",
	"refused",
	"dropped",
	"failed",
	"interim_result",
]);
export type ProviderCallbackOutcome = z.infer<
	typeof providerCallbackOutcomeSchema
>;

export const providerCallbackSummarySchema = z.object({
	id: z.string(),
	provider: z.string(),
	kind: providerCallbackKindSchema,
	outcome: providerCallbackOutcomeSchema,
	outcomeCode: z.string().nullable(),
	providerCode: z.string().nullable(),
	amount: z.number().int().nullable(),
	currency: z.string(),
	providerReference: z.string().nullable(),
	paymentIntentId: z.string().nullable(),
	createdAt: z.string(),
});
export type ProviderCallbackSummary = z.infer<
	typeof providerCallbackSummarySchema
>;

export const providerCallbackObjectTypeSchema = z.enum([
	"payment_intent",
	"receipt",
	"payout",
	"refund",
]);
export type ProviderCallbackObjectType = z.infer<
	typeof providerCallbackObjectTypeSchema
>;

export const providerCallbackListRowSchema =
	providerCallbackSummarySchema.extend({
		resultDescription: z.string().nullable(),
		phone: z.string().nullable(),
		receiptNumber: z.string().nullable(),
		httpStatus: z.number().int().nullable(),
		durationMs: z.number().int().nullable(),
		object: z
			.object({ type: providerCallbackObjectTypeSchema, id: z.string() })
			.nullable(),
	});
export type ProviderCallbackListRow = z.infer<
	typeof providerCallbackListRowSchema
>;

export const correlationFieldSchema = z.enum([
	"checkout_request_id",
	"conversation_id",
	"provider_receipt",
	"linked",
]);
export type CorrelationField = z.infer<typeof correlationFieldSchema>;

export const correlationHitTypeSchema = z.enum([
	"payment_intent",
	"transaction",
	"receipt",
	"payout",
]);
export type CorrelationHitType = z.infer<typeof correlationHitTypeSchema>;

export const correlationHitSchema = z.object({
	type: correlationHitTypeSchema,
	id: z.string(),
	matchedOn: correlationFieldSchema,
	status: z.string().nullable(),
	createdAt: z.string(),
});
export type CorrelationHit = z.infer<typeof correlationHitSchema>;

export const correlationSearchSchema = z.object({
	term: z.string(),
	hits: z.array(correlationHitSchema),
});
export type CorrelationSearch = z.infer<typeof correlationSearchSchema>;

export const CORRELATION_TERM_MIN = 6;

export const correlationSearchQuerySchema = z.object({
	q: z.string().trim().min(CORRELATION_TERM_MIN).max(100),
});
export type CorrelationSearchQuery = z.infer<
	typeof correlationSearchQuerySchema
>;

export const decodeCorrelationSearchQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<CorrelationSearchQuery> =>
	correlationSearchQuerySchema.safeParse({ q: params.get("q") ?? undefined });

export const eventCausedBySchema = z.object({
	kind: z.enum(["api", "test_clock", "system"]),
	method: z.string().nullable(),
	route: z.string().nullable(),
	requestId: z.string().nullable(),
});
export type EventCausedBy = z.infer<typeof eventCausedBySchema>;

export const eventListRowSchema = eventSummarySchema.extend({
	objectLabel: z.string().nullable(),
	customerId: z.string().nullable(),
	customerName: z.string().nullable(),
	causedBy: eventCausedBySchema,
});
export type EventListRow = z.infer<typeof eventListRowSchema>;

export const eventListSchema = z.object({
	data: z.array(eventListRowSchema),
	hasMore: z.boolean(),
});
export type EventList = z.infer<typeof eventListSchema>;

export const webhookEndpointDisabledReasonSchema = z.enum([
	"manual",
	"gone",
	"failing",
]);
export type WebhookEndpointDisabledReason = z.infer<
	typeof webhookEndpointDisabledReasonSchema
>;

export const webhookEndpointSummarySchema = z.object({
	id: z.string(),
	url: z.string(),
	description: z.string().nullable(),
	isActive: z.boolean(),
	disabledReason: webhookEndpointDisabledReasonSchema.nullable(),
	failingSince: z.string().nullable(),
	throttledUntil: z.string().nullable(),
	eventShape: z.string(),
	apiVersion: z.string(),
	createdAt: z.string(),
});
export type WebhookEndpointSummary = z.infer<
	typeof webhookEndpointSummarySchema
>;

export const webhookEndpointLastDeliverySchema = z.object({
	id: z.string(),
	status: deliveryStatusSchema,
	statusCode: z.number().int().nullable(),
	at: z.string(),
});
export type WebhookEndpointLastDelivery = z.infer<
	typeof webhookEndpointLastDeliverySchema
>;

export const webhookEndpointListRowSchema = webhookEndpointSummarySchema.extend(
	{
		enabledEventCount: z.number().int(),
		failedDeliveries24h: z.number().int(),
		totalDeliveries24h: z.number().int(),
		pendingRetries: z.number().int(),
		lastDelivery: webhookEndpointLastDeliverySchema.nullable(),
	},
);
export type WebhookEndpointListRow = z.infer<
	typeof webhookEndpointListRowSchema
>;

export const webhookEndpointListSchema = z.object({
	data: z.array(webhookEndpointListRowSchema),
	hasMore: z.boolean(),
});
export type WebhookEndpointList = z.infer<typeof webhookEndpointListSchema>;

export const deliverySummarySchema = z.object({
	id: z.string(),
	endpointId: z.string(),
	eventId: z.string(),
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

export const deliveryListSchema = z.object({
	data: z.array(deliverySummarySchema),
	hasMore: z.boolean(),
});
export type DeliveryList = z.infer<typeof deliveryListSchema>;

export const ledgerEntrySchema = z.object({
	id: z.string(),
	entryGroupId: z.string(),
	account: z.string(),
	direction: z.enum(["DEBIT", "CREDIT"]),
	amount: z.number().int(),
	currency: z.string(),
	sourceType: z.string(),
	sourceId: z.string(),
	transactionId: z.string().nullable(),
	description: z.string().nullable(),
	createdAt: z.string(),
});
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

export const refundReviewSchema = z.object({ reason: z.string() });
export type RefundReview = z.infer<typeof refundReviewSchema>;

export const refundModeSchema = z.enum(["provider", "recorded"]);
export type RefundMode = z.infer<typeof refundModeSchema>;

export const refundTransferStatusSchema = z.enum(REFUND_TRANSFER_STATES);
export type RefundTransferStatus = z.infer<typeof refundTransferStatusSchema>;

export const refundScreeningResultSchema = z.enum([
	"clear",
	"review",
	"unavailable",
]);
export type RefundScreeningResult = z.infer<typeof refundScreeningResultSchema>;

export const providerRequestStatusSchema = z.enum([
	"not_sent",
	"sent",
	"outcome_unknown",
	"answered",
	"exhausted",
]);
export type ProviderRequestStatus = z.infer<typeof providerRequestStatusSchema>;

export const refundSummarySchema = z.object({
	id: z.string(),
	paymentIntentId: z.string(),
	provider: z.string().default(""),
	mode: refundModeSchema.default("provider"),
	status: z.string(),
	sendStatus: providerRequestStatusSchema.default("not_sent"),
	reference: z.string().nullable().default(null),
	amount: z.number().int(),
	currency: z.string(),
	reason: z.string().nullable(),
	error: paymentErrorSchema.nullable().default(null),
	review: refundReviewSchema.nullable().default(null),
	transferStatus: refundTransferStatusSchema.nullable().default(null),
	destination: z.string().nullable().default(null),
	createdAt: z.string(),
});
export type RefundSummary = z.infer<typeof refundSummarySchema>;

export const refundIdSchema = z
	.string()
	.regex(
		/^ref_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a refund id of the form ref_<uuid>",
	);

export const refundDetailSchema = z.object({
	refund: refundSummarySchema.extend({
		supportedMode: refundModeSchema.nullable().default(null),
		customerId: z.string(),
		customerName: z.string().nullable(),
		transactionId: z.string().nullable(),
		fromBalance: z.boolean(),
		providerReference: z.string().nullable(),
		providerMetadata: z.unknown(),
		idempotencyKey: z.string().nullable(),
		description: z.string().nullable(),
		metadata: z.unknown(),
		testClockId: z.string().nullable(),
		succeededAt: z.string().nullable(),
		failedAt: z.string().nullable(),
		canceledAt: z.string().nullable(),
		updatedAt: z.string(),
		network: z.string().nullable().default(null),
		destinationOverride: z.boolean().default(false),
		sourceOverride: z.boolean().default(false),
		sentFrom: z.string().nullable().default(null),
		providerReceipt: z.string().nullable().default(null),
		reviewRequiredAt: z.string().nullable().default(null),
		reviewReason: z.string().nullable().default(null),
		screeningResult: refundScreeningResultSchema.nullable().default(null),
		screenedAt: z.string().nullable().default(null),
		transferFailsAt: z.string().nullable().default(null),
		errorField: z.string().nullable().default(null),
		approvalId: z.string().nullable().default(null),
	}),
	events: z.array(eventSummarySchema),
	callbacks: z.array(providerCallbackSummarySchema),
});
export type RefundDetail = z.infer<typeof refundDetailSchema>;
export const refundAllowsAttachTransaction = (
	refund: RefundDetail["refund"],
): boolean =>
	refund.mode === "recorded" &&
	refund.supportedMode === "recorded" &&
	refund.network !== null &&
	refund.status === "PENDING" &&
	refund.transferStatus === "awaiting_transfer";

export type RefundFull = RefundDetail["refund"];

export const operatorActorSchema = z
	.string()
	.trim()
	.min(3, "Enter 3 to 64 characters")
	.max(64, "Enter 3 to 64 characters")
	.refine((value) => !value.toLowerCase().startsWith("studio:"), {
		message: "Use your own operator name, not one starting with studio:",
	});

export const refundCreateModeSchema = z.enum([
	"provider",
	"recorded",
	"external_reversal",
]);
export type RefundCreateMode = z.infer<typeof refundCreateModeSchema>;

export const refundReasonInputSchema = z.enum([
	"REQUESTED_BY_CUSTOMER",
	"DUPLICATE",
	"FRAUDULENT",
	"OTHER",
]);
export type RefundReasonInput = z.infer<typeof refundReasonInputSchema>;

export const refundCreateInputSchema = z
	.object({
		paymentIntentId: paymentIntentIdSchema,
		mode: refundCreateModeSchema,
		amount: z.number().int().positive().optional(),
		reason: refundReasonInputSchema.optional(),
		description: z.string().trim().max(500).optional(),
		reference: z.string().trim().min(1).max(100).optional(),
		providerReference: z.string().trim().min(1).max(255).optional(),
		reversedAt: z.number().int().nonnegative().optional(),
		idempotencyKey: z.string().trim().min(1).max(255).optional(),
		actor: operatorActorSchema.optional(),
		destination: z.string().trim().min(1).max(255).optional(),
		destinationOverride: z.boolean().optional(),
	})
	.refine(
		(input) =>
			input.mode !== "external_reversal" ||
			input.providerReference !== undefined,
		{
			message: "Enter the recorded transaction reference",
			path: ["providerReference"],
		},
	)
	.refine((input) => input.mode === "provider" || input.actor !== undefined, {
		message: "Enter the operator recording this refund",
		path: ["actor"],
	})
	.refine(
		(input) => input.mode !== "recorded" || input.destination !== undefined,
		{
			message: "Enter the address the refund is sent to",
			path: ["destination"],
		},
	)
	.refine((input) => input.mode !== "recorded" || input.reason !== undefined, {
		message: "Choose why the payment is refunded",
		path: ["reason"],
	});
export type RefundCreateInput = z.input<typeof refundCreateInputSchema>;

export const refundAttachTransactionInputSchema = z.object({
	reference: z.string().trim().min(1).max(255),
	sourceOverride: z.boolean().optional(),
	transferPredatesRefund: z.boolean().optional(),
});
export type RefundAttachTransactionInput = z.input<
	typeof refundAttachTransactionInputSchema
>;

export const refundTargetSchema = z.object({
	strictStep: z.literal(true).optional(),
	mode: refundModeSchema,
	partialRefunds: z.boolean(),
	externalReversal: z.boolean(),
	network: z.string().nullable(),
	networkName: z.string().nullable(),
	payer: z.string().nullable(),
	step: z.number().int().positive(),
	refundable: z.number().int().nonnegative(),
});
export type RefundTarget = z.infer<typeof refundTargetSchema>;

export const allowsRefundStep = (
	target: RefundTarget,
	mode: RefundCreateMode,
	amount: number,
): boolean =>
	mode === "external_reversal" ||
	amount % target.step === 0 ||
	(!target.strictStep && amount === target.refundable);

export const allowsRefundMode = (
	target: RefundTarget,
	mode: RefundCreateMode,
): boolean =>
	mode === target.mode ||
	(mode === "external_reversal" &&
		target.mode === "provider" &&
		target.externalReversal);

export const payerMatchesSenderSchema = z.enum(["claimed", "none"]);
export type PayerMatchesSender = z.infer<typeof payerMatchesSenderSchema>;

export const paymentAttemptDisputeFactsSchema = z.object({
	sender: z.string().nullable(),
	blockTime: z.string().nullable(),
	attemptCreatedAt: z.string(),
	exactAmount: z.string().nullable(),
	assetSymbol: z.string().nullable(),
	currency: z.string(),
	amount: z.number().int(),
	transactionHash: z.string().nullable().default(null),
});
export type PaymentAttemptDisputeFacts = z.infer<
	typeof paymentAttemptDisputeFactsSchema
>;

type AttemptKind = "checkout" | "prompt" | "transfer";
const attemptKinds = new Map<string, AttemptKind>(
	Object.entries({
		HOSTED: "checkout",
		POPUP: "checkout",
		PUSH_PROMPT: "prompt",
		PAYER_TRANSFER: "transfer",
		UNSOLICITED: "transfer",
	} satisfies Record<PaymentMethod["flow"] | "UNSOLICITED", AttemptKind>),
);

export const paymentAttemptKind = (flow: string) =>
	attemptKinds.get(flow.toUpperCase()) ?? "unknown";

export const settledAttempt = <T extends { status?: string }>(
	attempts: readonly T[],
) =>
	attempts.findLast((attempt) => attempt.status === "SUCCEEDED") ??
	attempts.findLast((attempt) => attempt.status === "SUCCEEDED_LATE");

const promptText = z.string().regex(/\S/).nullable().catch(null);
export const promptMetadataSchema = z.object({
	provider_receipt_number: promptText,
	checkout_request_id: promptText,
	CheckoutRequestID: promptText,
	merchant_request_id: promptText,
	MerchantRequestID: promptText,
});

export const paymentAttemptSummarySchema = z.object({
	id: z.string(),
	provider: z.string(),
	providerReference: z.string().nullable().default(null),
	network: z.string(),
	networkName: z.string(),
	flow: z.string(),
	status: z.string(),
	amount: z.number().int(),
	currency: z.string(),
	assetId: z.string().nullable().default(null),
	assetSymbol: z.string().nullable().default(null),
	assetDecimals: z.number().int().nullable().default(null),
	assetAmount: z.string().nullable().default(null),
	assetAmountReceived: z.string().nullable().default(null),
	payer: receiptPayerSchema.nullable().default(null),
	receivingAddress: z.string().nullable().default(null),
	payerMatchesSender: payerMatchesSenderSchema.default("none"),
	disputeFacts: paymentAttemptDisputeFactsSchema.nullable().default(null),
	paymentLine: paymentLineSchema.nullable().default(null),
	transactionHash: z.string().nullable().default(null),
	error: paymentErrorSchema.nullable().default(null),
	receiptId: z.string().nullable().default(null),
	expiresAt: z.string().nullable().default(null),
	createdAt: z.string(),
	updatedAt: z.string().nullable().default(null),
});
export type PaymentAttemptSummary = z.infer<typeof paymentAttemptSummarySchema>;

export const paymentIntentReconciliationSchema = z.object({
	receiptNumber: z.string(),
	holderPaymentIntentId: z.string(),
	flaggedAt: z.string(),
	creditedAt: z.string().nullable(),
	balanceTransactionId: z.string().nullable(),
});
export type PaymentIntentReconciliation = z.infer<
	typeof paymentIntentReconciliationSchema
>;

export const paymentIntentFullSchema = paymentIntentSummarySchema.extend({
	reconciliation: paymentIntentReconciliationSchema.nullable().default(null),
	providerTransactionId: z.string().nullable(),
	providerMetadata: z.unknown(),
	idempotencyKey: z.string().nullable(),
	lastError: z.unknown(),
	error: paymentErrorSchema.nullable().default(null),
	metadata: z.unknown(),
	completedAt: z.string().nullable(),
	canceledAt: z.string().nullable(),
	updatedAt: z.string(),
});
export type PaymentIntentFull = z.infer<typeof paymentIntentFullSchema>;

export const paymentIntentDetailSchema = z.object({
	intent: paymentIntentFullSchema,
	attempts: z.array(paymentAttemptSummarySchema).default([]),
	attemptsTruncated: z.boolean().default(false),
	events: z.array(eventSummarySchema),
	transactions: z.array(transactionSummarySchema),
	refunds: z.array(refundSummarySchema),
	refundTarget: refundTargetSchema.nullable().default(null),
	paybillReceiptId: z.string().nullable().default(null),
	callbacks: z.array(providerCallbackSummarySchema).default([]),
	invoice: z
		.object({ status: z.string(), paidAt: z.string().nullable() })
		.nullable()
		.default(null),
	checkoutSessionId: z.string().nullable().default(null),
});
export type PaymentIntentDetail = z.infer<typeof paymentIntentDetailSchema>;

export const transactionFullSchema = transactionSummarySchema.extend({
	providerMetadata: z.unknown(),
	metadata: z.unknown(),
	updatedAt: z.string(),
});
export type TransactionFull = z.infer<typeof transactionFullSchema>;

export const transactionDetailSchema = z.object({
	transaction: transactionFullSchema,
	ledger: z.array(ledgerEntrySchema),
	paybillReceiptId: z.string().nullable().default(null),
});
export type TransactionDetail = z.infer<typeof transactionDetailSchema>;

export const eventFullSchema = eventSummarySchema.extend({
	data: z.unknown(),
	redactedAt: z.string().nullable(),
	apiVersion: z.string(),
	idempotencyKey: z.string().nullable(),
	requestId: z.string().nullable(),
	lastDeliveredAt: z.string().nullable(),
	causedBy: eventCausedBySchema,
});
export type EventFull = z.infer<typeof eventFullSchema>;

export const eventSkippedEndpointSchema = z.object({
	id: z.string(),
	url: z.string(),
	description: z.string().nullable(),
	reason: z.enum(["not_subscribed", "disabled", "created_after"]),
});
export type EventSkippedEndpoint = z.infer<typeof eventSkippedEndpointSchema>;

export const eventDetailSchema = z.object({
	event: eventFullSchema,
	deliveries: z.array(deliverySummarySchema),
	skippedEndpoints: z.array(eventSkippedEndpointSchema).default([]),
});
export type EventDetail = z.infer<typeof eventDetailSchema>;

export const webhookEndpointFullSchema = webhookEndpointSummarySchema.extend({
	enabledEvents: z.array(z.string()),
	metadata: z.unknown(),
	previousSecretExpiresAt: z.string().nullable(),
	disabledAt: z.string().nullable(),
	updatedAt: z.string(),
});
export type WebhookEndpointFull = z.infer<typeof webhookEndpointFullSchema>;

export const webhookEndpointDetailSchema = z.object({
	endpoint: webhookEndpointFullSchema,
});
export type WebhookEndpointDetail = z.infer<typeof webhookEndpointDetailSchema>;

export const WEBHOOK_SECRET_EXPIRY_HOURS = [0, 1, 24, 168] as const;
export const WEBHOOK_SECRET_EXPIRY_DEFAULT_HOURS = 24;

export const webhookEndpointRotateSecretInputSchema = z.object({
	expiresInHours: z.literal([...WEBHOOK_SECRET_EXPIRY_HOURS]),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type WebhookEndpointRotateSecretInput = z.input<
	typeof webhookEndpointRotateSecretInputSchema
>;

export const webhookEndpointSecretRotationSchema = z.object({
	endpointId: z.string(),
	previousSecretExpiresAt: z.string().nullable(),
});
export type WebhookEndpointSecretRotation = z.infer<
	typeof webhookEndpointSecretRotationSchema
>;

export const webhookEndpointSecretSchema = z.object({
	endpointId: z.string(),
	secret: z.string(),
	previousSecretExpiresAt: z.string().nullable(),
});
export type WebhookEndpointSecret = z.infer<typeof webhookEndpointSecretSchema>;

export const deliveryFullSchema = deliverySummarySchema.extend({
	responseBody: z.string().nullable(),
	error: z.string().nullable(),
	headers: z.record(z.string(), z.string()),
	payload: z.record(z.string(), z.unknown()),
	payloadRedactedAt: z.string().nullable(),
	updatedAt: z.string(),
});
export type DeliveryFull = z.infer<typeof deliveryFullSchema>;

export const webhookDeliveryDetailSchema = z.object({
	delivery: deliveryFullSchema,
	event: eventSummarySchema.nullable(),
	endpoint: webhookEndpointSummarySchema.nullable(),
});
export type WebhookDeliveryDetail = z.infer<typeof webhookDeliveryDetailSchema>;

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
		status: anyOf(paymentIntentStatusSchema),
		reconciliation: z.boolean().optional(),
		createdBefore: z.iso.datetime().optional(),
		search: z.string().trim().min(1).max(100).optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type PaymentIntentListQuery = z.infer<
	typeof paymentIntentListQuerySchema
>;
export type PaymentIntentListQueryInput = z.input<
	typeof paymentIntentListQuerySchema
>;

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
	appendEach(params, "status", query.status);
	if (query.reconciliation === true) params.set("reconciliation", "true");
	if (query.createdBefore !== undefined) {
		params.set("created_before", query.createdBefore);
	}
	if (query.search !== undefined && query.search.trim() !== "") {
		params.set("search", query.search);
	}
	setOrder(params, query.order);
	return params.toString();
};

export const decodePaymentIntentListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<PaymentIntentListQuery> => {
	const limit = params.get("limit");
	return paymentIntentListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		status: getEach(params, "status"),
		reconciliation: params.get("reconciliation") === "true" ? true : undefined,
		createdBefore: params.get("created_before") ?? undefined,
		search: params.get("search") ?? undefined,
		order: getOrder(params),
	});
};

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
		status: anyOf(transactionStatusSchema),
		type: anyOf(transactionTypeSchema),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type TransactionListQuery = z.infer<typeof transactionListQuerySchema>;
export type TransactionListQueryInput = z.input<
	typeof transactionListQuerySchema
>;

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
	appendEach(params, "status", query.status);
	appendEach(params, "type", query.type);
	setOrder(params, query.order);
	return params.toString();
};

export const decodeTransactionListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<TransactionListQuery> => {
	const limit = params.get("limit");
	return transactionListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		status: getEach(params, "status"),
		type: getEach(params, "type"),
		order: getOrder(params),
	});
};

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
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type EventListQuery = z.infer<typeof eventListQuerySchema>;
export type EventListQueryInput = z.input<typeof eventListQuerySchema>;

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
	setOrder(params, query.order);
	return params.toString();
};

export const decodeEventListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<EventListQuery> => {
	const limit = params.get("limit");
	return eventListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		type: params.get("type") ?? undefined,
		objectType: params.get("object_type") ?? undefined,
		objectId: params.get("object_id") ?? undefined,
		order: getOrder(params),
	});
};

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
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type WebhookEndpointListQuery = z.infer<
	typeof webhookEndpointListQuerySchema
>;
export type WebhookEndpointListQueryInput = z.input<
	typeof webhookEndpointListQuerySchema
>;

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
	setOrder(params, query.order);
	return params.toString();
};

const activeParam = (value: string): boolean | string => {
	if (value === "true") return true;
	if (value === "false") return false;
	return value;
};

export const decodeWebhookEndpointListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<WebhookEndpointListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return webhookEndpointListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		order: getOrder(params),
	});
};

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
		status: anyOf(deliveryStatusSchema),
		createdAfter: z.iso.datetime().optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type DeliveryListQuery = z.infer<typeof deliveryListQuerySchema>;
export type DeliveryListQueryInput = z.input<typeof deliveryListQuerySchema>;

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
	appendEach(params, "status", query.status);
	if (query.createdAfter !== undefined)
		params.set("created_after", query.createdAfter);
	setOrder(params, query.order);
	return params.toString();
};

export const decodeDeliveryListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<DeliveryListQuery> => {
	const limit = params.get("limit");
	return deliveryListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		endpointId: params.get("endpoint_id") ?? undefined,
		status: getEach(params, "status"),
		createdAfter: params.get("created_after") ?? undefined,
		order: getOrder(params),
	});
};

export const productIdSchema = z
	.string()
	.regex(
		/^prod_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a product id of the form prod_<uuid>",
	);

export const benefitProductAttachInputSchema = z.object({
	productId: productIdSchema,
});
export type BenefitProductAttachInput = z.infer<
	typeof benefitProductAttachInputSchema
>;

export const priceIdSchema = z
	.string()
	.regex(
		/^price_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a price id of the form price_<uuid>",
	);

export const priceTypeSchema = z.enum(["ONE_TIME", "RECURRING", "METERED"]);
export type PriceType = z.infer<typeof priceTypeSchema>;

export const pricingModelSchema = z.enum([
	"FLAT",
	"PER_UNIT",
	"TIERED",
	"VOLUME",
	"PACKAGE",
]);
export type PricingModel = z.infer<typeof pricingModelSchema>;

export const billingIntervalSchema = z.enum(["DAY", "WEEK", "MONTH", "YEAR"]);
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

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

export const productListRowSchema = productSummarySchema.extend({
	priceCount: z.number().int(),
	subscriptionCount: z.number().int(),
	benefitCount: z.number().int(),
	defaultPriceTierCount: z.number().int().nullable(),
	updatedAt: z.string().nullable(),
});
export type ProductListRow = z.infer<typeof productListRowSchema>;

export const productListSchema = z.object({
	data: z.array(productListRowSchema),
	hasMore: z.boolean(),
});
export type ProductList = z.infer<typeof productListSchema>;

export const packageDimensionsSchema = z.object({
	height: z.number(),
	length: z.number(),
	weight: z.number(),
	width: z.number(),
});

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

export const productDetailSchema = z.object({
	product: productFullSchema,
	prices: z.array(priceSummarySchema),
	archivedPrices: z.array(priceSummarySchema),
	archivedPriceCount: z.number().int(),
	subscriptionCount: z.number().int(),
	events: z.array(eventSummarySchema),
	benefits: z
		.array(
			z.object({
				id: z.string(),
				name: z.string(),
				type: benefitTypeSchema,
				state: benefitStateSchema,
			}),
		)
		.default([]),
});
export type ProductDetail = z.infer<typeof productDetailSchema>;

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
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type ProductListQuery = z.infer<typeof productListQuerySchema>;
export type ProductListQueryInput = z.input<typeof productListQuerySchema>;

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
	setOrder(params, query.order);
	return params.toString();
};

export const decodeProductListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<ProductListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return productListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		search: params.get("search") ?? undefined,
		order: getOrder(params),
	});
};

export const productCreateInputSchema = productCreateRequestSchema;
export type ProductCreateInput = z.infer<typeof productCreateInputSchema>;

export const productUpdateInputSchema = productUpdateRequestSchema;
export type ProductUpdateInput = z.infer<typeof productUpdateInputSchema>;

export const productDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type ProductDeleted = z.infer<typeof productDeletedSchema>;

export const meterIdSchema = z
	.string()
	.regex(
		/^mtr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a meter id of the form mtr_<uuid>",
	);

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

export const meterRowSchema = meterSummarySchema.extend({
	priceCount: z.number().int(),
	events24h: z.number().int(),
	lastEventAt: z.string().nullable(),
});
export type MeterRow = z.infer<typeof meterRowSchema>;

export const meterListSchema = z.object({
	data: z.array(meterRowSchema),
	hasMore: z.boolean(),
});
export type MeterList = z.infer<typeof meterListSchema>;

export const priceTierSchema = z.object({
	upTo: z.number().int().nullable(),
	unitAmount: z.number().int(),
	flatAmount: z.number().int(),
});
export type PriceTier = z.infer<typeof priceTierSchema>;

export const priceFullSchema = priceSummarySchema.extend({
	meterId: z.string().nullable(),
	trialPeriodDays: z.number().int().nullable(),
	taxBehavior: taxBehaviorSchema,
	usageAggregation: z.string().nullable(),
	transformQuantity: z.object({
		divideBy: z.number().nullable(),
		round: z.string().nullable(),
	}),
	metadata: z.unknown(),
	updatedAt: z.string().nullable(),
});
export type PriceFull = z.infer<typeof priceFullSchema>;

export const priceSubscriptionSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	customerName: z.string().nullable(),
	status: subscriptionStatusSchema,
	quantity: z.number().int(),
	currentPeriodEnd: z.string().nullable(),
	createdAt: z.string(),
});
export type PriceSubscription = z.infer<typeof priceSubscriptionSchema>;

export const priceCheckoutSessionSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	customerName: z.string().nullable(),
	status: z.enum(["OPEN", "COMPLETE", "EXPIRED"]),
	quantity: z.number().int(),
	createdAt: z.string(),
});
export type PriceCheckoutSession = z.infer<typeof priceCheckoutSessionSchema>;

export const priceDetailSchema = z.object({
	price: priceFullSchema,
	tiers: z.array(priceTierSchema),
	product: productSummarySchema.nullable(),
	meter: meterSummarySchema.nullable(),
	events: z.array(eventSummarySchema),
	subscriptions: z.array(priceSubscriptionSchema),
	subscriptionCount: z.number().int(),
	checkoutSessions: z.array(priceCheckoutSessionSchema),
	checkoutSessionCount: z.number().int(),
});
export type PriceDetail = z.infer<typeof priceDetailSchema>;

export const priceStatusSchema = z.enum(["active", "inactive", "archived"]);
export type PriceStatus = z.infer<typeof priceStatusSchema>;

export const priceListRowSchema = priceSummarySchema.extend({
	productName: z.string().nullable(),
});
export type PriceListRow = z.infer<typeof priceListRowSchema>;

export const priceCatalogRowSchema = priceListRowSchema.extend({
	meterId: z.string().nullable(),
	meterName: z.string().nullable(),
	subscriptionCount: z.number().int(),
	trialPeriodDays: z.number().int().nullable(),
	tierCount: z.number().int().nullable(),
});
export type PriceCatalogRow = z.infer<typeof priceCatalogRowSchema>;

export const priceListSchema = z.object({
	data: z.array(priceCatalogRowSchema),
	hasMore: z.boolean(),
});
export type PriceList = z.infer<typeof priceListSchema>;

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
		status: anyOf(priceStatusSchema),
		type: anyOf(priceTypeSchema),
		model: anyOf(pricingModelSchema),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type PriceListQuery = z.infer<typeof priceListQuerySchema>;
export type PriceListQueryInput = z.input<typeof priceListQuerySchema>;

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
	appendEach(params, "status", query.status);
	appendEach(params, "type", query.type);
	appendEach(params, "model", query.model);
	setOrder(params, query.order);
	return params.toString();
};

export const decodePriceListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<PriceListQuery> => {
	const limit = params.get("limit");
	return priceListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		product: params.get("product") ?? undefined,
		status: getEach(params, "status"),
		type: getEach(params, "type"),
		model: getEach(params, "model"),
		order: getOrder(params),
	});
};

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
export type PriceCreateInput = z.infer<typeof priceCreateInputSchema>;
export type PriceCreateInputDraft = z.input<typeof priceCreateInputSchema>;

export const TIERS_REFUSED_ARCHIVED =
	"The new price was archived, so nothing is live.";
export const TIERS_REFUSED_UNARCHIVED =
	"could not be archived; archive it from its page.";

export const priceUpdateInputSchema = priceUpdateSchema;
export type PriceUpdateInput = z.infer<typeof priceUpdateInputSchema>;

export const priceArchivedSchema = z.object({
	id: z.string(),
	archived: z.literal(true),
});
export type PriceArchived = z.infer<typeof priceArchivedSchema>;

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

export const discountIdSchema = z
	.string()
	.regex(
		/^di_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a discount id of the form di_<uuid>",
	);

export const discountTypeSchema = z.enum(["PERCENTAGE", "FIXED_AMOUNT"]);
export type DiscountType = z.infer<typeof discountTypeSchema>;

export const discountDurationSchema = z.enum(["ONCE", "FOREVER", "REPEATING"]);
export type DiscountDuration = z.infer<typeof discountDurationSchema>;

export const discountStateSchema = z.enum([
	"valid",
	"scheduled",
	"expired",
	"used_up",
	"inactive",
]);
export type DiscountState = z.infer<typeof discountStateSchema>;

export const discountCurrencyOptionSummarySchema = z.object({
	amountOff: z.number().int().nullable(),
	minimumAmount: z.number().int(),
	maximumDiscountAmount: z.number().int(),
});
export type DiscountCurrencyOptionSummary = z.infer<
	typeof discountCurrencyOptionSummarySchema
>;

export const discountSummarySchema = z.object({
	id: z.string(),
	code: z.string(),
	name: z.string().nullable(),
	type: discountTypeSchema,
	value: z.number(),
	percentOff: z.number().nullable().default(null),
	amountOff: z.number().int().nullable().default(null),
	currency: z.string().nullable().default(null),
	currencyOptions: z
		.record(z.string(), discountCurrencyOptionSummarySchema)
		.default({}),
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

export const discountListRowSchema = discountSummarySchema.extend({
	appliesToAllProducts: z.boolean(),
	appliesToAllPrices: z.boolean(),
	productCount: z.number().int(),
	priceCount: z.number().int(),
	firstTimeCustomerOnly: z.boolean(),
	minimumAmount: z.number().int(),
	maxUsesPerCustomer: z.number().int(),
});
export type DiscountListRow = z.infer<typeof discountListRowSchema>;

export const discountListSchema = z.object({
	data: z.array(discountListRowSchema),
	hasMore: z.boolean(),
});
export type DiscountList = z.infer<typeof discountListSchema>;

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

export const discountTargetsSchema = z.object({
	products: z.array(productSummarySchema),
	productCount: z.number().int(),
	prices: z.array(priceListRowSchema),
	priceCount: z.number().int(),
	customers: z.array(customerSummarySchema),
	customerCount: z.number().int(),
});
export type DiscountTargets = z.infer<typeof discountTargetsSchema>;

export const discountRedemptionSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	customerName: z.string().nullable(),
	invoiceId: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	discountAmount: z.number().int(),
	currency: publishedCurrencySchema,
	createdAt: z.string(),
});
export type DiscountRedemption = z.infer<typeof discountRedemptionSchema>;

export const discountDetailSchema = z.object({
	discount: discountFullSchema,
	targets: discountTargetsSchema,
	redemptions: z.array(discountRedemptionSchema),
	events: z.array(eventSummarySchema),
});
export type DiscountDetail = z.infer<typeof discountDetailSchema>;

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
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type DiscountListQuery = z.infer<typeof discountListQuerySchema>;
export type DiscountListQueryInput = z.input<typeof discountListQuerySchema>;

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
	setOrder(params, query.order);
	return params.toString();
};

export const decodeDiscountListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<DiscountListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return discountListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		code: params.get("code") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		order: getOrder(params),
	});
};

export const discountCreateInputSchema = discountCreateRequestSchema;
export type DiscountCreateInput = z.infer<typeof discountCreateInputSchema>;
export type DiscountCreateInputDraft = z.input<
	typeof discountCreateInputSchema
>;

export const discountUpdateInputSchema = discountUpdateRequestSchema;
export type DiscountUpdateInput = z.infer<typeof discountUpdateInputSchema>;

export const discountDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type DiscountDeleted = z.infer<typeof discountDeletedSchema>;

export const invoiceIdSchema = z
	.string()
	.regex(
		/^in_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected an invoice id of the form in_<uuid>",
	);

export const invoiceLineIdSchema = z
	.string()
	.regex(
		/^il_[1-9]\d*$/,
		"Expected an invoice line id of the form il_<number>",
	);

export const subscriptionIdSchema = z
	.string()
	.regex(
		/^sub_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a subscription id of the form sub_<uuid>",
	);

export const invoiceCollectionMethodSchema = z.enum(["SEND_INVOICE"]);
export type InvoiceCollectionMethod = z.infer<
	typeof invoiceCollectionMethodSchema
>;

export const invoiceSummarySchema = z.object({
	id: z.string(),
	number: z.string().nullable(),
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

export const invoiceListRowSchema = invoiceSummarySchema.extend({
	draftLineCount: z.number().int().nonnegative(),
	subscriptionId: z.string().nullable(),
	billingReason: z.string().nullable(),
	attemptCount: z.number().int(),
	nextReminderAt: z.string().nullable(),
	paymentIntent: z
		.object({ id: z.string(), status: paymentIntentStatusSchema })
		.nullable(),
	accountNumber: z.string().nullable(),
	testClock: testClockRefSchema.nullable(),
});
export type InvoiceListRow = z.infer<typeof invoiceListRowSchema>;

export const invoiceListSchema = z.object({
	data: z.array(invoiceListRowSchema),
	hasMore: z.boolean(),
});
export type InvoiceList = z.infer<typeof invoiceListSchema>;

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

export const invoiceExternalReferenceSchema = z.object({
	key: z.string(),
	status: z.string(),
	id: z.string().nullable(),
	url: z.string().nullable(),
	updatedAt: z.string(),
});
export type InvoiceExternalReference = z.infer<
	typeof invoiceExternalReferenceSchema
>;

export const invoiceFullSchema = invoiceSummarySchema.extend({
	description: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	subtotal: z.number().int(),
	tax: z.number().int(),
	discount: z.number().int(),
	amountPaid: z.number().int(),
	balanceApplied: z.number().int(),
	amountCredited: z.number().int().default(0),
	taxCredited: z.number().int().default(0),
	daysUntilDue: z.number().int().nullable(),
	periodStart: z.string().nullable(),
	periodEnd: z.string().nullable(),
	finalizedAt: z.string().nullable(),
	voidedAt: z.string().nullable(),
	markedUncollectibleAt: z.string().nullable(),
	externalReferences: z.array(invoiceExternalReferenceSchema),
	billingReason: z.enum(["THRESHOLD"]).nullable(),
});
export type InvoiceFull = z.infer<typeof invoiceFullSchema>;

export const invoiceCollectionSchema = z.object({
	attemptCount: z.number().int(),
	lastFailureCode: z.string().nullable(),
	remindersStopped: z.boolean(),
	nextReminderAt: z.string().nullable(),
	plannedReminders: z.array(z.string()),
	endsUnpaidBy: z.string().nullable(),
	timeZone: z.string(),
});
export type InvoiceCollection = z.infer<typeof invoiceCollectionSchema>;

const deliveryTimestamp = z.int().min(0).max(8_640_000_000_000);

export const invoiceEmailDeliverySchema = z.object({
	type: z.string(),
	provider: z.string(),
	id: z.string(),
	submittedAt: deliveryTimestamp,
	status: z.enum([
		"queued",
		"processing",
		"accepted",
		"failed",
		"delivered",
		"delayed",
		"bounced",
		"complaint",
		"rejected",
		"unavailable",
	]),
	detail: z.string().nullable(),
	deliveryAt: deliveryTimestamp.nullable(),
});
export type InvoiceEmailDelivery = z.infer<typeof invoiceEmailDeliverySchema>;

export const invoiceEmailDeliveriesSchema = z
	.array(invoiceEmailDeliverySchema)
	.nullable();

export const invoiceDetailSchema = z.object({
	emailTracking: z.boolean().default(false),
	invoice: invoiceFullSchema,
	lines: z.array(invoiceLineSchema),
	paymentIntents: z.array(paymentIntentSummarySchema),
	timeline: z.array(eventSummarySchema),
	collection: invoiceCollectionSchema.nullable().default(null),
	transactions: z.array(transactionSummarySchema).default([]),
	receipts: z.array(receiptSummarySchema).default([]),
	metadata: z.unknown().default(null),
	updatedAt: z.string().nullable().default(null),
	testClock: testClockRefSchema.nullable().default(null),
	raw: z.unknown().default(null),
});
export type InvoiceDetail = z.infer<typeof invoiceDetailSchema>;

export const invoiceDueSchema = z.enum(["past", "current"]);
export type InvoiceDue = z.infer<typeof invoiceDueSchema>;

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
		status: anyOf(invoiceStatusSchema),
		customer: customerIdSchema.optional(),
		subscription: subscriptionIdSchema.optional(),
		number: z.string().trim().toUpperCase().min(1).max(20).optional(),
		due: invoiceDueSchema.optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
export type InvoiceListQueryInput = z.input<typeof invoiceListQuerySchema>;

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
	appendEach(params, "status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.subscription !== undefined) {
		params.set("subscription", query.subscription);
	}
	if (query.number !== undefined) params.set("number", query.number);
	if (query.due !== undefined) params.set("due", query.due);
	setOrder(params, query.order);
	return params.toString();
};

export const decodeInvoiceListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<InvoiceListQuery> => {
	const limit = params.get("limit");
	return invoiceListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: getEach(params, "status"),
		customer: params.get("customer") ?? undefined,
		subscription: params.get("subscription") ?? undefined,
		number: params.get("number") ?? undefined,
		due: params.get("due") ?? undefined,
		order: getOrder(params),
	});
};

export const creditNoteIdSchema = z
	.string()
	.regex(
		/^cn_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a credit note id of the form cn_<uuid>",
	);

export const creditNoteStatusSchema = z.enum(["ISSUED", "VOID"]);
export type CreditNoteStatus = z.infer<typeof creditNoteStatusSchema>;

export const creditNoteOutcomeSchema = z.enum([
	"REDUCE_AMOUNT_DUE",
	"REFUND",
	"CUSTOMER_BALANCE",
]);
export type CreditNoteOutcome = z.infer<typeof creditNoteOutcomeSchema>;

export const creditNoteReasonSchema = z.enum([
	"DUPLICATE",
	"FRAUDULENT",
	"ORDER_CHANGE",
	"PRODUCT_UNSATISFACTORY",
	"OTHER",
]);
export type CreditNoteReason = z.infer<typeof creditNoteReasonSchema>;

export const CREDIT_NOTE_MEMO_MAX = 5000;
export const CREDIT_NOTE_LINES_MAX = 100;

export const creditNoteSummarySchema = z.object({
	id: z.string(),
	number: z.string(),
	status: creditNoteStatusSchema,
	outcome: creditNoteOutcomeSchema,
	reason: creditNoteReasonSchema,
	amount: z.number().int(),
	tax: z.number().int(),
	currency: z.string(),
	invoiceId: z.string(),
	invoiceNumber: z.string().nullable(),
	customerId: z.string(),
	customerName: z.string().nullable(),
	refundId: z.string().nullable(),
	lines: z.array(
		z.object({
			invoiceLineId: z.string(),
			description: z.string(),
			amount: z.number().int(),
			tax: z.number().int(),
		}),
	),
	voidedAt: z.string().nullable(),
	createdAt: z.string(),
});
export type CreditNoteSummary = z.infer<typeof creditNoteSummarySchema>;
export type CreditNoteLine = CreditNoteSummary["lines"][number];

export const creditNoteListRowSchema = creditNoteSummarySchema.extend({
	refund: z
		.object({
			id: z.string(),
			paymentIntentId: z.string(),
			status: z.string(),
		})
		.nullable(),
});
export type CreditNoteListRow = z.infer<typeof creditNoteListRowSchema>;

export const creditNoteListSchema = z.object({
	data: z.array(creditNoteListRowSchema),
	hasMore: z.boolean(),
});
export type CreditNoteList = z.infer<typeof creditNoteListSchema>;

export const creditNoteDetailSchema = z.object({
	creditNote: creditNoteSummarySchema.extend({
		memo: z.string().nullable(),
		metadata: z.unknown(),
		updatedAt: z.string(),
	}),
	refund: z
		.object({
			id: z.string(),
			paymentIntentId: z.string(),
			transactionId: z.string().nullable().default(null),
			status: z.string(),
			amount: z.number().int(),
			currency: z.string(),
		})
		.nullable(),
	timeline: z.array(eventSummarySchema).default([]),
	testClock: testClockRefSchema.nullable().default(null),
	raw: z.unknown().default(null),
});
export type CreditNoteDetail = z.infer<typeof creditNoteDetailSchema>;

export const creditNoteListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: creditNoteIdSchema.optional(),
		endingBefore: creditNoteIdSchema.optional(),
		invoice: invoiceIdSchema.optional(),
		customer: customerIdSchema.optional(),
		status: anyOf(creditNoteStatusSchema),
		outcome: anyOf(creditNoteOutcomeSchema),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type CreditNoteListQuery = z.infer<typeof creditNoteListQuerySchema>;
export type CreditNoteListQueryInput = z.input<
	typeof creditNoteListQuerySchema
>;

export const encodeCreditNoteListQuery = (
	query: CreditNoteListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.invoice !== undefined) params.set("invoice", query.invoice);
	if (query.customer !== undefined) params.set("customer", query.customer);
	appendEach(params, "status", query.status);
	appendEach(params, "outcome", query.outcome);
	setOrder(params, query.order);
	return params.toString();
};

export const decodeCreditNoteListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<CreditNoteListQuery> => {
	const limit = params.get("limit");
	return creditNoteListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		invoice: params.get("invoice") ?? undefined,
		customer: params.get("customer") ?? undefined,
		status: getEach(params, "status"),
		outcome: getEach(params, "outcome"),
		order: getOrder(params),
	});
};

export const creditNoteCreateInputSchema = z
	.object({
		invoiceId: invoiceIdSchema,
		amount: z.number().int().positive().optional(),
		lines: z
			.array(
				z.object({
					invoiceLineId: invoiceLineIdSchema,
					amount: z.number().int().positive(),
				}),
			)
			.min(1)
			.max(CREDIT_NOTE_LINES_MAX)
			.optional(),
		outcome: creditNoteOutcomeSchema,
		reason: creditNoteReasonSchema.optional(),
		memo: z.string().trim().min(1).max(CREDIT_NOTE_MEMO_MAX).optional(),
		idempotencyKey: z.string().trim().min(1).max(255),
	})
	.refine(
		(input) => (input.amount === undefined) !== (input.lines === undefined),
		{ message: "Send either amount or lines, not both", path: ["amount"] },
	);
export type CreditNoteCreateInput = z.input<typeof creditNoteCreateInputSchema>;

export const payoutIdSchema = z
	.string()
	.regex(
		/^po_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a payout id of the form po_<uuid>",
	);

export const payoutStatusSchema = z.enum([
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"CANCELED",
]);
export type PayoutStatus = z.infer<typeof payoutStatusSchema>;
export const PENDING_PAYOUT_STATUSES = [
	"PENDING",
	"PROCESSING",
] as const satisfies readonly PayoutStatus[];

export const PAYOUT_DESCRIPTION_MIN = 2;
export const PAYOUT_DESCRIPTION_MAX = 100;
export const PAYOUT_AMOUNT_MAX = 2_147_483_647;

export const payoutCallbackSchema = z.enum([
	"result",
	"timeout",
	"waiting",
	"none",
]);
export type PayoutCallback = z.infer<typeof payoutCallbackSchema>;

export const payoutSummarySchema = z.object({
	provider: z.string(),
	id: z.string(),
	customerId: z.string(),
	customerName: z.string().nullable(),
	amount: z.number().int(),
	currency: z.string(),
	status: payoutStatusSchema,
	sendStatus: providerRequestStatusSchema.default("not_sent"),
	account: z.string().nullable().default(null),
	phoneNumber: z.string(),
	receiverName: z.string().nullable(),
	providerReference: z.string().nullable(),
	description: z.string().nullable(),
	failureMessage: z.string().nullable().default(null),
	providerCode: z.string().nullable().default(null),
	callback: payoutCallbackSchema.default("none"),
	conversationId: z.string().nullable().default(null),
	needsReconciliation: z.boolean().default(false),
	fromBalance: z.boolean().default(false),
	createdAt: z.string(),
});
export type PayoutSummary = z.infer<typeof payoutSummarySchema>;

export const customerDetailSchema = customerDetailBaseSchema.extend({
	creditNotes: z.array(creditNoteSummarySchema).default([]),
	payouts: z.array(payoutSummarySchema).default([]),
});
export type CustomerDetail = z.infer<typeof customerDetailSchema>;

export const payoutListSchema = z.object({
	data: z.array(payoutSummarySchema),
	hasMore: z.boolean(),
});
export type PayoutList = z.infer<typeof payoutListSchema>;

export const payoutNoticeKindSchema = z.enum([
	"reconciliation_pending",
	"outcome_unknown",
]);
export type PayoutNoticeKind = z.infer<typeof payoutNoticeKindSchema>;

export const payoutNoticeSchema = z.object({
	kind: payoutNoticeKindSchema,
	reason: z.string().nullable(),
});
export type PayoutNotice = z.infer<typeof payoutNoticeSchema>;

export const payoutDetailSchema = z.object({
	payout: payoutSummarySchema.extend({
		canProcess: z.boolean().default(false),
		originatorConversationId: z.string(),
		fee: z.number().int().nullable(),
		error: paymentErrorSchema.nullable(),
		notices: z.array(payoutNoticeSchema),
		testClockId: z.string().nullable(),
		providerMetadata: z.unknown(),
		metadata: z.unknown(),
		succeededAt: z.string().nullable(),
		failedAt: z.string().nullable(),
		canceledAt: z.string().nullable(),
		updatedAt: z.string(),
	}),
	callbacks: z.array(providerCallbackSummarySchema).default([]),
});
export type PayoutDetail = z.infer<typeof payoutDetailSchema>;

export const payoutListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: payoutIdSchema.optional(),
		endingBefore: payoutIdSchema.optional(),
		search: z.string().trim().min(1).max(100).optional(),
		status: anyOf(payoutStatusSchema),
		customer: customerIdSchema.optional(),
		createdBefore: z.iso.datetime().optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type PayoutListQuery = z.infer<typeof payoutListQuerySchema>;
export type PayoutListQueryInput = z.input<typeof payoutListQuerySchema>;

export const encodePayoutListQuery = (query: PayoutListQueryInput): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.search !== undefined) params.set("search", query.search);
	appendEach(params, "status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.createdBefore !== undefined) {
		params.set("created_before", query.createdBefore);
	}
	setOrder(params, query.order);
	return params.toString();
};

export const decodePayoutListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<PayoutListQuery> => {
	const limit = params.get("limit");
	return payoutListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		search: params.get("search") ?? undefined,
		status: getEach(params, "status"),
		customer: params.get("customer") ?? undefined,
		createdBefore: params.get("created_before") ?? undefined,
		order: getOrder(params),
	});
};

export const payoutTermsSchema = z.object({
	provider: z.string().min(1),
	currency: publishedCurrencySchema,
	min: z.number().int().positive(),
	max: z.number().int().positive(),
	step: z.number().int().positive(),
});
export type PayoutTerms = z.infer<typeof payoutTermsSchema>;

export const payoutAmountIssue = (
	terms: PayoutTerms | null,
	money: { currency: string; amount: number },
) => {
	if (!terms || terms.currency !== money.currency) return "currency";
	if (money.amount < terms.min) return "min";
	if (money.amount > terms.max) return "max";
	if (money.amount % terms.step !== 0) return "step";
	return null;
};

export const payoutNeedsReview = (
	payout: Pick<
		PayoutDetail["payout"],
		"status" | "needsReconciliation" | "sendStatus" | "notices"
	>,
) =>
	payout.needsReconciliation ||
	(payout.status === "PENDING" && payout.sendStatus !== "not_sent") ||
	payout.sendStatus === "outcome_unknown" ||
	payout.notices.length > 0;

export const payoutCreateInputSchema = z.object({
	expectedPhoneNumber: z.string().trim().min(1).max(32),
	customerId: customerIdSchema,
	amount: z.number().int().positive().max(PAYOUT_AMOUNT_MAX),
	currency: publishedCurrencySchema,
	account: z.string().trim().min(1).optional(),
	fromBalance: z.boolean().optional(),
	description: z
		.string()
		.trim()
		.min(PAYOUT_DESCRIPTION_MIN)
		.max(PAYOUT_DESCRIPTION_MAX)
		.optional(),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type PayoutCreateInput = z.input<typeof payoutCreateInputSchema>;

const accountBalanceAppSchema = z.string().min(1);
export type AccountBalanceApp = z.infer<typeof accountBalanceAppSchema>;
export const balanceInputSchema = z.strictObject({
	app: accountBalanceAppSchema.optional(),
});
export const accountBalanceSnapshotSchema = z.object({
	app: accountBalanceAppSchema,
	readAt: z.iso.datetime().nullable(),
	completedAt: z.iso.datetime().nullable(),
	accounts: z.array(
		z.object({
			name: z.string().trim().min(1),
			currency: publishedCurrencySchema,
			available: z.number().int(),
		}),
	),
});
export type AccountBalanceSnapshot = z.infer<
	typeof accountBalanceSnapshotSchema
>;

export const accountBalanceRequestedSchema = z.object({
	requestedAt: z.iso.datetime(),
});
export type AccountBalanceRequested = z.infer<
	typeof accountBalanceRequestedSchema
>;

export const invoiceCreateInputSchema = invoiceCreateRequestSchema;
export type InvoiceCreateInput = z.infer<typeof invoiceCreateInputSchema>;
export type InvoiceCreateInputDraft = z.input<typeof invoiceCreateInputSchema>;

export const invoiceUpdateInputSchema = invoiceUpdateRequestSchema;
export type InvoiceUpdateInput = z.infer<typeof invoiceUpdateInputSchema>;

const { invoice_id: _invoiceId, ...invoiceLineCreateShape } =
	invoiceItemCreateSchema.shape;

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

export const invoiceLineDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type InvoiceLineDeleted = z.infer<typeof invoiceLineDeletedSchema>;

export const subscriptionPlanSchema = z
	.object({
		productName: z.string(),
		unitAmount: z.number().int().nullable(),
		quantity: z.number().int().default(1),
		billedQuantity: z.number().int().nonnegative().optional(),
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

export const subscriptionFullSchema = subscriptionSummarySchema.extend({
	trialStart: z.string().nullable(),
	endedAt: z.string().nullable(),
	pausedAt: z.string().nullable(),
	resumesAt: z.string().nullable(),
	billingTimeZone: z.string(),
	billingCycleAnchor: z.string().nullable(),
	daysUntilDue: z.number().int().nullable(),
	billingThresholdAmountGte: z.number().int().positive().nullable(),
});
export type SubscriptionFull = z.infer<typeof subscriptionFullSchema>;

export const seatSummarySchema = z.object({
	id: z.string(),
	externalSeatId: z.string(),
	assignedAt: z.string(),
});
export type SeatSummary = z.infer<typeof seatSummarySchema>;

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
	billedQuantity: z.number().int().nonnegative().nullable().optional(),
	seats: z.object({
		assigned: z.number().int(),
		list: z.array(seatSummarySchema),
	}),
});
export type SubscriptionItem = z.infer<typeof subscriptionItemSchema>;

export const subscriptionPastDueSchema = z.object({
	invoiceId: z.string(),
	invoiceNumber: z.string(),
	collection: invoiceCollectionSchema,
});
export type SubscriptionPastDue = z.infer<typeof subscriptionPastDueSchema>;

export const pendingSubscriptionChangeSchema = z.object({
	scheduleId: z.string(),
	nextPhaseAt: z.string(),
	phases: z.array(
		z.object({
			startsAt: z.string(),
			items: z.array(
				z.object({
					priceId: z.string(),
					productName: z.string(),
					quantity: z.number().int(),
				}),
			),
		}),
	),
});
export type PendingSubscriptionChange = z.infer<
	typeof pendingSubscriptionChangeSchema
>;

export const subscriptionCancelChangeInputSchema = z.object({
	scheduleId: z.string().startsWith("ss_"),
});
export type SubscriptionCancelChangeInput = z.infer<
	typeof subscriptionCancelChangeInputSchema
>;

export const subscriptionPaymentMethodSchema = z.object({
	id: z.string(),
	phoneNumber: z.string(),
	isDefault: z.boolean(),
	deleted: z.boolean(),
});
export type SubscriptionPaymentMethod = z.infer<
	typeof subscriptionPaymentMethodSchema
>;

export const subscriptionMeterUsageSchema = z.object({
	itemId: z.string(),
	productName: z.string(),
	meterId: z.string(),
	meterName: z.string(),
	aggregation: z.string(),
	aggregationProperty: z.string().nullable(),
	eventCount: z.number().int(),
	value: z.number().nullable(),
	periodStart: z.string(),
	periodEnd: z.string(),
});
export type SubscriptionMeterUsage = z.infer<
	typeof subscriptionMeterUsageSchema
>;

export const subscriptionUpcomingInvoiceSchema = z.object({
	at: z.string(),
	reason: z.enum(["renewal", "trial_end"]),
	currency: z.string(),
	total: z.number().int().nullable(),
	lines: z.array(
		z.object({
			itemId: z.string(),
			description: z.string(),
			quantity: z.number().int(),
			unitAmount: z.number().int().nullable(),
			amount: z.number().int().nullable(),
			metered: z.boolean(),
		}),
	),
});
export type SubscriptionUpcomingInvoice = z.infer<
	typeof subscriptionUpcomingInvoiceSchema
>;

export const subscriptionDetailSchema = z.object({
	subscription: subscriptionFullSchema,
	items: z.array(subscriptionItemSchema),
	pendingChange: pendingSubscriptionChangeSchema.nullable(),
	invoices: z.array(invoiceSummarySchema),
	paymentIntents: z.array(paymentIntentSummarySchema),
	timeline: z.array(eventSummarySchema),
	pastDue: subscriptionPastDueSchema.nullable().default(null),
	balanceCredit: z
		.object({
			id: z.string(),
			amount: z.number().int(),
			currency: z.string(),
			createdAt: z.string(),
		})
		.nullable(),
	metadata: z.unknown().default(null),
	updatedAt: z.string().nullable().default(null),
	testClock: testClockRefSchema.nullable().default(null),
	raw: z.unknown().default(null),
	discounts: z.array(discountSummarySchema).default([]),
	paymentMethod: subscriptionPaymentMethodSchema.nullable().default(null),
	usage: z.array(subscriptionMeterUsageSchema).default([]),
	benefitGrants: z.array(benefitGrantSummarySchema).default([]),
	upcomingInvoice: subscriptionUpcomingInvoiceSchema.nullable().default(null),
});
export type SubscriptionDetail = z.infer<typeof subscriptionDetailSchema>;

export const subscriptionListRowSchema = subscriptionSummarySchema.extend({
	latestInvoice: z
		.object({
			id: z.string(),
			number: z.string().nullable(),
			status: invoiceStatusSchema,
		})
		.nullable(),
	testClock: testClockRefSchema.nullable(),
});
export type SubscriptionListRow = z.infer<typeof subscriptionListRowSchema>;

export const subscriptionListSchema = z.object({
	data: z.array(subscriptionListRowSchema),
	hasMore: z.boolean(),
});
export type SubscriptionList = z.infer<typeof subscriptionListSchema>;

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
		status: anyOf(subscriptionStatusSchema),
		customer: customerIdSchema.optional(),
		search: z.string().trim().min(1).max(100).optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type SubscriptionListQuery = z.infer<typeof subscriptionListQuerySchema>;
export type SubscriptionListQueryInput = z.input<
	typeof subscriptionListQuerySchema
>;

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
	appendEach(params, "status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.search !== undefined && query.search.trim() !== "") {
		params.set("search", query.search);
	}
	setOrder(params, query.order);
	return params.toString();
};

export const decodeSubscriptionListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<SubscriptionListQuery> => {
	const limit = params.get("limit");
	return subscriptionListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: getEach(params, "status"),
		customer: params.get("customer") ?? undefined,
		search: params.get("search") ?? undefined,
		order: getOrder(params),
	});
};

export const subscriptionCancelInputSchema = z.object({
	atPeriodEnd: z.boolean(),
	prorate: z.boolean(),
	refund: z.boolean().optional(),
});
export type SubscriptionCancelInput = z.infer<
	typeof subscriptionCancelInputSchema
>;

export const subscriptionPauseInputSchema = z.object({
	invoices: z.enum(["draft", "void", "uncollectible"]),
});
export type SubscriptionPauseInput = z.infer<
	typeof subscriptionPauseInputSchema
>;

export const subscriptionBillingThresholdInputSchema = z.object({
	amountGte: z.number().int().positive().nullable(),
});
export type SubscriptionBillingThresholdInput = z.infer<
	typeof subscriptionBillingThresholdInputSchema
>;

export const subscriptionResumeInputSchema = z.object({
	billRestOfPeriod: z.boolean(),
});
export type SubscriptionResumeInput = z.infer<
	typeof subscriptionResumeInputSchema
>;

export const subscriptionCreditSchema = z.object({
	invoiceId: invoiceIdSchema,
	invoiceNumber: z.string().nullable(),
	amount: z.number().int(),
	currency: z.string(),
});
export type SubscriptionCredit = z.infer<typeof subscriptionCreditSchema>;

export const subscriptionRefundSchema = z.object({
	amount: z.number().int(),
	currency: z.string(),
	refundIds: z.array(z.string()),
});
export type SubscriptionRefund = z.infer<typeof subscriptionRefundSchema>;

export const subscriptionCancelResultSchema = z.object({
	subscription: subscriptionSummarySchema,
	credit: subscriptionCreditSchema.nullable(),
	refund: subscriptionRefundSchema.nullable().optional(),
});
export type SubscriptionCancelResult = z.infer<
	typeof subscriptionCancelResultSchema
>;

export const checkoutSessionIdSchema = z
	.string()
	.regex(
		/^cs_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a checkout session id of the form cs_<uuid>",
	);

export const checkoutSessionStatusSchema = z.enum([
	"OPEN",
	"COMPLETE",
	"EXPIRED",
]);
export type CheckoutSessionStatus = z.infer<typeof checkoutSessionStatusSchema>;

export const checkoutSessionModeSchema = z.enum(["PAYMENT", "SUBSCRIPTION"]);
export type CheckoutSessionMode = z.infer<typeof checkoutSessionModeSchema>;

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
	paymentLinkId: z.string().nullable(),
	metadata: z.unknown(),
	items: z.array(
		z.object({ productName: z.string(), quantity: z.number().int() }),
	),
});
export type CheckoutSessionSummary = z.infer<
	typeof checkoutSessionSummarySchema
>;

export const checkoutSessionLineItemSchema = z.object({
	priceId: z.string(),
	productId: z.string(),
	productName: z.string(),
	unitAmount: z.number().int().nullable(),
	currency: z.string(),
	quantity: z.number().int(),
	amount: z.number().int(),
});
export type CheckoutSessionLineItem = z.infer<
	typeof checkoutSessionLineItemSchema
>;

export const checkoutSessionDiscountSchema = z.object({
	id: z.string(),
	code: z.string().nullable(),
});
export type CheckoutSessionDiscount = z.infer<
	typeof checkoutSessionDiscountSchema
>;

export const checkoutSessionTotalsSchema = z.object({
	subtotal: z.number().int(),
	discount: z.number().int().nullable(),
	tax: z.number().int().nullable(),
	total: z.number().int().nullable(),
	currency: z.string(),
	fromInvoice: z.boolean(),
});
export type CheckoutSessionTotals = z.infer<typeof checkoutSessionTotalsSchema>;

export const checkoutSessionDetailSchema = z.object({
	session: checkoutSessionSummarySchema,
	successPath: z.string().nullable(),
	cancelPath: z.string().nullable(),
	successUrl: z.string().nullable().default(null),
	cancelUrl: z.string().nullable().default(null),
	metadata: z.unknown(),
	lineItems: z.array(checkoutSessionLineItemSchema),
	paymentIntent: paymentIntentSummarySchema.nullable(),
	discount: checkoutSessionDiscountSchema.nullable(),
	paymentLinkId: z.string().nullable(),
	timeline: z.array(eventSummarySchema),
	totals: checkoutSessionTotalsSchema.nullable().default(null),
	invoice: z
		.object({
			id: z.string(),
			number: z.string().nullable(),
			status: z.string(),
		})
		.nullable()
		.default(null),
	testClock: testClockRefSchema.nullable().default(null),
	raw: z.unknown().default(null),
});
export type CheckoutSessionDetail = z.infer<typeof checkoutSessionDetailSchema>;

export const checkoutSessionListSchema = z.object({
	data: z.array(checkoutSessionSummarySchema),
	hasMore: z.boolean(),
});
export type CheckoutSessionList = z.infer<typeof checkoutSessionListSchema>;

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
		status: anyOf(checkoutSessionStatusSchema),
		customer: customerIdSchema.optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type CheckoutSessionListQuery = z.infer<
	typeof checkoutSessionListQuerySchema
>;
export type CheckoutSessionListQueryInput = z.input<
	typeof checkoutSessionListQuerySchema
>;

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
	appendEach(params, "status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	setOrder(params, query.order);
	return params.toString();
};

export const decodeCheckoutSessionListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<CheckoutSessionListQuery> => {
	const limit = params.get("limit");
	return checkoutSessionListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: getEach(params, "status"),
		customer: params.get("customer") ?? undefined,
		order: getOrder(params),
	});
};

const checkoutBaseUrl = z
	.string()
	.trim()
	.regex(/^https?:\/\/[^/\\\s?#@]+(?:[/?#][^\\\s]*)?$/iu)
	.pipe(z.url({ protocol: /^https?$/ }));

export const checkoutSessionCreateInputSchema = z.object({
	customerId: customerIdSchema,
	lineItems: z
		.array(
			z.object({
				priceId: priceIdSchema,
				quantity:
					checkoutSessionLineItemCreateRequestSchema.shape.quantity.unwrap(),
			}),
		)
		.min(1)
		.max(MAX_CHECKOUT_SESSION_LINE_ITEMS),
	successPath: CheckoutSessionCreateRequestSchema.shape.success_url,
	cancelPath: CheckoutSessionCreateRequestSchema.shape.cancel_url,
	linkBaseUrl: checkoutBaseUrl.optional(),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type CheckoutSessionCreateInput = z.input<
	typeof checkoutSessionCreateInputSchema
>;

export const paymentLinkIdSchema = z
	.string()
	.regex(
		/^plink_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a payment link id of the form plink_<uuid>",
	);

export const paymentLinkLineItemSchema = z.object({
	priceId: z.string(),
	productName: z.string(),
	unitAmount: z.number().int(),
	currency: z.string(),
	quantity: z.number().int(),
});
export type PaymentLinkLineItem = z.infer<typeof paymentLinkLineItemSchema>;

export const paymentLinkSummarySchema = z.object({
	id: paymentLinkIdSchema,
	url: z.string(),
	mode: checkoutSessionModeSchema,
	active: z.boolean(),
	allowPromotionCodes: z.boolean(),
	lineItems: z.array(paymentLinkLineItemSchema),
	amount: z.number().int(),
	currency: z.string().nullable(),
	createdAt: z.string(),
});
export type PaymentLinkSummary = z.infer<typeof paymentLinkSummarySchema>;
export const paymentLinkListRowSchema = paymentLinkSummarySchema.extend({
	sessionCount: z.number().int(),
	completedSessionCount: z.number().int(),
});
export type PaymentLinkListRow = z.infer<typeof paymentLinkListRowSchema>;

export const paymentLinkListSchema = z.object({
	data: z.array(paymentLinkListRowSchema),
	hasMore: z.boolean(),
});
export type PaymentLinkList = z.infer<typeof paymentLinkListSchema>;

export const paymentLinkListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: paymentLinkIdSchema.optional(),
		endingBefore: paymentLinkIdSchema.optional(),
		active: z.boolean().optional(),
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

export type PaymentLinkListQuery = z.infer<typeof paymentLinkListQuerySchema>;
export type PaymentLinkListQueryInput = z.input<
	typeof paymentLinkListQuerySchema
>;

export const encodePaymentLinkListQuery = (
	query: PaymentLinkListQueryInput,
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
	setOrder(params, query.order);
	return params.toString();
};

export const decodePaymentLinkListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<PaymentLinkListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return paymentLinkListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		order: getOrder(params),
	});
};

const isoInstantSchema = z.iso.datetime({ offset: true });

export const meterAggregationSchema = z.enum([
	"COUNT",
	"UNIQUE_COUNT",
	"SUM",
	"MAX",
	"MIN",
	"AVG",
	"LAST_DURING_PERIOD",
	"LAST_EVER",
]);
export type MeterAggregation = z.infer<typeof meterAggregationSchema>;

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
		order: listOrderField,
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type MeterListQuery = z.infer<typeof meterListQuerySchema>;
export type MeterListQueryInput = z.input<typeof meterListQuerySchema>;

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
	setOrder(params, query.order);
	return params.toString();
};

export const decodeMeterListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<MeterListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return meterListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		eventName: params.get("event_name") ?? undefined,
		order: getOrder(params),
	});
};

export const usageEventIdSchema = z
	.string()
	.regex(
		/^uev_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a usage event id of the form uev_<uuid>",
	);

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

export const usageEventStatusSchema = z.enum([
	"accepted",
	"canceled",
	"no_meter",
	"unknown_customer",
]);
export type UsageEventStatus = z.infer<typeof usageEventStatusSchema>;

export const usageEventRowSchema = usageEventSummarySchema.extend({
	idempotencyKey: z.string(),
	status: usageEventStatusSchema,
	meters: z.array(
		z.object({ id: z.string(), name: z.string(), active: z.boolean() }),
	),
});
export type UsageEventRow = z.infer<typeof usageEventRowSchema>;

export const usageEventListSchema = z.object({
	data: z.array(usageEventRowSchema),
	hasMore: z.boolean(),
});
export type UsageEventList = z.infer<typeof usageEventListSchema>;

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
		order: listOrderField,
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
	setOrder(params, query.order);
	return params.toString();
};

export const decodeUsageEventListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<UsageEventListQuery> => {
	const limit = params.get("limit");
	return usageEventListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		eventName: params.get("event_name") ?? undefined,
		from: params.get("from") ?? undefined,
		to: params.get("to") ?? undefined,
		order: getOrder(params),
	});
};

export const METER_EVENT_SCAN = 500;

export const meterEventStatusSchema = z.enum([
	"counted",
	"filtered_out",
	"unknown_customer",
	"canceled",
]);
export type MeterEventStatus = z.infer<typeof meterEventStatusSchema>;

export const meterEventSchema = usageEventSummarySchema.extend({
	status: meterEventStatusSchema,
});
export type MeterEvent = z.infer<typeof meterEventSchema>;

export const meterDetailSchema = z.object({
	meter: meterSummarySchema,
	filter: z.unknown(),
	updatedAt: z.string().nullable(),
	prices: z.array(priceListRowSchema),
	recentEvents: z.array(meterEventSchema),
	rejectedEvents: z.array(meterEventSchema),
	rejectedCount: z.number().int(),
	scannedCount: z.number().int(),
});
export type MeterDetail = z.infer<typeof meterDetailSchema>;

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

export const encodeMeterUsageQuery = (query: MeterUsageQuery): string =>
	new URLSearchParams({
		customer: query.customer,
		start: query.start,
		end: query.end,
	}).toString();

export const decodeMeterUsageQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<MeterUsageQuery> =>
	meterUsageQuerySchema.safeParse({
		customer: params.get("customer") ?? undefined,
		start: params.get("start") ?? undefined,
		end: params.get("end") ?? undefined,
	});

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

export const meterUpdateInputSchema = z
	.strictObject({
		name: z.string().trim().min(1).max(255).optional(),
		active: z.boolean().optional(),
	})
	.refine((input) => input.name !== undefined || input.active !== undefined, {
		message: "Send a name, the active flag or both",
	});
export type MeterUpdateInput = z.input<typeof meterUpdateInputSchema>;

export const usageEventCreateInputSchema = z.object({
	customerId: customerIdSchema,
	eventName: z.string().trim().min(1).max(255),
	properties: z.record(z.string().min(1), z.union([z.string(), z.number()])),
	timestamp: isoInstantSchema.optional(),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type UsageEventCreateInput = z.input<typeof usageEventCreateInputSchema>;

export const testClockStatusSchema = z.enum(["READY", "ADVANCING", "FAILED"]);
export type TestClockStatus = z.infer<typeof testClockStatusSchema>;

export const TEST_CLOCK_ADVANCING_REASON = "This test clock is advancing";

export const testClockFailureSchema = z.object({
	code: z.string(),
	message: z.string(),
	context: z.record(z.string(), z.unknown()),
});
export type TestClockFailure = z.infer<typeof testClockFailureSchema>;

export const testClockSummarySchema = z.object({
	id: z.string(),
	name: z.string(),
	frozenTime: z.string(),
	status: testClockStatusSchema,
	advanceTarget: z.string().nullable(),
	failure: testClockFailureSchema.nullable(),
	createdAt: z.string(),
});
export type TestClockSummary = z.infer<typeof testClockSummarySchema>;

export const testClockNextEventSchema = z.object({
	kind: z.enum(["renewal", "trial_end"]),
	at: z.string(),
});
export type TestClockNextEvent = z.infer<typeof testClockNextEventSchema>;

export const testClockListRowSchema = testClockSummarySchema.extend({
	customerCount: z.number().int(),
	subscriptionCount: z.number().int(),
	nextEvent: testClockNextEventSchema.nullable(),
});
export type TestClockListRow = z.infer<typeof testClockListRowSchema>;

export const testClockListSchema = z.object({
	data: z.array(testClockListRowSchema),
	hasMore: z.boolean(),
});
export type TestClockList = z.infer<typeof testClockListSchema>;

export const testClockListQuerySchema = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(DOMAIN_LIST_LIMIT_MAX)
		.default(DOMAIN_LIST_LIMIT_MAX),
	startingAfter: z.string().min(1).optional(),
});
export type TestClockListQuery = z.infer<typeof testClockListQuerySchema>;
export type TestClockListQueryInput = z.input<typeof testClockListQuerySchema>;

export const encodeTestClockListQuery = (
	query: TestClockListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	return params.toString();
};

export const decodeTestClockListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<TestClockListQuery> => {
	const limit = params.get("limit");
	return testClockListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
	});
};

export const testClockAdvanceRecordSchema = z.object({
	id: z.string(),
	startedAt: z.string(),
	from: z.string(),
	to: z.string(),
	outcome: z.enum(["ready", "failed", "advancing"]),
	finishedAt: z.string().nullable(),
	reachedTime: z.string().nullable(),
	caused: z.array(z.object({ type: z.string(), count: z.number().int() })),
});
export type TestClockAdvanceRecord = z.infer<
	typeof testClockAdvanceRecordSchema
>;

export const testClockSubscriptionSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	status: z.string(),
	currentPeriodEnd: z.string().nullable(),
	trialEnd: z.string().nullable(),
});
export type TestClockSubscription = z.infer<typeof testClockSubscriptionSchema>;

export const testClockUpcomingSchema = z.object({
	kind: z.enum(["renewal", "trial_end"]),
	at: z.string(),
	subscriptionId: z.string(),
	customerId: z.string(),
});
export type TestClockUpcoming = z.infer<typeof testClockUpcomingSchema>;

export const testClockDetailSchema = z.object({
	clock: testClockSummarySchema,
	customers: z.array(customerSummarySchema),
	timeline: z.array(eventSummarySchema),
	subscriptions: z.array(testClockSubscriptionSchema).default([]),
	advances: z.array(testClockAdvanceRecordSchema).default([]),
	upcoming: z.array(testClockUpcomingSchema).default([]),
});
export type TestClockDetail = z.infer<typeof testClockDetailSchema>;

export const testClockCreateInputSchema = z.object({
	name: z.string().trim().min(1).max(100),
	frozenTime: isoInstantSchema,
});
export type TestClockCreateInput = z.input<typeof testClockCreateInputSchema>;

export const testClockAdvanceInputSchema = z.object({
	to: isoInstantSchema,
});
export type TestClockAdvanceInput = z.input<typeof testClockAdvanceInputSchema>;

export const paymentAttemptIdSchema = z
	.string()
	.regex(
		/^pat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a payment attempt id of the form pat_<uuid>",
	);

export const receiptCreditInputSchema = z.object({
	customerId: customerIdSchema,
	invoiceId: invoiceIdSchema.optional(),
});
export type ReceiptCreditInput = z.input<typeof receiptCreditInputSchema>;

export const receiptResolveInputSchema = z
	.object({
		actor: operatorActorSchema,
		action: receiptResolutionActionSchema,
		note: z.string().trim().min(1, "A resolution note is required").max(1000),
		paymentAttemptId: paymentAttemptIdSchema.optional(),
		customerId: customerIdSchema.optional(),
		invoiceId: invoiceIdSchema.optional(),
		overrideScreening: z.boolean().optional(),
		confirmCompetingHints: z.boolean().optional(),
		transferPredatesAttempt: z.boolean().optional(),
		idempotencyKey: z.string().trim().min(1).max(255),
	})
	.superRefine((data, ctx) => {
		if (data.action === "apply_to_attempt" && !data.paymentAttemptId) {
			ctx.addIssue({
				code: "custom",
				path: ["paymentAttemptId"],
				message: "Select a payment attempt to apply this receipt to",
			});
		}
		if (data.action === "credit_customer" && !data.customerId) {
			ctx.addIssue({
				code: "custom",
				path: ["customerId"],
				message: "Select a customer to credit",
			});
		}
	});
export type ReceiptResolveInput = z.input<typeof receiptResolveInputSchema>;

export const receiptReassignCreditInputSchema = z.object({
	actor: operatorActorSchema,
	note: z.string().trim().min(1, "A reassignment note is required").max(1000),
	customerId: customerIdSchema,
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type ReceiptReassignCreditInput = z.input<
	typeof receiptReassignCreditInputSchema
>;

export const testClockDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type TestClockDeleted = z.infer<typeof testClockDeletedSchema>;

export const providerReasonSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("missing_variable"),
		variable: z.string(),
		alternatives: z.array(z.string()).optional(),
	}),
	z.object({
		kind: z.literal("invalid_variable"),
		variable: z.string(),
		code: z.string(),
		fix: z.string(),
	}),
	z.object({
		kind: z.literal("missing_package"),
		package: z.string(),
		install: z.object({
			npm: z.string(),
			pnpm: z.string(),
			yarn: z.string(),
			bun: z.string(),
		}),
	}),
	z.object({
		kind: z.literal("package_load_failed"),
		package: z.string(),
		errorClass: z.string(),
	}),
	z.object({ kind: z.literal("test_network_on_live_instance") }),
	z.object({
		kind: z.literal("instance_mode_changed"),
		stored: z.enum(["live", "test"]),
	}),
	z.object({ kind: z.literal("receiving_account_changed") }),
]);
export type ProviderReason = z.infer<typeof providerReasonSchema>;

export const networkStateSchema = z.enum([
	"unset",
	"mode_blocked",
	"incomplete",
	"invalid",
	"peer_missing",
	"account_pending",
	"active",
]);
export type NetworkState = z.infer<typeof networkStateSchema>;

export const networkReportSchema = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	mode: z.enum(["live", "test"]),
	channels: z.array(z.string()).optional(),
	testClockPorts: z
		.array(z.enum(["collect", "observe", "refund", "payout"]))
		.optional(),
	canSavePhone: z.boolean(),
	assets: z.array(z.string()),
	state: networkStateSchema,
	ports: z.array(z.enum(["collect", "refund", "payout", "observe"])),
	reasons: z.array(providerReasonSchema),
	warnings: z.array(providerReasonSchema),
});
export type NetworkReport = z.infer<typeof networkReportSchema>;

const callbackRoute = z.object({
	delivery: z.enum(["queue", "forward", "validation", "return"]).optional(),
	name: z.string().min(1),
	method: z.enum(["GET", "POST"]),
});
export const providerCallbackRouteSchema = z.discriminatedUnion("automatic", [
	callbackRoute.extend({ automatic: z.literal(true) }),
	callbackRoute.extend({
		automatic: z.undefined().optional(),
		url: z
			.string()
			.regex(/^https?:\/\/[^@?#\\\s]+$/)
			.pipe(z.url()),
	}),
]);
export type ProviderCallbackRoute = z.infer<typeof providerCallbackRouteSchema>;

export const providerReportEntrySchema = z.object({
	testClockOnly: z.literal(true).optional(),
	key: z.string(),
	name: z.string(),
	adapterId: z.string(),
	status: z.enum(["active", "inactive"]),
	callbacks: z.array(providerCallbackRouteSchema).optional(),
	packages: z.array(
		z.object({
			name: z.string(),
			range: z.string(),
			loaded: z.boolean(),
		}),
	),
	networks: z.array(networkReportSchema),
});
export type ProviderReportEntry = z.infer<typeof providerReportEntrySchema>;

const payoutChoices = z
	.union([z.array(payoutTermsSchema), payoutTermsSchema.nullable()])
	.transform((value) => (Array.isArray(value) ? value : value ? [value] : []));

const balanceApp = z.object({
	provider: z.string().min(1),
	app: accountBalanceAppSchema.optional(),
});
export type BalanceApp = z.infer<typeof balanceApp>;

export const providersReportSchema = z.object({
	balanceApps: z.array(balanceApp).optional(),
	balanceProvider: z.string().min(1).nullable().optional(),
	payouts: z
		.object({
			regular: payoutChoices,
			testClock: payoutChoices,
		})
		.optional(),
	mode: z.enum(["live", "test", "none"]),
	storedMode: z.enum(["live", "test"]).nullable(),
	currencies: z.array(z.string()),
	providers: z.array(providerReportEntrySchema),
});
export type ProvidersReportView = z.infer<typeof providersReportSchema>;

export const phoneNetworks = (
	report: ProvidersReportView,
	testClock = false,
) => {
	const networks = report.providers.flatMap((provider) =>
		provider.networks
			.filter((network) =>
				testClock
					? network.testClockPorts?.includes("collect")
					: network.canSavePhone,
			)
			.map((network) => ({
				provider: provider.adapterId,
				id: network.id,
				slug: network.slug,
				name: network.name,
			})),
	);
	const names = Map.groupBy(networks, (network) => network.name);
	return networks.map((network) =>
		(names.get(network.name)?.length ?? 0) > 1
			? { ...network, name: `${network.name} (${network.provider})` }
			: network,
	);
};

export const x402PaymentIdSchema = z
	.string()
	.regex(
		/^x402_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected an x402 payment id of the form x402_<uuid>",
	);

export const x402PaymentStatusSchema = z.enum(X402_PAYMENT_STATES);
export type X402PaymentStatus = z.infer<typeof x402PaymentStatusSchema>;

export const x402PaymentSummarySchema = z.object({
	id: z.string(),
	paymentIntentId: z.string(),
	status: x402PaymentStatusSchema,
	network: z.string(),
	networkName: z.string(),
	resourceUrl: z.string(),
	method: z.string(),
	payer: z.string(),
	amount: z.number().int(),
	currency: z.string(),
	transaction: z.string().nullable(),
	transactionUrl: z.string().nullable(),
	agentIdentityId: z.string().nullable(),
	customerId: z.string().nullable(),
	deliveredAt: z.string().nullable(),
	keptAt: z.string().nullable(),
	createdAt: z.string(),
});
export type X402PaymentSummary = z.infer<typeof x402PaymentSummarySchema>;

export const x402PaymentListSchema = z.object({
	data: z.array(x402PaymentSummarySchema),
	hasMore: z.boolean(),
});
export type X402PaymentList = z.infer<typeof x402PaymentListSchema>;

export const x402PaymentDetailSchema = z.object({
	payment: x402PaymentSummarySchema,
});
export type X402PaymentDetail = z.infer<typeof x402PaymentDetailSchema>;

export const x402PaymentListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: x402PaymentIdSchema.optional(),
		endingBefore: x402PaymentIdSchema.optional(),
		status: x402PaymentStatusSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
export type X402PaymentListQuery = z.infer<typeof x402PaymentListQuerySchema>;
export type X402PaymentListQueryInput = z.input<
	typeof x402PaymentListQuerySchema
>;

export const encodeX402PaymentListQuery = (
	query: X402PaymentListQueryInput,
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
	return params.toString();
};

export const decodeX402PaymentListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<X402PaymentListQuery> => {
	const limit = params.get("limit");
	return x402PaymentListQuerySchema.safeParse({
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: params.get("status") ?? undefined,
	});
};

export const X402_KEEP_NOTE_MAX = 1000;

export const x402PaymentKeepInputSchema = z.object({
	actor: operatorActorSchema,
	note: z
		.string()
		.trim()
		.min(1, "Enter why the payment is kept")
		.max(X402_KEEP_NOTE_MAX, `Enter at most ${X402_KEEP_NOTE_MAX} characters`),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type X402PaymentKeepInput = z.input<typeof x402PaymentKeepInputSchema>;
export type X402PaymentKeep = z.output<typeof x402PaymentKeepInputSchema>;

export const facetResourceSchema = z.enum([
	"invoices",
	"subscriptions",
	"payment_intents",
	"transactions",
	"credit_notes",
	"payouts",
	"payment_methods",
	"benefits",
	"benefit_grants",
	"webhook_deliveries",
	"checkout_sessions",
	"prices",
]);
export type FacetResource = z.infer<typeof facetResourceSchema>;

export const FACET_VALUES = {
	invoices: { status: invoiceStatusSchema.options },
	subscriptions: { status: subscriptionStatusSchema.options },
	payment_intents: { status: paymentIntentStatusSchema.options },
	transactions: {
		status: transactionStatusSchema.options,
		type: transactionTypeSchema.options,
	},
	credit_notes: {
		status: creditNoteStatusSchema.options,
		outcome: creditNoteOutcomeSchema.options,
	},
	payouts: { status: payoutStatusSchema.options },
	payment_methods: { state: paymentMethodStateSchema.options },
	benefits: {
		type: benefitTypeSchema.options,
		state: benefitStateSchema.options,
	},
	benefit_grants: { status: benefitGrantStatusSchema.options },
	webhook_deliveries: { status: deliveryStatusSchema.options },
	checkout_sessions: { status: checkoutSessionStatusSchema.options },
	prices: {
		status: priceStatusSchema.options,
		type: priceTypeSchema.options,
		model: pricingModelSchema.options,
	},
} as const satisfies Record<
	FacetResource,
	Readonly<Record<string, readonly string[]>>
>;

export type FacetField<R extends FacetResource> = Extract<
	keyof (typeof FACET_VALUES)[R],
	string
>;

export const facetQuerySchema = z
	.object({ resource: facetResourceSchema, field: z.string().min(1) })
	.refine((query) => Object.hasOwn(FACET_VALUES[query.resource], query.field), {
		message: "the field has no facet counts for this resource",
		path: ["field"],
	});
export type FacetQuery = z.infer<typeof facetQuerySchema>;

export const decodeFacetQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<FacetQuery> =>
	facetQuerySchema.safeParse({
		resource: params.get("resource") ?? undefined,
		field: params.get("field") ?? undefined,
	});

export const facetCountsSchema = z.object({
	resource: facetResourceSchema,
	field: z.string(),
	counts: z.record(z.string(), z.number().int()),
});
export type FacetCounts = z.infer<typeof facetCountsSchema>;

export const domainOpSchema = z.enum([
	"overview.read",
	"money.read",
	"counts.read",
	"facets.read",
	"provider_report.get",
	"customers.list",
	"customers.get",
	"customers.create",
	"customers.update",
	"customers.delete",
	"customers.state",
	"customers.balance_transactions.list",
	"customers.balance_transactions.create",
	"payment_intents.list",
	"payment_intents.get",
	"transactions.list",
	"transactions.get",
	"receipts.list",
	"receipts.get",
	"refunds.get",
	"refunds.create",
	"refunds.process",
	"refunds.cancel",
	"refunds.attach",
	"search.correlation",
	"receipts.credit",
	"receipts.resolve",
	"receipts.reassign_credit",
	"payment_methods.list",
	"payment_methods.get",
	"payment_methods.create",
	"payment_methods.update",
	"payment_methods.attach",
	"payment_methods.detach",
	"payment_methods.make_default",
	"payment_methods.delete",
	"benefits.list",
	"benefits.get",
	"benefits.create",
	"benefits.update",
	"benefits.delete",
	"benefits.attach_product",
	"benefits.detach_product",
	"benefits.github_repositories",
	"benefit_grants.list",
	"benefit_grants.get",
	"events.list",
	"events.get",
	"webhook_endpoints.list",
	"webhook_endpoints.get",
	"webhook_deliveries.list",
	"webhook_deliveries.get",
	"webhook_endpoints.enable",
	"webhook_endpoints.rotate_secret",
	"webhook_endpoints.reveal_secret",
	"webhook_endpoints.send_test",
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
	"invoices.email_deliveries",
	"invoices.create",
	"invoices.update",
	"invoices.finalize",
	"invoices.void",
	"invoices.mark_uncollectible",
	"invoices.pdf",
	"invoice_lines.create",
	"invoice_lines.update",
	"invoice_lines.delete",
	"credit_notes.list",
	"credit_notes.retrieve",
	"credit_notes.create",
	"credit_notes.void",
	"credit_notes.pdf",
	"payouts.balance",
	"payouts.request_balance",
	"payouts.list",
	"payouts.retrieve",
	"payouts.create",
	"payouts.process",
	"payouts.cancel",
	"x402_payments.list",
	"x402_payments.retrieve",
	"x402_payments.keep",
	"subscriptions.list",
	"subscriptions.get",
	"subscriptions.cancel",
	"subscriptions.keep",
	"subscriptions.pause",
	"subscriptions.resume",
	"subscriptions.cancel_change",
	"subscriptions.billing_threshold",
	"checkout_sessions.list",
	"checkout_sessions.get",
	"checkout_sessions.create",
	"checkout_sessions.expire",
	"payment_links.list",
	"test_clocks.list",
	"test_clocks.retrieve",
	"test_clocks.create",
	"test_clocks.advance",
	"test_clocks.delete",
]);
export type DomainOp = z.infer<typeof domainOpSchema>;
