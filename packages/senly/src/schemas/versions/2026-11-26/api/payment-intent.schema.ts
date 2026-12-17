import { ENVELOPE_ERROR_TYPES } from "@senly/errors/types";
import {
	KENYAN_PHONE_MESSAGE,
	KENYAN_PHONE_PATTERN,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { publishedCurrencySchema } from "./published-currency";
import { publishedProviderSchema } from "./published-provider";
import { reportingValueSchema } from "./reporting.schema";

const PaymentProviderSchema = publishedProviderSchema;
const PaymentIntentStatusSchema = z.enum(PaymentIntentStatus);
const CustomerIdSchema = publicIdSchema("cus");
const PaymentIntentIdSchema = publicIdSchema("pi");
const PaymentAttemptIdSchema = publicIdSchema("pat");
const PaymentMethodIdSchema = publicIdSchema("pm");
const PaymentReceiptIdSchema = publicIdSchema("rcpt");
const SubscriptionIdSchema = publicIdSchema("sub");
const InvoiceIdSchema = publicIdSchema("in");
const TestClockIdSchema = publicIdSchema("clock");
const PhoneNumberSchema = z
	.string()
	.regex(KENYAN_PHONE_PATTERN, KENYAN_PHONE_MESSAGE);
const MetadataSchema = metadataSchema;
const TimestampSchema = z.number().int();
const ObjectModeSchema = z.enum(["live", "test"]);

const expandParamSchema = z
	.union([z.string(), z.array(z.string())])
	.transform((value) => (Array.isArray(value) ? value : [value]))
	.optional();

export const payerDisplaySchema = z.object({
	type: z.enum(["phone", "address"]),
	display: z.string(),
});

export const paymentLineSchema = z.object({
	text: z.string(),
	explorer_url: z.string().nullable(),
});

export const agentGuidanceSchema = z.object({
	retry: z.enum([
		"same_request",
		"new_attempt",
		"new_request",
		"after_wait",
		"none",
	]),
	wait_seconds: z.number().int().positive().optional(),
	needs_customer: z.boolean(),
	instruction: z.string(),
});

export const lastErrorSchema = z.object({
	type: z.enum(ENVELOPE_ERROR_TYPES).optional(),
	code: z.string(),
	message: z.string(),
	action: z.string().optional(),
	agent: agentGuidanceSchema.optional(),
	url: z.string().optional(),
	provider_code: z.string().nullable().optional(),
	timestamp: z.string(),
	details: z.object({ field: z.string() }).optional(),
});

export const paymentAttemptNextActionSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("approve_on_phone"),
		expires_at: TimestampSchema.nullable(),
	}),
	z.object({
		type: z.literal("pay_with_reference"),
		network: z.string(),
		account: z.string(),
		reference: z.string(),
		amount: z.number().int(),
		currency: publishedCurrencySchema,
		expires_at: TimestampSchema.nullable(),
	}),
	z.object({
		type: z.literal("send_transfer"),
		network: z.string(),
		asset_id: z.string(),
		recipient: z.string(),
		amount: z.string(),
		payment_uri: z.string().nullable(),
		reference: z.string().nullable(),
		expires_at: TimestampSchema.nullable(),
	}),
]);

export const paymentAttemptResponseSchema = z.object({
	id: PaymentAttemptIdSchema,
	object: z.literal("payment_attempt"),
	payment_intent_id: PaymentIntentIdSchema,
	network: z.string(),
	flow: z.enum(["PUSH_PROMPT", "PAYER_TRANSFER", "UNSOLICITED"]),
	status: z.enum([
		"STARTED",
		"PENDING",
		"OUTCOME_UNKNOWN",
		"SUCCEEDED",
		"SUCCEEDED_LATE",
		"FAILED",
		"SUPERSEDED",
	]),
	amount: z.number().int(),
	currency: publishedCurrencySchema,
	asset_id: z.string(),
	asset_symbol: z.string(),
	asset_decimals: z.number().int(),
	asset_amount: z.string(),
	payer: payerDisplaySchema.nullable(),
	payer_matches_sender: z.enum(["claimed", "none"]),
	payment_line: paymentLineSchema.nullable(),
	next_action: paymentAttemptNextActionSchema.nullable(),
	last_error: lastErrorSchema.nullable(),
	receipt_id: PaymentReceiptIdSchema.nullable(),
	expires_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const confirmPaymentMethodSchema = z.union([
	z.object({
		type: z.literal("mobile_money"),
		network: z.string().min(1),
		phone: z
			.string()
			.min(1)
			.optional()
			.describe(
				"Payer's phone number for an approval prompt. Leave it out to get pay_with_reference instructions instead, where the network supports them.",
			),
	}),
	z.object({
		type: z.literal("stablecoin"),
		network: z.string().min(1),
		asset: z.string().min(1),
	}),
	z.object({
		id: PaymentMethodIdSchema,
	}),
]);

export const paymentIntentCreateRequestSchema = z.object({
	amount: z
		.number()
		.int()
		.positive()
		.describe(
			"Amount in the smallest currency unit (e.g. cents). Must be positive.",
		),
	currency: publishedCurrencySchema.describe("Three-letter ISO currency code."),
	phone_number: PhoneNumberSchema.optional().describe(
		"Kenyan phone number in E.164 format (e.g. +254712345678)",
	),
	customer_id: CustomerIdSchema.describe(
		"ID of the customer making this payment",
	),
	provider: PaymentProviderSchema.optional().describe(
		"Mobile money provider to use",
	),
	description: z
		.string()
		.optional()
		.describe("Arbitrary description for this payment intent"),
	subscription_id: SubscriptionIdSchema.optional().describe(
		"ID of the subscription this payment is for, if applicable",
	),
	invoice_id: InvoiceIdSchema.optional().describe(
		"ID of the invoice this payment is for, if applicable",
	),
	metadata: MetadataSchema.optional().describe("Arbitrary key-value pairs"),
});

export const paymentIntentRetrieveRequestSchema = z.object({
	id: PaymentIntentIdSchema,
});

export const paymentIntentRetrieveQuerySchema = z.object({
	expand: expandParamSchema,
	"expand[]": expandParamSchema,
});

export const paymentIntentUpdateRequestSchema = z
	.object({
		amount: z
			.number()
			.int()
			.positive()
			.optional()
			.describe(
				"Updated amount in the smallest currency unit. Must be positive.",
			),
		phone_number: PhoneNumberSchema.optional().describe(
			"Updated Kenyan phone number in E.164 format",
		),
		description: z.string().optional().describe("Updated description"),
		metadata: MetadataSchema.optional().describe(
			"Updated metadata. This replaces the entire metadata object.",
		),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const paymentIntentConfirmRequestSchema = z.object({
	expected_money: z
		.object({ amount: z.int().positive(), currency: publishedCurrencySchema })
		.optional()
		.describe(
			"Only confirm if the amount in minor units and currency still match these approved terms.",
		),
	payment_method: confirmPaymentMethodSchema
		.optional()
		.describe(
			"Payment method to confirm with (mobile_money, stablecoin, or saved pm_... id).",
		),
	phone_number: PhoneNumberSchema.optional().describe(
		"Optional phone number override for this confirmation.",
	),
});

export const paymentIntentCancelRequestSchema = z.object({
	cancellation_reason: z
		.string()
		.optional()
		.describe(
			"Optional reason for cancellation, stored in metadata for auditing",
		),
});

export const paymentIntentListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional().describe("Filter by customer ID"),
		status: PaymentIntentStatusSchema.optional().describe(
			"Filter by payment intent status",
		),
		expand: expandParamSchema,
		"expand[]": expandParamSchema,
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: PaymentIntentIdSchema.optional(),
		ending_before: PaymentIntentIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const paymentIntentResponseSchema = z.object({
	id: PaymentIntentIdSchema,
	object: z.literal("payment_intent"),
	amount: z.number().int(),
	amount_received: z.number().int(),
	currency: publishedCurrencySchema,
	customer_id: CustomerIdSchema,
	status: PaymentIntentStatusSchema,
	latest_attempt: paymentAttemptResponseSchema.nullable(),
	attempts: z.array(paymentAttemptResponseSchema).optional(),
	next_action: paymentAttemptNextActionSchema.nullable(),
	idempotency_key: z.string().nullable(),
	description: z.string().nullable(),
	subscription_id: SubscriptionIdSchema.nullable(),
	invoice_id: InvoiceIdSchema.nullable(),
	mode: ObjectModeSchema,
	test_clock_id: TestClockIdSchema.nullable(),
	reporting: reportingValueSchema.nullable(),
	metadata: MetadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
	completed_at: TimestampSchema.nullable(),
	canceled_at: TimestampSchema.nullable(),
});

export const paymentIntentListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(paymentIntentResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type PayerDisplay = z.infer<typeof payerDisplaySchema>;
export type PaymentLineDisplay = z.infer<typeof paymentLineSchema>;
export type PaymentAttemptNextAction = z.infer<
	typeof paymentAttemptNextActionSchema
>;
export type PaymentAttemptResponse = z.infer<
	typeof paymentAttemptResponseSchema
>;
export type ConfirmPaymentMethod = z.infer<typeof confirmPaymentMethodSchema>;
export type PaymentIntentCreateRequest = z.infer<
	typeof paymentIntentCreateRequestSchema
>;
export type PaymentIntentRetrieveRequest = z.infer<
	typeof paymentIntentRetrieveRequestSchema
>;
export type PaymentIntentRetrieveQuery = z.infer<
	typeof paymentIntentRetrieveQuerySchema
>;
export type PaymentIntentUpdateRequest = z.infer<
	typeof paymentIntentUpdateRequestSchema
>;
export type PaymentIntentConfirmRequest = z.infer<
	typeof paymentIntentConfirmRequestSchema
>;
export type PaymentIntentCancelRequest = z.infer<
	typeof paymentIntentCancelRequestSchema
>;
export type PaymentIntentListRequest = z.infer<
	typeof paymentIntentListRequestSchema
>;
export type PaymentIntentResponse = z.infer<typeof paymentIntentResponseSchema>;
export type PaymentIntentListResponse = z.infer<
	typeof paymentIntentListResponseSchema
>;
