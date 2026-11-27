import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

import { payerDisplaySchema, paymentLineSchema } from "./payment-intent.schema";

const PaymentReceiptIdSchema = publicIdSchema("rcpt");
const TimestampSchema = z.number().int();
const QueryTimestampSchema = z.coerce.number().int();

export const PAYMENT_RECEIPT_STATUSES = [
	"matched",
	"credited",
	"unmatched",
	"unverified",
] as const;

const PaymentReceiptStatusSchema = z.enum(PAYMENT_RECEIPT_STATUSES);

export const paymentReceiptResponseSchema = z.object({
	id: PaymentReceiptIdSchema,
	object: z.literal("payment_receipt"),
	amount: z.number().int(),
	receipt_number: z.string(),
	account_reference: z.string(),
	payer_name: z.string().nullable(),
	payer: payerDisplaySchema.nullable(),
	payer_phone_number: z.string(),
	payment_line: paymentLineSchema.nullable(),
	status: PaymentReceiptStatusSchema,
	invoice_id: publicIdSchema("in").nullable(),
	customer_id: publicIdSchema("cus").nullable(),
	payment_intent_id: publicIdSchema("pi").nullable(),
	occurred_at: TimestampSchema,
	recorded_at: TimestampSchema,
	settled_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
});

export const paymentReceiptListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(paymentReceiptResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const paymentReceiptRetrieveRequestSchema = z.object({
	id: PaymentReceiptIdSchema,
});

export const paymentReceiptListRequestSchema = z
	.object({
		status: PaymentReceiptStatusSchema.optional(),
		customer: publicIdSchema("cus").optional(),
		created_gt: QueryTimestampSchema.optional(),
		created_gte: QueryTimestampSchema.optional(),
		created_lt: QueryTimestampSchema.optional(),
		created_lte: QueryTimestampSchema.optional(),
		limit: z.coerce.number().int().min(1).max(100).default(10),
		starting_after: PaymentReceiptIdSchema.optional(),
		ending_before: PaymentReceiptIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const paymentReceiptCreditRequestSchema = z.object({
	customer: publicIdSchema("cus"),
	apply_to_invoice: publicIdSchema("in").optional(),
});

export type PaymentReceiptStatus = z.infer<typeof PaymentReceiptStatusSchema>;
export type PaymentReceiptResponse = z.infer<
	typeof paymentReceiptResponseSchema
>;
export type PaymentReceiptListResponse = z.infer<
	typeof paymentReceiptListResponseSchema
>;
export type PaymentReceiptRetrieveRequest = z.infer<
	typeof paymentReceiptRetrieveRequestSchema
>;
export type PaymentReceiptListRequest = z.infer<
	typeof paymentReceiptListRequestSchema
>;
export type PaymentReceiptCreditRequest = z.infer<
	typeof paymentReceiptCreditRequestSchema
>;
