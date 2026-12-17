import { ProrationBehavior } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const SubscriptionIdSchema = publicIdSchema("sub");
const SubscriptionItemIdSchema = publicIdSchema("si");
const MeterIdSchema = publicIdSchema("mtr");
const PriceIdSchema = publicIdSchema("price");
const TimestampSchema = z.number().int();
const QuantitySchema = z.number().int();
// SAFETY: ProrationBehavior is a non-empty string enum.
const ProrationBehaviorSchema = z.enum(
	Object.values(ProrationBehavior) as [string, ...string[]],
);
const SubscriptionItemIdRequestSchema = z.object({
	id: SubscriptionItemIdSchema,
});

export const subscriptionItemCreateSchema = z.object({
	subscription_id: SubscriptionIdSchema,
	price_id: PriceIdSchema,
	quantity: QuantitySchema.min(1).max(2_147_483_647).default(1),
	metadata: MetadataSchema.optional(),
	proration_behavior: ProrationBehaviorSchema.optional().describe(
		"How to prorate the added item for the rest of the current period. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once when an additional charge is due. Omitted means CREATE_PRORATIONS.",
	),
});

export const subscriptionItemRetrieveSchema = SubscriptionItemIdRequestSchema;

export const subscriptionItemUpdateSchema = z
	.object({
		price_id: PriceIdSchema.optional(),
		quantity: QuantitySchema.min(1).max(2_147_483_647).optional(),
		metadata: MetadataSchema.optional(),
		proration_behavior: ProrationBehaviorSchema.optional().describe(
			"How to prorate a price or quantity change for the rest of the current period. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once when an additional charge is due. Omitted means CREATE_PRORATIONS when the price changes, and no proration when only the quantity or metadata changes.",
		),
	})
	.refine(
		({ proration_behavior: _prorationBehavior, ...fields }) =>
			Object.values(fields).some((val) => val !== undefined),
		{
			message:
				"At least one field must be provided (excluding proration_behavior)",
		},
	);

export const subscriptionItemDeleteSchema = SubscriptionItemIdRequestSchema;

export const subscriptionItemDeleteQuerySchema = z
	.object({
		proration_behavior: ProrationBehaviorSchema.optional().describe(
			"How to credit the removed item's unused time. CREATE_PRORATIONS credits the next renewal invoice. ALWAYS_INVOICE credits the subscription's draft invoice and carries any rest to the next renewal invoice. Omitted means CREATE_PRORATIONS.",
		),
	})
	.optional();

export const subscriptionItemListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: SubscriptionItemIdSchema.optional(),
		ending_before: SubscriptionItemIdSchema.optional(),
		subscription_id: SubscriptionIdSchema.optional(),
		price_id: PriceIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const subscriptionItemsResponseSchema = z.object({
	id: SubscriptionItemIdSchema,
	object: z.literal("subscription_item"),
	subscription_id: SubscriptionIdSchema,
	price_id: PriceIdSchema,
	meter_id: MeterIdSchema.nullable(),
	quantity: QuantitySchema,
	metadata: MetadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const subscriptionItemListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(subscriptionItemsResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const subscriptionItemDeleteResponseSchema = z.object({
	id: SubscriptionItemIdSchema,
	object: z.literal("subscription_item"),
	deleted: z.literal(true),
});

export type SubscriptionItemCreateRequest = z.infer<
	typeof subscriptionItemCreateSchema
>;
export type SubscriptionItemRetrieveRequest = z.infer<
	typeof subscriptionItemRetrieveSchema
>;
export type SubscriptionItemUpdateRequest = z.infer<
	typeof subscriptionItemUpdateSchema
>;
export type SubscriptionItemDeleteRequest = z.infer<
	typeof subscriptionItemDeleteSchema
>;
export type SubscriptionItemDeleteQuery = z.infer<
	typeof subscriptionItemDeleteQuerySchema
>;
export type SubscriptionItemListRequest = z.infer<
	typeof subscriptionItemListSchema
>;
export type SubscriptionItemsResponse = z.infer<
	typeof subscriptionItemsResponseSchema
>;
export type SubscriptionItemListResponse = z.infer<
	typeof subscriptionItemListResponseSchema
>;
export type SubscriptionItemDeleteResponse = z.infer<
	typeof subscriptionItemDeleteResponseSchema
>;
