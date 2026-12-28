import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { senlySchema } from "@/core/db/schema";
import { compileSenlySchemaAtVersion } from "@/core/schema-registry";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import {
	runPendingSteps,
	stepsBeforeDiff,
} from "../../src/migrations/run-steps";
import { readMigrationState } from "../../src/migrations/state";
import { currencyRegistry } from "../../src/migrations/steps/2026-12-27-02-currency-registry";

const previous = compileSenlySchemaAtVersion("2026-11-26");

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"currency registry migration on %s",
	(engine) => {
		it("refuses unknown money, resumes after CREATE and preserves every stored unit", async () => {
			const db = await startMigratedDatabase(engine, previous);
			const run = {
				query: db.query,
				dialect: db.dialect,
				steps: [currencyRegistry],
				schemaTables: new Set(senlySchema.tables.map((table) => table.name)),
				rerun: "senly migrate",
			};
			try {
				await db.withConnection(async (query) => {
					const postgres = db.dialect === "postgres";
					await query(
						postgres
							? "set session_replication_role = replica"
							: "set session foreign_key_checks = 0",
					);
					try {
						await expect(
							runPendingSteps({ ...run, query }, "before_diff"),
						).rejects.toThrow(/Enable foreign key checks/);
					} finally {
						await query(
							postgres
								? "reset session_replication_role"
								: "set session foreign_key_checks = 1",
						);
					}
				});
				const customer = randomUUID();
				await db.insert("customers", {
					id: customer,
					first_name: "Buyer",
					email: customer + "@example.org",
				});
				await db.insert("customer_balances", {
					customer_id: customer,
					currency: "ZZZ",
					balance: 3_000_000_000,
				});
				const receipt = randomUUID();
				await db.insert("payment_receipts", {
					id: receipt,
					provider: "test",
					provider_transaction_id: receipt,
					payment_reference: receipt,
					amount: 1234,
					currency: "KWD",
					provider_transaction_time: "20261227123000",
					payer_phone_number: "254700000001",
					status: "DETECTED",
					status_changes: "[]",
					network: "test",
					asset_id: "KWD",
					asset_amount: "1234",
					account: "test",
					occurred_at: new Date(),
					settled_amount: 1234,
					settled_currency: "QQQ",
					raw: "{}",
				});
				await expect(stepsBeforeDiff(run)).rejects.toThrow(
					/payment_receipts\.settled_currency \(QQQ\)/,
				);
				await expect(runPendingSteps(run, "before_diff")).rejects.toThrow(
					/customer_balances\.currency \(ZZZ\)/,
				);
				expect(
					(await readMigrationState(db.query, db.dialect)).version,
				).toBeNull();
				expect(
					(await db.select("customer_balances", { customer_id: customer }))[0]
						?.currency,
				).toBe("ZZZ");

				await db.update(
					"customer_balances",
					{ currency: "JPY" },
					{ customer_id: customer },
				);
				await db.update(
					"payment_receipts",
					{ settled_currency: "KWD" },
					{ id: receipt },
				);
				const group = randomUUID();
				for (const [account, direction] of [
					["REVENUE", "CREDIT"],
					["CUSTOMER_RECEIVABLE", "DEBIT"],
				] as const)
					await db.insert("ledger_entries", {
						id: randomUUID(),
						entry_group_id: group,
						account,
						direction,
						amount: 1234,
						currency: "KWD",
						source_type: "invoice",
						source_id: group,
					});
				const ledger = () =>
					db.select("ledger_entries", { entry_group_id: group });
				const balances = () =>
					db.select("customer_balances", { customer_id: customer });
				const beforeLedger = await ledger();
				const beforeBalances = await balances();
				expect(await runPendingSteps(run, "before_diff")).toEqual([]);
				const plan = await db.plan();
				expect(plan.refusals).toEqual([]);
				const create = plan.statements.find(
					(entry) => entry.table === "currencies" && entry.kind === "create",
				);
				if (!create) throw new Error("No registry table to create.");
				await db.query(create.sql);
				expect(await stepsBeforeDiff(run)).toEqual([currencyRegistry.id]);
				await expect(runPendingSteps(run, "after_diff")).rejects.toThrow(
					/Missing currency/,
				);

				await db.withConnection(async (query) => {
					await query("begin");
					try {
						await query(
							"insert into currencies (code, exponent, active) values ('KWD', 2, true)",
						);
						await expect(
							runPendingSteps({ ...run, query }, "before_diff"),
						).rejects.toThrow(/Unexpected currency definition for KWD/);
					} finally {
						await query("rollback");
					}
				});

				expect(await runPendingSteps(run, "before_diff")).toEqual([]);
				expect(await stepsBeforeDiff(run)).toEqual([]);
				expect(await runPendingSteps(run, "before_diff")).toEqual([]);
				const resumed = await db.plan();
				expect(resumed.refusals).toEqual([]);
				await db.apply(resumed);
				expect(await runPendingSteps(run, "after_diff")).toEqual([
					currencyRegistry.id,
				]);
				expect((await readMigrationState(db.query, db.dialect)).version).toBe(
					"2026-12-27-02-currency-registry",
				);
				expect(await balances()).toEqual(beforeBalances);
				expect(await ledger()).toEqual(expect.arrayContaining(beforeLedger));
				expect(await ledger()).toHaveLength(2);
				await expect(
					db.update("ledger_entries", { amount: 1 }, { entry_group_id: group }),
				).rejects.toThrow();
				await expect(
					db.update(
						"payment_receipts",
						{ settled_currency: "QQQ" },
						{ id: receipt },
					),
				).rejects.toThrow();
				await expect(
					db.insert("customer_balances", {
						customer_id: customer,
						currency: "ZZZ",
						balance: 1,
					}),
				).rejects.toThrow();
				expect(await runPendingSteps(run, "before_diff")).toEqual([]);
				expect(await runPendingSteps(run, "after_diff")).toEqual([]);
				expect((await db.plan()).upToDate).toBe(true);
			} finally {
				await db.teardown();
			}
		}, 300_000);
	},
);
