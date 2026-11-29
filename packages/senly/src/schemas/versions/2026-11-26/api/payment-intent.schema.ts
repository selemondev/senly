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
		phone: z.string().min(1).optional(),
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
	amount: z.number().int().positive(),
	currency: publishedCurrencySchema,
	phone_number: PhoneNumberSchema.optional(),
	customer_id: CustomerIdSchema,
	provider: PaymentProviderSchema.optional(),
	description: z.string().optional(),
	subscription_id: SubscriptionIdSchema.optional(),
	invoice_id: InvoiceIdSchema.optional(),
	metadata: MetadataSchema.optional(),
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
		amount: z.number().int().positive().optional(),
		phone_number: PhoneNumberSchema.optional(),
		description: z.string().optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const paymentIntentConfirmRequestSchema = z.object({
	payment_method: confirmPaymentMethodSchema.optional(),
	phone_number: PhoneNumberSchema.optional(),
});

export const paymentIntentCancelRequestSchema = z.object({
	cancellation_reason: z.string().optional(),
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
