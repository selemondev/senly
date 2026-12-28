import type { EventsEnum } from "@senly/shared";
import { WebhookEndpointDisabledReason } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	webhookEndpointResponse,
	webhookEndpointSigningState,
} from "@/core/db/adapters/internal/responses/delivery";
import { addPrefix } from "@/core/db/utils";
import type { WebhookEndpointCreateRequest } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbWebhookEndpointInsert } from "@/core/types/db/schema/db";

import type { ListOrder } from "./pagination";

type WebhookEndpointsMethodKeys =
	| "createWebhookEndpoint"
	| "findWebhookEndpointSigningState"
	| "findWebhookEndpointById"
	| "findWebhookEndpointsForEvent"
	| "findWebhookEndpointByUrl"
	| "updateWebhookEndpoint"
	| "rotateWebhookEndpointSecret"
	| "recordWebhookEndpointFailure"
	| "resetWebhookEndpointFailures"
	| "throttleWebhookEndpoint"
	| "disableWebhookEndpointIfActive"
	| "deleteWebhookEndpoint"
	| "failQueuedWebhookDeliveries"
	| "listWebhookEndpoints"
	| "findActiveWebhookEndpoints";

export const createWebhookEndpointsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, WebhookEndpointsMethodKeys> => {
	const {
		adapter,
		create,
		cursorPage,
		failQueuedDeliveries,
		findAll,
		findMany,
		findOne,
		increment,
		update,
	} = ctx;

	return {
		createWebhookEndpoint: async (
			endpoint: WebhookEndpointCreateRequest & {
				secret_sealed: string;
			},
		) => {
			const { secret: _secret, secret_sealed, ...fields } = endpoint;
			const timestamps = createTimestampPair();
			const result = await create("webhook_endpoints", {
				...fields,
				secret_sealed,
				metadata: endpoint.metadata ?? {},
				...timestamps,
			});
			return webhookEndpointResponse(result);
		},

		findWebhookEndpointSigningState: async (endpointId) => {
			const result = await findOne("webhook_endpoints", [
				{ field: "id", value: endpointId },
				{ field: "deleted", value: false },
			]);
			return result ? webhookEndpointSigningState(result) : null;
		},

		findWebhookEndpointById: async (endpointId) => {
			const result = await findOne("webhook_endpoints", [
				{ field: "id", value: endpointId },
				{ field: "deleted", value: false },
			]);
			if (!result) return null;

			return webhookEndpointResponse(result);
		},

		findWebhookEndpointsForEvent: async (eventType: string) => {
			const results = await findAll("webhook_endpoints", [
				{ field: "is_active", value: true },
				{ field: "deleted", value: false },
				{
					field: "enabled_events",
					operator: "jsonb_contains",
					value: eventType,
				},
			]);
			return results.map(webhookEndpointResponse);
		},

		findWebhookEndpointByUrl: async (url) => {
			const result = await findOne("webhook_endpoints", [
				{ field: "url", value: url },
				{ field: "deleted", value: false },
			]);
			if (!result) return null;
			return webhookEndpointResponse(result);
		},

		updateWebhookEndpoint: async (endpointId, data) =>
			runWithTransaction(adapter, async () => {
				const endpointWhere: Where[] = [
					{ field: "id", value: endpointId },
					{ field: "deleted", value: false },
				];
				if (data.is_active === false) {
					await update(
						"webhook_endpoints",
						[...endpointWhere, { field: "is_active", value: true }],
						{
							is_active: false,
							disabled_reason: WebhookEndpointDisabledReason.MANUAL,
							disabled_at: realClock.now(),
						},
					);
				}
				const patch: Partial<DbWebhookEndpointInsert> = {
					...data,
					updated_at: realClock.now(),
				};
				if (data.metadata !== undefined) {
					patch.metadata = data.metadata;
				}
				if (data.is_active === true) {
					patch.disabled_reason = null;
					patch.disabled_at = null;
					patch.failing_since = null;
					patch.throttled_until = null;
					patch.consecutive_failures = 0;
				}
				const result = await update("webhook_endpoints", endpointWhere, patch);
				if (!result) return null;
				return webhookEndpointResponse(result);
			}),

		rotateWebhookEndpointSecret: async (endpointId, next) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"webhook_endpoints",
					[
						{ field: "id", value: endpointId },
						{ field: "deleted", value: false },
					],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				const {
					secret_sealed,
					previous_secret_sealed,
					previous_secret_expires_at,
				} = next(webhookEndpointSigningState(row));
				const updated = await update(
					"webhook_endpoints",
					[
						{ field: "id", value: row.id },
						{ field: "deleted", value: false },
					],
					{
						secret_sealed,
						previous_secret_sealed,
						previous_secret_expires_at,
						updated_at: realClock.now(),
					},
				);
				if (!updated) return null;
				return {
					endpoint: webhookEndpointResponse(updated),
					signing: webhookEndpointSigningState(updated),
				};
			}),

		recordWebhookEndpointFailure: async (endpointId, now) => {
			const consecutiveFailures = await increment(
				"webhook_endpoints",
				[{ field: "id", value: endpointId }],
				"consecutive_failures",
				1,
			);
			if (consecutiveFailures === null) return null;
			const firstFailure = await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "failing_since", value: null },
				],
				{ failing_since: now },
			);
			const row =
				firstFailure ??
				(await findOne("webhook_endpoints", [
					{ field: "id", value: endpointId },
				]));
			if (!row?.failing_since) return null;
			return {
				consecutive_failures: consecutiveFailures,
				failing_since: row.failing_since,
				became_failing: firstFailure !== null,
				endpoint: webhookEndpointResponse(row),
			};
		},

		resetWebhookEndpointFailures: async (endpointId) => {
			await update("webhook_endpoints", [{ field: "id", value: endpointId }], {
				consecutive_failures: 0,
				failing_since: null,
			});
		},

		throttleWebhookEndpoint: async (endpointId, until) => {
			await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "throttled_until", value: null },
				],
				{ throttled_until: until },
			);
			await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "throttled_until", value: until, operator: "lt" },
				],
				{ throttled_until: until },
			);
		},

		disableWebhookEndpointIfActive: async (endpointId, reason, at) => {
			const result = await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "is_active", value: true },
					{ field: "deleted", value: false },
				],
				{
					is_active: false,
					disabled_reason: reason,
					disabled_at: at,
					updated_at: realClock.now(),
				},
			);
			return result ? webhookEndpointResponse(result) : null;
		},

		deleteWebhookEndpoint: async (endpointId) => {
			return runWithTransaction(adapter, async () => {
				await failQueuedDeliveries(
					endpointId,
					"Webhook endpoint deleted before delivery",
				);

				const updatedEndpoint = await update(
					"webhook_endpoints",
					[
						{ field: "id", value: endpointId },
						{ field: "deleted", value: false },
					],
					{
						deleted: true,
						deleted_at: realClock.now(),
					},
				);

				if (!updatedEndpoint) {
					return null;
				}

				return {
					id: addPrefix("webhook_endpoints", endpointId),
					object: "webhook_endpoint" as const,
					deleted: true,
				};
			});
		},

		failQueuedWebhookDeliveries: async (endpointId, error) =>
			failQueuedDeliveries(endpointId, error),

		listWebhookEndpoints: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						type?: EventsEnum;
						object_type?: string;
						object_id?: string;
						is_active?: boolean;
				  }
				| undefined,
			order?: ListOrder,
		) => {
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.is_active !== undefined)
				filters.push({ field: "is_active", value: where.is_active });
			const { rows: results, hasMore } = await cursorPage(
				"webhook_endpoints",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
					order,
				},
			);

			return {
				object: "list" as const,
				data: results.map(webhookEndpointResponse),
				has_more: hasMore,
			};
		},

		findActiveWebhookEndpoints: async () => {
			const results = await findAll("webhook_endpoints", [
				{ field: "deleted", value: false },
				{ field: "is_active", value: true },
			]);
			return results.map(webhookEndpointResponse);
		},
	};
};
