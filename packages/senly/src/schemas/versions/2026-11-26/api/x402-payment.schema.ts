import { X402_PAYMENT_STATES } from "@senly/machines";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

import { publishedCurrencySchema } from "./published-currency";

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
	payer: z.object({ type: z.literal("address"), display: z.string() }),
	amount: z.number().int(),
	currency: publishedCurrencySchema,
	agent_identity_id: publicIdSchema("agi").nullable(),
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

export const x402PaymentListRequestSchema = z
	.object({
		status: x402PaymentStatusSchema
			.optional()
			.describe("Filter by payment status"),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: X402PaymentIdSchema.optional(),
		ending_before: X402PaymentIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const x402PaymentListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(x402PaymentResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const x402PaymentKeepRequestSchema = z.object({
	actor: z
		.string()
		.describe(
			"Operator identifier (3-64 characters, cannot start with 'studio:')",
		),
	note: z
		.string()
		.trim()
		.min(1, "note is required")
		.max(1000)
		.describe("Required operator audit note"),
});

export type X402PaymentResponse = z.infer<typeof x402PaymentResponseSchema>;
export type X402PaymentKeepRequest = z.infer<
	typeof x402PaymentKeepRequestSchema
>;
export type X402PaymentListRequest = z.infer<
	typeof x402PaymentListRequestSchema
>;
export type X402PaymentListResponse = z.infer<
	typeof x402PaymentListResponseSchema
>;
