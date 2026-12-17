import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Currency, LedgerAccount, LedgerDirection } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { readLedgerBalances } from "@/core/ledger/balances";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { type LedgerLeg, postLedgerGroup } from "@/core/ledger/ledger-writer";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import { createMySQLHarness } from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
const ABOVE_INT32 = 5_000_000_000;

describe.skipIf(integrationUnavailableReason() !== null)(
	"ledger entries above 2,147,483,647 minor units",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		let mysqlAdapter: DBAdapter<SenlyOptions>;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			mysqlAdapter = drizzleAdapter(
				await createMySqlRuntime(mysql.pool, {
					portableSchema: senlySchema,
				}),
			)(options);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const legs: LedgerLeg[] = [
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: LedgerDirection.DEBIT,
				amount: ABOVE_INT32,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.REVENUE,
				direction: LedgerDirection.CREDIT,
				amount: ABOVE_INT32,
				currency: Currency.KES,
			},
		];

		const backends: Array<[string, () => DBAdapter<SenlyOptions>]> = [
			["postgres", () => pg.adapter],
			["mysql", () => mysqlAdapter],
		];

		it.each(backends)(
			"round-trips the safe limit and refuses an unsafe report on %s",
			async (backend, get) => {
				const adapter = get();
				const post = (amount: number) =>
					postLedgerGroup(adapter, {
						sourceType: "test",
						sourceId: `limit-${backend}-${amount}`,
						legs: legs.map((leg) => ({
							...leg,
							amount,
							currency: Currency.USD,
						})),
					});
				await post(Number.MAX_SAFE_INTEGER);
				const balances = () =>
					readLedgerBalances(adapter, { currency: Currency.USD });
				expect(
					(await balances()).find(
						(row) => row.account === LedgerAccount.REVENUE,
					)?.credit,
				).toBe(Number.MAX_SAFE_INTEGER);
				await post(1);
				await expect(balances()).rejects.toThrow(
					"cannot be represented exactly",
				);
				expect(await checkLedgerConservation(adapter)).toEqual([]);
			},
		);

		it.each(backends)("stores and reads back a leg on %s", async (_, get) => {
			const adapter = get();
			const rows = await postLedgerGroup(adapter, {
				sourceType: "test",
				sourceId: `big-${_}`,
				legs,
			});
			expect(rows.map((row) => row.amount)).toEqual([ABOVE_INT32, ABOVE_INT32]);
			const stored = await adapter.findMany({
				model: "ledger_entries",
				where: [{ field: "source_id", value: `big-${_}` }],
			});
			expect(stored.map((row) => Number(row.amount))).toEqual([
				ABOVE_INT32,
				ABOVE_INT32,
			]);
			expect(await checkLedgerConservation(adapter)).toEqual([]);
		});
	},
);
