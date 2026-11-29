import {
	CheckoutSessionMode,
	CheckoutSessionStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import { MAX_STACKED_DISCOUNTS_LIMIT } from "@/core/discounts/stack-limit";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import {
	checkoutSessionLineItemCreateRequestSchema,
	checkoutSessionLineItemResponseSchema,
} from "./checkout-session-line-items.schema";
import { publishedCurrencySchema } from "./published-currency";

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
// SAFETY: CheckoutSessionStatus is a non-empty string enum.
const CheckoutSessionStatusSchema = z.enum(
	Object.values(CheckoutSessionStatus) as [string, ...string[]],
);
// SAFETY: CheckoutSessionMode is a non-empty string enum.
const CheckoutSessionModeSchema = z.enum(
	Object.values(CheckoutSessionMode) as [string, ...string[]],
);
const CustomerIdSchema = publicIdSchema("cus");
const PaymentMethodIdSchema = publicIdSchema("pm");
const CheckoutSessionIdSchema = publicIdSchema("cs");
const PaymentIntentIdSchema = publicIdSchema("pi");
const SubscriptionIdSchema = publicIdSchema("sub");
const TestClockIdSchema = publicIdSchema("clock");
const DiscountIdSchema = publicIdSchema("di");
const PaymentLinkIdSchema = publicIdSchema("plink");
const CheckoutSessionIdRequestSchema = z.object({
	id: CheckoutSessionIdSchema,
});

export const MAX_CHECKOUT_SESSION_LINE_ITEMS = 100;

export const CheckoutSessionCreateRequestSchema = z
	.object({
		mode: CheckoutSessionModeSchema,
		currency: publishedCurrencySchema.optional(),
		customer_id: CustomerIdSchema.optional(),
		customer_email: z.email().max(255).optional(),
		customer_name: z.string().trim().min(1).max(255).optional(),
		success_url: RedirectPathSchema,
		cancel_url: RedirectPathSchema,
		line_items: z
			.array(checkoutSessionLineItemCreateRequestSchema)
			.min(1)
			.max(MAX_CHECKOUT_SESSION_LINE_ITEMS),
		payment_method_id: PaymentMethodIdSchema.optional(),
		metadata: MetadataSchema.optional(),
		checkout: CheckoutLinkConfigSchema.optional(),
		trial_period_days: z.number().int().min(1).max(730).optional(),
		days_until_due: z.number().int().positive().optional(),
		allow_promotion_codes: z.boolean().optional(),
		expires_in_minutes: z.number().int().min(5).max(10080).optional(),
		discounts: z
			.array(z.object({ discount_id: DiscountIdSchema }))
			.max(MAX_STACKED_DISCOUNTS_LIMIT)
			.optional(),
	})
	.refine(
		(data) => Boolean(data.customer_id) !== Boolean(data.customer_email),
		{
			message: "Pass exactly one of customer_id or customer_email",
			path: ["customer_id"],
		},
	);

export const CheckoutSessionApplyDiscountRequestSchema = z.object({
	code: z.string().trim().min(1).max(50),
});

export const CheckoutSessionSwitchCurrencyRequestSchema = z.object({
	currency: publishedCurrencySchema,
});

export const CheckoutSessionRetrieveRequestSchema =
	CheckoutSessionIdRequestSchema;

export const CheckoutSessionExpireRequestSchema =
	CheckoutSessionIdRequestSchema;

export const CheckoutSessionListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional().describe("Filter by customer ID."),
		status: CheckoutSessionStatusSchema.optional().describe(
			"Filter by session status.",
		),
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
	currency: publishedCurrencySchema,
	alternate_currencies: z
		.array(publishedCurrencySchema)
		.describe(
			"Other currencies in which every line item and applied discount is configured, sorted alphabetically.",
		),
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
	payment_link_id: PaymentLinkIdSchema.nullable(),
	discount_id: DiscountIdSchema.nullable(),
	discount_code_id: publicIdSchema("dc").nullable(),
	discounts: z
		.array(
			z.object({
				discount_id: DiscountIdSchema,
				discount_code_id: publicIdSchema("dc").nullable(),
			}),
		)
		.describe(
			"Every discount on the session, in the order they apply. The first entry is discount_id.",
		),
	allow_promotion_codes: z.boolean(),
	trial_period_days: z.number().int().nullable(),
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
		discount_amount: z
			.number()
			.int()
			.describe("The session discount's share of the line, in minor units."),
		tax_amount: z
			.number()
			.int()
			.describe("Product tax on the line after its discount, in minor units."),
	});

export const CheckoutSessionPublicResponseSchema =
	CheckoutSessionResponseSchema.omit({
		customer_id: true,
		customer_email: true,
		payment_intent_id: true,
		test_clock_id: true,
		metadata: true,
		discount_id: true,
		discount_code_id: true,
		discounts: true,
		payment_link_id: true,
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
		amount_discount: z
			.number()
			.int()
			.describe("Sum of the discount on every line, in minor units."),
		amount_tax: z
			.number()
			.int()
			.describe(
				"Sum of the product tax on every line after its discount, in minor units.",
			),
		amount_total: z
			.number()
			.int()
			.describe(
				"Amount the payment charges: amount_subtotal minus amount_discount plus amount_tax, in minor units.",
			),
		discounts: z
			.array(
				z.object({
					code: z.string(),
					name: z.string().nullable(),
					type: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
					percent_off: z.number().nullable(),
					amount_off: z.number().int().nullable(),
					amount: z
						.number()
						.int()
						.describe(
							"What the discount takes off the session, in minor units.",
						),
				}),
			)
			.describe(
				"Every discount applied to the session, in the order they apply.",
			),
		discount: z
			.object({
				code: z.string(),
				name: z.string().nullable(),
				type: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
				percent_off: z.number().nullable(),
				amount_off: z.number().int().nullable(),
			})
			.nullable()
			.describe("The first discount applied to the session, or null."),
		payment: CheckoutSessionPublicPaymentSchema.nullable(),
	});

export const CheckoutSessionClosedPublicResponseSchema = z.object({
	object: z.literal("checkout_session"),
	status: z.enum(["COMPLETE", "EXPIRED"]),
});

export const CheckoutSessionPublicViewResponseSchema = z.union([
	CheckoutSessionPublicResponseSchema,
	CheckoutSessionClosedPublicResponseSchema,
]);

export const buyerStablecoinAssetOptionSchema = z.object({
	symbol: z.string(),
	asset_id: z.string(),
	decimals: z.number().int(),
});

export const buyerStablecoinNetworkOptionSchema = z.object({
	id: z.string(),
	family: z.string(),
	chain_id: z.string(),
	name: z.string(),
	fee_asset: z.string(),
	explorer_name: z.string(),
	explorer_tx_url: z.string(),
	expected_wait_seconds: z.number().int(),
	payment_uri_verified: z.boolean(),
	assets: z.array(buyerStablecoinAssetOptionSchema),
	wallet_connect_project_id: z.string().nullable(),
});

export const buyerMobileMoneyNetworkOptionSchema = z.object({
	id: z.string(),
	name: z.string(),
	pay_with_reference: z
		.boolean()
		.describe(
			"True when the buyer can pay without a phone prompt, by sending the amount to an account with a one-off reference.",
		),
});

export const buyerPaymentOptionSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("mobile_money"),
		currency: z.string(),
		networks: z.array(buyerMobileMoneyNetworkOptionSchema),
	}),
	z.object({
		type: z.literal("stablecoin"),
		currency: z.string(),
		networks: z.array(buyerStablecoinNetworkOptionSchema),
	}),
]);

export const buyerPaymentLineItemSchema = z.object({
	price_id: z.string().nullable(),
	description: z.string(),
	quantity: z.number().int(),
	unit_amount: z.number().int().nullable(),
	amount: z.number().int(),
	discount_amount: z.number().int(),
	tax_amount: z.number().int(),
});

export const buyerPaymentOptionsResponseSchema = z.object({
	object: z.literal("payment_options"),
	currency: z.string(),
	amount_subtotal: z.number().int(),
	amount_discount: z.number().int(),
	amount_tax: z.number().int(),
	amount_total: z.number().int(),
	line_items: z.array(buyerPaymentLineItemSchema),
	options: z.array(buyerPaymentOptionSchema),
});

export const buyerPayWithReferenceViewSchema = z.object({
	account: z
		.string()
		.describe("Account the buyer pays into, such as a paybill number."),
	reference: z
		.string()
		.describe(
			"Reference the buyer enters with the payment, such as the paybill account number.",
		),
	amount: z
		.number()
		.int()
		.describe(
			"Exact amount to pay, in the currency's minor units. Any other amount goes to review.",
		),
	currency: z.string(),
	expires_at: z.string(),
	server_time: z.string(),
});

export const buyerMobileMoneyAttemptViewSchema = z.object({
	type: z.literal("mobile_money"),
	id: z.string(),
	stage: z.enum(["awaiting_approval", "succeeded", "failed", "expired"]),
	network: z.string(),
	reference: z.string().nullable(),
	pay_with_reference: buyerPayWithReferenceViewSchema
		.nullable()
		.describe(
			"Paybill instructions when the buyer chose to pay without a phone prompt, or null.",
		),
});

export const buyerStablecoinAttemptViewSchema = z.object({
	type: z.literal("stablecoin"),
	id: z.string(),
	stage: z.enum([
		"awaiting_transfer",
		"partially_paid",
		"detected",
		"confirming",
		"succeeded",
		"failed",
		"expired",
		"under_review",
	]),
	network: z.string(),
	asset: z.string(),
	amount: z.string(),
	remaining: z.string(),
	decimals: z.number().int(),
	address: z.string(),
	payment_uri: z.string().nullable(),
	expires_at: z.string(),
	server_time: z.string(),
	tx_id: z.string().nullable(),
	network_delayed: z.boolean(),
});

export const buyerAttemptViewSchema = z.discriminatedUnion("type", [
	buyerMobileMoneyAttemptViewSchema,
	buyerStablecoinAttemptViewSchema,
]);

export const buyerAttemptViewResponseSchema = z.object({
	object: z.literal("payment_attempt_view"),
	payment_attempt: buyerAttemptViewSchema.nullable(),
});

export const buyerReportTransactionRequestSchema = z.object({
	attempt_id: z.string().trim().min(1).max(128).optional(),
	tx_id: z.string().trim().min(1).max(255),
	payer_address: z.string().trim().min(1).max(255).optional(),
});

export const buyerReportTransactionResponseSchema = z.object({
	object: z.literal("transaction_report"),
	status: z.literal("accepted"),
});

export const CheckoutSessionListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(CheckoutSessionResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type CheckoutSessionClosedPublicResponse = z.infer<
	typeof CheckoutSessionClosedPublicResponseSchema
>;
export type CheckoutSessionPublicViewResponse = z.infer<
	typeof CheckoutSessionPublicViewResponseSchema
>;
export type BuyerStablecoinNetworkOption = z.infer<
	typeof buyerStablecoinNetworkOptionSchema
>;
export type BuyerPaymentOption = z.infer<typeof buyerPaymentOptionSchema>;
export type BuyerPaymentOptionsResponse = z.infer<
	typeof buyerPaymentOptionsResponseSchema
>;
export type BuyerAttemptView = z.infer<typeof buyerAttemptViewSchema>;
export type BuyerAttemptViewResponse = z.infer<
	typeof buyerAttemptViewResponseSchema
>;
export type BuyerReportTransactionRequest = z.infer<
	typeof buyerReportTransactionRequestSchema
>;
export type BuyerReportTransactionResponse = z.infer<
	typeof buyerReportTransactionResponseSchema
>;

export type CheckoutSessionCreateRequest = z.infer<
	typeof CheckoutSessionCreateRequestSchema
>;
export type CheckoutSessionApplyDiscountRequest = z.infer<
	typeof CheckoutSessionApplyDiscountRequestSchema
>;
export type CheckoutSessionSwitchCurrencyRequest = z.infer<
	typeof CheckoutSessionSwitchCurrencyRequestSchema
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
