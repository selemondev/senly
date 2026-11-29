import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { checkoutSessionLineItemCreateRequestSchema } from "./checkout-session-line-items.schema";
import { publishedCurrencySchema } from "./published-currency";

const PaymentLinkIdSchema = publicIdSchema("plink");
const RedirectPathSchema = z
	.string()
	.min(1)
	.regex(
		/^\/(?![/\\])[^\\\p{Cc}]*$/u,
		"Expected an app-relative path starting with '/'",
	);

export const paymentLinkCreateRequestSchema = z.object({
	line_items: z
		.array(
			checkoutSessionLineItemCreateRequestSchema.extend({
				price_id:
					checkoutSessionLineItemCreateRequestSchema.shape.price_id.describe(
						"Active price the link sells.",
					),
			}),
		)
		.min(1),
	currency: publishedCurrencySchema
		.optional()
		.describe(
			"Optional currency for the link. Defaults to the first price's currency.",
		),
	success_url: RedirectPathSchema.meta({
		example: "/checkout/success",
	}).describe(
		"App-relative path each opened session redirects to after payment.",
	),
	cancel_url: RedirectPathSchema.meta({
		example: "/checkout/cancel",
	}).describe("App-relative path each opened session redirects to on cancel."),
	checkout: z.object({
		base_url: z.url(),
		path: z
			.string()
			.min(1)
			.optional()
			.describe(
				"Route of the checkout page each opened session uses. Defaults to '/checkout'.",
			),
		link_path: z
			.string()
			.min(1)
			.optional()
			.describe("Route of the page that sells the link. Defaults to '/buy'."),
	}),
	allow_promotion_codes: z
		.boolean()
		.optional()
		.describe(
			"Lets visitors enter a discount code on each opened session. Defaults to false.",
		),
	trial_period_days: z
		.number()
		.int()
		.min(1)
		.max(730)
		.optional()
		.describe(
			"Free trial days on subscriptions the link starts. SUBSCRIPTION links only.",
		),
	purchase_limit: z
		.number()
		.int()
		.min(1)
		.max(1_000_000)
		.optional()
		.describe(
			"Places the link sells. A session that is complete, or open and unexpired, holds one place. A link with every place held refuses new sessions with 409 PAYMENT_LINK_SOLD_OUT.",
		),
	ends_at: z
		.number()
		.int()
		.min(0)
		.max(253_402_300_799)
		.optional()
		.describe(
			"Unix seconds after which the link refuses new sessions with 409 PAYMENT_LINK_ENDED. Must be in the future.",
		),
	test_clock_id: publicIdSchema("clock").optional(),
	metadata: metadataSchema.optional(),
});

export const paymentLinkUpdateRequestSchema = z
	.object({
		active: z.boolean().optional(),
		allow_promotion_codes: z.boolean().optional(),
		metadata: metadataSchema.optional(),
	})
	.refine(
		(body) =>
			body.active !== undefined ||
			body.allow_promotion_codes !== undefined ||
			body.metadata !== undefined,
		"Send at least one of active, allow_promotion_codes or metadata",
	);

export const paymentLinkIdRequestSchema = z.object({
	id: PaymentLinkIdSchema,
});

export const paymentLinkTokenRequestSchema = z.object({
	token: z.string().min(1).max(255),
});

export const paymentLinkListRequestSchema = z.object({
	active: z
		.enum(["true", "false"])
		.transform((value) => value === "true")
		.optional()
		.describe("Filter by active state."),
	limit: z.coerce.number().int().positive().max(100).default(10),
	starting_after: PaymentLinkIdSchema.optional(),
});

export const paymentLinkVisitRequestSchema = z.object({
	email: z.email().max(255).describe("Visitor's email address."),
	name: z
		.string()
		.trim()
		.min(1)
		.max(255)
		.optional()
		.describe("Visitor's name, saved on a new customer."),
});

export const paymentLinkResponseSchema = z.object({
	id: PaymentLinkIdSchema,
	object: z.literal("payment_link"),
	mode: z.enum(["PAYMENT", "SUBSCRIPTION"]),
	currency: publishedCurrencySchema,
	active: z.boolean(),
	token: z.string(),
	url: z.url(),
	line_items: z.array(checkoutSessionLineItemCreateRequestSchema),
	success_url: RedirectPathSchema,
	cancel_url: RedirectPathSchema,
	allow_promotion_codes: z.boolean(),
	trial_period_days: z.number().int().nullable(),
	purchase_limit: z.number().int().nullable(),
	ends_at: z.number().int().nullable(),
	test_clock_id: publicIdSchema("clock").nullable(),
	metadata: metadataSchema,
	created_at: z.number().int(),
	updated_at: z.number().int(),
});

export const paymentLinkListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(paymentLinkResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const paymentLinkPublicResponseSchema = z.object({
	object: z.literal("payment_link"),
	token: z.string(),
	mode: z.enum(["PAYMENT", "SUBSCRIPTION"]),
	active: z.boolean(),
	allow_promotion_codes: z.boolean(),
	trial_period_days: z.number().int().nullable(),
	line_items: z.array(
		z.object({
			price_id: publicIdSchema("price"),
			quantity: z.number().int().min(1),
			description: z.string(),
			type: z.string(),
			billing_interval: z.string().nullable(),
			billing_interval_count: z.number().int().nullable(),
			unit_amount: z.number().int().nullable(),
			amount: z.number().int().nullable(),
		}),
	),
	currency: z.string().nullable(),
	amount_total: z.number().int().nullable(),
});

export const paymentLinkVisitResponseSchema = z.object({
	object: z.literal("checkout_session"),
	id: publicIdSchema("cs"),
	public_token: z.string().nullable(),
	url: z.string().nullable(),
	payment_link_id: PaymentLinkIdSchema,
});

export type PaymentLinkCreateRequest = z.infer<
	typeof paymentLinkCreateRequestSchema
>;
export type PaymentLinkUpdateRequest = z.infer<
	typeof paymentLinkUpdateRequestSchema
>;
export type PaymentLinkVisitRequest = z.infer<
	typeof paymentLinkVisitRequestSchema
>;
export type PaymentLinkResponse = z.infer<typeof paymentLinkResponseSchema>;
export type PaymentLinkListResponse = z.infer<
	typeof paymentLinkListResponseSchema
>;
export type PaymentLinkPublicResponse = z.infer<
	typeof paymentLinkPublicResponseSchema
>;
export type PaymentLinkVisitResponse = z.infer<
	typeof paymentLinkVisitResponseSchema
>;
