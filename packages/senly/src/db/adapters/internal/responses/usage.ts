import { addPrefix, toUnix } from "@/core/db/utils";
import type { MeterResponse, UsageEventResponse } from "@/core/schemas";
import type {
	DbMeter,
	DbUsageEvent,
	DbUsageRecord,
} from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

export const meterResponse = (result: DbMeter): MeterResponse => ({
	id: addPrefix("meters", result.id),
	object: "meter",
	name: result.name,
	slug: result.slug,
	event_name: result.event_name,
	// SAFETY: meters.filter is validated by metadataSchema before write.
	filter: (result.filter ?? null) as Metadata | null,
	aggregation: result.aggregation,
	aggregation_property: result.aggregation_property,
	active: result.active,
	// SAFETY: meters.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? {}) as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const usageEventResponse = (
	result: DbUsageEvent,
): UsageEventResponse => ({
	id: addPrefix("usage_events", result.id),
	object: "meter_event",
	external_customer_id: result.external_customer_id,
	customer_id: result.customer_id
		? addPrefix("customers", result.customer_id)
		: null,
	event_name: result.name,
	// SAFETY: usage_events.properties is validated by metadataSchema before write.
	properties: result.properties as Metadata,
	idempotency_key: result.idempotency_key,
	timestamp: Math.floor(result.timestamp.getTime() / 1000),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	canceled_at: toUnix(result.canceled_at ?? null),
});

export const usageRecordResponse = (result: DbUsageRecord) => ({
	id: addPrefix("usage_records", result.id),
	object: "usage_record" as const,
	subscription_id: addPrefix("subscriptions", result.subscription_id),
	subscription_item_id: addPrefix(
		"subscription_items",
		result.subscription_item_id,
	),
	quantity: result.quantity,
	recorded_at: Math.floor(result.recorded_at.getTime() / 1000),
	idempotency_key: result.idempotency_key,
	// SAFETY: usage_records.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	canceled_at: toUnix(result.canceled_at ?? null),
});
