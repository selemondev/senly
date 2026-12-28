import {
	latestAccountBalanceResponseSchema,
	accountBalanceRequestResponseSchema,
} from "@senly/core/schemas";
import { TransformQuantityRound } from "@senly/shared";
import * as z from "zod";

import {
	customerBalanceTransactionCreateInputSchema,
	customerBalanceTransactionTypeSchema,
	benefitCreateInputSchema,
	benefitIdSchema,
	benefitProductAttachInputSchema,
	benefitTypeSchema,
	benefitUpdateInputSchema,
	checkoutSessionCreateInputSchema,
	checkoutSessionIdSchema,
	creditNoteCreateInputSchema,
	creditNoteIdSchema,
	customerCreateInputSchema,
	customerIdSchema,
	customerUpdateInputSchema,
	deliveryStatusSchema,
	deliveryTriggerSchema,
	discountCreateInputSchema,
	discountUpdateInputSchema,
	invoiceCreateInputSchema,
	invoiceIdSchema,
	receiptCreditInputSchema,
	receiptIdSchema,
	receiptReassignCreditInputSchema,
	receiptResolveInputSchema,
	meterCreateInputSchema,
	meterIdSchema,
	meterUpdateInputSchema,
	invoiceLineCreateInputSchema,
	invoiceLineIdSchema,
	invoiceLineUpdateInputSchema,
	invoiceUpdateInputSchema,
	paymentMethodAttachInputSchema,
	paymentMethodCreateInputSchema,
	paymentMethodIdSchema,
	paymentMethodUpdateInputSchema,
	accountBalanceSnapshotSchema,
	payoutCreateInputSchema,
	payoutAmountIssue,
	payoutNeedsReview,
	payoutIdSchema,
	priceCreateInputSchema,
	priceUpdateInputSchema,
	productCreateInputSchema,
	productIdSchema,
	productUpdateInputSchema,
	refundAllowsAttachTransaction,
	refundAttachTransactionInputSchema,
	allowsRefundMode,
	allowsRefundStep,
	refundCreateInputSchema,
	refundIdSchema,
	subscriptionCancelChangeInputSchema,
	subscriptionCancelInputSchema,
	subscriptionIdSchema,
	subscriptionPauseInputSchema,
	subscriptionResumeInputSchema,
	subscriptionBillingThresholdInputSchema,
	usageEventCreateInputSchema,
	TIERS_REFUSED_ARCHIVED,
	testClockAdvanceInputSchema,
	testClockCreateInputSchema,
	testClockStatusSchema,
	TIERS_REFUSED_UNARCHIVED,
	webhookEndpointIdSchema,
	webhookEndpointRotateSecretInputSchema,
} from "./contract";
import type {
	AccountBalanceApp,
	AccountBalanceRequested,
	AccountBalanceSnapshot,
	BenefitDeleted,
	BenefitDetail,
	CheckoutSessionSummary,
	CreditNoteDetail,
	CustomerBalanceTransaction,
	CustomerDeleted,
	CustomerState,
	CustomerStateBenefit,
	CustomerStateGrant,
	CustomerStateLimit,
	CustomerSummary,
	DeliverySummary,
	DiscountDeleted,
	DiscountSummary,
	DomainErrorCode,
	InvoiceLine,
	InvoiceLineDeleted,
	InvoiceSummary,
	MeterSummary,
	MeterUsage,
	MeterUsageQuery,
	PaymentMethodDeleted,
	PaymentMethodDetail,
	PayoutCreateInput,
	PayoutTerms,
	PayoutDetail,
	PriceArchived,
	PriceCreateResult,
	PriceSummary,
	ProductDeleted,
	ProductSummary,
	ProductUpdateInput,
	ReceiptDetail,
	ReceiptResolveInput,
	RefundDetail,
	RefundTarget,
	SubscriptionCancelResult,
	SubscriptionCredit,
	SubscriptionPauseInput,
	SubscriptionSummary,
	UsageEventSummary,
	TestClockDeleted,
	TestClockListQuery,
	TestClockStatus,
	TestClockSummary,
	TestClockFailure,
	WebhookEndpointFull,
	WebhookEndpointSecret,
	WebhookEndpointSecretRotation,
} from "./contract";
import {
	StudioDomainError,
	toBalanceDomainError,
	toBenefitDomainError,
	toCheckoutSessionDomainError,
	toCreditNoteDomainError,
	toCustomerDomainError,
	toDomainError,
	toInvoiceDomainError,
	toMeterDomainError,
	toPaymentMethodDomainError,
	toPayoutDomainError,
	toReceiptDomainError,
	toSubscriptionDomainError,
	toTestClockDeleteDomainError,
	toTestClockDomainError,
} from "./errors";
import { DomainFile } from "./file";
import {
	eventTypeFromPayload,
	toCustomerSummary,
	toDiscountSummary,
	toEndpointFull,
	benefitConfiguration,
	toInvoiceLine,
	toInvoiceSummary,
	toMeterSummary,
	toPriceSummary,
	toProductSummary,
	toSubscriptionSummary,
	toUsageEventSummary,
} from "./read";
import type {
	SdkCustomer,
	SdkDiscount,
	SdkInvoice,
	SdkInvoiceLine,
	SdkMeter,
	SdkPrice,
	SdkProduct,
	SdkUsageEvent,
	SdkWebhookEndpoint,
	UsageCustomer,
} from "./read";

type DomainQueryValue = string | number | boolean | Date | undefined;

// STRUCTURAL: foreign SDK endpoint callables return heterogeneous resource objects or Response, validated by each caller at the boundary.
export type DomainWriteCallable = (context: {
	body?: unknown;
	params?: Record<string, string>;
	headers?: Record<string, string>;
	query?: Record<string, DomainQueryValue>;
}) => Promise<unknown>;

// STRUCTURAL: wraps a foreign SDK endpoint invocation whose heterogeneous response is validated by the caller at the boundary.
type DomainWriteCall = () => Promise<unknown>;

type SdkIdentifiable = { id: string };

type DeletedResource = { id: string; deleted: true };

export type DomainWriteCallables = {
	customers: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
		state?: DomainWriteCallable;
		balanceTransactions?: {
			create: DomainWriteCallable;
		};
	};
	paymentReceipts?: {
		credit: DomainWriteCallable;
		resolve?: DomainWriteCallable;
		reassignCredit?: DomainWriteCallable;
	};
	creditNotes?: {
		create: DomainWriteCallable;
		void: DomainWriteCallable;
		pdf?: DomainWriteCallable;
	};
	payouts?: {
		create: DomainWriteCallable;
		process: DomainWriteCallable;
		cancel: DomainWriteCallable;
	};
	refunds?: {
		create: DomainWriteCallable;
		process: DomainWriteCallable;
		cancel: DomainWriteCallable;
	};
	x402Payments?: {
		list: DomainWriteCallable;
		retrieve: DomainWriteCallable;
		keep: DomainWriteCallable;
	};
	paymentIntents?: {
		externalReversals?: {
			create: DomainWriteCallable;
		};
	};
	accountBalance?: DomainWriteCallable;
	latestAccountBalance?: DomainWriteCallable;
	webhooks?: {
		update: DomainWriteCallable;
		rotateSecret?: DomainWriteCallable;
		retrieveSecret?: DomainWriteCallable;
		test?: DomainWriteCallable;
	};
	webhookDeliveries: {
		replay: DomainWriteCallable;
	};
	products: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
		benefits: {
			attach: DomainWriteCallable;
			detach: DomainWriteCallable;
		};
	};
	prices: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		archive: DomainWriteCallable;
		tiers: {
			create: DomainWriteCallable;
		};
	};
	discounts: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	invoices: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		finalize: DomainWriteCallable;
		void: DomainWriteCallable;
		markUncollectible: DomainWriteCallable;
		pdf?: DomainWriteCallable;
	};
	invoiceItems: {
		create: DomainWriteCallable;
		retrieve: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	subscriptions: {
		update: DomainWriteCallable;
		cancel: DomainWriteCallable;
		pause: DomainWriteCallable;
		resume: DomainWriteCallable;
	};
	subscriptionSchedules?: {
		cancel: DomainWriteCallable;
	};
	checkout: {
		sessions: {
			create: DomainWriteCallable;
			expire: DomainWriteCallable;
		};
	};
	meters: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		usage: DomainWriteCallable;
	};
	meterEvents: {
		create: DomainWriteCallable;
	};
	paymentMethods: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		attach: DomainWriteCallable;
		detach: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	benefits: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	testClocks?: {
		list: DomainWriteCallable;
		retrieve: DomainWriteCallable;
		create: DomainWriteCallable;
		advance: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
};

export const invalidInput = (error: z.ZodError): StudioDomainError => {
	const issue = error.issues[0];
	return new StudioDomainError(
		"invalid_input",
		issue === undefined
			? "the payload could not be parsed."
			: `${issue.path.join(".") || "body"}: ${issue.message}`,
	);
};

const idObjectSchema = z.object({ id: z.string() });

const hasId = (value: unknown): value is SdkIdentifiable =>
	idObjectSchema.safeParse(value).success;

const customerFrom = (value: unknown): SdkCustomer => {
	if (!idObjectSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a customer write with something that is not a customer.",
		);
	}
	// SAFETY: customers.create/update answers with SdkCustomer; verified id presence via idObjectSchema.
	return value as SdkCustomer;
};

const deletedFrom = (value: unknown, resource: string): DeletedResource => {
	const parsed = idObjectSchema.safeParse(value);
	if (!parsed.success) {
		throw new StudioDomainError(
			"write_failed",
			`the instance answered a ${resource} delete without an id.`,
		);
	}
	return { id: parsed.data.id, deleted: true };
};

export const recodeNotFound = (
	error: StudioDomainError,
	code: DomainErrorCode,
): StudioDomainError =>
	error.code === "unknown_customer"
		? new StudioDomainError(code, error.message)
		: error;

export const createCustomer = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<CustomerSummary> => {
	const parsed = customerCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toCustomerSummary(
			customerFrom(await api.customers.create({ body: parsed.data })),
		);
	} catch (error) {
		throw toCustomerDomainError(error);
	}
};

export const updateCustomer = async (
	api: DomainWriteCallables,
	customerId: string,
	input: unknown,
): Promise<CustomerSummary> => {
	const parsed = customerUpdateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toCustomerSummary(
			customerFrom(
				await api.customers.update({
					params: { id: customerId },
					body: parsed.data,
				}),
			),
		);
	} catch (error) {
		throw toCustomerDomainError(error);
	}
};

export const deleteCustomer = async (
	api: DomainWriteCallables,
	customerId: string,
): Promise<CustomerDeleted> => {
	try {
		return deletedFrom(
			await api.customers.delete({ params: { id: customerId } }),
			"customer",
		);
	} catch (error) {
		throw toCustomerDomainError(error);
	}
};

const isoFromUnix = (seconds: number): string =>
	new Date(seconds * 1000).toISOString();

const isoFromUnixOrNull = (seconds: number | null): string | null =>
	seconds === null ? null : isoFromUnix(seconds);

const sdkCustomerStateGrantSchema = z.object({
	id: z.string(),
	granted_at: z.number().int(),
	source: z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("subscription"),
			subscription_id: z.string(),
			status: z.enum(["ACTIVE", "TRIALING", "PAST_DUE"]),
			current_period_end: z.number().int(),
			cancel_at_period_end: z.boolean(),
		}),
		z.object({
			kind: z.literal("payment"),
			payment_intent_id: z.string(),
		}),
		z.object({
			kind: z.literal("manual"),
			expires_at: z.number().int().nullable(),
		}),
	]),
});

const sdkCustomerStateBase = {
	benefit_id: z.string(),
	slug: z.string(),
	name: z.string(),
	grants: z.array(sdkCustomerStateGrantSchema),
};

const sdkCustomerStateSchema = z.object({
	object: z.literal("customer_state"),
	customer_id: z.string(),
	version: z.number().int(),
	generated_at: z.number().int(),
	benefits: z.array(
		z.discriminatedUnion("type", [
			z.object({ ...sdkCustomerStateBase, type: z.literal("CUSTOM") }),
			z.object({
				...sdkCustomerStateBase,
				type: z.literal("FEATURE_FLAG"),
				flag: z.string(),
			}),
			z.object({
				...sdkCustomerStateBase,
				type: z.literal("CREDITS"),
				meter_slug: z.string(),
				units: z.number().int(),
				available: z.number().int(),
				credits: z.array(
					z.object({
						grant_id: z.string(),
						remaining: z.number().int(),
						expires_at: z.number().int().nullable(),
					}),
				),
			}),
			z.object({
				...sdkCustomerStateBase,
				type: z.literal("LICENSE_KEYS"),
				license_keys: z.array(
					z.object({
						id: z.string(),
						grant_id: z.string(),
						display_key: z.string(),
						status: z.enum(["GRANTED", "REVOKED", "DISABLED"]),
						expires_at: z.number().int().nullable(),
					}),
				),
			}),
			z.object({
				...sdkCustomerStateBase,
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
				...sdkCustomerStateBase,
				type: z.enum(["DISCORD", "GITHUB_REPOSITORY", "SLACK_CONNECT"]),
				fulfillments: z.array(
					z.object({
						grant_id: z.string(),
						status: z.enum([
							"PENDING",
							"DELIVERED",
							"FAILED",
							"REVOCATION_REQUIRED",
						]),
						linked: z.boolean(),
					}),
				),
			}),
			z.object({
				...sdkCustomerStateBase,
				type: z.literal("LIMIT"),
				key: z.string(),
				limit: z.number().int(),
			}),
		]),
	),
	limits: z
		.array(
			z.object({
				key: z.string(),
				limit: z.number().int(),
				source: z.discriminatedUnion("kind", [
					z.object({ kind: z.literal("benefit"), benefit_id: z.string() }),
					z.object({
						kind: z.literal("override"),
						subscription_id: z.string(),
						override_id: z.string(),
					}),
				]),
			}),
		)
		.default([]),
	usage_limits: z
		.array(
			z.object({
				usage_alert_id: z.string(),
				meter_id: z.string().nullable(),
				meter_slug: z.string().nullable(),
				subscription_item_id: z.string().nullable(),
				limit: z.number().int().nullable(),
				usage: z.number(),
				period_start: z.number().int(),
				blocked: z.boolean(),
			}),
		)
		.optional(),
});

type SdkCustomerState = z.infer<typeof sdkCustomerStateSchema>;
type SdkCustomerStateBenefit = SdkCustomerState["benefits"][number];

const toCustomerStateLimit = (
	entry: SdkCustomerState["limits"][number],
): CustomerStateLimit => ({
	key: entry.key,
	limit: entry.limit,
	source:
		entry.source.kind === "benefit"
			? { kind: "benefit", benefitId: entry.source.benefit_id }
			: {
					kind: "override",
					subscriptionId: entry.source.subscription_id,
					overrideId: entry.source.override_id,
				},
});

const toCustomerStateSource = (
	source: z.infer<typeof sdkCustomerStateGrantSchema>["source"],
): CustomerStateGrant["source"] => {
	switch (source.kind) {
		case "subscription":
			return {
				kind: "subscription",
				subscriptionId: source.subscription_id,
				status: source.status,
				currentPeriodEnd: isoFromUnix(source.current_period_end),
				cancelAtPeriodEnd: source.cancel_at_period_end,
			};
		case "payment":
			return { kind: "payment", paymentIntentId: source.payment_intent_id };
		case "manual":
			return {
				kind: "manual",
				expiresAt: isoFromUnixOrNull(source.expires_at),
			};
	}
};

const toCustomerStateGrant = (
	grant: z.infer<typeof sdkCustomerStateGrantSchema>,
): CustomerStateGrant => ({
	id: grant.id,
	grantedAt: isoFromUnix(grant.granted_at),
	source: toCustomerStateSource(grant.source),
});

const toCustomerStateBenefit = (
	benefit: SdkCustomerStateBenefit,
): CustomerStateBenefit => {
	const base = {
		benefitId: benefit.benefit_id,
		slug: benefit.slug,
		name: benefit.name,
		grants: benefit.grants.map(toCustomerStateGrant),
	};
	switch (benefit.type) {
		case "CUSTOM":
			return { ...base, type: "CUSTOM" };
		case "FEATURE_FLAG":
			return { ...base, type: "FEATURE_FLAG", flag: benefit.flag };
		case "CREDITS":
			return {
				...base,
				type: "CREDITS",
				meterSlug: benefit.meter_slug,
				units: benefit.units,
				available: benefit.available,
				credits: benefit.credits.map((credit) => ({
					grantId: credit.grant_id,
					remaining: credit.remaining,
					expiresAt: isoFromUnixOrNull(credit.expires_at),
				})),
			};
		case "LICENSE_KEYS":
			return {
				...base,
				type: "LICENSE_KEYS",
				licenseKeys: benefit.license_keys.map((key) => ({
					id: key.id,
					grantId: key.grant_id,
					displayKey: key.display_key,
					status: key.status,
					expiresAt: isoFromUnixOrNull(key.expires_at),
				})),
			};
		case "FILE_DOWNLOADS":
			return { ...base, type: "FILE_DOWNLOADS", files: benefit.files };
		case "LIMIT":
			return {
				...base,
				type: "LIMIT",
				key: benefit.key,
				limit: benefit.limit,
			};
		default:
			return {
				...base,
				type: benefit.type,
				deliveries: benefit.fulfillments.map((fulfillment) => ({
					grantId: fulfillment.grant_id,
					status: fulfillment.status,
					linked: fulfillment.linked,
				})),
			};
	}
};

export const customerState = async (
	api: DomainWriteCallables,
	customerId: string,
): Promise<CustomerState> => {
	if (!customerIdSchema.safeParse(customerId).success) {
		throw new StudioDomainError(
			"unknown_customer",
			`"${customerId}" is not a customer id.`,
		);
	}
	const customers = api.customers;
	if (customers.state === undefined) {
		throw new StudioDomainError(
			"customer_state_unavailable",
			"This app's @senly/core is too old to show current benefits. Upgrade @senly/core.",
		);
	}
	let raw: unknown;
	try {
		raw = await customers.state({ params: { id: customerId } });
	} catch (error) {
		throw toDomainError(error, "domain_unavailable");
	}
	const answer = sdkCustomerStateSchema.safeParse(raw);
	if (!answer.success) {
		throw new StudioDomainError(
			"domain_unavailable",
			"the instance answered a customer state read with something that is not a customer state.",
		);
	}
	return {
		customerId: answer.data.customer_id,
		version: answer.data.version,
		generatedAt: isoFromUnix(answer.data.generated_at),
		benefits: answer.data.benefits.map(toCustomerStateBenefit),
		limits: answer.data.limits.map(toCustomerStateLimit),
		usageLimits: answer.data.usage_limits?.map((limit) => ({
			usageAlertId: limit.usage_alert_id,
			meterId: limit.meter_id,
			meterSlug: limit.meter_slug,
			subscriptionItemId: limit.subscription_item_id,
			limit: limit.limit,
			usage: limit.usage,
			periodStart: isoFromUnix(limit.period_start),
			blocked: limit.blocked,
		})),
	};
};

const RECEIPT_ID_PREFIX = "rcpt_";

const sdkBalanceTransactionSchema = z.object({
	id: z.string(),
	customer_id: z.string(),
	amount: z.number().int(),
	ending_balance: z.number().int(),
	type: customerBalanceTransactionTypeSchema,
	currency: z.string(),
	description: z.string().nullable(),
	invoice_id: z.string().nullable(),
	subscription_id: z.string().nullable(),
	payment_receipt_id: z.string().nullable(),
	payment_intent_id: z.string().nullable(),
	refund_id: z.string().nullable(),
	created_at: z.number(),
});

export const createCustomerBalanceTransaction = async (
	api: DomainWriteCallables,
	customerId: string,
	input: unknown,
): Promise<CustomerBalanceTransaction> => {
	if (!customerIdSchema.safeParse(customerId).success) {
		throw new StudioDomainError(
			"unknown_customer",
			`"${customerId}" is not a customer id.`,
		);
	}
	const parsed = customerBalanceTransactionCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { amount, currency, description, idempotencyKey } = parsed.data;
	const create = api.customers.balanceTransactions?.create;
	if (create === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to grant or debit a customer balance. Upgrade @senly/core.",
		);
	}

	let raw: unknown;
	try {
		raw = await create({
			params: { id: customerId },
			body:
				description === undefined
					? { amount, currency }
					: { amount, currency, description },
			headers: { "idempotency-key": idempotencyKey },
		});
	} catch (error) {
		throw toBalanceDomainError(error);
	}
	const answer = sdkBalanceTransactionSchema.safeParse(raw);
	if (!answer.success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a balance write with something that is not a balance transaction.",
		);
	}
	const row = answer.data;
	return {
		id: row.id,
		customerId: row.customer_id,
		type: row.type,
		amount: row.amount,
		endingBalance: row.ending_balance,
		currency: row.currency,
		description: row.description,
		invoiceId: row.invoice_id,
		invoiceNumber: null,
		subscriptionId: row.subscription_id,
		paymentReceiptId:
			row.payment_receipt_id?.replace(RECEIPT_ID_PREFIX, "") ?? null,
		receiptNumber: null,
		paymentIntentId: row.payment_intent_id,
		refundId: row.refund_id,
		creditNoteId: null,
		creditNoteNumber: null,
		createdAt: isoFromUnix(row.created_at),
	};
};

export type CreditNoteDetailOf = (
	creditNoteId: string,
) => Promise<CreditNoteDetail>;

const creditNotesOf = (
	api: DomainWriteCallables,
): NonNullable<DomainWriteCallables["creditNotes"]> => {
	if (api.creditNotes === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to issue or void credit notes. Upgrade @senly/core.",
		);
	}
	return api.creditNotes;
};

const creditNoteIdFrom = async (call: DomainWriteCall): Promise<string> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw toCreditNoteDomainError(error);
	}
	if (!hasId(answer) || !creditNoteIdSchema.safeParse(answer.id).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a credit note write with something that is not a credit note.",
		);
	}
	return answer.id;
};

type CreditNoteCreateBody = {
	invoice_id: string;
	amount?: number;
	lines?: Array<{ invoice_item_id: string; amount: number }>;
	outcome: string;
	reason?: string;
	memo?: string;
};

export const createCreditNote = async (
	api: DomainWriteCallables,
	input: unknown,
	detailOf: CreditNoteDetailOf,
): Promise<CreditNoteDetail> => {
	const parsed = creditNoteCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { invoiceId, amount, lines, outcome, reason, memo, idempotencyKey } =
		parsed.data;
	const creditNotes = creditNotesOf(api);
	const body: CreditNoteCreateBody = {
		invoice_id: invoiceId,
		outcome,
	};
	if (amount !== undefined) body.amount = amount;
	if (lines !== undefined) {
		body.lines = lines.map((line) => ({
			invoice_item_id: line.invoiceLineId,
			amount: line.amount,
		}));
	}
	if (reason !== undefined) body.reason = reason;
	if (memo !== undefined) body.memo = memo;
	const id = await creditNoteIdFrom(() =>
		creditNotes.create({
			body,
			headers: { "idempotency-key": idempotencyKey },
		}),
	);
	return detailOf(id);
};

export const voidCreditNote = async (
	api: DomainWriteCallables,
	creditNoteId: string,
	detailOf: CreditNoteDetailOf,
): Promise<CreditNoteDetail> => {
	if (!creditNoteIdSchema.safeParse(creditNoteId).success) {
		throw new StudioDomainError(
			"unknown_credit_note",
			`"${creditNoteId}" is not a credit note id.`,
		);
	}
	const creditNotes = creditNotesOf(api);
	const id = await creditNoteIdFrom(() =>
		creditNotes.void({ params: { id: creditNoteId } }),
	);
	return detailOf(id);
};

export type PayoutDetailOf = (payoutId: string) => Promise<PayoutDetail>;

const payoutsOf = (
	api: DomainWriteCallables,
): NonNullable<DomainWriteCallables["payouts"]> => {
	if (api.payouts === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to create, process or cancel payouts. Upgrade @senly/core.",
		);
	}
	return api.payouts;
};

const payoutIdFrom = async (call: DomainWriteCall): Promise<string> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw toPayoutDomainError(error);
	}
	if (!hasId(answer) || !payoutIdSchema.safeParse(answer.id).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a payout write with something that is not a payout.",
		);
	}
	return answer.id;
};

const payoutIdOrThrow = (payoutId: string): void => {
	if (!payoutIdSchema.safeParse(payoutId).success) {
		throw new StudioDomainError(
			"unknown_payout",
			`"${payoutId}" is not a payout id.`,
		);
	}
};

type PayoutCreateBody = {
	expected_phone_number: string;
	customer_id: string;
	amount: number;
	currency: string;
	from_balance?: boolean;
	description?: string;
	metadata?: { account: string };
};

type ExternalReversalBody = {
	actor: string;
	amount?: number;
	provider_reference?: string;
	reversed_at?: number;
};

const operatorApprovalAnswerSchema = z.object({
	object: z.literal("operator_approval"),
	id: z.string(),
	reasons: z.array(z.string()).default([]),
});

const RESOLVE_APPROVAL_REASON_TEXT = new Map([
	["override_screening", "it overrides a failed screening"],
	["confirm_competing_hints", "it picks one of several hinting attempts"],
	["transfer_predates_attempt", "the transfer is older than the attempt"],
	["buyer_claim", "a buyer reported this transaction"],
	["high_value", "the amount is at or above the asset's high-value limit"],
]);

type RefundCreateBody = {
	payment_intent_id: string;
	amount?: number;
	reason?: string;
	description?: string;
	metadata?: { reference: string };
	actor?: string;
	destination?: string;
	destination_override?: boolean;
};

type RefundProcessBody = {
	external_transfer: { network: string; reference: string };
	source_override?: boolean;
	transfer_predates_refund?: boolean;
};

export const createPayout = async (
	api: DomainWriteCallables,
	input: unknown,
	detailOf: PayoutDetailOf,
	termsFor: (
		input: PayoutCreateInput,
	) => Promise<PayoutTerms | "replay" | null>,
): Promise<PayoutDetail> => {
	const parsed = payoutCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const {
		customerId,
		amount,
		currency,
		account,
		description,
		fromBalance,
		idempotencyKey,
	} = parsed.data;
	const payouts = payoutsOf(api);
	const terms = await termsFor(parsed.data);
	const issue =
		terms === "replay" ? null : payoutAmountIssue(terms, parsed.data);
	if (issue === "currency")
		throw new StudioDomainError(
			"payout_initiator_not_configured",
			"No payout provider supports this currency for this customer.",
		);
	if (issue === "max")
		throw new StudioDomainError(
			"payout_amount_above_limit",
			"The amount exceeds the payout limit for this currency.",
		);
	if (issue)
		throw new StudioDomainError(
			"payout_amount_not_whole",
			"The amount does not meet the provider's minimum or increment.",
		);
	const body: PayoutCreateBody = {
		expected_phone_number: parsed.data.expectedPhoneNumber,
		customer_id: customerId,
		amount,
		currency,
	};
	if (fromBalance === true) body.from_balance = true;
	if (description !== undefined) body.description = description;
	if (account !== undefined) body.metadata = { account };
	const id = await payoutIdFrom(() =>
		payouts.create({
			body,
			headers: { "idempotency-key": idempotencyKey },
		}),
	);
	return detailOf(id);
};

const checkPayoutAction = async (
	id: string,
	detailOf: PayoutDetailOf,
	action: "process" | "cancel",
) => {
	const { payout } = await detailOf(id);
	if (payoutNeedsReview(payout))
		throw new StudioDomainError(
			"payout_outcome_unknown",
			"Reconcile this payout before taking another action.",
		);
	if (
		payout.status !== "PENDING" &&
		!(action === "cancel" && payout.status === "FAILED")
	)
		throw new StudioDomainError(
			"payout_status_changed",
			"This payout no longer allows that action.",
		);
	if (
		action === "process" &&
		(payout.sendStatus !== "not_sent" || !payout.canProcess)
	)
		throw new StudioDomainError(
			"payout_initiator_not_configured",
			"This payout cannot be sent with the current provider configuration.",
		);
};

export const processPayout = async (
	api: DomainWriteCallables,
	payoutId: string,
	detailOf: PayoutDetailOf,
): Promise<PayoutDetail> => {
	payoutIdOrThrow(payoutId);
	await checkPayoutAction(payoutId, detailOf, "process");
	const payouts = payoutsOf(api);
	const id = await payoutIdFrom(() =>
		payouts.process({ params: { id: payoutId } }),
	);
	return detailOf(id);
};

export const cancelPayout = async (
	api: DomainWriteCallables,
	payoutId: string,
	detailOf: PayoutDetailOf,
): Promise<PayoutDetail> => {
	payoutIdOrThrow(payoutId);
	await checkPayoutAction(payoutId, detailOf, "cancel");
	const payouts = payoutsOf(api);
	const id = await payoutIdFrom(() =>
		payouts.cancel({ params: { id: payoutId }, body: {} }),
	);
	return detailOf(id);
};

const balanceTime = z.number().int().nonnegative().max(253402300799);
const sdkLatestAccountBalanceSchema = latestAccountBalanceResponseSchema
	.extend({
		app: accountBalanceSnapshotSchema.shape.app,
		accounts: accountBalanceSnapshotSchema.shape.accounts,
		read_at: balanceTime.nullable(),
		completed_at: balanceTime.nullable(),
	})
	.refine(
		(response) => response.read_at !== null || response.accounts.length === 0,
	);
const sdkAccountBalanceRequestSchema =
	accountBalanceRequestResponseSchema.extend({ requested_at: balanceTime });

const accountBalanceCallable = (
	api: DomainWriteCallables,
	name: "accountBalance" | "latestAccountBalance",
): DomainWriteCallable => {
	const callable = api[name];
	if (callable === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to read provider account balances. Upgrade @senly/core.",
		);
	}
	return callable;
};

export const readAccountBalance = async (
	api: DomainWriteCallables,
	app: AccountBalanceApp,
): Promise<AccountBalanceSnapshot> => {
	const latest = accountBalanceCallable(api, "latestAccountBalance");
	let raw: unknown;
	try {
		raw = await latest({ query: { app } });
	} catch (error) {
		throw toPayoutDomainError(error);
	}
	const answer = sdkLatestAccountBalanceSchema.safeParse(raw);
	if (!answer.success || answer.data.app !== app) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a balance read with something that is not an account balance.",
		);
	}
	return {
		app: answer.data.app,
		readAt: isoFromUnixOrNull(answer.data.read_at),
		completedAt: isoFromUnixOrNull(answer.data.completed_at),
		accounts: answer.data.accounts,
	};
};

export const requestAccountBalance = async (
	api: DomainWriteCallables,
	app: AccountBalanceApp,
): Promise<AccountBalanceRequested> => {
	const request = accountBalanceCallable(api, "accountBalance");
	let raw: unknown;
	try {
		raw = await request({ body: { app } });
	} catch (error) {
		throw toPayoutDomainError(error);
	}
	const answer = sdkAccountBalanceRequestSchema.safeParse(raw);
	if (!answer.success || answer.data.app !== app) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a balance request with something that is not a balance request.",
		);
	}
	return { requestedAt: isoFromUnix(answer.data.requested_at) };
};

export type RefundDetailOf = (refundId: string) => Promise<RefundDetail>;

const refundIdOrThrow = (refundId: string): void => {
	if (!refundIdSchema.safeParse(refundId).success) {
		throw new StudioDomainError(
			"unknown_refund",
			`"${refundId}" is not a refund id.`,
		);
	}
};

export const createRefund = async (
	api: DomainWriteCallables,
	input: unknown,
	detailOf: RefundDetailOf,
	targetOf: (
		id: string,
		idempotencyKey?: string,
	) => Promise<RefundTarget | null>,
	existingUnknownReference?: (
		reference: string,
		paymentIntentId: string,
	) => Promise<boolean>,
): Promise<RefundDetail> => {
	const parsed = refundCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const data = parsed.data;
	const target = await targetOf(data.paymentIntentId, data.idempotencyKey);
	if (target === null || !allowsRefundMode(target, data.mode)) {
		throw new StudioDomainError(
			"invalid_input",
			"This payment does not support the selected refund mode.",
		);
	}
	if (
		(data.amount !== undefined && !target.partialRefunds) ||
		!allowsRefundStep(target, data.mode, data.amount ?? target.refundable)
	) {
		throw new StudioDomainError(
			"invalid_input",
			"This payment does not support that refund amount.",
		);
	}
	if (
		data.mode === "provider" &&
		data.reference !== undefined &&
		existingUnknownReference !== undefined &&
		(await existingUnknownReference(data.reference, data.paymentIntentId))
	) {
		throw new StudioDomainError(
			"refund_duplicate_reference",
			"A refund with this reference already has an unknown outcome; Senly will not submit a second start for the same reference.",
		);
	}
	if (data.mode === "external_reversal") {
		const record = api.paymentIntents?.externalReversals?.create;
		if (record === undefined) {
			throw new StudioDomainError(
				"invalid_input",
				"This app's @senly/core is too old to record an external refund. Upgrade @senly/core.",
			);
		}
		if (data.actor === undefined) {
			throw new StudioDomainError(
				"invalid_input",
				"Enter the operator recording this refund.",
			);
		}
		let answer: unknown;
		try {
			const recordBody: ExternalReversalBody = {
				actor: data.actor,
				provider_reference: data.providerReference,
			};
			if (data.amount !== undefined) recordBody.amount = data.amount;
			if (data.reversedAt !== undefined)
				recordBody.reversed_at = data.reversedAt;
			const recordRequest: Parameters<DomainWriteCallable>[0] = {
				params: { id: data.paymentIntentId },
				body: recordBody,
			};
			if (data.idempotencyKey !== undefined) {
				recordRequest.headers = { "idempotency-key": data.idempotencyKey };
			}
			answer = await record(recordRequest);
		} catch (error) {
			throw toDomainError(error, "write_failed");
		}
		const pending = operatorApprovalAnswerSchema.safeParse(answer);
		if (pending.success) {
			throw new StudioDomainError(
				"operator_approval_pending",
				`This refund is at or above the high-value limit of the stablecoin it was paid in, so it is stored as operator approval ${pending.data.id}. Nothing is recorded until another operator approves it, or you approve it yourself after 24 hours.`,
			);
		}
		if (!hasId(answer)) {
			throw new StudioDomainError(
				"write_failed",
				"the instance answered a recorded refund write without an id.",
			);
		}
		return detailOf(answer.id);
	}
	const create = api.refunds?.create;
	if (create === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to create refunds. Upgrade @senly/core.",
		);
	}
	let answer: unknown;
	try {
		const refundBody: RefundCreateBody = {
			payment_intent_id: data.paymentIntentId,
		};
		if (data.amount !== undefined) refundBody.amount = data.amount;
		if (data.reason !== undefined) refundBody.reason = data.reason;
		if (data.description !== undefined)
			refundBody.description = data.description;
		if (data.reference !== undefined && data.mode === "provider") {
			refundBody.metadata = { reference: data.reference };
		}
		if (data.mode === "recorded") {
			refundBody.actor = data.actor;
			refundBody.destination = data.destination;
			refundBody.destination_override = data.destinationOverride === true;
		}
		const refundRequest: Parameters<DomainWriteCallable>[0] = {
			body: refundBody,
		};
		if (data.idempotencyKey !== undefined) {
			refundRequest.headers = { "idempotency-key": data.idempotencyKey };
		}
		answer = await create(refundRequest);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a refund write without an id.",
		);
	}
	return detailOf(answer.id);
};

export const processRefund = async (
	api: DomainWriteCallables,
	refundId: string,
	detailOf: RefundDetailOf,
): Promise<RefundDetail> => {
	refundIdOrThrow(refundId);
	const current = await detailOf(refundId);
	if (
		current.refund.sendStatus === "outcome_unknown" ||
		current.refund.status.toLowerCase() === "outcome_unknown" ||
		current.refund.error?.code === "reversal_outcome_unknown"
	) {
		throw new StudioDomainError(
			"refund_outcome_unknown",
			"This refund's start outcome is unknown; Senly will not send a second start for the same reference.",
		);
	}
	if (
		current.refund.mode !== "provider" ||
		current.refund.supportedMode !== "provider" ||
		current.refund.transferStatus !== null ||
		(current.refund.status !== "PENDING" && current.refund.status !== "FAILED")
	) {
		throw new StudioDomainError(
			"invalid_input",
			"The provider cannot send this refund.",
		);
	}
	const process = api.refunds?.process;
	if (process === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to process refunds. Upgrade @senly/core.",
		);
	}
	try {
		await process({ params: { id: refundId }, body: {} });
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
	return detailOf(refundId);
};

export const cancelRefund = async (
	api: DomainWriteCallables,
	refundId: string,
	detailOf: RefundDetailOf,
): Promise<RefundDetail> => {
	refundIdOrThrow(refundId);
	const cancel = api.refunds?.cancel;
	if (cancel === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to cancel refunds. Upgrade @senly/core.",
		);
	}
	try {
		await cancel({ params: { id: refundId }, body: {} });
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
	return detailOf(refundId);
};

export const attachRefundTransaction = async (
	api: DomainWriteCallables,
	refundId: string,
	input: unknown,
	detailOf: RefundDetailOf,
): Promise<RefundDetail> => {
	refundIdOrThrow(refundId);
	const parsed = refundAttachTransactionInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const current = await detailOf(refundId);
	if (current.refund.transferStatus === "awaiting_approval") {
		throw new StudioDomainError(
			"refund_awaiting_approval",
			"This refund is waiting for a second approver and cannot have a transfer attached until it is approved.",
		);
	}
	const network = current.refund.network;
	if (network === null || !refundAllowsAttachTransaction(current.refund)) {
		throw new StudioDomainError(
			"invalid_input",
			"This refund cannot accept a transfer right now.",
		);
	}
	const process = api.refunds?.process;
	if (process === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to process refunds. Upgrade @senly/core.",
		);
	}
	const body: RefundProcessBody = {
		external_transfer: { network, reference: parsed.data.reference },
	};
	if (parsed.data.sourceOverride === true) body.source_override = true;
	if (parsed.data.transferPredatesRefund === true) {
		body.transfer_predates_refund = true;
	}
	try {
		await process({ params: { id: refundId }, body });
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
	return detailOf(refundId);
};

type ReceiptInvoiceCurrencies = (
	receiptId: string,
	invoiceId: string,
) => Promise<{ receipt: string; invoice: string }>;

const checkReceiptCurrency = async (
	read: ReceiptInvoiceCurrencies,
	receiptId: string,
	invoiceId: string,
): Promise<void> => {
	const currencies = await read(receiptId, invoiceId);
	if (currencies.invoice !== currencies.receipt) {
		throw new StudioDomainError(
			"invalid_input",
			`Choose an invoice in ${currencies.receipt}, the receipt currency.`,
		);
	}
};

export const creditReceipt = async (
	api: DomainWriteCallables,
	receiptId: string,
	input: unknown,
	detailOf: (receiptId: string) => Promise<ReceiptDetail>,
	currenciesOf: ReceiptInvoiceCurrencies,
): Promise<ReceiptDetail> => {
	if (!receiptIdSchema.safeParse(receiptId).success) {
		throw new StudioDomainError(
			"unknown_receipt",
			`"${receiptId}" is not a receipt id.`,
		);
	}
	const parsed = receiptCreditInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { customerId, invoiceId } = parsed.data;
	const credit = api.paymentReceipts?.credit;
	if (credit === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to credit a payment receipt. Upgrade @senly/core.",
		);
	}
	if (invoiceId) await checkReceiptCurrency(currenciesOf, receiptId, invoiceId);
	try {
		await credit({
			params: { id: `${RECEIPT_ID_PREFIX}${receiptId}` },
			body:
				invoiceId === undefined
					? { customer: customerId }
					: { customer: customerId, apply_to_invoice: invoiceId },
		});
	} catch (error) {
		throw toReceiptDomainError(error);
	}
	return detailOf(receiptId);
};

type ReceiptResolveApiBody = {
	actor: string;
	action: ReceiptResolveInput["action"];
	note: string;
	payment_attempt?: string;
	customer?: string;
	apply_to_invoice?: string;
	override_screening?: boolean;
	confirm_competing_hints?: boolean;
	transfer_predates_attempt?: boolean;
};

export const resolveReceipt = async (
	api: DomainWriteCallables,
	receiptId: string,
	input: unknown,
	detailOf: (receiptId: string) => Promise<ReceiptDetail>,
	currenciesOf: ReceiptInvoiceCurrencies,
): Promise<ReceiptDetail> => {
	if (!receiptIdSchema.safeParse(receiptId).success) {
		throw new StudioDomainError(
			"unknown_receipt",
			`"${receiptId}" is not a receipt id.`,
		);
	}
	const parsed = receiptResolveInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const resolve = api.paymentReceipts?.resolve;
	if (resolve === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to resolve a payment receipt. Upgrade @senly/core.",
		);
	}
	const data = parsed.data;
	const body: ReceiptResolveApiBody = {
		actor: data.actor,
		action: data.action,
		note: data.note,
	};
	if (data.paymentAttemptId !== undefined) {
		body.payment_attempt = data.paymentAttemptId;
	}
	if (data.customerId !== undefined) {
		body.customer = data.customerId;
	}
	if (data.invoiceId !== undefined) {
		await checkReceiptCurrency(currenciesOf, receiptId, data.invoiceId);
		body.apply_to_invoice = data.invoiceId;
	}
	if (data.overrideScreening === true) {
		body.override_screening = true;
	}
	if (data.confirmCompetingHints === true) {
		body.confirm_competing_hints = true;
	}
	if (data.transferPredatesAttempt === true) {
		body.transfer_predates_attempt = true;
	}
	let answer: unknown;
	try {
		answer = await resolve({
			params: { id: `${RECEIPT_ID_PREFIX}${receiptId}` },
			headers: { "idempotency-key": data.idempotencyKey },
			body,
		});
	} catch (error) {
		throw toReceiptDomainError(error);
	}
	const pending = operatorApprovalAnswerSchema.safeParse(answer);
	if (pending.success) {
		const because = pending.data.reasons
			.map((reason) => RESOLVE_APPROVAL_REASON_TEXT.get(reason) ?? reason)
			.join(", and ");
		const approver = pending.data.reasons.includes("buyer_claim")
			? "Only another operator can approve it."
			: "The receipt does not change until another operator approves it, or you approve it yourself after 24 hours.";
		throw new StudioDomainError(
			"operator_approval_pending",
			`Stored as operator approval ${pending.data.id} because ${because}. ${approver}`,
		);
	}
	return detailOf(receiptId);
};

export const reassignReceiptCredit = async (
	api: DomainWriteCallables,
	receiptId: string,
	input: unknown,
	detailOf: (receiptId: string) => Promise<ReceiptDetail>,
): Promise<ReceiptDetail> => {
	if (!receiptIdSchema.safeParse(receiptId).success) {
		throw new StudioDomainError(
			"unknown_receipt",
			`"${receiptId}" is not a receipt id.`,
		);
	}
	const parsed = receiptReassignCreditInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const reassign = api.paymentReceipts?.reassignCredit;
	if (reassign === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old to reassign receipt credit. Upgrade @senly/core.",
		);
	}
	const data = parsed.data;
	try {
		await reassign({
			params: { id: `${RECEIPT_ID_PREFIX}${receiptId}` },
			headers: { "idempotency-key": data.idempotencyKey },
			body: {
				actor: data.actor,
				note: data.note,
				customer: data.customerId,
			},
		});
	} catch (error) {
		throw toReceiptDomainError(error);
	}
	return detailOf(receiptId);
};

const sdkDeliverySchema = z.object({
	id: z.string(),
	endpoint_id: z.string(),
	event_id: z.string(),
	payload: z.unknown(),
	url: z.string(),
	status: deliveryStatusSchema,
	attempts: z.number(),
	status_code: z.number().nullable(),
	response_time_ms: z.number().nullable(),
	delivered_at: z.number().nullable(),
	next_retry_at: z.number().nullable(),
	trigger: deliveryTriggerSchema,
	created_at: z.number(),
});

const deliveryFrom = (value: unknown): DeliverySummary => {
	const parsed = sdkDeliverySchema.safeParse(value);
	if (!parsed.success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a delivery retry with something that is not a delivery.",
		);
	}
	const delivery = parsed.data;
	return {
		id: delivery.id,
		endpointId: delivery.endpoint_id,
		eventId: delivery.event_id,
		eventType: eventTypeFromPayload(delivery.payload),
		url: delivery.url,
		status: delivery.status,
		attempts: delivery.attempts,
		statusCode: delivery.status_code,
		responseTimeMs: delivery.response_time_ms,
		deliveredAt: isoFromUnixOrNull(delivery.delivered_at),
		nextRetryAt: isoFromUnixOrNull(delivery.next_retry_at),
		trigger: delivery.trigger,
		createdAt: isoFromUnix(delivery.created_at),
	};
};

export const sendWebhookEndpointTest = async (
	api: DomainWriteCallables,
	endpointId: string,
): Promise<DeliverySummary> => {
	assertWebhookEndpointId(endpointId);
	try {
		return deliveryFrom(
			await webhookEndpointCallable(
				api,
				"test",
			)({ params: { id: endpointId } }),
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_webhook_endpoint",
		);
	}
};

export const retryWebhookDelivery = async (
	api: DomainWriteCallables,
	deliveryId: string,
): Promise<DeliverySummary> => {
	try {
		return deliveryFrom(
			await api.webhookDeliveries.replay({ params: { id: deliveryId } }),
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_webhook_delivery",
		);
	}
};

const assertWebhookEndpointId = (endpointId: string): void => {
	if (!webhookEndpointIdSchema.safeParse(endpointId).success) {
		throw new StudioDomainError(
			"unknown_webhook_endpoint",
			`"${endpointId}" is not a webhook endpoint id.`,
		);
	}
};

const sdkEndpointGuardSchema = z.object({ id: z.string(), url: z.string() });

const endpointFrom = (value: unknown): SdkWebhookEndpoint => {
	if (!sdkEndpointGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a webhook endpoint write with something that is not a webhook endpoint.",
		);
	}
	// SAFETY: webhook endpoint writes answer with SdkWebhookEndpoint; verified id and url via sdkEndpointGuardSchema.
	return value as SdkWebhookEndpoint;
};

const webhookEndpointCallable = (
	api: DomainWriteCallables,
	name: "update" | "rotateSecret" | "retrieveSecret" | "test",
): DomainWriteCallable => {
	const call = api.webhooks?.[name];
	if (call === undefined) {
		throw new StudioDomainError(
			"invalid_input",
			"This app's @senly/core is too old for this webhook action. Upgrade @senly/core.",
		);
	}
	return call;
};

export const enableWebhookEndpoint = async (
	api: DomainWriteCallables,
	endpointId: string,
): Promise<WebhookEndpointFull> => {
	assertWebhookEndpointId(endpointId);
	let answer: unknown;
	try {
		answer = await webhookEndpointCallable(
			api,
			"update",
		)({
			params: { id: endpointId },
			body: { is_active: true },
		});
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_webhook_endpoint",
		);
	}
	return toEndpointFull(endpointFrom(answer));
};

const sdkWebhookEndpointSecretSchema = z.object({
	object: z.literal("webhook_endpoint_secret"),
	endpoint_id: z.string(),
	secret: z.string(),
	previous_secret_expires_at: z.number().int().nullable(),
});

const endpointSecretFrom = (
	value: unknown,
	code: "write_failed" | "domain_unavailable",
): z.infer<typeof sdkWebhookEndpointSecretSchema> => {
	const parsed = sdkWebhookEndpointSecretSchema.safeParse(value);
	if (!parsed.success) {
		throw new StudioDomainError(
			code,
			"the instance answered a webhook signing secret request with something that is not a webhook endpoint secret.",
		);
	}
	return parsed.data;
};

export const rotateWebhookEndpointSecret = async (
	api: DomainWriteCallables,
	endpointId: string,
	input: unknown,
): Promise<WebhookEndpointSecretRotation> => {
	assertWebhookEndpointId(endpointId);
	const parsed = webhookEndpointRotateSecretInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const rotate = webhookEndpointCallable(api, "rotateSecret");

	let answer: unknown;
	try {
		answer = await rotate({
			params: { id: endpointId },
			body: {
				expires_in_hours: parsed.data.expiresInHours,
			},
			headers: { "idempotency-key": parsed.data.idempotencyKey },
		});
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_webhook_endpoint",
		);
	}
	const rotated = endpointSecretFrom(answer, "write_failed");
	return {
		endpointId: rotated.endpoint_id,
		previousSecretExpiresAt: isoFromUnixOrNull(
			rotated.previous_secret_expires_at,
		),
	};
};

export const revealWebhookEndpointSecret = async (
	api: DomainWriteCallables,
	endpointId: string,
): Promise<WebhookEndpointSecret> => {
	assertWebhookEndpointId(endpointId);
	const retrieve = webhookEndpointCallable(api, "retrieveSecret");

	let answer: unknown;
	try {
		answer = await retrieve({ params: { id: endpointId } });
	} catch (error) {
		throw recodeNotFound(toDomainError(error), "unknown_webhook_endpoint");
	}
	const revealed = endpointSecretFrom(answer, "domain_unavailable");
	return {
		endpointId: revealed.endpoint_id,
		secret: revealed.secret,
		previousSecretExpiresAt: isoFromUnixOrNull(
			revealed.previous_secret_expires_at,
		),
	};
};

const sdkProductGuardSchema = z.object({ id: z.string(), name: z.string() });

const productFrom = (value: unknown): SdkProduct => {
	if (!sdkProductGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a product write with something that is not a product.",
		);
	}
	// SAFETY: products.create/update answers with SdkProduct; verified id and name via sdkProductGuardSchema.
	return value as SdkProduct;
};

export const createProduct = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<ProductSummary> => {
	const parsed = productCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toProductSummary(
			productFrom(await api.products.create({ body: parsed.data })),
		);
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "invalid_input");
	}
};

const patchProduct = async (
	api: DomainWriteCallables,
	productId: string,
	body: ProductUpdateInput,
): Promise<ProductSummary> => {
	try {
		return toProductSummary(
			productFrom(
				await api.products.update({ params: { id: productId }, body }),
			),
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_product",
		);
	}
};

export const updateProduct = async (
	api: DomainWriteCallables,
	productId: string,
	patch: unknown,
): Promise<ProductSummary> => {
	const parsed = productUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	return patchProduct(api, productId, parsed.data);
};

export const setProductActive = (
	api: DomainWriteCallables,
	productId: string,
	active: boolean,
): Promise<ProductSummary> => patchProduct(api, productId, { active });

export const deleteProduct = async (
	api: DomainWriteCallables,
	productId: string,
): Promise<ProductDeleted> => {
	try {
		return deletedFrom(
			await api.products.delete({ params: { id: productId } }),
			"product",
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_product",
		);
	}
};

const sdkPriceGuardSchema = z.object({
	id: z.string(),
	product_id: z.string(),
});

const priceFrom = (value: unknown): SdkPrice => {
	if (!sdkPriceGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a price write with something that is not a price.",
		);
	}
	// SAFETY: prices.create/update answers with SdkPrice; verified id and product_id via sdkPriceGuardSchema.
	return value as SdkPrice;
};

const withoutStop = (text: string): string => text.replace(/[.!?]+$/, "");

const partial = (
	priceId: string,
	failedStep: "activate" | "make_default",
	error: StudioDomainError,
): PriceCreateResult => {
	const reason = withoutStop(error.message);
	return {
		partial: {
			priceId,
			failedStep,
			message:
				failedStep === "activate"
					? `Price ${priceId} was created but is still inactive: ${reason}.`
					: `Price ${priceId} was created but isn't the default: ${reason}.`,
		},
	};
};

export const createPrice = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<PriceCreateResult> => {
	const parsed = priceCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { tiers, makeDefault, ...body } = parsed.data;
	const tiered = tiers !== undefined;

	let price: SdkPrice;
	try {
		price = priceFrom(
			await api.prices.create({
				body: tiered ? { ...body, active: false } : body,
			}),
		);
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "invalid_input");
	}
	const priceId = price.id;

	if (tiered) {
		try {
			await api.prices.tiers.create({
				params: { price_id: priceId },
				body: { tiers },
			});
		} catch (error) {
			const failure = recodeNotFound(
				toDomainError(error, "write_failed"),
				"unknown_price",
			);
			const archived = await api.prices
				.archive({ params: { id: priceId } })
				.then(
					() => true,
					() => false,
				);
			if (archived) {
				throw new StudioDomainError(
					failure.code,
					`${withoutStop(failure.message)}. ${TIERS_REFUSED_ARCHIVED}`,
				);
			}
			throw new StudioDomainError(
				failure.code,
				`${withoutStop(failure.message)}. The half-created price ${priceId} ${TIERS_REFUSED_UNARCHIVED}`,
			);
		}

		if (body.active) {
			let activated: unknown;
			try {
				activated = await api.prices.update({
					params: { id: priceId },
					body: { active: true },
				});
			} catch (error) {
				return partial(
					priceId,
					"activate",
					toDomainError(error, "write_failed"),
				);
			}
			price = priceFrom(activated);
		}
	}

	if (makeDefault === true) {
		try {
			await api.products.update({
				params: { id: body.product_id },
				body: { default_price: priceId },
			});
		} catch (error) {
			return partial(
				priceId,
				"make_default",
				toDomainError(error, "write_failed"),
			);
		}
	}

	return {
		price: toPriceSummary(price, makeDefault === true ? priceId : null),
	};
};

export const updatePrice = async (
	api: DomainWriteCallables,
	priceId: string,
	patch: unknown,
	defaultPriceId: string | null,
): Promise<PriceSummary> => {
	const parsed = priceUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toPriceSummary(
			priceFrom(
				await api.prices.update({
					params: { id: priceId },
					body: parsed.data,
				}),
			),
			defaultPriceId,
		);
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "unknown_price");
	}
};

export const archivePrice = async (
	api: DomainWriteCallables,
	priceId: string,
): Promise<PriceArchived> => {
	try {
		const { id } = deletedFrom(
			await api.prices.archive({ params: { id: priceId } }),
			"price",
		);
		return { id, archived: true };
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "unknown_price");
	}
};

const sdkDiscountGuardSchema = z.object({ id: z.string(), code: z.string() });

const discountFrom = (value: unknown): SdkDiscount => {
	if (!sdkDiscountGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a discount write with something that is not a discount.",
		);
	}
	// SAFETY: discounts.create/update answers with SdkDiscount; verified id and code via sdkDiscountGuardSchema.
	return value as SdkDiscount;
};

export const createDiscount = async (
	api: DomainWriteCallables,
	input: unknown,
	now: Date,
): Promise<DiscountSummary> => {
	const parsed = discountCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toDiscountSummary(
			discountFrom(await api.discounts.create({ body: parsed.data })),
			now,
		);
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "invalid_input");
	}
};

export const updateDiscount = async (
	api: DomainWriteCallables,
	discountId: string,
	patch: unknown,
	now: Date,
): Promise<DiscountSummary> => {
	const parsed = discountUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toDiscountSummary(
			discountFrom(
				await api.discounts.update({
					params: { id: discountId },
					body: parsed.data,
				}),
			),
			now,
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_discount",
		);
	}
};

export const deleteDiscount = async (
	api: DomainWriteCallables,
	discountId: string,
): Promise<DiscountDeleted> => {
	try {
		return deletedFrom(
			await api.discounts.delete({ params: { id: discountId } }),
			"discount",
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_discount",
		);
	}
};

export type PaymentMethodDetailOf = (
	paymentMethodId: string,
) => Promise<PaymentMethodDetail>;

export const ATTACH_BEFORE_DEFAULT =
	"Attach this payment method to a customer before making it the default.";

const sdkPaymentMethodSchema = z.object({
	id: z.string(),
	customer_id: z.string().nullable(),
	phone_number: z.string().optional(),
	payer: z
		.object({ type: z.string(), display: z.string() })
		.nullable()
		.optional(),
	provider: z.string(),
	is_default: z.boolean(),
	last_used_at: z.number().nullable(),
	deleted: z.boolean(),
	deleted_at: z.number().nullable(),
	metadata: z.unknown(),
	created_at: z.number(),
	updated_at: z.number().nullable(),
});

const detailFromAnswer = (answer: unknown): PaymentMethodDetail | null => {
	const parsed = sdkPaymentMethodSchema.safeParse(answer);
	if (!parsed.success) return null;
	const method = parsed.data;
	const metaParsed = z
		.object({ network: z.string().optional() })
		.safeParse(method.metadata);
	const metaNetwork =
		metaParsed.success && metaParsed.data.network !== undefined
			? metaParsed.data.network
			: null;
	return {
		paymentMethod: {
			id: method.id,
			state: method.deleted
				? "deleted"
				: method.customer_id === null
					? "detached"
					: method.is_default
						? "default"
						: "attached",
			provider: method.provider,
			payerType: method.payer?.type ?? "phone",
			network: metaNetwork,
			phoneNumber: method.phone_number ?? method.payer?.display ?? "",
			customerId: method.customer_id,
			customerName: null,
			lastUsedAt: isoFromUnixOrNull(method.last_used_at),
			createdAt: isoFromUnix(method.created_at),
			metadata: method.metadata ?? null,
			deletedAt: isoFromUnixOrNull(method.deleted_at),
			updatedAt: isoFromUnixOrNull(method.updated_at),
		},
		subscriptions: [],
		invoices: [],
		events: [],
	};
};

const detailAfterWrite = async (
	detailOf: PaymentMethodDetailOf,
	answer: SdkIdentifiable,
): Promise<PaymentMethodDetail> => {
	try {
		return await detailOf(answer.id);
	} catch (error) {
		const fallback = detailFromAnswer(answer);
		if (fallback === null) throw error;
		logReadAfterWrite(error);
		return fallback;
	}
};

const requirePaymentMethodId = (paymentMethodId: string): void => {
	if (!paymentMethodIdSchema.safeParse(paymentMethodId).success) {
		throw new StudioDomainError(
			"unknown_payment_method",
			`"${paymentMethodId}" is not a payment method id.`,
		);
	}
};

const paymentMethodCall = async (
	call: DomainWriteCall,
	notFound: DomainErrorCode,
): Promise<SdkIdentifiable> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw recodeNotFound(toPaymentMethodDomainError(error), notFound);
	}
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a payment method write with something that is not a payment method.",
		);
	}
	return answer;
};

export const createPaymentMethod = async (
	networksFor: (
		customerId: string,
	) => Promise<readonly { provider: string; slug: string }[]>,
	api: DomainWriteCallables,
	input: unknown,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	const parsed = paymentMethodCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const raw = parsed.data;
	const available = await networksFor(raw.customer_id);
	const [choice, other] = available.filter(
		(network) =>
			(raw.provider === undefined || network.provider === raw.provider) &&
			(raw.type === undefined || raw.network === network.slug),
	);
	if (!choice || other) {
		throw new StudioDomainError(
			"invalid_input",
			"Choose an active network that accepts mobile money phone numbers.",
		);
	}
	const body =
		raw.type === undefined
			? { ...raw, provider: choice.provider }
			: {
					customer_id: raw.customer_id,
					phone_number: raw.phone_number,
					provider: choice.provider,
					metadata: { ...raw.metadata, type: raw.type, network: raw.network },
				};

	const answer = await paymentMethodCall(
		() => api.paymentMethods.create({ body }),
		"invalid_input",
	);
	return detailAfterWrite(detailOf, answer);
};

export const updatePaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	patch: unknown,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const parsed = paymentMethodUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	// The SDK replaces the metadata map. Preserve the network recorded at creation.
	const { network } = (await detailOf(paymentMethodId)).paymentMethod;
	const body =
		network === null
			? parsed.data
			: {
					metadata: { ...parsed.data.metadata, network },
				};
	const answer = await paymentMethodCall(
		() =>
			api.paymentMethods.update({
				params: { id: paymentMethodId },
				body,
			}),
		"unknown_payment_method",
	);
	return detailAfterWrite(detailOf, answer);
};

export const attachPaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	input: unknown,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const parsed = paymentMethodAttachInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await paymentMethodCall(
		() =>
			api.paymentMethods.attach({
				params: { id: paymentMethodId },
				body: parsed.data,
			}),
		"unknown_payment_method",
	);
	return detailAfterWrite(detailOf, answer);
};

export const detachPaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const answer = await paymentMethodCall(
		() => api.paymentMethods.detach({ params: { id: paymentMethodId } }),
		"unknown_payment_method",
	);
	return detailAfterWrite(detailOf, answer);
};

export const makeDefaultPaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const before = await detailOf(paymentMethodId);
	const { paymentMethod } = before;
	if (paymentMethod.state === "deleted") {
		throw new StudioDomainError(
			"unknown_payment_method",
			"This payment method is deleted.",
		);
	}
	if (paymentMethod.customerId === null) {
		throw new StudioDomainError("invalid_input", ATTACH_BEFORE_DEFAULT);
	}

	try {
		await api.customers.update({
			params: { id: paymentMethod.customerId },
			body: { default_payment_method: paymentMethodId },
		});
	} catch (error) {
		const translated = toDomainError(error, "write_failed");
		throw /^payment method/i.test(translated.message)
			? recodeNotFound(translated, "unknown_payment_method")
			: translated;
	}
	try {
		return await detailOf(paymentMethodId);
	} catch (error) {
		logReadAfterWrite(error);
		return { ...before, paymentMethod: { ...paymentMethod, state: "default" } };
	}
};

export const deletePaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
): Promise<PaymentMethodDeleted> => {
	requirePaymentMethodId(paymentMethodId);
	const answer = await paymentMethodCall(
		() => api.paymentMethods.delete({ params: { id: paymentMethodId } }),
		"unknown_payment_method",
	);
	return { id: answer.id, deleted: true };
};

export type BenefitDetailOf = (benefitId: string) => Promise<BenefitDetail>;

const sdkBenefitSchema = z.object({
	id: z.string(),
	type: benefitTypeSchema,
	name: z.string(),
	slug: z.string(),
	description: z.string().nullable(),
	properties: z.unknown(),
	active: z.boolean(),
	metadata: z.unknown(),
	created_at: z.number(),
	updated_at: z.number().nullable(),
});

const benefitDetailFromAnswer = (answer: unknown): BenefitDetail | null => {
	const parsed = sdkBenefitSchema.safeParse(answer);
	if (!parsed.success) return null;
	const benefit = parsed.data;
	return {
		benefit: {
			id: benefit.id,
			name: benefit.name,
			slug: benefit.slug,
			type: benefit.type,
			state: benefit.active ? "active" : "inactive",
			description: benefit.description,
			productCount: 0,
			grantedCount: 0,
			revokedCount: 0,
			configuration: benefitConfiguration(benefit.type, benefit.properties),
			createdAt: isoFromUnix(benefit.created_at),
			properties: benefit.properties ?? {},
			metadata: benefit.metadata ?? null,
			updatedAt: isoFromUnixOrNull(benefit.updated_at),
			deletedAt: null,
		},
		products: [],
		grantCounts: { PENDING: 0, GRANTED: 0, FAILED: 0, REVOKED: 0 },
		grants: [],
		files: [],
		events: [],
	};
};

const benefitDetailAfterWrite = async (
	detailOf: BenefitDetailOf,
	benefitId: string,
	fallbackOf: () => BenefitDetail | null,
): Promise<BenefitDetail> => {
	try {
		return await detailOf(benefitId);
	} catch (error) {
		const fallback = fallbackOf();
		if (fallback === null) throw error;
		logReadAfterWrite(error);
		return fallback;
	}
};

const requireBenefitId = (benefitId: string): void => {
	if (!benefitIdSchema.safeParse(benefitId).success) {
		throw new StudioDomainError(
			"unknown_benefit",
			`"${benefitId}" is not a benefit id.`,
		);
	}
};

// STRUCTURAL: translates SDK errors from heterogeneous benefit write endpoints; each caller validates the returned payload at its boundary.
const benefitCall = async (
	call: DomainWriteCall,
	notFound: DomainErrorCode,
): Promise<unknown> => {
	try {
		return await call();
	} catch (error) {
		throw recodeNotFound(toBenefitDomainError(error), notFound);
	}
};

const benefitFrom = (answer: unknown): SdkIdentifiable => {
	if (!idObjectSchema.safeParse(answer).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a benefit write with something that is not a benefit.",
		);
	}
	// SAFETY: idObjectSchema.safeParse verified answer has string id; preserving original object keeps full benefit fields for fallback parsing.
	return answer as SdkIdentifiable;
};

export const createBenefit = async (
	api: DomainWriteCallables,
	input: unknown,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	const parsed = benefitCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = benefitFrom(
		await benefitCall(
			() => api.benefits.create({ body: parsed.data }),
			"invalid_input",
		),
	);
	return benefitDetailAfterWrite(detailOf, answer.id, () =>
		benefitDetailFromAnswer(answer),
	);
};

export const updateBenefit = async (
	api: DomainWriteCallables,
	benefitId: string,
	patch: unknown,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	requireBenefitId(benefitId);
	const parsed = benefitUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = benefitFrom(
		await benefitCall(
			() =>
				api.benefits.update({ params: { id: benefitId }, body: parsed.data }),
			"unknown_benefit",
		),
	);
	return benefitDetailAfterWrite(detailOf, answer.id, () =>
		benefitDetailFromAnswer(answer),
	);
};

export const deleteBenefit = async (
	api: DomainWriteCallables,
	benefitId: string,
): Promise<BenefitDeleted> => {
	requireBenefitId(benefitId);
	const answer = await benefitCall(
		() => api.benefits.delete({ params: { id: benefitId } }),
		"unknown_benefit",
	);
	return deletedFrom(answer, "benefit");
};

const embeddedBenefitSchema = z.object({ benefit: z.unknown() });

export const attachBenefitProduct = async (
	api: DomainWriteCallables,
	benefitId: string,
	input: unknown,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	requireBenefitId(benefitId);
	const parsed = benefitProductAttachInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await benefitCall(
		() =>
			api.products.benefits.attach({
				params: { id: parsed.data.productId },
				body: { benefit_id: benefitId },
			}),
		"unknown_benefit",
	);
	const embeddedParsed = embeddedBenefitSchema.safeParse(answer);
	const embedded = embeddedParsed.success ? embeddedParsed.data.benefit : null;
	return benefitDetailAfterWrite(detailOf, benefitId, () =>
		benefitDetailFromAnswer(embedded),
	);
};

export const detachBenefitProduct = async (
	api: DomainWriteCallables,
	benefitId: string,
	productId: string,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	requireBenefitId(benefitId);
	if (!productIdSchema.safeParse(productId).success) {
		throw new StudioDomainError(
			"invalid_input",
			`"${productId}" is not a product id.`,
		);
	}

	await benefitCall(
		() =>
			api.products.benefits.detach({
				params: { id: productId, benefitId },
			}),
		"unknown_benefit",
	);
	return detailOf(benefitId);
};

export type CustomerNameOf = (customerId: string) => Promise<string | null>;

// STRUCTURAL: formats any caught read-after-write failure value for diagnostic logging.
const logReadAfterWrite = (error: unknown): void => {
	const raw = error instanceof Error ? error.message : String(error);
	console.error(
		`studio domain lane: the write succeeded, but the read after it failed: ${raw.split("\n")[0]}`,
	);
};

const nameAfterWrite = async (
	nameOf: CustomerNameOf,
	customerId: string,
): Promise<string | null> => {
	try {
		return await nameOf(customerId);
	} catch (error) {
		logReadAfterWrite(error);
		return null;
	}
};

const sdkInvoiceGuardSchema = z.object({
	id: z.string(),
	number: z.string().nullable(),
});

const invoiceFrom = (value: unknown): SdkInvoice => {
	if (!sdkInvoiceGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered an invoice write with something that is not an invoice.",
		);
	}
	// SAFETY: invoices write endpoints answer with SdkInvoice; verified id and number via sdkInvoiceGuardSchema.
	return value as SdkInvoice;
};

const sdkInvoiceLineGuardSchema = z.object({
	id: z.string(),
	invoice_id: z.string(),
});

const invoiceLineFrom = (value: unknown): SdkInvoiceLine => {
	if (!sdkInvoiceLineGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered an invoice line write with something that is not a line.",
		);
	}
	// SAFETY: invoiceItems write endpoints answer with SdkInvoiceLine; verified id and invoice_id via sdkInvoiceLineGuardSchema.
	return value as SdkInvoiceLine;
};

const requireInvoiceId = (invoiceId: string): void => {
	if (!invoiceIdSchema.safeParse(invoiceId).success) {
		throw new StudioDomainError(
			"unknown_invoice",
			`"${invoiceId}" is not an invoice id.`,
		);
	}
};

const requireLineId = (lineId: string): void => {
	if (!invoiceLineIdSchema.safeParse(lineId).success) {
		throw new StudioDomainError(
			"unknown_invoice_line",
			`"${lineId}" is not an invoice line id.`,
		);
	}
};

const invoiceCall = async (call: DomainWriteCall): Promise<SdkInvoice> => {
	try {
		return invoiceFrom(await call());
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

export const createInvoice = async (
	api: DomainWriteCallables,
	input: unknown,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	const parsed = invoiceCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const customerName = await nameOf(parsed.data.customer_id);
	try {
		return toInvoiceSummary(
			invoiceFrom(await api.invoices.create({ body: parsed.data })),
			customerName,
		);
	} catch (error) {
		throw recodeNotFound(toInvoiceDomainError(error), "invalid_input");
	}
};

export const updateInvoice = async (
	api: DomainWriteCallables,
	invoiceId: string,
	patch: unknown,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	requireInvoiceId(invoiceId);
	const parsed = invoiceUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	const invoice = await invoiceCall(() =>
		api.invoices.update({ params: { id: invoiceId }, body: parsed.data }),
	);
	return toInvoiceSummary(
		invoice,
		await nameAfterWrite(nameOf, invoice.customer_id),
	);
};

const invoiceAction = async (
	callable: DomainWriteCallable,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	requireInvoiceId(invoiceId);
	const invoice = await invoiceCall(() =>
		callable({ params: { id: invoiceId }, body: {} }),
	);
	return toInvoiceSummary(
		invoice,
		await nameAfterWrite(nameOf, invoice.customer_id),
	);
};

export const finalizeInvoice = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.finalize, invoiceId, nameOf);

export const voidInvoice = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.void, invoiceId, nameOf);

export const markInvoiceUncollectible = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.markUncollectible, invoiceId, nameOf);

const PDF_FILENAME = /filename="([^"]+)"/;
const responseSchema = z.instanceof(Response);

const pdfFileFrom = async (
	answer: unknown,
	noun: string,
): Promise<DomainFile> => {
	const parsed = responseSchema.safeParse(answer);
	const response = parsed.success ? parsed.data : null;
	const filename =
		response !== null
			? PDF_FILENAME.exec(
					response.headers.get("content-disposition") ?? "",
				)?.[1]
			: undefined;
	if (
		response === null ||
		response.headers.get("content-type") !== "application/pdf" ||
		filename === undefined
	) {
		throw new StudioDomainError(
			"domain_unavailable",
			`the instance answered ${noun} PDF read with something that is not a PDF.`,
		);
	}
	return new DomainFile(
		new Uint8Array(await response.arrayBuffer()),
		"application/pdf",
		filename,
	);
};

export const invoicePdf = async (
	api: DomainWriteCallables,
	invoiceId: string,
): Promise<DomainFile> => {
	requireInvoiceId(invoiceId);
	const pdf = api.invoices.pdf;
	if (pdf === undefined) {
		throw new StudioDomainError(
			"domain_unavailable",
			"This app's @senly/core is too old to render invoice PDFs. Upgrade @senly/core.",
		);
	}
	let answer: unknown;
	try {
		answer = await pdf({ params: { id: invoiceId } });
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
	return pdfFileFrom(answer, "an invoice");
};

export const creditNotePdf = async (
	api: DomainWriteCallables,
	creditNoteId: string,
): Promise<DomainFile> => {
	if (!creditNoteIdSchema.safeParse(creditNoteId).success) {
		throw new StudioDomainError(
			"unknown_credit_note",
			`"${creditNoteId}" is not a credit note id.`,
		);
	}
	const pdf = api.creditNotes?.pdf;
	if (pdf === undefined) {
		throw new StudioDomainError(
			"domain_unavailable",
			"This app's @senly/core is too old to render credit note PDFs. Upgrade @senly/core.",
		);
	}
	let answer: unknown;
	try {
		answer = await pdf({ params: { id: creditNoteId } });
	} catch (error) {
		throw toCreditNoteDomainError(error);
	}
	return pdfFileFrom(answer, "a credit note");
};

export const createInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	input: unknown,
): Promise<InvoiceLine> => {
	requireInvoiceId(invoiceId);
	const parsed = invoiceLineCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toInvoiceLine(
			invoiceLineFrom(
				await api.invoiceItems.create({
					body: { ...parsed.data, invoice_id: invoiceId },
				}),
			),
		);
	} catch (error) {
		throw toInvoiceDomainError(error, {
			INVOICE_ITEM_NOT_FOUND: "unknown_invoice",
		});
	}
};

const requireLineOnInvoice = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
): Promise<void> => {
	let line: SdkInvoiceLine;
	try {
		line = invoiceLineFrom(
			await api.invoiceItems.retrieve({ params: { id: lineId } }),
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
	if (line.invoice_id.toLowerCase() !== invoiceId.toLowerCase()) {
		throw new StudioDomainError(
			"unknown_invoice_line",
			`invoice "${invoiceId}" has no line "${lineId}".`,
		);
	}
};

export const updateInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
	patch: unknown,
): Promise<InvoiceLine> => {
	requireInvoiceId(invoiceId);
	requireLineId(lineId);
	const parsed = invoiceLineUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	await requireLineOnInvoice(api, invoiceId, lineId);

	try {
		return toInvoiceLine(
			invoiceLineFrom(
				await api.invoiceItems.update({
					params: { id: lineId },
					body: parsed.data,
				}),
			),
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

export const deleteInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
): Promise<InvoiceLineDeleted> => {
	requireInvoiceId(invoiceId);
	requireLineId(lineId);
	await requireLineOnInvoice(api, invoiceId, lineId);

	try {
		return deletedFrom(
			await api.invoiceItems.delete({ params: { id: lineId } }),
			"invoice line",
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

export type SubscriptionSummaryOf = (
	subscriptionId: string,
) => Promise<SubscriptionSummary>;

const sdkSubscriptionRowSchema = z.object({
	id: z.string(),
	currency: z.string().optional(),
	customer_id: z.string(),
	status: z.string(),
	items: z.array(z.unknown()),
	collection_method: z.string(),
	cancel_at_period_end: z.boolean(),
	canceled_at: z.number().nullable(),
	current_period_start: z.number(),
	current_period_end: z.number(),
	trial_end: z.number().nullable(),
	created_at: z.number(),
});

const sdkSubscriptionItemSchema = z.object({
	id: z.string(),
	created_at: z.number(),
	quantity: z.number(),
	price: z.object({
		product_id: z.string(),
		type: z.string(),
		unit_amount: z.number().nullable(),
		currency: z.string(),
		currency_options: z
			.record(
				z.string(),
				z.object({ unit_amount: z.number().nullable().optional() }),
			)
			.optional(),
		transform_quantity: z
			.object({
				divide_by: z.number().int().positive().nullable(),
				round: z.enum(TransformQuantityRound).nullable(),
			})
			.optional(),
		billing_interval: z.string().nullable(),
		billing_interval_count: z.number().nullable(),
	}),
});

const summaryFromAnswer = (answer: unknown): SubscriptionSummary | null => {
	const row = sdkSubscriptionRowSchema.safeParse(answer);
	if (!row.success) return null;
	const items = z.array(sdkSubscriptionItemSchema).safeParse(row.data.items);
	return toSubscriptionSummary(
		{ ...row.data, items: items.success ? items.data : [] },
		null,
		new Map(),
	);
};

const summaryAfterWrite = async (
	summaryOf: SubscriptionSummaryOf,
	subscriptionId: string,
	answer: SdkIdentifiable,
): Promise<SubscriptionSummary> => {
	try {
		return await summaryOf(subscriptionId);
	} catch (error) {
		const fallback = summaryFromAnswer(answer);
		if (fallback === null) throw error;
		logReadAfterWrite(error);
		return fallback;
	}
};

const requireSubscriptionId = (subscriptionId: string): void => {
	if (!subscriptionIdSchema.safeParse(subscriptionId).success) {
		throw new StudioDomainError(
			"unknown_subscription",
			`"${subscriptionId}" is not a subscription id.`,
		);
	}
};

const subscriptionCall = async (
	call: DomainWriteCall,
): Promise<SdkIdentifiable> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw toSubscriptionDomainError(error);
	}
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a subscription action with something that is not a subscription.",
		);
	}
	return answer;
};

const sdkProrationCreditSchema = z.object({
	invoice_id: z.string(),
	invoice_number: z.string().nullable(),
	amount: z.number(),
	currency: z.string(),
});

const sdkProrationRefundSchema = z.object({
	amount: z.number(),
	currency: z.string(),
	refunds: z.array(z.object({ id: z.string() })),
});

const sdkCancelProrationSchema = z.object({
	proration_credit: sdkProrationCreditSchema.nullable().optional(),
	proration_refund: sdkProrationRefundSchema.nullable().optional(),
});

type SdkProrationCredit = z.infer<typeof sdkProrationCreditSchema>;

const creditFrom = (
	credit: SdkProrationCredit | null | undefined,
): SubscriptionCredit | null =>
	credit === undefined || credit === null
		? null
		: {
				invoiceId: credit.invoice_id,
				invoiceNumber: credit.invoice_number,
				amount: credit.amount,
				currency: credit.currency,
			};

export const cancelSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionCancelResult> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionCancelInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { atPeriodEnd, prorate, refund } = parsed.data;

	const answer = await subscriptionCall(() =>
		api.subscriptions.cancel({
			params: { id: subscriptionId },
			body: {
				cancel_at_period_end: atPeriodEnd,
				prorate: atPeriodEnd ? false : prorate,
				refund: !atPeriodEnd && prorate && refund === true,
			},
		}),
	);
	const proration = sdkCancelProrationSchema.safeParse(answer);
	const refunded = proration.success
		? (proration.data.proration_refund ?? null)
		: null;
	const credit = proration.success
		? creditFrom(proration.data.proration_credit)
		: null;
	return {
		subscription: await summaryAfterWrite(summaryOf, subscriptionId, answer),
		credit,
		refund:
			refunded === null
				? null
				: {
						amount: refunded.amount,
						currency: refunded.currency,
						refundIds: refunded.refunds.map((entry) => entry.id),
					},
	};
};

export const keepSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const answer = await subscriptionCall(() =>
		api.subscriptions.update({
			params: { id: subscriptionId },
			body: { cancel_at_period_end: false },
		}),
	);
	return summaryAfterWrite(summaryOf, subscriptionId, answer);
};

export type PendingScheduleOf = (
	subscriptionId: string,
) => Promise<string | null>;

export const cancelSubscriptionChange = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
	pendingScheduleOf: PendingScheduleOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionCancelChangeInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { scheduleId } = parsed.data;
	if ((await pendingScheduleOf(subscriptionId)) !== scheduleId) {
		throw new StudioDomainError(
			"subscription_status_changed",
			`"${scheduleId}" is not the pending change on ${subscriptionId}; the subscription page shows its current change.`,
		);
	}
	const schedules = api.subscriptionSchedules;
	if (!schedules) {
		throw new StudioDomainError(
			"domain_unavailable",
			"This Senly instance has no subscription schedule routes; the pending change stays in place.",
		);
	}
	await subscriptionCall(() =>
		schedules.cancel({ params: { id: scheduleId } }),
	);
	return summaryOf(subscriptionId);
};

const PAUSE_BEHAVIOR: Record<SubscriptionPauseInput["invoices"], string> = {
	draft: "KEEP_AS_DRAFT",
	void: "VOID",
	uncollectible: "MARK_UNCOLLECTIBLE",
};

export const pauseSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionPauseInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await subscriptionCall(() =>
		api.subscriptions.pause({
			params: { id: subscriptionId },
			body: { pause_behavior: PAUSE_BEHAVIOR[parsed.data.invoices] },
		}),
	);
	return summaryAfterWrite(summaryOf, subscriptionId, answer);
};

export const resumeSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionResumeInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await subscriptionCall(() =>
		api.subscriptions.resume({
			params: { id: subscriptionId },
			body: parsed.data.billRestOfPeriod
				? { proration_behavior: "CREATE_PRORATIONS" }
				: {},
		}),
	);
	return summaryAfterWrite(summaryOf, subscriptionId, answer);
};

export const setSubscriptionBillingThreshold = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionBillingThresholdInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { amountGte } = parsed.data;

	const answer = await subscriptionCall(() =>
		api.subscriptions.update({
			params: { id: subscriptionId },
			body: {
				billing_thresholds:
					amountGte === null ? null : { amount_gte: amountGte },
			},
		}),
	);
	return summaryAfterWrite(summaryOf, subscriptionId, answer);
};

export type CheckoutSessionSummaryOf = (
	sessionId: string,
) => Promise<CheckoutSessionSummary>;

const requireCheckoutSessionId = (sessionId: string): void => {
	if (!checkoutSessionIdSchema.safeParse(sessionId).success) {
		throw new StudioDomainError(
			"unknown_checkout_session",
			`"${sessionId}" is not a checkout session id.`,
		);
	}
};

const checkoutCall = async (
	call: DomainWriteCall,
): Promise<SdkIdentifiable> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw toCheckoutSessionDomainError(error);
	}
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a checkout session write with something that is not a checkout session.",
		);
	}
	return answer;
};

type CheckoutSessionCreateBody = {
	mode: "PAYMENT";
	customer_id: string;
	line_items: Array<{ price_id: string; quantity: number }>;
	success_url: string;
	cancel_url: string;
	checkout?: { base_url: string };
};

export const createCheckoutSession = async (
	api: DomainWriteCallables,
	input: unknown,
	summaryOf: CheckoutSessionSummaryOf,
): Promise<CheckoutSessionSummary> => {
	const parsed = checkoutSessionCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { customerId, lineItems, successPath, cancelPath, linkBaseUrl } =
		parsed.data;

	const body: CheckoutSessionCreateBody = {
		mode: "PAYMENT",
		customer_id: customerId,
		line_items: lineItems.map((line) => ({
			price_id: line.priceId,
			quantity: line.quantity,
		})),
		success_url: successPath,
		cancel_url: cancelPath,
	};
	if (linkBaseUrl !== undefined) {
		body.checkout = { base_url: linkBaseUrl };
	}

	const answer = await checkoutCall(() =>
		api.checkout.sessions.create({
			body,
			headers: { "idempotency-key": parsed.data.idempotencyKey },
		}),
	);
	return summaryOf(answer.id);
};

export const expireCheckoutSession = async (
	api: DomainWriteCallables,
	sessionId: string,
	summaryOf: CheckoutSessionSummaryOf,
): Promise<CheckoutSessionSummary> => {
	requireCheckoutSessionId(sessionId);
	const answer = await checkoutCall(() =>
		api.checkout.sessions.expire({ params: { id: sessionId } }),
	);
	return summaryOf(answer.id);
};

// STRUCTURAL: translates SDK errors from heterogeneous meter and usage endpoints; each caller validates the returned payload at its boundary.
const meterCall = async (
	call: DomainWriteCall,
	fallback: "domain_unavailable" | "write_failed" = "write_failed",
): Promise<unknown> => {
	try {
		return await call();
	} catch (error) {
		throw toMeterDomainError(error, fallback);
	}
};

const requireMeterId = (meterId: string): void => {
	if (!meterIdSchema.safeParse(meterId).success) {
		throw new StudioDomainError(
			"unknown_meter",
			`"${meterId}" is not a meter id.`,
		);
	}
};

const sdkMeterGuardSchema = z.object({
	id: z.string(),
	event_name: z.string(),
});

const meterFrom = (value: unknown): SdkMeter => {
	if (!sdkMeterGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a meter write with something that is not a meter.",
		);
	}
	// SAFETY: meters.create/update answers with SdkMeter; verified id and event_name via sdkMeterGuardSchema.
	return value as SdkMeter;
};

const sdkUsageEventGuardSchema = z.object({
	id: z.string(),
	external_customer_id: z.string(),
});

const usageEventFrom = (value: unknown): SdkUsageEvent => {
	if (!sdkUsageEventGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a usage event write with something that is not a usage event.",
		);
	}
	// SAFETY: meterEvents.create answers with SdkUsageEvent; verified id and external_customer_id via sdkUsageEventGuardSchema.
	return value as SdkUsageEvent;
};

const sdkMeterUsageSchema = z.object({
	meter_id: z.string(),
	customer_id: z.string(),
	period_start: z.number(),
	period_end: z.number(),
	measured_usage: z.number(),
	available_credits: z.number(),
	credited_usage: z.number(),
	billable_usage: z.number(),
});

type MeterCreateBody = {
	name: string;
	slug: string;
	event_name: string;
	aggregation: string;
	aggregation_property?: string;
};

export const createMeter = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<MeterSummary> => {
	const parsed = meterCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { name, slug, eventName, aggregation, aggregationProperty } =
		parsed.data;
	const body: MeterCreateBody = {
		name,
		slug,
		event_name: eventName,
		aggregation,
	};
	if (aggregationProperty !== undefined) {
		body.aggregation_property = aggregationProperty;
	}
	const answer = await meterCall(() => api.meters.create({ body }));
	return toMeterSummary(meterFrom(answer));
};

type MeterUpdateBody = {
	name?: string;
	active?: boolean;
};

export const updateMeter = async (
	api: DomainWriteCallables,
	meterId: string,
	patch: unknown,
): Promise<MeterSummary> => {
	requireMeterId(meterId);
	const parsed = meterUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { name, active } = parsed.data;
	const body: MeterUpdateBody = {};
	if (name !== undefined) body.name = name;
	if (active !== undefined) body.active = active;
	const answer = await meterCall(() =>
		api.meters.update({
			params: { id: meterId },
			body,
		}),
	);
	return toMeterSummary(meterFrom(answer));
};

export const meterUsage = async (
	api: DomainWriteCallables,
	meterId: string,
	query: MeterUsageQuery,
): Promise<MeterUsage> => {
	requireMeterId(meterId);
	const answer = sdkMeterUsageSchema.safeParse(
		await meterCall(
			() =>
				api.meters.usage({
					params: { id: meterId },
					query: {
						customer_id: query.customer,
						period_start: new Date(query.start),
						period_end: new Date(query.end),
					},
				}),
			"domain_unavailable",
		),
	);
	if (!answer.success) {
		throw new StudioDomainError(
			"domain_unavailable",
			"the instance answered a usage read with something that is not usage.",
		);
	}
	const usage = answer.data;
	return {
		meterId: usage.meter_id,
		customerId: usage.customer_id,
		periodStart: isoFromUnix(usage.period_start),
		periodEnd: isoFromUnix(usage.period_end),
		measured: usage.measured_usage,
		credited: usage.credited_usage,
		billable: usage.billable_usage,
	};
};

export type UsageCustomerOf = (
	customerId: string,
) => Promise<UsageCustomer | null>;

export const createUsageEvent = async (
	api: DomainWriteCallables,
	input: unknown,
	customerOf: UsageCustomerOf,
	now: Date,
): Promise<UsageEventSummary> => {
	const parsed = usageEventCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { customerId, eventName, properties, timestamp, idempotencyKey } =
		parsed.data;

	const customer = await customerOf(customerId);
	if (customer === null) {
		throw new StudioDomainError(
			"invalid_input",
			`customerId: no customer "${customerId}" on this instance.`,
		);
	}
	const externalId = customer.externalId;
	if (externalId === null || externalId === "") {
		throw new StudioDomainError(
			"customer_has_no_external_id",
			`customer "${customerId}" has no external id, and a usage event finds its customer by it.`,
		);
	}
	const answer = await meterCall(() =>
		api.meterEvents.create({
			body: {
				external_customer_id: externalId,
				event_name: eventName,
				properties,
				idempotency_key: idempotencyKey,
				timestamp: timestamp === undefined ? now : new Date(timestamp),
			},
		}),
	);
	return toUsageEventSummary(usageEventFrom(answer), customer.name);
};

export type SdkTestClock = {
	id: string;
	name: string;
	frozen_time: number;
	status: TestClockStatus;
	advance_target: number | null;
	failure: TestClockFailure | null;
	created_at: number;
};

const testClocksOf = (
	api: DomainWriteCallables,
): NonNullable<DomainWriteCallables["testClocks"]> => {
	if (api.testClocks === undefined) {
		throw new StudioDomainError(
			"test_clocks_disabled",
			"This app's @senly/core has no test clocks. Upgrade it and set `testClocks: true` in createSenly to use them.",
		);
	}
	return api.testClocks;
};

const sdkTestClockGuardSchema = z.object({
	id: z.string(),
	frozen_time: z.number(),
	status: testClockStatusSchema,
});

const testClockFrom = (value: unknown): SdkTestClock => {
	if (!sdkTestClockGuardSchema.safeParse(value).success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a test clock call with something that is not a test clock.",
		);
	}
	// SAFETY: testClocks endpoints answer with SdkTestClock; verified id, frozen_time, and status via sdkTestClockGuardSchema.
	return value as SdkTestClock;
};

export const toTestClockSummary = (clock: SdkTestClock): TestClockSummary => ({
	id: clock.id,
	name: clock.name,
	frozenTime: isoFromUnix(clock.frozen_time),
	status: clock.status,
	advanceTarget: isoFromUnixOrNull(clock.advance_target),
	failure: clock.failure,
	createdAt: isoFromUnix(clock.created_at),
});

const sdkTestClockPageSchema = z.object({
	data: z.array(z.unknown()),
	has_more: z.unknown().optional(),
});

export const listTestClocks = async (
	api: DomainWriteCallables,
	query: TestClockListQuery,
): Promise<{ data: TestClockSummary[]; hasMore: boolean }> => {
	const testClocks = testClocksOf(api);
	try {
		const page = await testClocks.list({
			query:
				query.startingAfter === undefined
					? { limit: query.limit }
					: { limit: query.limit, starting_after: query.startingAfter },
		});
		const parsedPage = sdkTestClockPageSchema.safeParse(page);
		if (!parsedPage.success) {
			throw new StudioDomainError(
				"domain_unavailable",
				"the instance answered the test clock list with something that is not a list.",
			);
		}
		return {
			data: parsedPage.data.data.map((clock) =>
				toTestClockSummary(testClockFrom(clock)),
			),
			hasMore: parsedPage.data.has_more === true,
		};
	} catch (error) {
		throw toTestClockDomainError(error, "domain_unavailable");
	}
};

export const retrieveTestClock = async (
	api: DomainWriteCallables,
	testClockId: string,
): Promise<TestClockSummary> => {
	const testClocks = testClocksOf(api);
	try {
		return toTestClockSummary(
			testClockFrom(await testClocks.retrieve({ params: { id: testClockId } })),
		);
	} catch (error) {
		throw toTestClockDomainError(error, "domain_unavailable");
	}
};

export const createTestClock = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<TestClockSummary> => {
	const testClocks = testClocksOf(api);
	const parsed = testClockCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toTestClockSummary(
			testClockFrom(
				await testClocks.create({
					body: {
						name: parsed.data.name,
						frozen_time: Math.floor(Date.parse(parsed.data.frozenTime) / 1000),
					},
				}),
			),
		);
	} catch (error) {
		throw toTestClockDomainError(error);
	}
};

export const advanceTestClock = async (
	api: DomainWriteCallables,
	testClockId: string,
	input: unknown,
): Promise<TestClockSummary> => {
	const testClocks = testClocksOf(api);
	const parsed = testClockAdvanceInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toTestClockSummary(
			testClockFrom(
				await testClocks.advance({
					params: { id: testClockId },
					body: { to: Math.floor(Date.parse(parsed.data.to) / 1000) },
				}),
			),
		);
	} catch (error) {
		throw toTestClockDomainError(error);
	}
};

export const deleteTestClock = async (
	api: DomainWriteCallables,
	testClockId: string,
): Promise<TestClockDeleted> => {
	const testClocks = testClocksOf(api);
	try {
		return deletedFrom(
			await testClocks.delete({ params: { id: testClockId } }),
			"test clock",
		);
	} catch (error) {
		throw toTestClockDeleteDomainError(error);
	}
};
