import {
	CheckoutSessionMode,
	CheckoutSessionStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import {
	checkoutSessionLineItemCreateRequestSchema,
	checkoutSessionLineItemResponseSchema,
} from "./checkout-session-line-items.schema";

const MetadataSchema = metadataSchema;
const RedirectPathSchema = z
	.string()
	.min(1)
	.regex(
		/^\/(?![/\\])[^\\\p{Cc}]*$/u,
		"Expected an app-relative path starting with '/'",
	);
const CheckoutLinkConfigSchema = z.object({
	base_url: z.url(),
	path: z.string().min(1).optional(),
});
const CheckoutLinkSchema = z.object({
	token: z.string(),
	path: z.string(),
	url: z.url(),
});
const CheckoutSessionStatusSchema = z.enum(
	Object.values(CheckoutSessionStatus) as [string, ...string[]],
);
const CheckoutSessionModeSchema = z.enum(
	Object.values(CheckoutSessionMode) as [string, ...string[]],
);
const CustomerIdSchema = publicIdSchema("cus");
const PaymentMethodIdSchema = publicIdSchema("pm");
const CheckoutSessionIdSchema = publicIdSchema("cs");
const PaymentIntentIdSchema = publicIdSchema("pi");
const SubscriptionIdSchema = publicIdSchema("sub");
const TestClockIdSchema = publicIdSchema("clock");
const CheckoutSessionIdRequestSchema = z.object({
	id: CheckoutSessionIdSchema,
});

export const CheckoutSessionCreateRequestSchema = z.object({
	mode: CheckoutSessionModeSchema,
	customer_id: CustomerIdSchema,
	success_url: RedirectPathSchema,
	cancel_url: RedirectPathSchema,
	line_items: z.array(checkoutSessionLineItemCreateRequestSchema).min(1),
	payment_method_id: PaymentMethodIdSchema.optional(),
	metadata: MetadataSchema.optional(),
	checkout: CheckoutLinkConfigSchema.optional(),
});

export const CheckoutSessionRetrieveRequestSchema =
	CheckoutSessionIdRequestSchema;

export const CheckoutSessionExpireRequestSchema =
	CheckoutSessionIdRequestSchema;

export const CheckoutSessionListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		status: CheckoutSessionStatusSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: CheckoutSessionIdSchema.optional(),
		ending_before: CheckoutSessionIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const CheckoutSessionResponseSchema = z.object({
	id: CheckoutSessionIdSchema,
	object: z.literal("checkout_session"),
	mode: CheckoutSessionModeSchema,
	customer_id: CustomerIdSchema,
	customer_email: z.email(),
	public_token: z.string().nullable(),
	status: CheckoutSessionStatusSchema,
	url: z.url().nullable(),
	checkout_link: CheckoutLinkSchema.nullable(),
	success_url: RedirectPathSchema.nullable(),
	cancel_url: RedirectPathSchema.nullable(),
	payment_intent_id: PaymentIntentIdSchema.nullable(),
	subscription_id: SubscriptionIdSchema.nullable(),
	test_clock_id: TestClockIdSchema.nullable(),
	line_items: z.array(checkoutSessionLineItemResponseSchema),
	expires_at: z.number().int(),
	metadata: MetadataSchema,
	created_at: z.number().int(),
	updated_at: z.number().int().nullable(),
	completed_at: z.number().int().nullable(),
});

const CheckoutSessionPublicPaymentSchema = z.object({
	status: z.enum(PaymentIntentStatus),
	failure_code: z.string().nullable(),
	failure_message: z.string().nullable(),
});

const CheckoutSessionPublicLineItemSchema =
	checkoutSessionLineItemResponseSchema.extend({
		description: z.string().describe("The product name."),
		unit_amount: z
			.number()
			.int()
			.nullable()
			.describe(
				"Price of one unit in minor units. Null when the line total is not unit_amount times quantity, as with tiered and package prices.",
			),
		amount: z.number().int().describe("Line total before tax, in minor units."),
		tax_amount: z
			.number()
			.int()
			.describe("Product tax on the line, in minor units."),
	});

export const CheckoutSessionPublicResponseSchema =
	CheckoutSessionResponseSchema.omit({
		customer_id: true,
		customer_email: true,
		payment_intent_id: true,
		test_clock_id: true,
		metadata: true,
		line_items: true,
	}).extend({
		line_items: z.array(CheckoutSessionPublicLineItemSchema),
		currency: z
			.string()
			.nullable()
			.describe(
				"Currency of every line. Null when the session has no lines or its lines use different currencies.",
			),
		amount_subtotal: z
			.number()
			.int()
			.describe("Sum of the line totals before tax, in minor units."),
		amount_tax: z
			.number()
			.int()
			.describe("Sum of the product tax on every line, in minor units."),
		amount_total: z
			.number()
			.int()
			.describe(
				"Amount the payment charges: amount_subtotal plus amount_tax, in minor units.",
			),
		payment: CheckoutSessionPublicPaymentSchema.nullable(),
	});

export const CheckoutSessionListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(CheckoutSessionResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type CheckoutSessionCreateRequest = z.infer<
	typeof CheckoutSessionCreateRequestSchema
>;
export type CheckoutSessionRetrieveRequest = z.infer<
	typeof CheckoutSessionRetrieveRequestSchema
>;
export type CheckoutSessionExpireRequest = z.infer<
	typeof CheckoutSessionExpireRequestSchema
>;
export type CheckoutSessionListRequest = z.infer<
	typeof CheckoutSessionListRequestSchema
>;
export type CheckoutSessionResponse = z.infer<
	typeof CheckoutSessionResponseSchema
>;
export type CheckoutSessionPublicResponse = z.infer<
	typeof CheckoutSessionPublicResponseSchema
>;
export type CheckoutSessionListResponse = z.infer<
	typeof CheckoutSessionListResponseSchema
>;
