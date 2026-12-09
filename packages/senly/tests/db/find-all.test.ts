import { describe, expect, test } from "vitest";
import * as z from "zod";

import { getAdapterOperations } from "@/core/db/hooks";
import type { DBAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

interface Call {
	limit: number | undefined;
	after: string | undefined;
	sortBy: { field: string; direction: string } | undefined;
	lock: string | undefined;
}

const stubAdapter = (total: number) => {
	const ids = Array.from({ length: total }, (_, index) =>
		String(index + 1).padStart(6, "0"),
	);
	const calls: Call[] = [];
	const adapter = partialFake<DBAdapter>({
		findMany: async (input) => {
			const afterValue = input.where?.find(
				(clause) => clause.field === "id" && clause.operator === "gt",
			)?.value;
			const parsedAfter = z.string().safeParse(afterValue);
			const after = parsedAfter.success ? parsedAfter.data : undefined;
			calls.push({
				limit: input.limit,
				after,
				sortBy: input.sortBy,
				lock: input.lock,
			});
			return ids
				.filter((id) => after === undefined || id > after)
				.slice(0, input.limit)
				.map((id) => {
					// SAFETY: findAll only reads the `id` cursor field from each returned row.
					return { id } as never;
				});
		},
	});
	return { adapter, calls };
};

describe("findAll", () => {
	test("reads every row across pages and stops on the short page", async () => {
		const { adapter, calls } = stubAdapter(1_203);

		const rows = await getAdapterOperations(adapter).findAll("refunds", [
			{ field: "payment_intent_id", value: "pi" },
		]);

		expect(rows).toHaveLength(1_203);
		expect(new Set(rows.map((row) => row.id)).size).toBe(1_203);
		expect(calls.map((call) => call.after)).toEqual([
			undefined,
			"000500",
			"001000",
		]);
		expect(calls.every((call) => call.limit === 500)).toBe(true);
		expect(
			calls.every(
				(call) =>
					call.sortBy?.field === "id" && call.sortBy.direction === "asc",
			),
		).toBe(true);
	});

	test("asks for one more page when the row count is an exact multiple of the page size", async () => {
		const { adapter, calls } = stubAdapter(1_000);

		const rows = await getAdapterOperations(adapter).findAll("refunds");

		expect(rows).toHaveLength(1_000);
		expect(calls).toHaveLength(3);
	});

	test("returns nothing for an empty table after one read", async () => {
		const { adapter, calls } = stubAdapter(0);

		expect(await getAdapterOperations(adapter).findAll("refunds")).toEqual([]);
		expect(calls).toHaveLength(1);
	});

	test("passes the row lock to every page", async () => {
		const { adapter, calls } = stubAdapter(501);

		await getAdapterOperations(adapter).findAll("refunds", [], {
			lock: "update",
		});

		expect(calls.map((call) => call.lock)).toEqual(["update", "update"]);
	});
});
