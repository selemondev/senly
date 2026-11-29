import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const EntitlementOverrideIdSchema = publicIdSchema("eov");
const SubscriptionIdSchema = publicIdSchema("sub");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();

export const MAX_ENTITLEMENT_LIMIT = 2_147_483_647;

export const entitlementKeySchema = z
	.string()
	.min(1)
	.max(255)
	.regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/, {
		message:
			"key must be lowercase alphanumerics separated by single hyphens or underscores",
	});

export const entitlementLimitSchema = z
	.number()
	.int()
	.min(0)
	.max(MAX_ENTITLEMENT_LIMIT);

export const entitlementOverrideSubscriptionParamsSchema = z.object({
	id: SubscriptionIdSchema,
});

export const entitlementOverrideParamsSchema = z.object({
	id: SubscriptionIdSchema,
	key: entitlementKeySchema,
});

export const entitlementOverrideSetSchema = z
	.object({
		key: entitlementKeySchema
			.meta({ example: "seats" })
			.describe(
				"The LIMIT key, in lowercase letters, digits, hyphens and underscores.",
			),
		limit: entitlementLimitSchema.meta({ example: 25 }),
	})
	.strict();

export const entitlementOverrideResponseSchema = z.object({
	id: EntitlementOverrideIdSchema,
	object: z.literal("entitlement_override"),
	subscription_id: SubscriptionIdSchema,
	customer_id: CustomerIdSchema,
	key: entitlementKeySchema,
	limit: entitlementLimitSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
});

export const entitlementOverrideListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(entitlementOverrideResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const entitlementOverrideDeletedResponseSchema = z.object({
	id: EntitlementOverrideIdSchema,
	object: z.literal("entitlement_override"),
	deleted: z.literal(true),
});

export type EntitlementOverrideSetRequest = z.infer<
	typeof entitlementOverrideSetSchema
>;
export type EntitlementOverrideResponse = z.infer<
	typeof entitlementOverrideResponseSchema
>;
export type EntitlementOverrideListResponse = z.infer<
	typeof entitlementOverrideListResponseSchema
>;
export type EntitlementOverrideDeletedResponse = z.infer<
	typeof entitlementOverrideDeletedResponseSchema
>;
