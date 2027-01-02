import { IdempotencyRecordStatus } from "@senly/machines/idempotency_record/idempotency_record.machine";

import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	IDEMPOTENCY_LOCK_HOLDER_STATUSES,
	IDEMPOTENCY_UNREPLAYABLE_STATUSES,
} from "@/core/db/adapters/internal/adapter-statuses";
import {
	eventResponse,
	idempotencyRecordResponse,
} from "@/core/db/adapters/internal/responses/delivery";
import type { InternalAdapter } from "@/core/types/context";

type IdempotencyMethodKeys =
	| "findEventByIdempotencyKey"
	| "findEventObjectIdsByIdempotencyKeys"
	| "createIdempotencyRecord"
	| "findIdempotencyRecord"
	| "updateIdempotencyRecord"
	| "updateIdempotencyRecordIfCurrent"
	| "reclaimUnreplayableIdempotencyRecord"
	| "deleteIdempotencyRecordIfCurrent"
	| "deleteExpiredIdempotencyRecords";

export const createIdempotencyMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, IdempotencyMethodKeys> => {
	const { create, findMany, findOne, removeMany, update } = ctx;

	return {
		findEventByIdempotencyKey: async (key) => {
			const result = await findOne("events", [
				{ field: "idempotency_key", value: key },
			]);
			if (!result) return null;
			return eventResponse(result);
		},

		findEventObjectIdsByIdempotencyKeys: async (keys) => {
			const objects = new Map<string, string | null>();
			if (!keys.length) return objects;
			const distinct = [...new Set(keys)];
			const events = await findMany(
				"events",
				[{ field: "idempotency_key", operator: "in", value: distinct }],
				{ limit: distinct.length, select: ["idempotency_key", "object_id"] },
			);
			for (const event of events)
				objects.set(event.idempotency_key, event.object_id);
			return objects;
		},

		createIdempotencyRecord: async (record) => {
			const result = await create("idempotency_records", {
				...record,
				...createTimestampPair(),
			});
			return idempotencyRecordResponse(result);
		},

		findIdempotencyRecord: async (scope, key) => {
			const result = await findOne("idempotency_records", [
				{ field: "scope", value: scope },
				{ field: "key", value: key },
			]);
			return result ? idempotencyRecordResponse(result) : null;
		},

		updateIdempotencyRecord: async (recordId, data) => {
			const result = await update(
				"idempotency_records",
				[{ field: "id", value: recordId }],
				data,
			);
			if (!result) throw new Error(`Idempotency record ${recordId} not found`);
			return idempotencyRecordResponse(result);
		},

		updateIdempotencyRecordIfCurrent: async (
			recordId,
			currentLockedUntil,
			data,
		) => {
			const result = await update(
				"idempotency_records",
				[
					{ field: "id", value: recordId },
					{
						field: "status",
						value: IDEMPOTENCY_LOCK_HOLDER_STATUSES,
						operator: "in",
					},
					{ field: "locked_until", value: currentLockedUntil },
				],
				data,
			);
			return result ? idempotencyRecordResponse(result) : null;
		},

		reclaimUnreplayableIdempotencyRecord: async (recordId, lockedUntil) => {
			const result = await update(
				"idempotency_records",
				[
					{ field: "id", value: recordId },
					{
						field: "status",
						value: IDEMPOTENCY_UNREPLAYABLE_STATUSES,
						operator: "in",
					},
					{ field: "response_status", value: null },
				],
				{
					status: IdempotencyRecordStatus.PENDING,
					locked_until: lockedUntil,
					error_body: null,
					failed_at: null,
				},
			);
			return result ? idempotencyRecordResponse(result) : null;
		},

		deleteIdempotencyRecordIfCurrent: async (recordId, currentLockedUntil) => {
			const deleted = await removeMany("idempotency_records", [
				{ field: "id", value: recordId },
				{
					field: "status",
					value: IDEMPOTENCY_LOCK_HOLDER_STATUSES,
					operator: "in",
				},
				{ field: "locked_until", value: currentLockedUntil },
			]);
			return deleted > 0;
		},

		deleteExpiredIdempotencyRecords: async (before, limit) => {
			const expired = await findMany(
				"idempotency_records",
				[{ field: "expires_at", value: before, operator: "lt" }],
				{ limit, sortBy: { field: "expires_at", direction: "asc" } },
			);
			if (expired.length === 0) return 0;
			return removeMany("idempotency_records", [
				{
					field: "id",
					value: expired.map((record) => record.id),
					operator: "in",
				},
			]);
		},
	};
};
