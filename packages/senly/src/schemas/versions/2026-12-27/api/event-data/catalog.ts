import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import * as previous from "../../../2026-11-26/api/event-data/catalog";
import { previousAttributesSchema } from "../../../2026-11-26/api/event-data/shared";
import { priceTierResponseSchema } from "../price-tier.schema";
import { priceResponseSchema } from "../price.schema";
import { productResponseSchema } from "../product.schema";
import { subscriptionResponseSchema } from "../subscription.schema";

export const catalogEventDataSchemas = {
	...previous.catalogEventDataSchemas,
	[EventsEnum.PRODUCT_CREATED]: z.object({ product: productResponseSchema }),
	[EventsEnum.PRODUCT_UPDATED]: z.object({
		product: productResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.PRICE_CREATED]: z.object({ price: priceResponseSchema }),
	[EventsEnum.PRICE_UPDATED]: z.object({
		price: priceResponseSchema,
		previous_attributes: previousAttributesSchema,
		current_attributes: z
			.object({ tiers: z.array(priceTierResponseSchema) })
			.optional(),
	}),
	[EventsEnum.SUBSCRIPTION_CREATED]: z.object({
		subscription: subscriptionResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_UPDATED]: z.object({
		subscription: subscriptionResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.SUBSCRIPTION_PAUSED]: z.object({
		subscription: subscriptionResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_RESUMED]: z.object({
		subscription: subscriptionResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_TRIAL_WILL_END]: z.object({
		subscription: subscriptionResponseSchema,
		cancels_at_trial_end: z.boolean(),
		amount_due: z.number(),
		currency: z.string(),
		renews_at: z.number(),
	}),
	[EventsEnum.SUBSCRIPTION_CANCELED]: z.object({
		subscription: subscriptionResponseSchema,
	}),
} satisfies { [K in EventsEnum]?: z.ZodType };
