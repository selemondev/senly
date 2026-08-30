/**
 * Refactor notes:
 * - Reused shared quantity and timestamp integer schemas across usage-record payloads.
 * - Kept the validation contract unchanged.
 */
import * as z from "zod";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const UsageRecordIdSchema = publicIdSchema("mbur");
const SubscriptionIdSchema = publicIdSchema("sub");
const SubscriptionItemIdSchema = publicIdSchema("si");
const TimestampSchema = z.number().int();
const QuantitySchema = z.number().int();

export const usageRecordCreateSchema = z.object({
	subscription_item_id: SubscriptionItemIdSchema,
	quantity: QuantitySchema.min(1),
	recorded_at: TimestampSchema.optional(),
	idempotency_key: z.uuid({ version: "v7" }),
	metadata: MetadataSchema.optional(),
});

export const usageRecordRetrieveSchema = z.object({
	id: UsageRecordIdSchema,
});

export const usageRecordListSchema = z
	.object({
		subscription_id: SubscriptionIdSchema.optional(),
		subscription_item_id: SubscriptionItemIdSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: UsageRecordIdSchema.optional(),
		ending_before: UsageRecordIdSchema.optional(),
		recorded_at_gte: TimestampSchema.optional(),
		recorded_at_lte: TimestampSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const usageRecordResponseSchema = z.object({
	id: UsageRecordIdSchema,
	object: z.literal("usage_record"),
	subscription_id: SubscriptionIdSchema,
	subscription_item_id: SubscriptionItemIdSchema,
	quantity: QuantitySchema,
	recorded_at: TimestampSchema,
	idempotency_key: z.string(),
	metadata: MetadataSchema.default({}),
	created_at: TimestampSchema,
});

export const usageRecordListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(usageRecordResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type UsageRecordCreateRequest = z.infer<typeof usageRecordCreateSchema>;
export type UsageRecordRetrieveRequest = z.infer<
	typeof usageRecordRetrieveSchema
>;
export type UsageRecordListRequest = z.infer<typeof usageRecordListSchema>;
export type UsageRecordResponse = z.infer<typeof usageRecordResponseSchema>;
export type UsageRecordListResponse = z.infer<
	typeof usageRecordListResponseSchema
>;
