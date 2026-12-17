import type {
	ProviderCallbackOutcome,
	WebhookEndpointDisabledReason,
} from "@senly/shared";
import { WebhookEventShape } from "@senly/shared";
import * as z from "zod";

import type {
	EventDataFor,
	EventResponse,
	EventType,
} from "@/core/db/adapters/internal/adapter-event-types";
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import { addPrefix, toUnix } from "@/core/db/utils";
import type {
	CapWebhookLists,
	ProviderCallbackResponse,
	SenlyThinWebhookEventEnvelope,
	SenlyWebhookEventEnvelope,
	WebhookDeliveryResponse,
} from "@/core/schemas";
import { WEBHOOK_CAPPED_LISTS } from "@/core/schemas";
import { publishedCallbackKindSchema } from "@/core/schemas/versions/2026-11-26/api/published-provider";
import type {
	PluginHookDeliveryRecord,
	WebhookEndpointSigningState,
} from "@/core/types/context";
import type {
	DbAuditLog,
	DbEvent,
	DbIdempotencyRecord,
	DbPluginHookDelivery,
	DbProviderCallback,
	DbProviderEventRecord,
	DbWebhookDelivery,
	DbWebhookEndpoint,
} from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

export const idempotencyRecordResponse = (result: DbIdempotencyRecord) => ({
	id: result.id,
	scope: result.scope,
	key: result.key,
	request_hash: result.request_hash,
	// SAFETY: idempotency_records.status is constrained to these four states by the database enum.
	status: result.status as "pending" | "completed" | "failed" | "expired",
	response_body: result.response_body,
	response_status: result.response_status,
	error_body: result.error_body,
	locked_until: result.locked_until ? result.locked_until.getTime() : null,
	completed_at: toUnix(result.completed_at),
	failed_at: toUnix(result.failed_at),
	expires_at: toUnix(result.expires_at)!,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

export const providerEventRecordResponse = (result: DbProviderEventRecord) => ({
	id: result.id,
	provider: result.provider,
	provider_account_id: result.provider_account_id,
	event_id: result.event_id,
	event_type: result.event_type,
	payment_intent_id: result.payment_intent_id,
	checkout_session_id: result.checkout_session_id,
	raw_payload: result.raw_payload,
	payload_hash: result.payload_hash,
	// SAFETY: provider_event_records.status is constrained to these four states by the database enum.
	status: result.status as "processing" | "processed" | "ignored" | "failed",
	processed_at: toUnix(result.processed_at),
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

export const eventResponse = <T extends EventType = EventType>(
	result: DbEvent,
) => ({
	id: addPrefix("events", result.id),
	object: "event" as const,
	// SAFETY: caller supplies the event type T corresponding to this stored event row.
	type: result.type as T,
	// SAFETY: events.data is persisted matching the event type T.
	data: result.data as EventDataFor<T>,
	object_type: result.object_type,
	object_id: result.object_id,
	sequence: result.sequence ?? null,
	api_version: result.api_version,
	idempotency_key: result.idempotency_key,
	delivery_count: result.delivery_count,
	last_delivered_at: toUnix(result.last_delivered_at),
	last_delivery_status: result.last_delivery_status,
	successful_deliveries: result.successful_deliveries,
	failed_deliveries: result.failed_deliveries,
	request_id: result.request_id,
	redacted_at: toUnix(result.data_redacted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

export const WEBHOOK_LIST_LIMIT = 10;

const eventDataSchema = z.record(z.string(), z.unknown());

const cappedListSchemas = Object.entries(WEBHOOK_CAPPED_LISTS).map(
	([object, list]) => ({
		object,
		list,
		schema: z.looseObject({ [list]: z.array(z.unknown()) }),
	}),
);

const webhookEventData = <T extends EventType>(
	data: EventDataFor<T>,
): CapWebhookLists<EventDataFor<T>> => {
	const parsed = eventDataSchema.safeParse(data);
	if (!parsed.success) {
		// SAFETY: data that is not an object has no nested lists, so it is sent unchanged.
		return data as CapWebhookLists<EventDataFor<T>>;
	}
	const capped = { ...parsed.data };
	for (const { object, list, schema } of cappedListSchemas) {
		const embedded = schema.safeParse(capped[object]);
		if (!embedded.success) continue;
		const items = embedded.data[list] ?? [];
		capped[object] = {
			...embedded.data,
			[list]: items.slice(0, WEBHOOK_LIST_LIMIT),
			[`has_more_${list}`]: items.length > WEBHOOK_LIST_LIMIT,
		};
	}
	// SAFETY: each object named in WEBHOOK_CAPPED_LISTS gained the has_more flag CapWebhookLists adds.
	return capped as CapWebhookLists<EventDataFor<T>>;
};

export const webhookEventPayload = <T extends EventType>(
	event: EventResponse<T>,
	shape: WebhookEventShape,
):
	| SenlyWebhookEventEnvelope<T, CapWebhookLists<EventDataFor<T>>>
	| SenlyThinWebhookEventEnvelope<T> => {
	const effectiveShape =
		shape === WebhookEventShape.THIN && event.object_type && event.object_id
			? WebhookEventShape.THIN
			: WebhookEventShape.SNAPSHOT;

	const envelope = {
		id: event.id,
		object: event.object,
		type: event.type,
		object_type: event.object_type,
		object_id: event.object_id,
		sequence: event.sequence,
		api_version: event.api_version,
		request_id: event.request_id,
		timestamp: new Date(event.created_at * 1000).toISOString(),
		created_at: event.created_at,
	};
	if (effectiveShape === WebhookEventShape.SNAPSHOT) {
		return { ...envelope, data: webhookEventData(event.data) };
	}
	return envelope;
};

const subscriptionStatusEventDataSchema = z.object({
	subscription: z.object({ status: z.string() }),
});

export const subscriptionStatusOfEventData = (data: unknown): string | null => {
	const parsed = subscriptionStatusEventDataSchema.safeParse(data);
	return parsed.success ? parsed.data.subscription.status : null;
};

export const webhookEndpointResponse = (result: DbWebhookEndpoint) => ({
	id: addPrefix("webhook_endpoints", result.id),
	object: "webhook_endpoint" as const,
	url: result.url,
	description: result.description,
	enabled_events: result.enabled_events,
	is_active: result.is_active,
	event_shape: result.event_shape,
	api_version: result.api_version,
	// SAFETY: webhook_endpoints.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	deleted: result.deleted,
	deleted_at: toUnix(result.deleted_at),
	previous_secret_expires_at: toUnix(result.previous_secret_expires_at),
	// SAFETY: disabled_reason is the webhook_endpoint_disabled_reason enum, whose values are WebhookEndpointDisabledReason.
	disabled_reason:
		result.disabled_reason as WebhookEndpointDisabledReason | null,
	disabled_at: toUnix(result.disabled_at),
	failing_since: toUnix(result.failing_since),
	throttled_until: toUnix(result.throttled_until),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const pluginHookDeliveryRecord = (
	result: DbPluginHookDelivery,
): PluginHookDeliveryRecord => ({
	id: result.id,
	event_id: result.event_id,
	plugin_id: result.plugin_id,
	hook: result.hook,
	created_at: result.created_at,
	claimed_at: result.claimed_at,
});

export const webhookEndpointSigningState = (
	result: DbWebhookEndpoint,
): WebhookEndpointSigningState => ({
	id: result.id,
	url: result.url,
	is_active: result.is_active,
	deleted: result.deleted,
	// SAFETY: disabled_reason is the webhook_endpoint_disabled_reason enum, whose values are WebhookEndpointDisabledReason.
	disabled_reason:
		result.disabled_reason as WebhookEndpointDisabledReason | null,
	secret_sealed: result.secret_sealed,
	previous_secret_sealed: result.previous_secret_sealed ?? null,
	previous_secret_expires_at: result.previous_secret_expires_at ?? null,
	failing_since: result.failing_since ?? null,
	consecutive_failures: result.consecutive_failures ?? 0,
	throttled_until: result.throttled_until ?? null,
});

export const webhookDeliveryResponse = (result: DbWebhookDelivery) => ({
	id: addPrefix("webhook_deliveries", result.id),
	object: "webhook_delivery" as const,
	endpoint_id: addPrefix("webhook_endpoints", result.endpoint_id),
	event_id: addPrefix("events", result.event_id),
	url: result.url,
	// SAFETY: webhook_deliveries.payload is persisted from webhookEventPayload as a JSON object.
	payload: result.payload as WebhookDeliveryResponse["payload"],
	headers: result.headers,
	status_code: result.status_code,
	response_body: result.response_body,
	response_time_ms: result.response_time_ms,
	error: result.error,
	status: result.status,
	attempts: result.attempts,
	next_retry_at: toUnix(result.next_retry_at),
	delivered_at: toUnix(result.delivered_at),
	trigger: result.trigger,
	payload_redacted_at: toUnix(result.payload_redacted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const WEBHOOK_DELIVERY_ENVELOPE_KEYS = [
	"id",
	"object",
	"type",
	"object_type",
	"object_id",
	"sequence",
	"api_version",
	"request_id",
	"timestamp",
	"created_at",
] as const;

export const webhookDeliveryEnvelope = (
	payload: WebhookDeliveryResponse["payload"],
): WebhookDeliveryResponse["payload"] => {
	const envelope: WebhookDeliveryResponse["payload"] = {};
	for (const key of WEBHOOK_DELIVERY_ENVELOPE_KEYS) {
		if (payload[key] !== undefined) envelope[key] = payload[key];
	}
	return envelope;
};

export const providerCallbackResponse = (
	result: DbProviderCallback,
): ProviderCallbackResponse => ({
	id: addPrefix("provider_callbacks", result.id),
	object: "provider_callback" as const,
	// SAFETY: writes refuse provider ids outside the provider catalogue.
	provider: result.provider as ProviderCallbackResponse["provider"],
	route: result.route,
	kind: publishedCallbackKindSchema.catch("unknown").parse(result.kind),
	source_ip: result.source_ip,
	// SAFETY: provider_callbacks.headers is persisted as a string-to-string HTTP header map.
	headers: result.headers as Record<string, string>,
	token_present: result.token_present,
	// SAFETY: provider_callbacks.body is persisted as a JSON object, JSON array, or null.
	body: result.body as ProviderCallbackResponse["body"],
	body_bytes: result.body_bytes,
	body_sha256: result.body_sha256,
	body_truncated: result.body_truncated,
	http_status: result.http_status,
	response_body: result.response_body,
	// SAFETY: provider_callbacks.outcome is constrained to ProviderCallbackOutcome enum values.
	outcome: result.outcome as ProviderCallbackOutcome,
	outcome_code: result.outcome_code ?? result.provider_code,
	provider_reference: result.provider_reference,
	receipt_number: result.receipt_number,
	amount: result.amount,
	payment_intent_id: result.payment_intent_id
		? addPrefix("payment_intents", result.payment_intent_id)
		: null,
	refund_id: result.refund_id ? addPrefix("refunds", result.refund_id) : null,
	payment_receipt_id: result.payment_receipt_id
		? addPrefix("payment_receipts", result.payment_receipt_id)
		: null,
	provider_event_record_id: result.provider_event_record_id,
	duration_ms: result.duration_ms,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	processed_at: toUnix(result.processed_at),
	updated_at: Math.floor(result.updated_at.getTime() / 1000),
});

export const auditLogResponse = (result: DbAuditLog) => ({
	id: addPrefix("audit_logs", result.id),
	object: "audit_log" as const,
	action: result.action,
	actor_type: result.actor_type,
	actor_id: result.actor_id ?? null,
	object_type: result.object_type,
	object_id: result.object_id,
	// SAFETY: audit_logs.changes is written only as { before?, after? } or null.
	changes: result.changes as {
		before?: UnknownRecord;
		after?: UnknownRecord;
	} | null,
	ip_address: result.ip_address ?? null,
	user_agent: result.user_agent ?? null,
	api_version: result.api_version ?? null,
	// SAFETY: audit_logs.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});
