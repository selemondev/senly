import { ApiError } from "@senly/errors";
import type { WebHookTrigger } from "@senly/shared";
import { PluginHookDeliveryStatus, WebHookStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	CLAIM_SOURCES,
	REPLAY_SOURCES,
	SUBSCRIPTION_STATUS_EVENT_TYPES,
} from "@/core/db/adapters/internal/adapter-statuses";
import {
	emailDeliveryResponse,
	pluginHookDeliveryRecord,
	subscriptionStatusOfEventData,
	webhookDeliveryEnvelope,
	webhookDeliveryResponse,
	webhookEndpointSigningState,
} from "@/core/db/adapters/internal/responses/delivery";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	InternalAdapter,
	PluginHookDeliveryRecord,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";

type WebhookDeliveriesMethodKeys =
	| "createWebhookDelivery"
	| "findWebhookDeliveryById"
	| "findWebhookDeliveryForSend"
	| "listWebhookDeliveries"
	| "findWebhookDeliveriesByEndpoint"
	| "findWebhookDeliveriesByEvent"
	| "forEachPendingWebhookDeliveryPage"
	| "findStaleProcessingWebhookDeliveries"
	| "createEmailDelivery"
	| "listEmailDeliveries"
	| "createPluginHookDeliveries"
	| "claimPluginHookDelivery"
	| "settlePluginHookDelivery"
	| "listPendingPluginHookDeliveries"
	| "updateWebhookDeliveryStatusIfCurrent"
	| "retryWebhookDelivery"
	| "redactWebhookDeliveryPayloads"
	| "redactEventData"
	| "deleteExpiredWebhookDeliveries";

export const createWebhookDeliveriesMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, WebhookDeliveriesMethodKeys> => {
	const {
		afterSweepCursor,
		create,
		cursorPage,
		findAll,
		findMany,
		findOne,
		removeMany,
		update,
		updateMany,
	} = ctx;

	return {
		createWebhookDelivery: async (delivery: {
			endpoint_id: string;
			event_id: string;
			url: string;
			payload: Record<string, unknown>;
			headers?: Record<string, string>;
			trigger?: WebHookTrigger;
		}) => {
			const timestamps = createTimestampPair();
			const result = await create("webhook_deliveries", {
				...delivery,
				...timestamps,
			});
			return webhookDeliveryResponse(result);
		},

		findWebhookDeliveryById: async (deliveryId) => {
			const result = await findOne("webhook_deliveries", [
				{ field: "id", value: deliveryId },
			]);
			if (!result) return null;
			return webhookDeliveryResponse(result);
		},

		findWebhookDeliveryForSend: async (deliveryId) => {
			const delivery = await findOne("webhook_deliveries", [
				{ field: "id", value: deliveryId },
			]);
			if (!delivery) return null;
			const endpoint = await findOne("webhook_endpoints", [
				{ field: "id", value: delivery.endpoint_id },
			]);
			return {
				delivery: webhookDeliveryResponse(delivery),
				endpoint: endpoint ? webhookEndpointSigningState(endpoint) : null,
			};
		},

		listWebhookDeliveries: async (
			limit: number | undefined,
			startingAfter: string | undefined,
			endingBefore: string | undefined,
			where:
				| {
						endpoint_id?: string;
						event_id?: string;
						status?: WebHookStatus;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.endpoint_id)
				filters.push({ field: "endpoint_id", value: where.endpoint_id });
			if (where?.event_id)
				filters.push({ field: "event_id", value: where.event_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"webhook_deliveries",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(webhookDeliveryResponse),
				has_more: hasMore,
			};
		},

		findWebhookDeliveriesByEndpoint: async (endpointId) => {
			const results = await findMany("webhook_deliveries", [
				{ field: "endpoint_id", value: endpointId },
			]);
			return results.map(webhookDeliveryResponse);
		},

		findWebhookDeliveriesByEvent: async (eventId) => {
			const results = await findAll("webhook_deliveries", [
				{ field: "event_id", value: eventId },
			]);
			return results.map(webhookDeliveryResponse);
		},

		forEachPendingWebhookDeliveryPage: async (before, limit, onPage) => {
			for (const retryAt of [
				{ field: "next_retry_at", value: null },
				{ field: "next_retry_at", value: before, operator: "lte" as const },
			]) {
				let lastId: string | undefined;
				for (;;) {
					const page = await findMany(
						"webhook_deliveries",
						[
							{ field: "status", value: CLAIM_SOURCES, operator: "in" },
							retryAt,
							...(lastId
								? [{ field: "id", value: lastId, operator: "gt" as const }]
								: []),
						],
						{ limit, sortBy: { field: "id", direction: "asc" } },
					);
					const last = page.at(-1);
					if (!last) break;
					await onPage(page.map(webhookDeliveryResponse));
					if (page.length < limit) break;
					lastId = last.id;
				}
			}
		},

		findStaleProcessingWebhookDeliveries: async (before, limit) => {
			const results = await findMany(
				"webhook_deliveries",
				[
					{ field: "status", value: "PROCESSING" },
					{ field: "updated_at", value: before, operator: "lte" },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(webhookDeliveryResponse);
		},

		createEmailDelivery: async (input) => {
			const result = await create("email_deliveries", {
				...input,
				created_at: createTimestampPair().created_at,
			});
			return emailDeliveryResponse(result, ctx.options.runningPaymentMode);
		},

		listEmailDeliveries: async (limit, startingAfter, endingBefore, where) => {
			const filters: Where[] = [];
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.test_clock_id)
				filters.push({ field: "test_clock_id", value: where.test_clock_id });
			if (where?.type) filters.push({ field: "type", value: where.type });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows, hasMore } = await cursorPage("email_deliveries", filters, {
				limit,
				startingAfter,
				endingBefore,
			});
			return {
				object: "list" as const,
				data: rows.map((row) =>
					emailDeliveryResponse(row, ctx.options.runningPaymentMode),
				),
				has_more: hasMore,
			};
		},

		createPluginHookDeliveries: async (eventId, entries) => {
			const rows: PluginHookDeliveryRecord[] = [];
			for (const entry of entries) {
				const created = await create("plugin_hook_deliveries", {
					event_id: stripPrefix(eventId),
					plugin_id: entry.plugin_id,
					hook: entry.hook,
					status: PluginHookDeliveryStatus.PENDING,
					...createTimestampPair(),
				});
				rows.push(pluginHookDeliveryRecord(created));
			}
			return rows;
		},

		claimPluginHookDelivery: async (delivery) => {
			const stamp = realClock.now();
			const claimed = await updateMany(
				"plugin_hook_deliveries",
				[
					{ field: "id", value: delivery.id },
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					{ field: "claimed_at", value: delivery.claimed_at },
				],
				{ claimed_at: stamp, updated_at: stamp },
			);
			return claimed > 0;
		},

		settlePluginHookDelivery: async (id, outcome) => {
			const stamp = realClock.now();
			await update("plugin_hook_deliveries", [{ field: "id", value: id }], {
				status: outcome.status,
				error: outcome.error,
				completed_at: stamp,
				updated_at: stamp,
			});
		},

		listPendingPluginHookDeliveries: async ({ after, limit }) => {
			const rows = await findMany(
				"plugin_hook_deliveries",
				[
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					...afterSweepCursor(after),
				],
				{ limit, sortBy: { field: "id", direction: "asc" } },
			);
			return rows.map(pluginHookDeliveryRecord);
		},

		updateWebhookDeliveryStatusIfCurrent: async (
			deliveryId: string,
			expectedStatuses: WebHookStatus[],
			data: {
				status: WebHookStatus;
				status_code?: number | null;
				response_body?: string | null;
				response_time_ms?: number | null;
				error?: string | null;
				attempts?: number;
				headers?: Record<string, string>;
				next_retry_at?: number | null;
				delivered_at?: number | null;
				url?: string;
			},
			expectedAttempts?: number,
		) => {
			const result = await update(
				"webhook_deliveries",
				[
					{ field: "id", value: deliveryId },
					{ field: "status", value: expectedStatuses, operator: "in" },
					...(expectedAttempts === undefined
						? []
						: [{ field: "attempts", value: expectedAttempts }]),
				],
				{
					status: data.status,
					url: data.url,
					status_code: data.status_code,
					response_body: data.response_body,
					response_time_ms: data.response_time_ms,
					error: data.error,
					headers: data.headers,
					attempts: data.attempts,
					next_retry_at: data.next_retry_at
						? new Date(data.next_retry_at * 1000)
						: data.next_retry_at === null
							? null
							: undefined,
					delivered_at: data.delivered_at
						? new Date(data.delivered_at * 1000)
						: data.delivered_at === null
							? null
							: undefined,
				},
			);
			return result ? webhookDeliveryResponse(result) : null;
		},

		retryWebhookDelivery: async (deliveryId: string) => {
			const result = await update(
				"webhook_deliveries",
				[
					{ field: "id", value: deliveryId },
					{
						field: "status",
						value: REPLAY_SOURCES,
						operator: "in",
					},
				],
				{
					status: WebHookStatus.PENDING,
					attempts: 0,
					next_retry_at: realClock.now(),
				},
			);
			if (result) return webhookDeliveryResponse(result);
			const existing = await findOne("webhook_deliveries", [
				{ field: "id", value: deliveryId },
			]);
			if (!existing)
				throw new Error(`Webhook delivery ${deliveryId} not found`);
			throw new ApiError(
				`Webhook delivery ${addPrefix("webhook_deliveries", deliveryId)} is being sent; replay it after this attempt finishes`,
				"WEBHOOK_DELIVERY_IN_PROGRESS",
				409,
			);
		},

		redactWebhookDeliveryPayloads: async (before, limit, now) => {
			const rows = await findMany(
				"webhook_deliveries",
				[
					{
						field: "status",
						value: [WebHookStatus.SUCCEEDED, WebHookStatus.FAILED],
						operator: "in",
					},
					{ field: "created_at", value: before, operator: "lt" },
					{ field: "payload_redacted_at", value: null },
				],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			let redacted = 0;
			for (const row of rows) {
				const result = await update(
					"webhook_deliveries",
					[
						{ field: "id", value: row.id },
						{ field: "payload_redacted_at", value: null },
					],
					{
						payload: webhookDeliveryEnvelope(
							webhookDeliveryResponse(row).payload,
						),
						response_body: null,
						payload_redacted_at: now,
					},
				);
				if (result) redacted += 1;
			}
			return redacted;
		},

		redactEventData: async (before, limit, now) => {
			const rows = await findMany(
				"events",
				[
					{ field: "created_at", value: before, operator: "lt" },
					{ field: "data_redacted_at", value: null },
				],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			if (rows.length === 0) return 0;
			const statusKept = new Map<string, string>();
			for (const row of rows) {
				if (!SUBSCRIPTION_STATUS_EVENT_TYPES.has(row.type)) continue;
				const status = subscriptionStatusOfEventData(row.data);
				if (status) statusKept.set(row.id, status);
			}
			let redacted = 0;
			const plainIds = rows
				.map((row) => row.id)
				.filter((id) => !statusKept.has(id));
			if (plainIds.length > 0) {
				redacted += await updateMany(
					"events",
					[
						{ field: "id", value: plainIds, operator: "in" },
						{ field: "data_redacted_at", value: null },
					],
					{ data: {}, data_redacted_at: now },
				);
			}
			for (const [id, status] of statusKept) {
				const result = await update(
					"events",
					[
						{ field: "id", value: id },
						{ field: "data_redacted_at", value: null },
					],
					{ data: { subscription: { status } }, data_redacted_at: now },
				);
				if (result) redacted += 1;
			}
			return redacted;
		},

		deleteExpiredWebhookDeliveries: async (before, limit) => {
			const expired = await findMany(
				"webhook_deliveries",
				[
					{
						field: "status",
						value: [WebHookStatus.SUCCEEDED, WebHookStatus.FAILED],
						operator: "in",
					},
					{ field: "created_at", value: before, operator: "lt" },
				],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			if (expired.length === 0) return 0;
			return removeMany("webhook_deliveries", [
				{
					field: "id",
					value: expired.map((delivery) => delivery.id),
					operator: "in",
				},
			]);
		},
	};
};
