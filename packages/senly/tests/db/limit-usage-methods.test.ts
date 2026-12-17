import { beforeEach, describe, expect, test } from "vitest";

import { createLimitUsageMethods } from "@/core/db/adapters/internal/limit-usage";

type RowValue = string | number | boolean | Date | null | undefined;
type Row = Record<string, RowValue>;
type Where = { field: string; value: RowValue };
type TableName = "limit_usage_counters" | "limit_usage_changes";
type LimitUsageTables = {
	limit_usage_counters: Row[];
	limit_usage_changes: Row[];
};

const makeOps = () => {
	const tables: LimitUsageTables = {
		limit_usage_counters: [],
		limit_usage_changes: [],
	};
	const matches = (row: Row, where: readonly Where[]) =>
		where.every((clause) => row[clause.field] === clause.value);
	const ops = {
		create: async (table: TableName, data: Row) => {
			const row = { id: crypto.randomUUID(), ...data };
			tables[table].push(row);
			return row;
		},
		findOne: async (table: TableName, where: readonly Where[]) =>
			tables[table].find((row) => matches(row, where)) ?? null,
		findAll: async (table: TableName, where: readonly Where[]) =>
			tables[table].filter((row) => matches(row, where)),
		update: async (table: TableName, where: readonly Where[], data: Row) => {
			const row = tables[table].find((candidate) => matches(candidate, where));
			if (!row) return null;
			Object.assign(row, data);
			return row;
		},
	};
	// SAFETY: the in-memory table store implements the subset of AdapterOperations called by createLimitUsageMethods.
	const methods = createLimitUsageMethods(ops as never);
	return { tables, methods };
};

const CUSTOMER = "0192b3a4-7c2e-7000-8000-000000000001";

describe("applyLimitUsageChange", () => {
	let kit: ReturnType<typeof makeOps>;

	beforeEach(() => {
		kit = makeOps();
	});

	const change = (
		overrides: Partial<{
			key: string;
			idempotency_key: string;
			operation: "add" | "set";
			amount: number;
			limit: number | null;
		}> = {},
	) =>
		kit.methods.applyLimitUsageChange({
			customer_id: `cus_${CUSTOMER}`,
			key: "seats",
			idempotency_key: "k1",
			operation: "add",
			amount: 1,
			limit: null,
			...overrides,
		});

	test("adds to a missing count from zero", async () => {
		const result = await change({ amount: 3 });
		expect(result).toMatchObject({ used_before: 0, used: 3, replayed: false });
		expect(await kit.methods.findLimitUsageByCustomer(CUSTOMER)).toEqual([
			{ key: "seats", used: 3 },
		]);
	});

	test("adds to an existing count and sets it to a new value", async () => {
		await change({ idempotency_key: "a", amount: 2 });
		expect((await change({ idempotency_key: "b", amount: 3 })).used).toBe(5);
		const set = await change({
			idempotency_key: "c",
			operation: "set",
			amount: 1,
		});
		expect(set).toMatchObject({ used_before: 5, used: 1 });
	});

	test("lets add lower the count", async () => {
		await change({ idempotency_key: "a", amount: 4 });
		expect((await change({ idempotency_key: "b", amount: -3 })).used).toBe(1);
	});

	test("a resend with the same key changes nothing", async () => {
		await change({ idempotency_key: "a", amount: 2 });
		const resend = await change({ idempotency_key: "a", amount: 2 });
		expect(resend).toMatchObject({ used: 2, replayed: true });
		expect(kit.tables.limit_usage_changes).toHaveLength(1);
		expect(await kit.methods.findLimitUsageByCustomer(CUSTOMER)).toEqual([
			{ key: "seats", used: 2 },
		]);
	});

	test("the same key with another change is refused", async () => {
		await change({ idempotency_key: "a", amount: 2 });
		await expect(
			change({ idempotency_key: "a", amount: 5 }),
		).rejects.toMatchObject({ errorCode: "IDEMPOTENCY_KEY_REUSE" });
		await expect(
			change({ idempotency_key: "a", amount: 2, key: "projects" }),
		).rejects.toMatchObject({ errorCode: "IDEMPOTENCY_KEY_REUSE" });
	});

	test("refuses an add that would take the count below zero and stores nothing", async () => {
		await change({ idempotency_key: "a", amount: 1 });
		await expect(
			change({ idempotency_key: "b", amount: -2 }),
		).rejects.toMatchObject({
			errorCode: "LIMIT_USAGE_OUT_OF_RANGE",
			context: { key: "seats", used: 1 },
		});
		expect(kit.tables.limit_usage_changes).toHaveLength(1);
	});

	test("refuses a count above the integer maximum", async () => {
		await change({
			idempotency_key: "a",
			operation: "set",
			amount: 2_147_483_647,
		});
		await expect(
			change({ idempotency_key: "b", amount: 1 }),
		).rejects.toMatchObject({ errorCode: "LIMIT_USAGE_OUT_OF_RANGE" });
	});

	test("accepts an add up to the limit and refuses the add past it, storing nothing", async () => {
		await change({ idempotency_key: "a", amount: 19, limit: 20 });
		expect(
			(await change({ idempotency_key: "b", amount: 1, limit: 20 })).used,
		).toBe(20);
		await expect(
			change({ idempotency_key: "c", amount: 1, limit: 20 }),
		).rejects.toMatchObject({
			errorCode: "LIMIT_REACHED",
			statusCode: 409,
			context: { key: "seats", used: 20, limit: 20 },
		});
		expect(kit.tables.limit_usage_changes).toHaveLength(2);
		expect(await kit.methods.findLimitUsageByCustomer(CUSTOMER)).toEqual([
			{ key: "seats", used: 20 },
		]);
	});

	test("lets an add lower a count that is past the limit", async () => {
		await change({ idempotency_key: "a", operation: "set", amount: 25 });
		expect(
			(await change({ idempotency_key: "b", amount: -1, limit: 20 })).used,
		).toBe(24);
		await expect(
			change({ idempotency_key: "c", amount: 1, limit: 20 }),
		).rejects.toMatchObject({ errorCode: "LIMIT_REACHED" });
	});

	test("keeps counts apart per key", async () => {
		await change({ idempotency_key: "a", amount: 2 });
		await change({ idempotency_key: "b", amount: 7, key: "projects" });
		expect(
			(await kit.methods.findLimitUsageByCustomer(CUSTOMER)).toSorted((a, b) =>
				a.key.localeCompare(b.key),
			),
		).toEqual([
			{ key: "projects", used: 7 },
			{ key: "seats", used: 2 },
		]);
	});
});
