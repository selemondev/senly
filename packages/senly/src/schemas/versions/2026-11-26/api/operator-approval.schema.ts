import * as z from "zod";

import {
	OPERATOR_ACTOR_LENGTH_MESSAGE,
	OPERATOR_ACTOR_MAX_LENGTH,
	OPERATOR_ACTOR_MIN_LENGTH,
	OPERATOR_ACTOR_PREFIX_MESSAGE,
	RESERVED_STUDIO_ACTOR_PREFIX,
} from "@/core/payments/operator-actor";
import { publicIdSchema } from "@/core/utils/public-id";

import { paymentReceiptResolutionActionSchema } from "./payment-receipt.schema";

const OperatorApprovalIdSchema = publicIdSchema("oap");
const TimestampSchema = z.number().int();

export const operatorActorSchema = z
	.string()
	.trim()
	.min(OPERATOR_ACTOR_MIN_LENGTH, OPERATOR_ACTOR_LENGTH_MESSAGE)
	.max(OPERATOR_ACTOR_MAX_LENGTH, OPERATOR_ACTOR_LENGTH_MESSAGE)
	.refine(
		(value) => !value.toLowerCase().startsWith(RESERVED_STUDIO_ACTOR_PREFIX),
		{ message: OPERATOR_ACTOR_PREFIX_MESSAGE },
	);

export const OPERATOR_APPROVAL_STATUSES = [
	"pending",
	"approved",
	"canceled",
] as const;

export const OPERATOR_APPROVAL_KINDS = ["second_actor", "timed_self"] as const;

export const OPERATOR_APPROVAL_REASONS = [
	"override_screening",
	"confirm_competing_hints",
	"transfer_predates_attempt",
	"buyer_claim",
	"destination_override",
	"high_value",
	"screening_review",
	"screening_unavailable",
	"transfer_missing",
] as const;

export const operatorApprovalStatusSchema = z.enum(OPERATOR_APPROVAL_STATUSES);
export const operatorApprovalKindSchema = z.enum(OPERATOR_APPROVAL_KINDS);
export const operatorApprovalReasonSchema = z.enum(OPERATOR_APPROVAL_REASONS);

export const externalReversalApprovalRequestSchema = z.object({
	action: z.literal("payment_intent.external_reversal"),
	payload: z.object({
		provider_reference: z.string(),
		amount: z.number().int().positive().optional(),
		reversed_at: TimestampSchema.nonnegative().optional(),
		note: z.string().optional(),
		reason: z.literal("TRANSFER_MISSING").optional(),
	}),
});

export const paymentReceiptResolveApprovalRequestSchema = z.object({
	action: z.literal("payment_receipt.resolve"),
	payload: z.object({
		action: paymentReceiptResolutionActionSchema,
		note: z.string(),
		payment_attempt: z.string().optional(),
		customer: z.string().optional(),
		apply_to_invoice: z.string().optional(),
		override_screening: z.boolean().optional(),
		confirm_competing_hints: z.boolean().optional(),
		transfer_predates_attempt: z.boolean().optional(),
	}),
});

export const refundTransferApprovalRequestSchema = z.object({
	action: z.literal("refund.transfer"),
	payload: z.object({
		amount: z.number().int().positive(),
		destination: z.string(),
		destination_override: z.boolean(),
	}),
});

export const operatorApprovalRequestSchema = z.discriminatedUnion("action", [
	externalReversalApprovalRequestSchema,
	paymentReceiptResolveApprovalRequestSchema,
	refundTransferApprovalRequestSchema,
]);

export const operatorApprovalResultSchema = z.object({
	object: z.string(),
	id: z.string(),
});

export const operatorApprovalRetrieveRequestSchema = z.object({
	id: OperatorApprovalIdSchema,
});

export const operatorApprovalListRequestSchema = z
	.object({
		status: operatorApprovalStatusSchema.optional(),
		object_type: z.string().trim().min(1).max(64).optional(),
		object_id: z.string().trim().min(1).max(128).optional(),
		limit: z.coerce.number().int().min(1).max(100).default(10),
		starting_after: OperatorApprovalIdSchema.optional(),
		ending_before: OperatorApprovalIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const operatorApprovalDecisionRequestSchema = z.object({
	actor: operatorActorSchema,
});

const operatorApprovalFields = {
	id: OperatorApprovalIdSchema,
	object: z.literal("operator_approval"),
	object_type: z.string(),
	object_id: z.string(),
	reasons: z.array(operatorApprovalReasonSchema),
	amount: z.number().int().nullable(),
	currency: z.string().nullable(),
	status: operatorApprovalStatusSchema,
	approval_kind: operatorApprovalKindSchema.nullable(),
	requested_by: z.string(),
	requested_at: TimestampSchema,
	self_approve_after: TimestampSchema,
	decided_by: z.string().nullable(),
	decided_at: TimestampSchema.nullable(),
	result: operatorApprovalResultSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
};

export const operatorApprovalResponseSchema = z.discriminatedUnion("action", [
	externalReversalApprovalRequestSchema.extend(operatorApprovalFields),
	paymentReceiptResolveApprovalRequestSchema.extend(operatorApprovalFields),
	refundTransferApprovalRequestSchema.extend(operatorApprovalFields),
]);

export const operatorApprovalListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(operatorApprovalResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type OperatorApprovalReason = z.infer<
	typeof operatorApprovalReasonSchema
>;
export type OperatorApprovalRequest = z.infer<
	typeof operatorApprovalRequestSchema
>;
export type OperatorApprovalResult = z.infer<
	typeof operatorApprovalResultSchema
>;
export type OperatorApprovalRetrieveRequest = z.infer<
	typeof operatorApprovalRetrieveRequestSchema
>;
export type OperatorApprovalListRequest = z.infer<
	typeof operatorApprovalListRequestSchema
>;
export type OperatorApprovalDecisionRequest = z.infer<
	typeof operatorApprovalDecisionRequestSchema
>;
export type OperatorApprovalResponse = z.infer<
	typeof operatorApprovalResponseSchema
>;
export type OperatorApprovalListResponse = z.infer<
	typeof operatorApprovalListResponseSchema
>;
