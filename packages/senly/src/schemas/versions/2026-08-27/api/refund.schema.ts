import { Currency, Providers, RefundReason, RefundStatus } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const CurrencySchema = z.enum(Currency);
const PaymentProviderSchema = z.enum(Providers);
const RefundReasonSchema = z.enum(RefundReason);
const RefundStatusSchema = z.enum(RefundStatus);
const RefundIdSchema = publicIdSchema("ref");
const PaymentIntentIdSchema = publicIdSchema("pi");
const TransactionIdSchema = publicIdSchema("txn");
const CustomerIdSchema = publicIdSchema("cus");
const MetadataSchema = metadataSchema;
const TimestampSchema = z.number().int();

export const refundCreateRequestSchema = z.object({
	payment_intent_id: PaymentIntentIdSchema,
	amount: z.number().int().positive().optional(),
	reason: RefundReasonSchema.optional(),
	description: z.string().optional(),
	metadata: MetadataSchema.optional(),
});

export const refundRetrieveRequestSchema = z.object({
	id: RefundIdSchema,
});

export const refundProcessRequestSchema = z.object({}).optional();

export const refundCancelRequestSchema = z.object({
	cancellation_reason: z.string().optional(),
});

export const refundListRequestSchema = z
	.object({
		payment_intent_id: PaymentIntentIdSchema.optional(),
		customer_id: CustomerIdSchema.optional(),
		status: RefundStatusSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: RefundIdSchema.optional(),
		ending_before: RefundIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const refundResponseSchema = z.object({
	id: RefundIdSchema,
	object: z.literal("refund"),
	payment_intent_id: PaymentIntentIdSchema,
	transaction_id: TransactionIdSchema.nullable(),
	customer_id: CustomerIdSchema,
	amount: z.number().int(),
	currency: CurrencySchema,
	reason: RefundReasonSchema,
	status: RefundStatusSchema,
	provider: PaymentProviderSchema,
	provider_reference: z.string().nullable(),
	provider_metadata: z.unknown().nullable(),
	idempotency_key: z.string().nullable(),
	failure_reason: z.string().nullable(),
	description: z.string().nullable(),
	metadata: MetadataSchema.default({}),
	succeeded_at: TimestampSchema.nullable(),
	failed_at: TimestampSchema.nullable(),
	canceled_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const refundListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(refundResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type RefundCreateRequest = z.infer<typeof refundCreateRequestSchema>;
export type RefundRetrieveRequest = z.infer<typeof refundRetrieveRequestSchema>;
export type RefundCancelRequest = z.infer<typeof refundCancelRequestSchema>;
export type RefundListRequest = z.infer<typeof refundListRequestSchema>;
export type RefundResponse = z.infer<typeof refundResponseSchema>;
export type RefundListResponse = z.infer<typeof refundListResponseSchema>;

/**
 * Pure, testable refundable-amount computation. Given the original intent
 * amount and the amounts of all refunds that are still consuming balance
 * (SUCCEEDED / PENDING / PROCESSING), returns how much may still be refunded.
 * A requested amount that exceeds this is rejected upstream with
 * REFUND_AMOUNT_EXCEEDS_PAYMENT.
 */
export const computeRefundableAmount = (
	paymentIntentAmount: number,
	consumedByPriorRefunds: number,
): number => Math.max(0, paymentIntentAmount - consumedByPriorRefunds);
