import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import type { EventDataMap } from "@/core/db/adapters/internal/adapter-event-types";

import { benefitFulfillmentResponseSchema } from "../benefit-fulfillment.schema";
import {
	benefitGrantResponseSchema,
	benefitResponseSchema,
} from "../benefit.schema";
import { entitlementOverrideResponseSchema } from "../entitlement-override.schema";
import { licenseKeyResponseSchema } from "../license-key.schema";
import { priceTierResponseSchema } from "../price-tier.schema";
import { priceResponseSchema } from "../price.schema";
import { productResponseSchema } from "../product.schema";
import { subscriptionItemsResponseSchema } from "../subscription-item.schema";
import { subscriptionScheduleResponseSchema } from "../subscription-schedule.schema";
import { subscriptionSeatResponseSchema } from "../subscription-seat.schema";
import { subscriptionResponseSchema } from "../subscription.schema";
import { transactionResponseSchema } from "../transaction.schema";
import {
	usageAlertResponseSchema,
	usageAlertThresholdSchema,
} from "../usage-alert.schema";
import { usageRecordResponseSchema } from "../usage-record.schema";
import {
	deletedSchema as deleted,
	previousAttributesSchema as previousAttributes,
} from "./shared";

const errorMessageSchema = z.object({ message: z.string() });

const transactionErrorSchema = z.object({
	code: z.string(),
	message: z.string(),
});

const licenseKeyWithoutKeySchema = licenseKeyResponseSchema.omit({ key: true });

export const catalogEventDataSchemas = {
	[EventsEnum.BENEFIT_CREATED]: z.object({ benefit: benefitResponseSchema }),
	[EventsEnum.BENEFIT_UPDATED]: z.object({
		benefit: benefitResponseSchema,
		previous_attributes: benefitResponseSchema.partial().optional(),
	}),
	[EventsEnum.BENEFIT_DELETED]: z.object({ benefit: deleted("benefit") }),
	[EventsEnum.BENEFIT_GRANT_GRANTED]: z.object({
		benefit_grant: benefitGrantResponseSchema,
	}),
	[EventsEnum.BENEFIT_GRANT_FAILED]: z.object({
		benefit_grant: benefitGrantResponseSchema,
		error: errorMessageSchema,
	}),
	[EventsEnum.BENEFIT_GRANT_REVOKED]: z.object({
		benefit_grant: benefitGrantResponseSchema,
	}),
	[EventsEnum.BENEFIT_GRANT_MANUAL_REVOCATION_REQUIRED]: z.object({
		benefit_grant: benefitGrantResponseSchema,
		benefit_fulfillment: benefitFulfillmentResponseSchema,
	}),
	[EventsEnum.BENEFIT_FULFILLMENT_DELIVERED]: z.object({
		benefit_fulfillment: benefitFulfillmentResponseSchema,
	}),
	[EventsEnum.BENEFIT_FULFILLMENT_FAILED]: z.object({
		benefit_fulfillment: benefitFulfillmentResponseSchema,
		error: errorMessageSchema.optional(),
	}),
	[EventsEnum.LICENSE_KEY_UPDATED]: z.object({
		license_key: licenseKeyWithoutKeySchema,
		previous_attributes: licenseKeyWithoutKeySchema.partial(),
	}),

	[EventsEnum.TRANSACTION_CREATED]: z.object({
		transaction: transactionResponseSchema,
	}),
	[EventsEnum.TRANSACTION_UPDATED]: z.object({
		transaction: transactionResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.TRANSACTION_SUCCEEDED]: z.object({
		transaction: transactionResponseSchema,
	}),
	[EventsEnum.TRANSACTION_FAILED]: z.object({
		transaction: transactionResponseSchema,
		error: transactionErrorSchema,
	}),
	[EventsEnum.TRANSACTION_REVERSED]: z.object({
		transaction: transactionResponseSchema,
	}),

	[EventsEnum.PRODUCT_CREATED]: z.object({ product: productResponseSchema }),
	[EventsEnum.PRODUCT_UPDATED]: z.object({
		product: productResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.PRODUCT_DELETED]: z.object({ product: deleted("product") }),

	[EventsEnum.PRICE_CREATED]: z.object({ price: priceResponseSchema }),
	[EventsEnum.PRICE_UPDATED]: z.object({
		price: priceResponseSchema,
		previous_attributes: previousAttributes,
		current_attributes: z
			.object({ tiers: z.array(priceTierResponseSchema) })
			.optional(),
	}),
	[EventsEnum.PRICE_DELETED]: z.object({ price: deleted("price") }),

	[EventsEnum.SUBSCRIPTION_CREATED]: z.object({
		subscription: subscriptionResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_UPDATED]: z.object({
		subscription: subscriptionResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.SUBSCRIPTION_DELETED]: z.object({
		subscription: deleted("subscription"),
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

	[EventsEnum.SUBSCRIPTION_ITEM_CREATED]: z.object({
		subscription_item: subscriptionItemsResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_ITEM_UPDATED]: z.object({
		subscription_item: subscriptionItemsResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.SUBSCRIPTION_ITEM_DELETED]: z.object({
		subscription_item: deleted("subscription_item"),
	}),

	[EventsEnum.SUBSCRIPTION_SEAT_ASSIGNED]: z.object({
		subscription_seat: subscriptionSeatResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_SEAT_REVOKED]: z.object({
		subscription_seat: subscriptionSeatResponseSchema,
	}),

	[EventsEnum.ENTITLEMENT_OVERRIDE_CREATED]: z.object({
		entitlement_override: entitlementOverrideResponseSchema,
	}),
	[EventsEnum.ENTITLEMENT_OVERRIDE_UPDATED]: z.object({
		entitlement_override: entitlementOverrideResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.ENTITLEMENT_OVERRIDE_DELETED]: z.object({
		entitlement_override: entitlementOverrideResponseSchema,
	}),

	[EventsEnum.SUBSCRIPTION_SCHEDULE_CREATED]: z.object({
		subscription_schedule: subscriptionScheduleResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED]: z.object({
		subscription_schedule: subscriptionScheduleResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.SUBSCRIPTION_SCHEDULE_COMPLETED]: z.object({
		subscription_schedule: subscriptionScheduleResponseSchema,
	}),
	[EventsEnum.SUBSCRIPTION_SCHEDULE_CANCELED]: z.object({
		subscription_schedule: subscriptionScheduleResponseSchema,
	}),

	[EventsEnum.USAGE_RECORD_CREATED]: z.object({
		usage_record: usageRecordResponseSchema,
		subscription_item: subscriptionItemsResponseSchema,
	}),

	[EventsEnum.METER_THRESHOLD_REACHED]: z.object({
		usage_alert: usageAlertResponseSchema,
		threshold: usageAlertThresholdSchema,
		usage: z.number(),
		limit: z.number().nullable(),
		period_start: z.number(),
		blocked: z.boolean(),
	}),
} satisfies { [K in EventsEnum]?: z.ZodType<EventDataMap[K]> };
