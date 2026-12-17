import { TestClockStatus } from "@senly/shared";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

export const TestClockIdSchema = publicIdSchema("clock");
const TimestampSchema = z.number().int().positive();
const TestClockStatusSchema = z.enum(TestClockStatus);
const OutcomeKindSchema = z.enum(["payment", "refund", "payout"]);
const NetworkIdSchema = z.string().trim().min(1);

export const testClockCreateSchema = z.object({
	name: z.string().min(1).max(100),
	frozen_time: TimestampSchema,
});

export const testClockRetrieveSchema = z.object({
	id: TestClockIdSchema,
});

export const testClockListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).optional(),
		starting_after: TestClockIdSchema.optional(),
		ending_before: TestClockIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const testClockAdvanceSchema = z
	.object({
		to: TimestampSchema.optional(),
		next_event: z.literal(true).optional(),
	})
	.refine(
		(body) => (body.to === undefined) !== (body.next_event === undefined),
		{
			message: "Send exactly one of to and next_event",
			path: ["to"],
		},
	);

export const testClockOutcomesSchema = z.object({
	outcomes: z
		.array(
			z.object({
				kind: OutcomeKindSchema,
				network: NetworkIdSchema,
				outcome: z.string(),
			}),
		)
		.min(1)
		.max(20),
});

const testClockInboundTransferSchema = z.object({
	direction: z.literal("inbound").optional(),
	network: NetworkIdSchema,
	account: z.string().trim().min(1).max(64),
	/** Minor units. */
	amount: z.number().int().positive(),
	payer: z.string().trim().min(1),
	asset: z.string().trim().min(1).optional(),
	attempt: z.string().trim().min(1).optional(),
});

const testClockOutboundTransferSchema = z.object({
	direction: z.literal("outbound"),
	network: NetworkIdSchema,
	destination: z.string().trim().min(1),
	/** Minor units. */
	amount: z.number().int().positive(),
	asset: z.string().trim().min(1).optional(),
	transaction: z.string().trim().min(1).optional(),
	status: z.enum(["final", "pending", "reverted"]).optional(),
});

export const testClockTransferSchema = z.discriminatedUnion("direction", [
	testClockInboundTransferSchema,
	testClockOutboundTransferSchema,
]);

const TestClockFailureSchema = z.object({
	code: z.string(),
	message: z.string(),
	context: z.record(z.string(), z.unknown()),
});

export const testClockResponseSchema = z.object({
	id: TestClockIdSchema,
	object: z.literal("test_clock"),
	name: z.string(),
	frozen_time: z.number(),
	status: TestClockStatusSchema,
	advance_target: z.number().nullable(),
	failure: TestClockFailureSchema.nullable(),
	outcome_queue: z.array(
		z.object({
			kind: OutcomeKindSchema,
			network: NetworkIdSchema,
			outcome: z.string(),
		}),
	),
	created_at: z.number(),
	updated_at: z.number(),
});

export const testClockListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(testClockResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const testClockDeleteResponseSchema = z.object({
	id: TestClockIdSchema,
	object: z.literal("test_clock"),
	deleted: z.literal(true),
});

export const testClockTransferResponseSchema = z.object({
	network: NetworkIdSchema,
	trans_id: z.string(),
	accepted: z.boolean(),
	provider_code: z.string(),
	matched: z.boolean(),
	invoice_id: z.string().nullable(),
});

export type TestClockCreate = z.infer<typeof testClockCreateSchema>;
export type TestClockList = z.infer<typeof testClockListSchema>;
export type TestClockAdvance = z.infer<typeof testClockAdvanceSchema>;
export type TestClockOutcomes = z.infer<typeof testClockOutcomesSchema>;
export type TestClockTransfer = z.infer<typeof testClockTransferSchema>;
export type TestClockListResponse = z.infer<typeof testClockListResponseSchema>;
export type TestClockDeleteResponse = z.infer<
	typeof testClockDeleteResponseSchema
>;
export type TestClockTransferResponse = z.infer<
	typeof testClockTransferResponseSchema
>;
