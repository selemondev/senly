import { describe, expect, test } from "vitest";

import {
	getCurrentAdapter,
	queueAfterTransactionHook,
	runWithAdapter,
	runWithTransaction,
} from "@/core/context/transaction";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

const transactionHarness = (order: string[]) => {
	const base = {} as DBAdapter;
	const transaction = {} as DBTransactionAdapter;
	let calls = 0;

	base.transaction = async (callback) => {
		calls += 1;
		order.push("transaction:start");
		try {
			const result = await callback(transaction);
			order.push("transaction:commit");
			return result;
		} catch (error) {
			order.push("transaction:rollback");
			throw error;
		}
	};

	return { base, transaction, calls: () => calls };
};

describe("adapter transaction context", () => {
	test("opens a real transaction inside a base-adapter scope", async () => {
		const order: string[] = [];
		const harness = transactionHarness(order);

		await runWithAdapter(harness.base, async () => {
			expect(await getCurrentAdapter(harness.base)).toBe(harness.base);

			await runWithTransaction(harness.base, async () => {
				expect(await getCurrentAdapter(harness.base)).toBe(harness.transaction);
				await queueAfterTransactionHook(async () => {
					order.push("hook");
				});
				order.push("transaction:body");

				await runWithTransaction(harness.base, async () => {
					expect(await getCurrentAdapter(harness.base)).toBe(
						harness.transaction,
					);
				});
			});
		});

		expect(harness.calls()).toBe(1);
		expect(order).toEqual([
			"transaction:start",
			"transaction:body",
			"transaction:commit",
			"hook",
		]);
	});

	test("does not run a queued hook after rollback", async () => {
		const order: string[] = [];
		const harness = transactionHarness(order);

		await expect(
			runWithAdapter(harness.base, () =>
				runWithTransaction(harness.base, async () => {
					await queueAfterTransactionHook(async () => {
						order.push("hook");
					});
					throw new Error("rollback");
				}),
			),
		).rejects.toThrow("rollback");

		expect(order).toEqual(["transaction:start", "transaction:rollback"]);
	});

	test("runs a hook immediately when no transaction is active", async () => {
		const order: string[] = [];
		const harness = transactionHarness(order);

		await runWithAdapter(harness.base, async () => {
			await queueAfterTransactionHook(async () => {
				order.push("hook");
			});
			order.push("body");
		});

		expect(harness.calls()).toBe(0);
		expect(order).toEqual(["hook", "body"]);
	});
});
