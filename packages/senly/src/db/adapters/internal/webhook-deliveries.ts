import { ApiError } from "@senly/errors";
import type { WebHookTrigger } from "@senly/shared";
import { PluginHookDeliveryStatus, WebHookStatus } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	CLAIM_SOURCES,
	REPLAY_SOURCES,
	SUBSCRIPTION_STATUS_EVENT_TYPES,
} from "@/core/db/adapters/internal/adapter-statuses";
import {
	pluginHookDeliveryRecord as deliveryRecord,
	subscriptionStatusOfEventData,
	webhookDeliveryEnvelope,
	webhookDeliveryResponse,
	webhookEndpointSigningState,
} from "@/core/db/adapters/internal/responses/delivery";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	COLLECTION_HOOK,
	HELD_CHARGE_HOOK,
	REMINDER_HOOK,
} from "@/core/invoices/collection-recovery";
import {
	REJECTED_USAGE_ALERT,
	UNCONFIRMED_USAGE_ALERT,
	USAGE_ALERT_HOOK,
} from "@/core/notifications/usage-alert";
import type { WebhookDeliveryResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PluginHookDeliveryRecord,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";

import { type ListOrder, matchAny } from "./pagination";

const unconfirmedRenewal =
	"Renewal reminder handoff unconfirmed. Check the email provider before resending.";
const usageAlertDue = (at: Date): Where[] => [
	{ field: "claimed_at", value: null, connector: "OR" },
	{ field: "claimed_at", value: at, operator: "lte", connector: "OR" },
];
const pluginHookDeliveryRecord = (
	row: Parameters<typeof deliveryRecord>[0],
): PluginHookDeliveryRecord => {
	const record = deliveryRecord(row);
	if (
		row.hook === USAGE_ALERT_HOOK &&
		row.status === PluginHookDeliveryStatus.PENDING &&
		row.claimed_at
	) {
		return { ...record, scheduled_for: row.claimed_at, claimed_at: null };
	}
	if (
		row.hook === REMINDER_HOOK &&
		row.status === PluginHookDeliveryStatus.PENDING &&
		row.claimed_at
	) {
		return {
			...record,
			...(row.error === unconfirmedRenewal
				? { handoff_at: row.claimed_at }
				: { scheduled_for: row.claimed_at }),
			claimed_at: row.updated_at,
		};
	}
	return record;
};
const reservedRenewalWhere = (id: string): Where[] => [
	{ field: "id", value: id },
	{ field: "hook", value: REMINDER_HOOK },
	{ field: "status", value: PluginHookDeliveryStatus.FAILED },
	{ field: "error", value: unconfirmedRenewal },
];

type WebhookDeliveriesMethodKeys =
	| "deferRenewalEmail"
	| "reserveRenewalEmail"
	| "releaseRenewalEmail"
	| "createWebhookDelivery"
	| "findWebhookDeliveryById"
	| "findWebhookDeliveryForSend"
	| "listWebhookDeliveries"
	| "findWebhookDeliveriesByEndpoint"
	| "findWebhookDeliveriesByEvent"
	| "forEachPendingWebhookDeliveryPage"
	| "findStaleProcessingWebhookDeliveries"
	| "createPluginHookDeliveries"
	| "findPendingHookDelivery"
	| "reserveUsageAlertDelivery"
	| "settleUsageAlertDelivery"
	| "claimPluginHookDelivery"
	| "completePluginHookDelivery"
	| "failPluginHookDelivery"
	| "listPendingPluginHookDeliveries"
	| "updateWebhookDeliveryStatusIfCurrent"
	| "retryWebhookDelivery"
	| "retryWebhookDeliveries"
	| "redactWebhookDeliveryPayloads"
	| "redactEventData"
	| "deleteExpiredWebhookDeliveries"
	| "deleteExpiredPluginHookFailures";

export const createWebhookDeliveriesMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, WebhookDeliveriesMethodKeys> => {
	const {
		adapter,
		afterSweepCursor,
		create,
		cursorPage,
		findAll,
		findMany,
		findOne,
		removeMany,
		update,
		updateEach,
		updateMany,
	} = ctx;

	return {
		createWebhookDelivery: async (delivery: {
			endpoint_id: string;
			event_id: string;
			url: string;
			payload: WebhookDeliveryResponse["payload"];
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
						status?: WebHookStatus | readonly WebHookStatus[];
				  }
				| undefined,
			order?: ListOrder,
		) => {
			const filters: Where[] = [];

			if (where?.endpoint_id)
				filters.push({ field: "endpoint_id", value: where.endpoint_id });
			if (where?.event_id)
				filters.push({ field: "event_id", value: where.event_id });
			filters.push(...matchAny("status", where?.status));
			const { rows: results, hasMore } = await cursorPage(
				"webhook_deliveries",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
					order,
				},
			);

			return {
				object: "list" as const,
				data: results.map(webhookDeliveryResponse),
				has_more: hasMore,
			};
		},

		findWebhookDeliveriesByEndpoint: async (endpointId) => {
			const results = await findAll("webhook_deliveries", [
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

		findPendingHookDelivery: async (hook, owner) => {
			const row = await findOne("plugin_hook_deliveries", [
				{ field: "hook", value: hook },
				{ field: "plugin_id", value: owner },
				{ field: "status", value: PluginHookDeliveryStatus.PENDING },
			]);
			return row ? pluginHookDeliveryRecord(row) : null;
		},
		reserveUsageAlertDelivery: async (id, pluginId) => {
			const stamp = realClock.now();
			const row = await update(
				"plugin_hook_deliveries",
				[
					{ field: "id", value: id },
					{ field: "plugin_id", value: pluginId },
					{ field: "hook", value: USAGE_ALERT_HOOK },
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					...usageAlertDue(stamp),
				],
				{
					status: PluginHookDeliveryStatus.FAILED,
					error: UNCONFIRMED_USAGE_ALERT,
					completed_at: stamp,
					updated_at: stamp,
				},
			);
			return row?.event_id ?? null;
		},
		settleUsageAlertDelivery: async (id, outcome) => {
			const reserved: Where[] = [
				{ field: "id", value: id },
				{ field: "hook", value: USAGE_ALERT_HOOK },
				{ field: "status", value: PluginHookDeliveryStatus.FAILED },
				{ field: "error", value: UNCONFIRMED_USAGE_ALERT },
			];
			if (outcome === "complete") {
				await removeMany("plugin_hook_deliveries", reserved);
				return;
			}
			await updateMany(
				"plugin_hook_deliveries",
				reserved,
				outcome === "rejected"
					? {
							error: REJECTED_USAGE_ALERT,
							updated_at: realClock.now(),
						}
					: {
							status: PluginHookDeliveryStatus.PENDING,
							claimed_at: outcome.retryAt,
							error: null,
							completed_at: null,
							updated_at: realClock.now(),
						},
			);
		},
		claimPluginHookDelivery: async (delivery) => {
			const stamp = realClock.now();
			const preserveSchedule = delivery.handoff_at || delivery.scheduled_for;
			const claimed = await updateMany(
				"plugin_hook_deliveries",
				[
					{ field: "id", value: delivery.id },
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					{
						field: preserveSchedule ? "updated_at" : "claimed_at",
						value: delivery.claimed_at,
					},
				],
				preserveSchedule
					? { updated_at: stamp }
					: {
							claimed_at:
								delivery.hook === REMINDER_HOOK
									? (delivery.created_at ?? stamp)
									: stamp,
							updated_at: stamp,
						},
			);
			return claimed > 0;
		},

		deferRenewalEmail: async (id, at) => {
			await updateMany(
				"plugin_hook_deliveries",
				[
					{ field: "id", value: id },
					{ field: "hook", value: REMINDER_HOOK },
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					{ field: "error", value: null },
				],
				{ claimed_at: at, updated_at: realClock.now() },
			);
		},
		reserveRenewalEmail: async (id, keyed) => {
			const stamp = realClock.now();
			const where: Where[] = [
				{ field: "id", value: id },
				{ field: "hook", value: REMINDER_HOOK },
				{ field: "status", value: PluginHookDeliveryStatus.PENDING },
			];
			const count = await updateMany(
				"plugin_hook_deliveries",
				[...where, { field: "error", value: null }],
				{
					...(keyed
						? { claimed_at: stamp }
						: { status: PluginHookDeliveryStatus.FAILED, completed_at: stamp }),
					error: unconfirmedRenewal,
					updated_at: stamp,
				},
			);
			if (count > 0) return true;
			if (!keyed) return false;
			return !!(await findOne("plugin_hook_deliveries", [
				...where,
				{ field: "error", value: unconfirmedRenewal },
			]));
		},
		releaseRenewalEmail: async (id, permanentError) => {
			const stamp = realClock.now();
			await updateMany(
				"plugin_hook_deliveries",
				reservedRenewalWhere(id),
				permanentError !== undefined
					? { error: permanentError, updated_at: stamp }
					: {
							status: PluginHookDeliveryStatus.PENDING,
							error: null,
							completed_at: null,
							updated_at: stamp,
						},
			);
		},
		completePluginHookDelivery: async (id, reservedRenewal = false) => {
			if (reservedRenewal) {
				await removeMany("plugin_hook_deliveries", reservedRenewalWhere(id));
				return;
			}
			await removeMany("plugin_hook_deliveries", [
				{ field: "id", value: id },
				{ field: "status", value: PluginHookDeliveryStatus.PENDING },
			]);
		},

		failPluginHookDelivery: async (id, error) => {
			const stamp = realClock.now();
			await updateMany(
				"plugin_hook_deliveries",
				[
					{ field: "id", value: id },
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
				],
				{
					status: PluginHookDeliveryStatus.FAILED,
					error,
					completed_at: stamp,
					updated_at: stamp,
				},
			);
		},

		listPendingPluginHookDeliveries: async ({
			after,
			limit,
			benefitsBefore,
			collectionBefore,
			usageAlertsBefore,
		}) => {
			const hooks = [COLLECTION_HOOK, HELD_CHARGE_HOOK, REMINDER_HOOK];
			const benefits = ["subscription.benefits", "checkout.benefits"];
			const scope: Where[] = usageAlertsBefore
				? [
						{ field: "hook", value: USAGE_ALERT_HOOK },
						{ field: "created_at", operator: "lte", value: usageAlertsBefore },
						...usageAlertDue(realClock.now()),
					]
				: benefitsBefore
					? [
							{ field: "hook", value: benefits, operator: "in" },
							{ field: "created_at", operator: "lte", value: benefitsBefore },
						]
					: collectionBefore
						? [
								{ field: "hook", value: hooks, operator: "in" },
								{
									field: "created_at",
									operator: "lte",
									value: collectionBefore,
								},
							]
						: [
								{
									field: "hook",
									value: [...hooks, ...benefits],
									operator: "not_in",
								},
							];
			const rows = await findMany(
				"plugin_hook_deliveries",
				[
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					...scope,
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

		retryWebhookDeliveries: async (deliveryIds) => {
			if (deliveryIds.length === 0) return [];
			return runWithTransaction(adapter, async () => {
				const replayable = await findMany(
					"webhook_deliveries",
					[
						{ field: "id", value: deliveryIds, operator: "in" },
						{ field: "status", value: REPLAY_SOURCES, operator: "in" },
					],
					{ limit: deliveryIds.length, lock: "update" },
				);
				if (replayable.length === 0) return [];
				const retried = {
					status: WebHookStatus.PENDING,
					attempts: 0,
					next_retry_at: realClock.now(),
				};
				await updateMany(
					"webhook_deliveries",
					[
						{
							field: "id",
							value: replayable.map((row) => row.id),
							operator: "in",
						},
					],
					retried,
				);
				return replayable.map((row) =>
					webhookDeliveryResponse({ ...row, ...retried }),
				);
			});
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
			return updateEach(
				"webhook_deliveries",
				[{ field: "payload_redacted_at", value: null }],
				rows.map((row) => ({
					key: row.id,
					update: {
						payload: webhookDeliveryEnvelope(
							webhookDeliveryResponse(row).payload,
						),
						response_body: null,
						payload_redacted_at: now,
					},
				})),
			);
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
			return updateEach(
				"events",
				[{ field: "data_redacted_at", value: null }],
				rows.map((row) => {
					const status = SUBSCRIPTION_STATUS_EVENT_TYPES.has(row.type)
						? subscriptionStatusOfEventData(row.data)
						: null;
					return {
						key: row.id,
						update: {
							data: status ? { subscription: { status } } : {},
							data_redacted_at: now,
						},
					};
				}),
			);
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

		deleteExpiredPluginHookFailures: async (before, limit) => {
			const expired = await findMany(
				"plugin_hook_deliveries",
				[
					{ field: "status", value: PluginHookDeliveryStatus.FAILED },
					{ field: "created_at", value: before, operator: "lt" },
				],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			if (expired.length === 0) return 0;
			return removeMany("plugin_hook_deliveries", [
				{
					field: "id",
					value: expired.map((delivery) => delivery.id),
					operator: "in",
				},
			]);
		},
	};
};
