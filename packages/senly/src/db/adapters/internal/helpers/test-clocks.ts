import {
	TestClockCustomerLimitError,
	TestClockNotFoundError,
} from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { TEST_CLOCK_CUSTOMER_LIMIT } from "@/core/test-clocks/limits";
import type { Where } from "@/core/types/db/adapter";
import type { DbTestClock, DbTestClockInsert } from "@/core/types/db/schema/db";

export const createTestClocksHelpers = (ctx: BaseHelpers) => {
	const { adapter, count, findMany, update } = ctx;

	const liveTestClock = (id: string): Where[] => [
		{ field: "id", value: id },
		{ field: "deleted_at", value: null },
	];

	const changeTestClockJson = async <T>(
		id: string,
		change: (clock: DbTestClock) => {
			patch?: Partial<DbTestClockInsert>;
			result: T;
		},
	): Promise<T> =>
		runWithTransaction(adapter, async () => {
			const locked = await update("test_clocks", liveTestClock(id), {
				updated_at: realClock.now(),
			});
			if (!locked) {
				throw new TestClockNotFoundError(
					addPrefix("test_clocks", stripPrefix(id)),
				);
			}
			const { patch, result } = change(locked);
			if (patch) {
				await update("test_clocks", [{ field: "id", value: id }], patch);
			}
			return result;
		});

	const admitTestClockCustomer = async (id: string): Promise<void> => {
		const [clock] = await findMany("test_clocks", liveTestClock(id), {
			limit: 1,
			lock: "update",
		});
		if (!clock) {
			throw new TestClockNotFoundError(
				addPrefix("test_clocks", stripPrefix(id)),
			);
		}
		const held = await count("customers", [
			{ field: "test_clock_id", value: id },
			{ field: "deleted", value: false },
		]);
		if (held >= TEST_CLOCK_CUSTOMER_LIMIT) {
			throw new TestClockCustomerLimitError(
				addPrefix("test_clocks", stripPrefix(id)),
			);
		}
	};

	return { admitTestClockCustomer, changeTestClockJson, liveTestClock };
};

export type TestClocksHelpers = ReturnType<typeof createTestClocksHelpers>;
