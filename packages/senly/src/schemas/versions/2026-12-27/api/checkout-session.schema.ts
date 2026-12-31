import * as z from "zod";

import * as previous from "../../2026-11-26/api/checkout-session.schema";
import { CheckoutSessionClosedPublicResponseSchema } from "../../2026-11-26/api/checkout-session.schema";
import { publishedCurrencySchema } from "./published-currency";

export const CheckoutSessionCreateRequestSchema = z
	.object({
		...previous.CheckoutSessionCreateRequestSchema.shape,
		currency: publishedCurrencySchema
			.optional()
			.describe(
				"Optional currency for the checkout session. Defaults to the currency shared by all line item prices.",
			),
	})
	.refine(
		(data) => Boolean(data.customer_id) !== Boolean(data.customer_email),
		{
			message: "Pass exactly one of customer_id or customer_email",
			path: ["customer_id"],
		},
	);

export const CheckoutSessionSwitchCurrencyRequestSchema =
	previous.CheckoutSessionSwitchCurrencyRequestSchema.extend({
		currency: publishedCurrencySchema.describe(
			"Target 3-letter ISO currency code from alternate_currencies (or the current currency for a no-op).",
		),
	});

export const CheckoutSessionResponseSchema =
	previous.CheckoutSessionResponseSchema.extend({
		currency: publishedCurrencySchema,
		alternate_currencies: z
			.array(publishedCurrencySchema)
			.describe(
				"Other currencies in which every line item and applied discount is configured, sorted alphabetically.",
			),
	});

export const CheckoutSessionPublicResponseSchema =
	previous.CheckoutSessionPublicResponseSchema.extend({
		alternate_currencies:
			CheckoutSessionResponseSchema.shape.alternate_currencies,
	});

export const CheckoutSessionPublicViewResponseSchema = z.union([
	CheckoutSessionPublicResponseSchema,
	CheckoutSessionClosedPublicResponseSchema,
]);

export const CheckoutSessionListResponseSchema =
	previous.CheckoutSessionListResponseSchema.extend({
		data: z.array(CheckoutSessionResponseSchema),
	});

export type CheckoutSessionPublicViewResponse = z.infer<
	typeof CheckoutSessionPublicViewResponseSchema
>;

export type CheckoutSessionCreateRequest = z.infer<
	typeof CheckoutSessionCreateRequestSchema
>;

export type CheckoutSessionSwitchCurrencyRequest = z.infer<
	typeof CheckoutSessionSwitchCurrencyRequestSchema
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

export const buyerPaymentOptionSchema = z.discriminatedUnion("type", [
	previous.buyerPaymentOptionSchema.options[0].extend({
		networks: z.array(
			previous.buyerMobileMoneyNetworkOptionSchema.extend({
				quote: z.string().optional(),
			}),
		),
	}),
	previous.buyerPaymentOptionSchema.options[1],
	z.object({ type: z.literal("free"), currency: publishedCurrencySchema }),
	z.object({
		type: z.literal("hosted"),
		currency: publishedCurrencySchema,
		id: z.string(),
		label: z.string(),
		provider: z
			.object({
				id: z.string(),
				name: z.string(),
				methods: z.array(z.object({ type: z.string(), name: z.string() })),
			})
			.optional(),
	}),
]);
export const buyerPaymentOptionsResponseSchema =
	previous.buyerPaymentOptionsResponseSchema.extend({
		options: z.array(buyerPaymentOptionSchema),
		pending: z.object({ label: z.string() }).optional(),
	});
export const buyerAttemptViewSchema = z.discriminatedUnion("type", [
	...previous.buyerAttemptViewSchema.options,
	z.object({
		type: z.literal("hosted"),
		id: z.string(),
		stage: z.enum(["pending", "failed", "succeeded", "expired"]),
		reference: z.string().nullable(),
	}),
]);
export const buyerAttemptViewResponseSchema =
	previous.buyerAttemptViewResponseSchema.extend({
		payment_attempt: buyerAttemptViewSchema.nullable(),
	});
export type BuyerAttemptView = z.infer<typeof buyerAttemptViewSchema>;
export type BuyerAttemptViewResponse = z.infer<
	typeof buyerAttemptViewResponseSchema
>;
export type BuyerPaymentOption = z.infer<typeof buyerPaymentOptionSchema>;
export type BuyerPaymentOptionsResponse = z.infer<
	typeof buyerPaymentOptionsResponseSchema
>;
