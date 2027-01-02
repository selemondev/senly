import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

import { subscriptionResponseSchema } from "./subscription.schema";

const CustomerIdSchema = publicIdSchema("cus");
const InvoiceIdSchema = publicIdSchema("in");
const SubscriptionIdSchema = publicIdSchema("sub");
const PaymentIntentIdSchema = publicIdSchema("pi");
const SubscriptionItemIdSchema = publicIdSchema("si");
const PaymentMethodIdSchema = publicIdSchema("pm");
const PriceIdSchema = publicIdSchema("price");
const ProductIdSchema = publicIdSchema("prod");
const CustomerPortalSessionIdSchema = publicIdSchema("cps");
const MeterIdSchema = publicIdSchema("mtr");
const TimestampSchema = z.number().int();
const TokenSchema = z.string().min(1).max(256);

const CUSTOMER_PORTAL_SESSION_DEFAULT_TTL_SECONDS = 3600;
const CUSTOMER_PORTAL_SESSION_MIN_TTL_SECONDS = 300;
const CUSTOMER_PORTAL_SESSION_MAX_TTL_SECONDS = 86_400;

export const customerPortalSessionCreateRequestSchema = z.object({
	customer_id: CustomerIdSchema,
	expires_in: z
		.number()
		.int()
		.min(CUSTOMER_PORTAL_SESSION_MIN_TTL_SECONDS)
		.max(CUSTOMER_PORTAL_SESSION_MAX_TTL_SECONDS)
		.default(CUSTOMER_PORTAL_SESSION_DEFAULT_TTL_SECONDS),
	portal: z
		.object({
			base_url: z.url().max(2048),
			path: z.string().max(255).optional(),
		})
		.optional(),
});

export const customerPortalSessionRetrieveRequestSchema = z.object({
	id: CustomerPortalSessionIdSchema,
});

export const customerPortalSessionListRequestSchema = z.object({
	customer_id: CustomerIdSchema,
	limit: z.coerce.number().int().positive().max(100).default(10),
	starting_after: CustomerPortalSessionIdSchema.optional(),
});

export const customerPortalSessionRevokeAllRequestSchema = z.object({
	customer_id: CustomerIdSchema,
});

export const customerPortalSessionRevokeAllResponseSchema = z.object({
	object: z.literal("customer_portal_session_revocation"),
	customer_id: CustomerIdSchema,
	revoked: z.number().int().min(0),
});

export const customerPortalSessionResponseSchema = z.object({
	id: CustomerPortalSessionIdSchema,
	object: z.literal("customer_portal_session"),
	customer_id: CustomerIdSchema,
	expires_at: TimestampSchema,
	revoked_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
});

export const customerPortalSessionCreateResponseSchema =
	customerPortalSessionResponseSchema.extend({
		token: z.string(),
		url: z.string(),
	});

export const customerPortalTokenRequestSchema = z.object({
	token: TokenSchema,
});

export const customerPortalInvoiceRequestSchema = z.object({
	token: TokenSchema,
	id: InvoiceIdSchema,
});

export const customerPortalSubscriptionRequestSchema = z.object({
	token: TokenSchema,
	id: SubscriptionIdSchema,
});

export const customerPortalPaymentMethodRequestSchema = z.object({
	token: TokenSchema,
	id: PaymentMethodIdSchema,
});

export const customerPortalInvoiceListRequestSchema = z.object({
	limit: z.coerce.number().int().positive().max(100).default(24),
	starting_after: InvoiceIdSchema.optional(),
});

export const customerPortalInvoicePayRequestSchema = z.object({
	phone_number: z.string().max(32).optional(),
});

export const customerPortalPaymentMethodCreateRequestSchema = z.object({
	phone_number: z.string().max(32),
});

const CustomerPortalPaymentMethodSchema = z.object({
	id: PaymentMethodIdSchema,
	object: z.literal("payment_method"),
	provider: z.string(),
	phone_number: z.string(),
	is_default: z.boolean(),
});

export const customerPortalPaymentMethodResponseSchema =
	CustomerPortalPaymentMethodSchema;

export const customerPortalPaymentMethodConfirmationResponseSchema = z.object({
	object: z.literal("payment_method_confirmation"),
	status: z.literal("pending"),
	phone_number: z.string(),
	payment_intent_id: PaymentIntentIdSchema,
	amount: z.number().int(),
	currency: z.string(),
});

export const customerPortalSummaryResponseSchema = z.object({
	object: z.literal("customer_portal"),
	customer: z.object({
		id: CustomerIdSchema,
		name: z.string().nullable(),
		email: z.string().nullable(),
		phone_number: z.string().nullable(),
	}),
	merchant: z.object({ name: z.string() }),
	default_payment_method: CustomerPortalPaymentMethodSchema.nullable(),
	open_invoice_count: z.number().int().nonnegative(),
	amount_due: z.number().int().nonnegative(),
	credit_balance: z.number().int().nonnegative(),
	currency: z.string(),
	amounts_due: z.record(z.string(), z.number().int().nonnegative()),
	balances: z.record(z.string(), z.number().int()),
	expires_at: TimestampSchema,
});

const CustomerPortalInvoiceSchema = z.object({
	id: InvoiceIdSchema,
	object: z.literal("invoice"),
	number: z.string().nullable(),
	status: z.string(),
	currency: z.string(),
	total: z.number().int(),
	amount_paid: z.number().int(),
	balance_applied: z.number().int().nonnegative(),
	amount_due: z.number().int(),
	due_date: TimestampSchema.nullable(),
	period: z.object({
		start: TimestampSchema.nullable(),
		end: TimestampSchema.nullable(),
	}),
	created_at: TimestampSchema,
	finalized_at: TimestampSchema.nullable(),
	paid_at: TimestampSchema.nullable(),
	pay_url: z.string().nullable(),
});

export const customerPortalInvoiceResponseSchema = CustomerPortalInvoiceSchema;

export const customerPortalInvoicePayResponseSchema = z.object({
	object: z.literal("invoice_pay_token"),
	token: z.string(),
	pay_url: z.string(),
	invoice_id: InvoiceIdSchema,
	invoice_status: z.literal("OPEN"),
	currency: z.string(),
	amount_due: z.number().int().positive(),
});

export const customerPortalPaymentAttemptResponseSchema = z.object({
	object: z.literal("payment_attempt"),
	status: z.literal("pending"),
	invoice_id: InvoiceIdSchema,
	invoice_status: z.enum(["OPEN", "UNCOLLECTIBLE"]),
});

export const customerPortalPlanChangeRequestSchema = z.strictObject({
	from_price_id: PriceIdSchema,
	price_id: PriceIdSchema,
	quantity: z.int().positive(),
	period_end: z.int(),
	apply_at: z.enum(["now", "period_end"]),
});
export type CustomerPortalPlanChangeRequest = z.infer<
	typeof customerPortalPlanChangeRequestSchema
>;
const planOption = customerPortalPlanChangeRequestSchema.extend({
	product_name: z.string(),
	unit_amount: z.int().nonnegative(),
	currency: z.string(),
	kind: z.enum(["upgrade", "downgrade", "switch"]),
});

const CustomerPortalSubscriptionSchema = z.object({
	plan_changes: z.array(planOption).optional(),
	scheduled_plan: planOption.optional(),
	id: SubscriptionIdSchema,
	object: z.literal("subscription"),
	status: z.string(),
	collection_method: subscriptionResponseSchema.shape.collection_method,
	payment_method_id: PaymentMethodIdSchema.nullable(),
	items: z.array(
		z.object({
			id: SubscriptionItemIdSchema,
			price_id: PriceIdSchema,
			product_id: ProductIdSchema,
			product_name: z.string().nullable(),
			unit_amount: z.number().int().nullable(),
			currency: z.string(),
			billing_interval: z.string().nullable(),
			billing_interval_count: z.number().int().nullable(),
			quantity: z.number(),
			billable_quantity: z.number().int().nonnegative().optional(),
		}),
	),
	current_period_start: TimestampSchema,
	current_period_end: TimestampSchema,
	trial_end: TimestampSchema.nullable(),
	cancel_at_period_end: z.boolean(),
	cancel_at: TimestampSchema.nullable(),
	canceled_at: TimestampSchema.nullable(),
	ended_at: TimestampSchema.nullable(),
	paused_at: TimestampSchema.nullable(),
});

export const customerPortalSubscriptionResponseSchema =
	CustomerPortalSubscriptionSchema;

const CustomerPortalMeterUsageSchema = z.object({
	object: z.literal("meter_usage"),
	meter_id: MeterIdSchema,
	meter_name: z.string(),
	subscription_id: SubscriptionIdSchema,
	period_start: TimestampSchema,
	period_end: TimestampSchema,
	measured_usage: z.number().int().nonnegative(),
	available_credits: z.number().int().nonnegative(),
	billable_usage: z.number().int().nonnegative(),
});

export const customerPortalMeterUsageResponseSchema =
	CustomerPortalMeterUsageSchema;

export type CustomerPortalSessionListRequest = z.infer<
	typeof customerPortalSessionListRequestSchema
>;
export type CustomerPortalSessionRevokeAllRequest = z.infer<
	typeof customerPortalSessionRevokeAllRequestSchema
>;
export type CustomerPortalSessionRevokeAllResponse = z.infer<
	typeof customerPortalSessionRevokeAllResponseSchema
>;
export type CustomerPortalSessionCreateRequest = z.infer<
	typeof customerPortalSessionCreateRequestSchema
>;
export type CustomerPortalInvoiceListRequest = z.infer<
	typeof customerPortalInvoiceListRequestSchema
>;
export type CustomerPortalInvoicePayRequest = z.infer<
	typeof customerPortalInvoicePayRequestSchema
>;
export type CustomerPortalPaymentMethodCreateRequest = z.infer<
	typeof customerPortalPaymentMethodCreateRequestSchema
>;
export type CustomerPortalPaymentMethod = z.infer<
	typeof customerPortalPaymentMethodResponseSchema
>;
export type CustomerPortalPaymentMethodConfirmation = z.infer<
	typeof customerPortalPaymentMethodConfirmationResponseSchema
>;
export type CustomerPortalInvoice = z.infer<
	typeof customerPortalInvoiceResponseSchema
>;
export type CustomerPortalInvoicePayResponse = z.infer<
	typeof customerPortalInvoicePayResponseSchema
>;
export type CustomerPortalSubscription = z.infer<
	typeof customerPortalSubscriptionResponseSchema
>;
export type CustomerPortalSessionResponse = z.infer<
	typeof customerPortalSessionResponseSchema
>;
export type CustomerPortalMeterUsage = z.infer<
	typeof customerPortalMeterUsageResponseSchema
>;
