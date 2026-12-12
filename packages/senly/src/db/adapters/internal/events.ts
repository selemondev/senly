import {
	PluginHookDeliveryStatus,
	WebHookTrigger,
	WebhookEventShape,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";

import { realClock } from "@/core/context/clock";
import { runWithTransaction } from "@/core/context/transaction";
import { WEBHOOK_FAN_OUT_CHUNK } from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import type {
	CreateEventInput,
	EventResponse,
	EventType,
} from "@/core/db/adapters/internal/adapter-event-types";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import { allocateEventSequence } from "@/core/db/adapters/internal/event-sequence";
import {
	eventResponse,
	webhookEventPayload,
} from "@/core/db/adapters/internal/responses/delivery";
import {
	COLLECTION_HOOK,
	COLLECTION_OWNER,
	needsFirstCharge,
} from "@/core/invoices/collection-recovery";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";

import type { ListOrder } from "./pagination";

type EventsMethodKeys =
	| "createEvent"
	| "findEventById"
	| "updateEventDelivery"
	| "incrementEventDeliveryCounters"
	| "listEvents";

export const createEventsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, EventsMethodKeys> => {
	const { adapter, create, findAll, findOne, keysetPage, update } = ctx;

	return {
		createEvent: async <T extends EventType>(
			event: CreateEventInput<T>,
		): Promise<EventResponse<T>> => {
			const result = await runWithTransaction(adapter, async () => {
				const sequence = await allocateEventSequence(
					ctx,
					event.object_type,
					event.object_id,
				);
				const saved = await create("events", {
					type: event.type,
					data: event.data,
					object_type: event.object_type,
					object_id: event.object_id,
					sequence,
					api_version: event.api_version,
					idempotency_key: event.idempotency_key ?? uuidv7(),
					request_id: event.request_id,
					delivery_count: event.delivery_count ?? 0,
					successful_deliveries: event.successful_deliveries ?? 0,
					failed_deliveries: event.failed_deliveries ?? 0,
					// Set here, not by the column default: the database keeps microseconds, and the events list pages on this value read back.
					created_at: realClock.now(),
				});
				if (
					event.object_type === "invoice" &&
					event.object_id &&
					needsFirstCharge(event)
				) {
					await create("plugin_hook_deliveries", {
						event_id: saved.id,
						plugin_id: COLLECTION_OWNER,
						hook: COLLECTION_HOOK,
						status: PluginHookDeliveryStatus.PENDING,
						...createTimestampPair(),
					});
				}
				return saved;
			});
			const response = eventResponse<T>(result);
			const endpoints = await findAll("webhook_endpoints", [
				{ field: "is_active", value: true },
				{ field: "deleted", value: false },
				{
					field: "enabled_events",
					operator: "jsonb_contains",
					value: event.type,
				},
			]);

			for (let at = 0; at < endpoints.length; at += WEBHOOK_FAN_OUT_CHUNK) {
				await Promise.all(
					endpoints.slice(at, at + WEBHOOK_FAN_OUT_CHUNK).map((endpoint) =>
						create("webhook_deliveries", {
							endpoint_id: endpoint.id,
							event_id: result.id,
							url: endpoint.url,
							payload: webhookEventPayload(
								response,
								endpoint.event_shape ?? WebhookEventShape.SNAPSHOT,
							),
							trigger: WebHookTrigger.SYSTEM,
							...createTimestampPair(),
						}),
					),
				);
			}

			return response;
		},

		findEventById: async (eventId) => {
			const result = await findOne("events", [{ field: "id", value: eventId }]);
			if (!result) return null;
			return eventResponse(result);
		},

		updateEventDelivery: async (
			eventId: string,
			data: {
				delivery_count?: number;
				last_delivered_at?: number;
				last_delivery_status?: string;
				successful_deliveries?: number;
				failed_deliveries?: number;
			},
		) => {
			const result = await update("events", [{ field: "id", value: eventId }], {
				...data,
				last_delivered_at: data.last_delivered_at
					? new Date(data.last_delivered_at * 1000)
					: undefined,
			});
			if (!result) throw new Error(`Event ${eventId} not found`);
			return eventResponse(result);
		},

		incrementEventDeliveryCounters: async (
			eventId: string,
			outcome: { succeeded: boolean; status: string },
		) => {
			const maxAttempts = 5;
			for (let attempt = 0; attempt < maxAttempts; attempt++) {
				const current = await findOne("events", [
					{ field: "id", value: eventId },
				]);
				if (!current) throw new Error(`Event ${eventId} not found`);

				const result = await update(
					"events",
					[
						{ field: "id", value: eventId },
						{ field: "delivery_count", value: current.delivery_count },
					],
					{
						delivery_count: current.delivery_count + 1,
						successful_deliveries:
							current.successful_deliveries + (outcome.succeeded ? 1 : 0),
						failed_deliveries:
							current.failed_deliveries + (outcome.succeeded ? 0 : 1),
						last_delivered_at: realClock.now(),
						last_delivery_status: outcome.status,
					},
				);
				if (result) return eventResponse(result);
			}
			throw new Error(
				`Event ${eventId} delivery counters contended after ${maxAttempts} attempts`,
			);
		},

		listEvents: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						type?: string;
						object_type?: string;
						object_id?: string;
				  }
				| undefined,
			order?: ListOrder,
		) => {
			const filters: Where[] = [];

			if (where?.type) filters.push({ field: "type", value: where.type });
			if (where?.object_type)
				filters.push({ field: "object_type", value: where.object_type });
			if (where?.object_id)
				filters.push({ field: "object_id", value: where.object_id });
			const { rows, hasMore } = await keysetPage(
				"events",
				filters,
				{ field: "created_at", direction: order ?? "desc" },
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);
			return {
				object: "list" as const,
				data: rows.map(eventResponse),
				has_more: hasMore,
			};
		},
	};
};
