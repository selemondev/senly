import { ENVELOPE_ERROR_TYPES } from "@senly/errors/types";
import {
	KENYAN_PHONE_MESSAGE,
	KENYAN_PHONE_PATTERN,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import {
	PUBLISHED_CURRENCY,
	publishedCurrencySchema,
} from "./published-currency";
import { publishedProviderSchema } from "./published-provider";

const PaymentProviderSchema = publishedProviderSchema;
const PaymentIntentStatusSchema = z.enum(PaymentIntentStatus);
const CustomerIdSchema = publicIdSchema("cus");
const PaymentIntentIdSchema = publicIdSchema("pi");
const SubscriptionIdSchema = publicIdSchema("sub");
const InvoiceIdSchema = publicIdSchema("in");
const TestClockIdSchema = publicIdSchema("clock");
const PhoneNumberSchema = z
	.string()
	.regex(KENYAN_PHONE_PATTERN, KENYAN_PHONE_MESSAGE);
const MetadataSchema = metadataSchema;
const TimestampSchema = z.number().int();

export const agentGuidanceSchema = z.object({
	retry: z.enum(["same_request", "new_payment", "after_wait", "none"]),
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
});

export const paymentIntentCreateRequestSchema = z.object({
	amount: z.number().int().positive(),
	currency: publishedCurrencySchema.default(PUBLISHED_CURRENCY),
	phone_number: PhoneNumberSchema,
	customer_id: CustomerIdSchema,
	provider: PaymentProviderSchema.default("DARAJA"),
	description: z.string().optional(),
	subscription_id: SubscriptionIdSchema.optional(),
	invoice_id: InvoiceIdSchema.optional(),
	metadata: MetadataSchema.optional(),
});

export const paymentIntentRetrieveRequestSchema = z.object({
	id: PaymentIntentIdSchema,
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
	phone_number: PhoneNumberSchema.optional(),
});

export const paymentIntentCancelRequestSchema = z.object({
	cancellation_reason: z.string().optional(),
});

export const paymentIntentListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		status: PaymentIntentStatusSchema.optional(),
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
	currency: publishedCurrencySchema,
	customer_id: CustomerIdSchema,
	phone_number: z.string(),
	provider: PaymentProviderSchema,
	status: PaymentIntentStatusSchema,
	provider_transaction_id: z.string().nullable(),
	provider_metadata: z.unknown().nullable(),
	idempotency_key: z.string().nullable(),
	description: z.string().nullable(),
	subscription_id: SubscriptionIdSchema.nullable(),
	invoice_id: InvoiceIdSchema.nullable(),
	last_error: lastErrorSchema.nullable(),
	test_clock_id: TestClockIdSchema.nullable(),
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

export type PaymentIntentCreateRequest = z.infer<
	typeof paymentIntentCreateRequestSchema
>;
export type PaymentIntentRetrieveRequest = z.infer<
	typeof paymentIntentRetrieveRequestSchema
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
