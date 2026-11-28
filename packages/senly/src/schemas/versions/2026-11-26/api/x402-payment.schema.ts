import { X402_PAYMENT_STATES } from "@senly/machines";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const X402PaymentIdSchema = publicIdSchema("x402");
const TimestampSchema = z.number().int();

export const x402PaymentStatusSchema = z.enum(X402_PAYMENT_STATES);

export const x402PaymentResponseSchema = z.object({
	id: X402PaymentIdSchema,
	object: z.literal("x402_payment"),
	payment_intent_id: publicIdSchema("pi"),
	payment_attempt_id: publicIdSchema("pat"),
	customer_id: publicIdSchema("cus").nullable(),
	status: x402PaymentStatusSchema,
	network: z.string(),
	asset_id: z.string(),
	payer: z.string(),
	resource_url: z.string(),
	method: z.string(),
	facilitator_transaction: z.string().nullable(),
	delivered_at: TimestampSchema.nullable(),
	kept_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
});

export const x402PaymentRetrieveRequestSchema = z.object({
	id: X402PaymentIdSchema,
});

export const x402PaymentKeepRequestSchema = z.object({
	actor: z.string(),
	note: z.string().trim().min(1, "note is required").max(1000),
});

export type X402PaymentResponse = z.infer<typeof x402PaymentResponseSchema>;
export type X402PaymentKeepRequest = z.infer<
	typeof x402PaymentKeepRequestSchema
>;
