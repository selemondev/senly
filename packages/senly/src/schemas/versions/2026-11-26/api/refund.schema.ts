import { REFUND_TRANSFER_STATES } from "@senly/machines";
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
	RefundReason.TRANSFER_MISSING,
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
		RefundReason.TRANSFER_MISSING,
	]).optional(),
	description: z.string().optional(),
	metadata: MetadataSchema.optional(),
	actor: operatorActorSchema.optional(),
	destination: z.string().trim().min(1).max(255).optional(),
	destination_override: z.boolean().optional(),
});

export const externalReversalCreateRequestSchema = z.object({
	actor: operatorActorSchema.describe(
		"The operator recording the reversal. Cannot start with studio:.",
	),
	amount: z
		.number()
		.int()
		.positive()
		.max(2_147_483_647)
		.optional()
		.describe(
			"Amount reversed, in minor units. Defaults to the payment's remaining refundable amount.",
		),
	provider_reference: z
		.string()
		.trim()
		.min(1)
		.max(255)
		.optional()
		.describe(
			"The provider's receipt number of the reversal. Required except on chain networks, where the missing receipt is the reference.",
		),
	reversed_at: TimestampSchema.nonnegative()
		.optional()
		.describe(
			"When Safaricom reversed the payment, in epoch seconds. Defaults to the time of the request.",
		),
	note: z
		.string()
		.trim()
		.min(1)
		.max(1000)
		.optional()
		.describe(
			"Why the reversal is recorded. Required on chain networks; kept on the audit log.",
		),
});

export const refundRetrieveRequestSchema = z.object({
	id: RefundIdSchema,
});

export const refundProcessRequestSchema = z
	.object({
		external_transfer: z
			.object({
				network: z.string().trim().min(1).max(64),
				reference: z.string().trim().min(1).max(255),
			})
			.optional(),
		source_override: z.boolean().optional(),
		transfer_predates_refund: z.boolean().optional(),
	})
	.optional();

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

export const refundScreeningResultSchema = z.enum([
	"clear",
	"review",
	"unavailable",
]);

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
	transfer_status: z.enum(REFUND_TRANSFER_STATES).nullable(),
	network: z.string().nullable(),
	provider_receipt: z.string().nullable(),
	destination: z.string().nullable(),
	destination_override: z.boolean(),
	source_override: z.boolean(),
	sent_from: z.string().nullable(),
	review_required_at: TimestampSchema.nullable(),
	review_reason: z.string().nullable(),
	screening_result: refundScreeningResultSchema.nullable(),
	screened_at: TimestampSchema.nullable(),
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
export type RefundProcessRequest = z.infer<typeof refundProcessRequestSchema>;
export type RefundListRequest = z.infer<typeof refundListRequestSchema>;
export type RefundScreeningResult = z.infer<typeof refundScreeningResultSchema>;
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
