import { ProviderCallbackKind, ProviderCallbackOutcome } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	providerCallbackResponse,
	providerEventRecordResponse,
} from "@/core/db/adapters/internal/responses/delivery";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";

type ProviderRecordsMethodKeys =
	| "createProviderEventRecord"
	| "findProviderEventRecord"
	| "updateProviderEventRecord"
	| "createProviderCallback"
	| "updateProviderCallback"
	| "findProviderCallbackById"
	| "listProviderCallbacks"
	| "findQueueDownStkCallbackReceipts"
	| "deleteProviderCallbacksBefore";

export const createProviderRecordsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, ProviderRecordsMethodKeys> => {
	const { create, cursorPage, findMany, findOne, removeMany, update } = ctx;

	return {
		createProviderEventRecord: async (record) => {
			const result = await create("provider_event_records", {
				...record,
				...createTimestampPair(),
			});
			return providerEventRecordResponse(result);
		},

		findProviderEventRecord: async (provider, providerAccountId, eventId) => {
			const result = await findOne("provider_event_records", [
				{ field: "provider", value: provider },
				{ field: "provider_account_id", value: providerAccountId },
				{ field: "event_id", value: eventId },
			]);
			return result ? providerEventRecordResponse(result) : null;
		},

		updateProviderEventRecord: async (recordId, data) => {
			const result = await update(
				"provider_event_records",
				[{ field: "id", value: recordId }],
				data,
			);
			if (!result)
				throw new Error(`Provider event record ${recordId} not found`);
			return providerEventRecordResponse(result);
		},

		createProviderCallback: async (input) => {
			const result = await create("provider_callbacks", {
				...input,
				provider: "DARAJA",
				outcome: ProviderCallbackOutcome.RECEIVED,
				...createTimestampPair(),
			});
			return { id: result.id };
		},

		updateProviderCallback: async (id, patch, options) => {
			const updated = await update(
				"provider_callbacks",
				[
					{ field: "id", value: id },
					...(options?.fromOutcomes
						? [
								{
									field: "outcome",
									value: options.fromOutcomes,
									operator: "in" as const,
								},
							]
						: []),
				],
				{ ...patch, updated_at: realClock.now() },
			);
			return updated !== null;
		},

		findProviderCallbackById: async (id) => {
			const result = await findOne("provider_callbacks", [
				{ field: "id", value: id },
			]);
			if (!result) return null;
			return providerCallbackResponse(result);
		},

		listProviderCallbacks: async (
			limit,
			startingAfter,
			endingBefore,
			where,
		) => {
			const filters: Where[] = [];

			if (where?.outcome)
				filters.push({ field: "outcome", value: where.outcome });
			if (where?.kind) filters.push({ field: "kind", value: where.kind });
			if (where?.payment_intent_id)
				filters.push({
					field: "payment_intent_id",
					value: where.payment_intent_id,
				});
			if (where?.created_gte)
				filters.push({
					field: "created_at",
					value: where.created_gte,
					operator: "gte",
				});
			if (where?.created_lt)
				filters.push({
					field: "created_at",
					value: where.created_lt,
					operator: "lt",
				});
			const { rows: results, hasMore } = await cursorPage(
				"provider_callbacks",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(providerCallbackResponse),
				has_more: hasMore,
			};
		},

		findQueueDownStkCallbackReceipts: async (checkoutRequestId) => {
			const stored = await findMany(
				"provider_callbacks",
				[
					{ field: "provider_reference", value: checkoutRequestId },
					{ field: "kind", value: ProviderCallbackKind.STK },
					{ field: "provider_code", value: "0" },
					{ field: "outcome", value: ProviderCallbackOutcome.FAILED },
				],
				{ limit: 10, sortBy: { field: "created_at", direction: "asc" } },
			);
			return [
				...new Set(
					stored.flatMap((row) =>
						row.receipt_number ? [row.receipt_number] : [],
					),
				),
			];
		},

		deleteProviderCallbacksBefore: async (before, limit) => {
			const expired = await findMany(
				"provider_callbacks",
				[{ field: "created_at", value: before, operator: "lt" }],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			if (expired.length === 0) return 0;
			return removeMany("provider_callbacks", [
				{
					field: "id",
					value: expired.map((record) => record.id),
					operator: "in",
				},
			]);
		},
	};
};
