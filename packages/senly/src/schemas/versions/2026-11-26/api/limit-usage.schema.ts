import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

import {
	entitlementKeySchema,
	entitlementLimitSchema,
} from "./entitlement-override.schema";

const CustomerIdSchema = publicIdSchema("cus");

export const limitUsageParamsSchema = z.object({
	id: CustomerIdSchema,
});

export const limitUsageChangeRequestSchema = z
	.object({
		key: entitlementKeySchema,
		add: z.number().int().optional(),
		set: entitlementLimitSchema.optional(),
		idempotency_key: z.string().min(1).max(255),
	})
	.strict()
	.refine((body) => (body.add === undefined) !== (body.set === undefined), {
		message: "Send exactly one of add and set",
		path: ["add"],
	});

export const limitUsageResponseSchema = z.object({
	object: z.literal("limit_usage"),
	customer_id: CustomerIdSchema,
	key: entitlementKeySchema,
	used: z.number().int().min(0),
	limit: z.number().int().min(0).nullable(),
	remaining: z.number().int().nullable(),
	updated_at: z.number().int(),
});

export type LimitUsageChangeRequest = z.infer<
	typeof limitUsageChangeRequestSchema
>;
export type LimitUsageResponse = z.infer<typeof limitUsageResponseSchema>;
