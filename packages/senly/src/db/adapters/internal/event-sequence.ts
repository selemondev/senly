import { SenlyError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";

export const allocateEventSequence = async (
	ctx: Pick<AdapterContext, "adapter" | "create" | "findMany" | "update">,
	objectType: string | null | undefined,
	objectId: string | null | undefined,
): Promise<number | null> => {
	if (!objectType || !objectId) return null;
	const normalizedObjectId = stripPrefix(objectId);
	const keyWhere = [
		{ field: "object_type", value: objectType },
		{ field: "object_id", value: normalizedObjectId },
	];

	const lockRow = async () => {
		const [row] = await ctx.findMany("event_object_sequences", keyWhere, {
			limit: 1,
			lock: "update",
		});
		return row;
	};

	let row = await lockRow();
	if (!row) {
		try {
			await runWithTransaction(
				ctx.adapter,
				() =>
					ctx.create("event_object_sequences", {
						object_type: objectType,
						object_id: normalizedObjectId,
						last_sequence: 0,
					}),
				{ nested: "savepoint" },
			);
		} catch (error) {
			if (!isUniqueConstraintViolation(error)) throw error;
		}
		row = await lockRow();
		if (!row) {
			throw new SenlyError(
				`event_object_sequences has no row for ${objectType}:${normalizedObjectId} after inserting it; check that nothing deletes event sequence rows.`,
			);
		}
	}

	const nextSequence = Number(row.last_sequence) + 1;
	await ctx.update("event_object_sequences", keyWhere, {
		last_sequence: nextSequence,
	});
	return nextSequence;
};
