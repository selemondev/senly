import * as z from "zod";

import {
	BUILTIN_USAGE_ALERT_CHANNELS,
	isPluginId,
	MAX_DELIVERY_PLUGIN_ID_LENGTH,
} from "@/core/plugins/id";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const UsageAlertIdSchema = publicIdSchema("ua");
const CustomerIdSchema = publicIdSchema("cus");
const MeterIdSchema = publicIdSchema("mtr");
const SubscriptionItemIdSchema = publicIdSchema("si");
const TimestampSchema = z.number().int();

export const usageAlertThresholdSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("PERCENT"),
		value: z.number().int().min(1).max(100),
	}),
	z.object({
		type: z.literal("UNITS"),
		value: z.number().int().positive(),
	}),
]);

type PluginChannelId = string & Record<never, never>;
const pluginChannelSchema: z.ZodType<PluginChannelId, PluginChannelId> = z
	.string()
	.min(1)
	.max(MAX_DELIVERY_PLUGIN_ID_LENGTH)
	.refine(isPluginId);

export const usageAlertChannelSchema = z.union([
	z.enum(BUILTIN_USAGE_ALERT_CHANNELS),
	pluginChannelSchema,
]);

type UsageAlertLimitRuleInput = {
	limit?: number | null;
	thresholds: { type: "PERCENT" | "UNITS" }[];
	stop_at_limit: boolean;
};

export const usageAlertLimitRuleIssues = (
	value: UsageAlertLimitRuleInput,
): { message: string; path: "limit" | "thresholds" }[] => {
	const issues: { message: string; path: "limit" | "thresholds" }[] = [];
	if (
		value.limit == null &&
		(value.stop_at_limit ||
			value.thresholds.some((threshold) => threshold.type === "PERCENT"))
	) {
		issues.push({
			message: "stop_at_limit and PERCENT thresholds need a limit",
			path: "limit",
		});
	}
	if (value.thresholds.length === 0 && !value.stop_at_limit) {
		issues.push({
			message: "Send at least one threshold, or stop_at_limit with a limit",
			path: "thresholds",
		});
	}
	return issues;
};

export const usageAlertCreateSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		subscription_item_id: SubscriptionItemIdSchema.optional(),
		meter_id: MeterIdSchema.optional(),
		limit: z.number().int().positive().max(2_147_483_647).nullable().optional(),
		thresholds: z.array(usageAlertThresholdSchema).max(20).default([]),
		channels: z.array(usageAlertChannelSchema).default([]),
		stop_at_limit: z.boolean().default(false),
		metadata: metadataSchema.optional(),
	})
	.refine((value) => !value.customer_id !== !value.subscription_item_id, {
		message: "Send exactly one of customer_id or subscription_item_id",
		path: ["customer_id"],
	})
	.refine((value) => !value.customer_id || value.meter_id, {
		message: "A customer alert needs meter_id",
		path: ["meter_id"],
	})
	.superRefine((value, ctx) => {
		for (const issue of usageAlertLimitRuleIssues(value)) {
			ctx.addIssue({
				code: "custom",
				message: issue.message,
				path: [issue.path],
			});
		}
	});

export const usageAlertUpdateSchema = z
	.object({
		limit: z.number().int().positive().max(2_147_483_647).nullable().optional(),
		thresholds: z.array(usageAlertThresholdSchema).max(20).optional(),
		channels: z.array(usageAlertChannelSchema).optional(),
		stop_at_limit: z.boolean().optional(),
		metadata: metadataSchema.optional(),
	})
	.refine(
		(value) => Object.values(value).some((field) => field !== undefined),
		{
			message: "Send at least one field to change",
			path: ["limit"],
		},
	);

export const usageAlertRetrieveSchema = z.object({ id: UsageAlertIdSchema });

export const usageAlertListSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		meter_id: MeterIdSchema.optional(),
		subscription_item_id: SubscriptionItemIdSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: UsageAlertIdSchema.optional(),
		ending_before: UsageAlertIdSchema.optional(),
	})
	.refine((value) => !(value.starting_after && value.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const usageAlertResponseSchema = z.object({
	id: UsageAlertIdSchema,
	object: z.literal("usage_alert"),
	customer_id: CustomerIdSchema,
	meter_id: MeterIdSchema.nullable(),
	subscription_item_id: SubscriptionItemIdSchema.nullable(),
	limit: z.number().int().nullable(),
	thresholds: z.array(usageAlertThresholdSchema),
	channels: z.array(usageAlertChannelSchema),
	stop_at_limit: z.boolean(),
	metadata: metadataSchema.default({}),
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
});

export const usageAlertListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(usageAlertResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const usageAlertDeletedResponseSchema = z.object({
	id: UsageAlertIdSchema,
	object: z.literal("usage_alert"),
	deleted: z.literal(true),
});

export type UsageAlertThreshold = z.infer<typeof usageAlertThresholdSchema>;
export type UsageAlertChannel = z.infer<typeof usageAlertChannelSchema>;
export type UsageAlertCreateRequest = z.infer<typeof usageAlertCreateSchema>;
export type UsageAlertUpdateRequest = z.infer<typeof usageAlertUpdateSchema>;
export type UsageAlertListRequest = z.infer<typeof usageAlertListSchema>;
export type UsageAlertResponse = z.infer<typeof usageAlertResponseSchema>;
export type UsageAlertListResponse = z.infer<
	typeof usageAlertListResponseSchema
>;
export type UsageAlertDeletedResponse = z.infer<
	typeof usageAlertDeletedResponseSchema
>;
