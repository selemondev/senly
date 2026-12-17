import { ApiError, IdempotencyKeyReuseError } from "@senly/errors";

import { realClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { MAX_ENTITLEMENT_LIMIT } from "@/core/schemas";

export type LimitUsageCount = { key: string; used: number };

export type LimitUsageChangeInput = {
	customer_id: string;
	key: string;
	idempotency_key: string;
	operation: "add" | "set";
	amount: number;
	limit: number | null;
};

export type LimitUsageChangeResult = {
	key: string;
	used_before: number;
	used: number;
	updated_at: number;
	replayed: boolean;
};

export interface LimitUsageMethods {
	findLimitUsageByCustomer(customer_id: string): Promise<LimitUsageCount[]>;
	applyLimitUsageChange(
		input: LimitUsageChangeInput,
	): Promise<LimitUsageChangeResult>;
}

export const createLimitUsageMethods = ({
	create,
	findAll,
	findOne,
	update,
}: Pick<
	AdapterOperations,
	"create" | "findAll" | "findOne" | "update"
>): LimitUsageMethods => ({
	findLimitUsageByCustomer: async (customerId) => {
		const rows = await findAll("limit_usage_counters", [
			{ field: "customer_id", value: stripPrefix(customerId) },
		]);
		return rows.map((row) => ({ key: row.counter_key, used: row.used }));
	},

	applyLimitUsageChange: async (input) => {
		const customerId = stripPrefix(input.customer_id);
		const counterWhere = [
			{ field: "customer_id", value: customerId },
			{ field: "counter_key", value: input.key },
		];
		const counter = await findOne("limit_usage_counters", counterWhere);
		const before = counter?.used ?? 0;

		const prior = await findOne("limit_usage_changes", [
			{ field: "customer_id", value: customerId },
			{ field: "idempotency_key", value: input.idempotency_key },
		]);
		if (prior) {
			if (
				prior.counter_key !== input.key ||
				prior.operation !== input.operation ||
				prior.amount !== input.amount
			) {
				throw new IdempotencyKeyReuseError("limit_usage.change");
			}
			return {
				key: input.key,
				used_before: before,
				used: before,
				updated_at: Math.floor(
					(counter?.updated_at ?? prior.created_at).getTime() / 1000,
				),
				replayed: true,
			};
		}

		const used =
			input.operation === "add" ? before + input.amount : input.amount;
		if (used < 0 || used > MAX_ENTITLEMENT_LIMIT) {
			throw new ApiError(
				`The count for '${input.key}' is ${before}, and the change would take it to ${used}, outside 0 to ${MAX_ENTITLEMENT_LIMIT}`,
				"LIMIT_USAGE_OUT_OF_RANGE",
				409,
				{ key: input.key, used: before },
			);
		}
		if (
			input.operation === "add" &&
			input.amount > 0 &&
			input.limit !== null &&
			used > input.limit
		) {
			throw new ApiError(
				`The count for '${input.key}' is ${before} of a limit of ${input.limit}, and the add would take it to ${used}`,
				"LIMIT_REACHED",
				409,
				{ key: input.key, used: before, limit: input.limit },
			);
		}

		const stamp = realClock.now();
		if (counter) {
			await update("limit_usage_counters", counterWhere, {
				used,
				updated_at: stamp,
			});
		} else {
			await create("limit_usage_counters", {
				customer_id: customerId,
				counter_key: input.key,
				used,
				created_at: stamp,
				updated_at: stamp,
			});
		}
		await create("limit_usage_changes", {
			customer_id: customerId,
			counter_key: input.key,
			idempotency_key: input.idempotency_key,
			operation: input.operation,
			amount: input.amount,
			used_after: used,
			created_at: stamp,
		});

		return {
			key: input.key,
			used_before: before,
			used,
			updated_at: Math.floor(stamp.getTime() / 1000),
			replayed: false,
		};
	},
});
