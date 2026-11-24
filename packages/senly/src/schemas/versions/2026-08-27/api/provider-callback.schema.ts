import { ProviderCallbackOutcome } from "@senly/shared";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

import {
	publishedCallbackKindSchema,
	publishedProviderSchema,
} from "./published-provider";

const ProviderCallbackKindSchema = publishedCallbackKindSchema;
const ProviderCallbackOutcomeSchema = z.enum(ProviderCallbackOutcome);
const ProviderSchema = publishedProviderSchema;
const ProviderCallbackIdSchema = publicIdSchema("pcb");
const PaymentIntentIdSchema = publicIdSchema("pi");
const RefundIdSchema = publicIdSchema("ref");
const PaymentReceiptIdSchema = publicIdSchema("rcpt");
const IntegerSchema = z.number().int();
const TimestampSchema = IntegerSchema;
const LATEST_UNIX_SECONDS = 253_402_300_799;
const CreatedFilterSchema = z.coerce
	.number()
	.int()
	.min(0)
	.max(LATEST_UNIX_SECONDS)
	.optional();

export const providerCallbackRetrieveRequestSchema = z.object({
	id: ProviderCallbackIdSchema,
});

export const providerCallbackListRequestSchema = z
	.object({
		outcome: ProviderCallbackOutcomeSchema.optional(),
		kind: ProviderCallbackKindSchema.optional(),
		payment_intent: PaymentIntentIdSchema.optional(),
		"created[gte]": CreatedFilterSchema,
		"created[lt]": CreatedFilterSchema,
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: ProviderCallbackIdSchema.optional(),
		ending_before: ProviderCallbackIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const providerCallbackResponseSchema = z.object({
	id: ProviderCallbackIdSchema,
	object: z.literal("provider_callback"),
	provider: ProviderSchema,
	route: z.string(),
	kind: ProviderCallbackKindSchema,
	source_ip: z.string().nullable(),
	headers: z.record(z.string(), z.string()),
	token_present: z.boolean(),
	body: z
		.union([z.record(z.string(), z.unknown()), z.array(z.unknown())])
		.nullable(),
	body_bytes: IntegerSchema,
	body_sha256: z.string().nullable(),
	body_truncated: z.boolean(),
	http_status: IntegerSchema.nullable(),
	response_body: z.unknown().nullable(),
	outcome: ProviderCallbackOutcomeSchema,
	outcome_code: z.string().nullable(),
	result_code: z.string().nullable(),
	provider_reference: z.string().nullable(),
	receipt_number: z.string().nullable(),
	amount: IntegerSchema.nullable(),
	payment_intent_id: PaymentIntentIdSchema.nullable(),
	refund_id: RefundIdSchema.nullable(),
	payment_receipt_id: PaymentReceiptIdSchema.nullable(),
	provider_event_record_id: z.string().nullable(),
	duration_ms: IntegerSchema.nullable(),
	created_at: TimestampSchema,
	processed_at: TimestampSchema.nullable(),
	updated_at: TimestampSchema,
});

export const providerCallbackListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(providerCallbackResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type ProviderCallbackRetrieveRequest = z.infer<
	typeof providerCallbackRetrieveRequestSchema
>;
export type ProviderCallbackListRequest = z.infer<
	typeof providerCallbackListRequestSchema
>;
export type ProviderCallbackResponse = z.infer<
	typeof providerCallbackResponseSchema
>;
export type ProviderCallbackListResponse = z.infer<
	typeof providerCallbackListResponseSchema
>;
