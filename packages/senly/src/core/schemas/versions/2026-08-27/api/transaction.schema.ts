/**
 * Refactor notes:
 * - Reused a shared timestamp integer schema across transaction payloads.
 * - Kept the validation contract unchanged.
 */

import { Providers, Transaction, TransactionStatus } from "@senly/shared";
import * as z from "zod";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const TransactionTypeSchema = z.enum(
	Object.values(Transaction) as [string, ...string[]],
);
const TransactionStatusSchema = z.enum(
	Object.values(TransactionStatus) as [string, ...string[]],
);
const PaymentProviderSchema = z.enum(
	Object.values(Providers) as [string, ...string[]],
);
const MetadataSchema = metadataSchema;
const TransactionIdSchema = publicIdSchema("txn");
const CustomerIdSchema = publicIdSchema("cus");
const PaymentIntentIdSchema = publicIdSchema("pi");
const TimestampSchema = z.number().int();

export const transactionResponseSchema = z.object({
	id: TransactionIdSchema,
	object: z.literal("transaction"),
	customer_id: CustomerIdSchema,
	payment_intent_id: PaymentIntentIdSchema,
	amount: z.number().int(),
	type: TransactionTypeSchema,
	status: TransactionStatusSchema,
	payment_provider: PaymentProviderSchema,
	provider_reference: z.string(),
	provider_metadata: z.record(z.string(), z.any()).nullable(),
	description: z.string().nullable(),
	metadata: MetadataSchema.default({}),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const transactionListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		status: TransactionStatusSchema.optional(),
		type: TransactionTypeSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: TransactionIdSchema.optional(),
		ending_before: TransactionIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const transactionRetrieveRequestSchema = z.object({
	id: TransactionIdSchema,
});

export const transactionListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(transactionResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type TransactionResponse = z.infer<typeof transactionResponseSchema>;
export type TransactionListResponse = z.infer<
	typeof transactionListResponseSchema
>;
export type TransactionListRequest = z.infer<
	typeof transactionListRequestSchema
>;
export type TransactionRetrieveRequest = z.infer<
	typeof transactionRetrieveRequestSchema
>;
