import { RefundReason, RefundStatus } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { operatorActorSchema } from "./operator-approval.schema";
import { lastErrorSchema } from "./payment-intent.schema";
import { publishedCurrencySchema } from "./published-currency";
import { publishedProviderSchema } from "./published-provider";
import { reportingValueSchema } from "./reporting.schema";

const PaymentProviderSchema = publishedProviderSchema;
const RefundReasonSchema = z.enum([
	RefundReason.REQUESTED_BY_CUSTOMER,
	RefundReason.DUPLICATE,
	RefundReason.FRAUDULENT,
	RefundReason.OTHER,
	RefundReason.EXTERNAL_REVERSAL,
]);
const RefundStatusSchema = z.enum(RefundStatus);
const RefundIdSchema = publicIdSchema("ref");
const PaymentIntentIdSchema = publicIdSchema("pi");
const TransactionIdSchema = publicIdSchema("txn");
const CustomerIdSchema = publicIdSchema("cus");
const TestClockIdSchema = publicIdSchema("clock");
const MetadataSchema = metadataSchema;
const TimestampSchema = z.number().int();
const LATEST_UNIX_SECONDS = 253_402_300_799;
const CreatedFilterSchema = z.coerce
	.number()
	.int()
	.min(0)
	.max(LATEST_UNIX_SECONDS)
	.optional();

export const refundCreateRequestSchema = z.object({
	payment_intent_id: PaymentIntentIdSchema,
	amount: z.number().int().positive().optional(),
	reason: RefundReasonSchema.exclude([
		RefundReason.EXTERNAL_REVERSAL,
	]).optional(),
	description: z.string().optional(),
	metadata: MetadataSchema.optional(),
});

export const externalReversalCreateRequestSchema = z.object({
	actor: operatorActorSchema,
	amount: z.number().int().positive().max(2_147_483_647).optional(),
	provider_reference: z.string().trim().min(1).max(255),
	reversed_at: TimestampSchema.nonnegative().optional(),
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
		"created[gt]": CreatedFilterSchema,
		"created[gte]": CreatedFilterSchema,
		"created[lt]": CreatedFilterSchema,
		"created[lte]": CreatedFilterSchema,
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
	from_balance: z.boolean(),
	currency: publishedCurrencySchema,
	reason: RefundReasonSchema,
	status: RefundStatusSchema,
	provider: PaymentProviderSchema,
	provider_reference: z.string().nullable(),
	provider_metadata: z.unknown().nullable(),
	idempotency_key: z.string().nullable(),
	last_error: lastErrorSchema.nullable(),
	description: z.string().nullable(),
	mode: z.enum(["live", "test"]),
	test_clock_id: TestClockIdSchema.nullable(),
	reporting: reportingValueSchema.nullable(),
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
export type ExternalReversalCreateRequest = z.infer<
	typeof externalReversalCreateRequestSchema
>;
export type RefundRetrieveRequest = z.infer<typeof refundRetrieveRequestSchema>;
export type RefundCancelRequest = z.infer<typeof refundCancelRequestSchema>;
export type RefundListRequest = z.infer<typeof refundListRequestSchema>;
export type RefundResponse = z.infer<typeof refundResponseSchema>;
export type RefundListResponse = z.infer<typeof refundListResponseSchema>;

export const REFUND_CONSUMING_STATUSES: RefundStatus[] = [
	RefundStatus.SUCCEEDED,
	RefundStatus.PENDING,
	RefundStatus.PROCESSING,
];

export const computeRefundableAmount = (
	paymentIntentAmount: number,
	consumedByPriorRefunds: number,
): number => Math.max(0, paymentIntentAmount - consumedByPriorRefunds);
