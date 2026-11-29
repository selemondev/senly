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
	"held",
	"needs_review",
	"ignored",
	"dropped",
] as const;

const PaymentReceiptStatusSchema = z.enum(PAYMENT_RECEIPT_STATUSES);

export const PAYMENT_RECEIPT_LIFECYCLE_STATUSES = [
	"DETECTED",
	"FINAL",
	"HELD",
	"SETTLED",
	"NEEDS_REVIEW",
	"UNMATCHED",
	"IGNORED",
	"DROPPED",
] as const;

export const paymentReceiptLifecycleStatusSchema = z.enum(
	PAYMENT_RECEIPT_LIFECYCLE_STATUSES,
);

export const paymentReceiptPayerClaimSchema = z.enum(["claimed", "none"]);

export const paymentReceiptScreeningSchema = z.object({
	status: z.enum(["clear", "flagged", "blocked", "unknown"]),
	reason: z.string().nullable(),
	provider: z.string().nullable(),
	checked_at: TimestampSchema.nullable(),
});

export const paymentReceiptResolutionActionSchema = z.enum([
	"apply_to_attempt",
	"credit_customer",
	"ignore",
]);

export const paymentReceiptResolutionSchema = z.object({
	action: paymentReceiptResolutionActionSchema,
	actor: z.string(),
	note: z.string(),
	resolved_at: TimestampSchema,
	payment_attempt_id: publicIdSchema("pat").nullable(),
	customer_id: publicIdSchema("cus").nullable(),
	override_screening: z.boolean().optional(),
	confirm_competing_hints: z.boolean().optional(),
	transfer_predates_attempt: z.boolean().optional(),
});

export const paymentReceiptCandidateAttemptSchema = z.object({
	attempt_id: publicIdSchema("pat"),
	payment_intent_id: publicIdSchema("pi"),
	customer_id: publicIdSchema("cus").nullable(),
	invoice_id: publicIdSchema("in").nullable(),
	status: z.string(),
	flow: z.string(),
	amount: z.number().int(),
	currency: z.string(),
	asset_id: z.string(),
	asset_symbol: z.string(),
	asset_decimals: z.number().int(),
	asset_amount: z.string(),
	asset_amount_received: z.string(),
	shortfall_base_units: z.string(),
	shortfall_display: z.string().nullable(),
	hint_reference: z.string().nullable(),
	payer_identifier: z.string().nullable(),
	payer_matches_sender: paymentReceiptPayerClaimSchema,
	predates_attempt: z.boolean(),
	created_at: TimestampSchema,
	expires_at: TimestampSchema.nullable(),
});

export const paymentReceiptSuggestedMatchesSchema = z.object({
	late: z.array(paymentReceiptCandidateAttemptSchema),
	short: z.array(paymentReceiptCandidateAttemptSchema),
});

export const paymentReceiptRemainderSchema = z.object({
	attempt_id: publicIdSchema("pat"),
	amount: z.string(),
	offset: z.string(),
	match_key: z.string(),
});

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
	lifecycle_status: paymentReceiptLifecycleStatusSchema.optional(),
	currency: z.string().optional(),
	network: z.string().optional(),
	asset_id: z.string().optional(),
	asset_amount: z.string().optional(),
	payer_identifier: z.string().nullable().optional(),
	review_reason: z.string().nullable().optional(),
	screening: paymentReceiptScreeningSchema.nullable().optional(),
	resolution: paymentReceiptResolutionSchema.nullable().optional(),
	hinting_attempts: z.array(paymentReceiptCandidateAttemptSchema).optional(),
	suggested_matches: paymentReceiptSuggestedMatchesSchema.optional(),
	remainder: paymentReceiptRemainderSchema.nullable().optional(),
	correction_refund_id: publicIdSchema("ref").nullable().optional(),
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
		status: PaymentReceiptStatusSchema.optional().describe(
			"Only receipts with this status",
		),
		customer: publicIdSchema("cus")
			.optional()
			.describe("Only receipts that paid or credited this customer"),
		review_reason: z
			.string()
			.trim()
			.min(1)
			.max(64)
			.optional()
			.describe("Only receipts with this review_reason"),
		created_gt: QueryTimestampSchema.optional().describe(
			"Only receipts with created_at gt this Unix timestamp",
		),
		created_gte: QueryTimestampSchema.optional().describe(
			"Only receipts with created_at gte this Unix timestamp",
		),
		created_lt: QueryTimestampSchema.optional().describe(
			"Only receipts with created_at lt this Unix timestamp",
		),
		created_lte: QueryTimestampSchema.optional().describe(
			"Only receipts with created_at lte this Unix timestamp",
		),
		limit: z.coerce.number().int().min(1).max(100).default(10),
		starting_after: PaymentReceiptIdSchema.optional(),
		ending_before: PaymentReceiptIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const paymentReceiptCreditRequestSchema = z.object({
	customer: publicIdSchema("cus").describe(
		"Customer whose balance receives the money",
	),
	apply_to_invoice: publicIdSchema("in")
		.optional()
		.describe(
			"OPEN or UNCOLLECTIBLE invoice of that customer that the balance pays",
		),
});

export const paymentReceiptResolveRequestSchema = z
	.object({
		actor: z
			.string()
			.describe(
				"Operator identifier (3-64 characters, cannot start with 'studio:')",
			),
		action: paymentReceiptResolutionActionSchema.describe(
			"Resolution action to apply",
		),
		note: z
			.string()
			.trim()
			.min(1, "note is required")
			.max(1000)
			.describe("Required operator audit note"),
		payment_attempt: publicIdSchema("pat")
			.optional()
			.describe(
				"Target payment attempt ID (required when action is apply_to_attempt)",
			),
		customer: publicIdSchema("cus")
			.optional()
			.describe("Target customer ID (required when action is credit_customer)"),
		apply_to_invoice: publicIdSchema("in")
			.optional()
			.describe(
				"Optional OPEN or UNCOLLECTIBLE invoice of that customer when action is credit_customer",
			),
		override_screening: z
			.boolean()
			.optional()
			.describe("Required to resolve a receipt that failed screening"),
		confirm_competing_hints: z
			.boolean()
			.optional()
			.describe(
				"Required when two or more payment attempts hint at this receipt",
			),
		transfer_predates_attempt: z
			.boolean()
			.optional()
			.describe(
				"Required when applying a transfer that occurred before the target attempt was created",
			),
	})
	.superRefine((data, ctx) => {
		if (data.action === "apply_to_attempt" && !data.payment_attempt) {
			ctx.addIssue({
				code: "custom",
				path: ["payment_attempt"],
				message: "payment_attempt is required when action is apply_to_attempt",
			});
		}
		if (data.action === "credit_customer" && !data.customer) {
			ctx.addIssue({
				code: "custom",
				path: ["customer"],
				message: "customer is required when action is credit_customer",
			});
		}
	});

export const paymentReceiptReassignCreditRequestSchema = z.object({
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
	customer: publicIdSchema("cus").describe(
		"Target customer ID receiving the credit",
	),
});

export type PaymentReceiptStatus = z.infer<typeof PaymentReceiptStatusSchema>;
export type PaymentReceiptLifecycleStatus = z.infer<
	typeof paymentReceiptLifecycleStatusSchema
>;
export type PaymentReceiptPayerClaim = z.infer<
	typeof paymentReceiptPayerClaimSchema
>;
export type PaymentReceiptScreening = z.infer<
	typeof paymentReceiptScreeningSchema
>;
export type PaymentReceiptResolutionAction = z.infer<
	typeof paymentReceiptResolutionActionSchema
>;
export type PaymentReceiptResolution = z.infer<
	typeof paymentReceiptResolutionSchema
>;
export type PaymentReceiptCandidateAttempt = z.infer<
	typeof paymentReceiptCandidateAttemptSchema
>;
export type PaymentReceiptSuggestedMatches = z.infer<
	typeof paymentReceiptSuggestedMatchesSchema
>;
export type PaymentReceiptRemainder = z.infer<
	typeof paymentReceiptRemainderSchema
>;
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
export type PaymentReceiptResolveRequest = z.infer<
	typeof paymentReceiptResolveRequestSchema
>;
export type PaymentReceiptReassignCreditRequest = z.infer<
	typeof paymentReceiptReassignCreditRequestSchema
>;
