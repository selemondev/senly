import { UsageAggregation } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";
import { queryBooleanSchema } from "@/core/utils/query-boolean";

const MeterIdSchema = publicIdSchema("mtr");
const UsageEventIdSchema = publicIdSchema("uev");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();
const AggregationSchema = z.enum(UsageAggregation);
const PropertiesSchema = metadataSchema;

const validAggregationProperty = (value: {
	aggregation?: UsageAggregation;
	aggregation_property?: string | null;
}) =>
	value.aggregation === undefined ||
	(value.aggregation === UsageAggregation.COUNT
		? value.aggregation_property == null
		: value.aggregation_property !== undefined &&
			value.aggregation_property !== null);

export const meterCreateSchema = z
	.object({
		name: z.string().min(1).max(255),
		slug: z
			.string()
			.min(1)
			.max(255)
			.regex(/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/),
		event_name: z.string().min(1).max(255),
		filter: PropertiesSchema.optional(),
		aggregation: AggregationSchema,
		aggregation_property: z.string().min(1).max(255).optional(),
		active: z.boolean().default(true),
		metadata: metadataSchema.optional(),
	})
	.refine(validAggregationProperty, {
		message:
			"COUNT cannot have aggregation_property; all other aggregations require it",
	});

export const meterUpdateSchema = z
	.object({
		name: z.string().min(1).max(255).optional(),
		event_name: z.string().min(1).max(255).optional(),
		filter: PropertiesSchema.nullable().optional(),
		aggregation: AggregationSchema.optional(),
		aggregation_property: z.string().min(1).max(255).nullable().optional(),
		active: z.boolean().optional(),
		metadata: metadataSchema.optional(),
	})
	.refine((value) => Object.values(value).some((item) => item !== undefined), {
		message: "At least one field must be provided",
	})
	.refine(validAggregationProperty, {
		message: "COUNT cannot have aggregation_property",
	});

export const meterRetrieveSchema = z.object({ id: MeterIdSchema });

export const meterListSchema = z
	.object({
		active: queryBooleanSchema.optional(),
		event_name: z.string().min(1).max(255).optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: MeterIdSchema.optional(),
		ending_before: MeterIdSchema.optional(),
	})
	.refine((value) => !(value.starting_after && value.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const meterResponseSchema = z.object({
	id: MeterIdSchema,
	object: z.literal("meter"),
	name: z.string(),
	slug: z.string(),
	event_name: z.string(),
	filter: PropertiesSchema.nullable(),
	aggregation: AggregationSchema,
	aggregation_property: z.string().nullable(),
	active: z.boolean(),
	metadata: metadataSchema.default({}),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const meterListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(meterResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const usageEventCreateSchema = z.object({
	external_customer_id: z.string().min(1).max(255),
	event_name: z.string().min(1).max(255),
	properties: PropertiesSchema.default({}),
	idempotency_key: z.string().min(1).max(255),
	timestamp: z.coerce.date().optional(),
});

export const usageEventRetrieveSchema = z.object({ id: UsageEventIdSchema });

export const usageEventListSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		external_customer_id: z.string().min(1).max(255).optional(),
		event_name: z.string().min(1).max(255).optional(),
		timestamp_gte: z.coerce.date().optional(),
		timestamp_lte: z.coerce.date().optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: UsageEventIdSchema.optional(),
		ending_before: UsageEventIdSchema.optional(),
	})
	.refine((value) => !(value.starting_after && value.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const usageEventResponseSchema = z.object({
	id: UsageEventIdSchema,
	object: z.literal("meter_event"),
	external_customer_id: z.string(),
	customer_id: CustomerIdSchema.nullable(),
	event_name: z.string(),
	properties: PropertiesSchema,
	idempotency_key: z.string(),
	timestamp: TimestampSchema,
	created_at: TimestampSchema,
	canceled_at: TimestampSchema.nullable(),
});

export const usageEventListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(usageEventResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const meterUsageQuerySchema = z.object({
	customer_id: CustomerIdSchema,
	period_start: z.coerce.date(),
	period_end: z.coerce.date(),
});

export const METER_EVENT_BATCH_LIMIT = 100;

export const usageEventBatchCreateSchema = z.object({
	events: z.array(usageEventCreateSchema).min(1).max(METER_EVENT_BATCH_LIMIT),
});

export const meterUsageRebuildSchema = z.object({
	customer_id: CustomerIdSchema.optional(),
});

export const meterUsageRebuildResponseSchema = z.object({
	object: z.literal("meter_usage_rebuild"),
	id: z.string(),
	meter_id: MeterIdSchema,
	customer_id: CustomerIdSchema.nullable(),
	status: z.literal("queued"),
});

export const meterUsageResponseSchema = z.object({
	object: z.literal("meter_usage"),
	meter_id: MeterIdSchema,
	customer_id: CustomerIdSchema,
	period_start: TimestampSchema,
	period_end: TimestampSchema,
	measured_usage: z.number().int().nonnegative(),
	available_credits: z.number().int().nonnegative(),
	credited_usage: z.number().int().nonnegative(),
	billable_usage: z.number().int().nonnegative(),
});

export type MeterCreate = z.infer<typeof meterCreateSchema>;
export type MeterUpdate = z.infer<typeof meterUpdateSchema>;
export type MeterList = z.infer<typeof meterListSchema>;
export type MeterResponse = z.infer<typeof meterResponseSchema>;
export type MeterListResponse = z.infer<typeof meterListResponseSchema>;
export type UsageEventCreateRequest = z.infer<typeof usageEventCreateSchema>;
export type UsageEventCreate = UsageEventCreateRequest & { timestamp: Date };
export type UsageEventList = z.infer<typeof usageEventListSchema>;
export type UsageEventResponse = z.infer<typeof usageEventResponseSchema>;
export type UsageEventListResponse = z.infer<
	typeof usageEventListResponseSchema
>;
export type MeterUsageQuery = z.infer<typeof meterUsageQuerySchema>;
export type MeterUsageResponse = z.infer<typeof meterUsageResponseSchema>;
export type UsageEventBatchCreateRequest = z.infer<
	typeof usageEventBatchCreateSchema
>;
export type MeterUsageRebuild = z.infer<typeof meterUsageRebuildSchema>;
export type MeterUsageRebuildResponse = z.infer<
	typeof meterUsageRebuildResponseSchema
>;
