import { CustomerBalanceTransactionType } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { publishedCurrencySchema } from "./published-currency";

const INT32_MAX = 2_147_483_647;

const CustomerBalanceTransactionIdSchema = publicIdSchema("cbt");
const CustomerBalanceTransactionTypeSchema = z.enum(
	CustomerBalanceTransactionType,
);
const MetadataSchema = metadataSchema;
const TimestampSchema = z.number().int();

export const customerBalanceTransactionResponseSchema = z.object({
	id: CustomerBalanceTransactionIdSchema,
	object: z.literal("customer_balance_transaction"),
	customer_id: publicIdSchema("cus"),
	amount: z.number().int(),
	ending_balance: z.number().int().nonnegative(),
	type: CustomerBalanceTransactionTypeSchema,
	currency: publishedCurrencySchema,
	description: z.string().nullable(),
	metadata: MetadataSchema.default({}),
	invoice_id: publicIdSchema("in").nullable(),
	subscription_id: publicIdSchema("sub").nullable(),
	payment_receipt_id: publicIdSchema("rcpt").nullable(),
	payment_intent_id: publicIdSchema("pi").nullable(),
	refund_id: publicIdSchema("ref").nullable(),
	payout_id: publicIdSchema("po").nullable(),
	created_at: TimestampSchema,
});

export const customerBalanceTransactionListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(customerBalanceTransactionResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const customerBalanceTransactionCreateRequestSchema = z.object({
	amount: z
		.number()
		.int()
		.min(-INT32_MAX)
		.max(INT32_MAX)
		.refine((amount) => amount !== 0, {
			message: "Amount must not be zero",
		})
		.describe(
			"Non-zero amount in minor units. A positive amount grants credit; a negative amount debits credit the customer holds.",
		),
	currency: publishedCurrencySchema.describe("Three-letter ISO currency code"),
	description: z
		.string()
		.max(500)
		.optional()
		.describe(
			"Reason for the grant or debit, shown on the balance transaction",
		),
	metadata: MetadataSchema.optional().describe("Arbitrary key-value pairs"),
});

export const customerBalanceTransactionRetrieveRequestSchema = z.object({
	id: CustomerBalanceTransactionIdSchema,
});

export const customerBalanceTransactionListRequestSchema = z
	.object({
		limit: z.coerce.number().int().min(1).max(100).default(10),
		starting_after: CustomerBalanceTransactionIdSchema.optional(),
		ending_before: CustomerBalanceTransactionIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export type CustomerBalanceTransactionResponse = z.infer<
	typeof customerBalanceTransactionResponseSchema
>;
export type CustomerBalanceTransactionListResponse = z.infer<
	typeof customerBalanceTransactionListResponseSchema
>;
export type CustomerBalanceTransactionCreateRequest = z.infer<
	typeof customerBalanceTransactionCreateRequestSchema
>;
export type CustomerBalanceTransactionRetrieveRequest = z.infer<
	typeof customerBalanceTransactionRetrieveRequestSchema
>;
export type CustomerBalanceTransactionListRequest = z.infer<
	typeof customerBalanceTransactionListRequestSchema
>;
