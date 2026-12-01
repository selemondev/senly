import { randomUUID } from "node:crypto";

import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { LedgerAccount } from "@senly/shared";
import { Kysely, PostgresDialect } from "kysely";
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { buildLedgerBalances } from "@/core/ledger/balances";
import { buildRevenueReport } from "@/core/reports/build";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const skip = pgUnavailableReason() ?? mysqlUnavailableReason();

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });

const PROVIDER_ACCOUNTS: ReadonlySet<string> = new Set([
	LedgerAccount.PROVIDER_CLEARING,
	LedgerAccount.PROVIDER_PAYOUT_FLOAT,
	LedgerAccount.PROVIDER_FEES,
]);

type Leg = [
	account: LedgerAccount,
	direction: "DEBIT" | "CREDIT",
	amount: number,
	at: string,
	currency?: "KES" | "USD",
];

const LEGS: Leg[] = [
	[LedgerAccount.PROVIDER_CLEARING, "DEBIT", 150_000, "2026-01-10T08:00:00Z"],
	[LedgerAccount.REVENUE, "CREDIT", 129_310, "2026-01-10T08:00:00Z"],
	[LedgerAccount.VAT_PAYABLE, "CREDIT", 20_690, "2026-01-10T08:00:00Z"],
	[LedgerAccount.PROVIDER_CLEARING, "CREDIT", 50_000, "2026-01-20T08:00:00Z"],
	[LedgerAccount.REVENUE, "DEBIT", 43_103, "2026-01-20T08:00:00Z"],
	[LedgerAccount.VAT_PAYABLE, "DEBIT", 6_897, "2026-01-20T08:00:00Z"],
	[LedgerAccount.PROVIDER_CLEARING, "DEBIT", 70_000, "2026-02-03T08:00:00Z"],
	[LedgerAccount.REVENUE, "CREDIT", 70_000, "2026-02-03T08:00:00Z"],
	[
		LedgerAccount.PROVIDER_CLEARING,
		"DEBIT",
		9_999,
		"2026-01-12T08:00:00Z",
		"USD",
	],
	[LedgerAccount.REVENUE, "CREDIT", 9_999, "2026-01-12T08:00:00Z", "USD"],
];

const ACCOUNTS = [
	"PROVIDER_CLEARING",
	"CUSTOMER_RECEIVABLE",
	"REVENUE",
	"DEFERRED_REVENUE",
	"REFUNDS_PAYABLE",
	"CREDITS_LIABILITY",
	"VAT_PAYABLE",
	"CUSTOMER_BALANCE",
	"PROVIDER_PAYOUT_FLOAT",
	"PAYOUTS_PAYABLE",
	"PROVIDER_FEES",
	"ROUNDING_DIFFERENCES",
];

const unix = (iso: string) => Date.parse(iso) / 1000;
const JANUARY = {
	created_gte: unix("2026-01-01T00:00:00Z"),
	created_lt: unix("2026-02-01T00:00:00Z"),
};

interface Backend {
	readonly name: string;
	adapter: DBAdapter;
	writes: DBAdapter;
	reset: () => Promise<void>;
}

const seed = async (adapter: DBAdapter) => {
	const entryGroupId = randomUUID();
	for (const [account, direction, amount, at, currency = "KES"] of LEGS) {
		await adapter.create({
			model: "ledger_entries",
			data: {
				id: randomUUID(),
				entry_group_id: entryGroupId,
				account,
				direction,
				amount,
				currency,
				source_type: "payment_intent",
				source_id: `pi-${randomUUID()}`,
				provider: PROVIDER_ACCOUNTS.has(account) ? "DARAJA" : null,
				created_at: new Date(at),
			},
			forceAllowId: true,
		});
	}
};

describe.skipIf(skip !== null)(
	"ledger balances on PostgreSQL, PostgreSQL through Kysely, and MySQL",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		const backends: Backend[] = [];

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
			const mysqlAdapter = drizzleAdapter(
				await createMySqlRuntime(mysql.pool, { portableSchema: senlySchema }),
			)(options);
			const resetMysql = async () => {
				const [tables] = await mysql.connection.query<
					(RowDataPacket & { table_name: string })[]
				>(
					"select table_name as table_name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE'",
				);
				await mysql.connection.query("set foreign_key_checks = 0");
				for (const { table_name } of tables) {
					await mysql.connection.query(`truncate table \`${table_name}\``);
				}
				await mysql.connection.query("set foreign_key_checks = 1");
			};
			backends.push(
				{
					name: "PostgreSQL",
					adapter: pg.adapter,
					writes: pg.adapter,
					reset: () => pg.reset(),
				},
				{
					name: "PostgreSQL through Kysely",
					adapter: kyselyAdapter(
						new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
					)(options),
					writes: pg.adapter,
					reset: () => pg.reset(),
				},
				{
					name: "MySQL",
					adapter: mysqlAdapter,
					writes: mysqlAdapter,
					reset: resetMysql,
				},
			);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const each = (run: (backend: Backend) => Promise<void>) => async () => {
			for (const backend of backends) {
				try {
					await backend.reset();
					await seed(backend.writes);
					await run(backend);
				} catch (error) {
					throw new Error(`${backend.name}: ${String(error)}`, {
						cause: error,
					});
				}
			}
		};

		test(
			"returns debit, credit and net per account and currency in the range",
			each(async ({ adapter }) => {
				const report = await buildLedgerBalances(adapter, JANUARY);

				expect(report).toMatchObject({
					object: "ledger_balance_report",
					...JANUARY,
				});
				expect(report).not.toHaveProperty("currency");
				const find = (account: string, currency: string) =>
					report.data.find(
						(entry) => entry.account === account && entry.currency === currency,
					);
				expect(find("VAT_PAYABLE", "KES")).toEqual({
					account: "VAT_PAYABLE",
					currency: "KES",
					debit: 6_897,
					credit: 20_690,
					net: 13_793,
				});
				expect(find("PROVIDER_CLEARING", "KES")).toEqual({
					account: "PROVIDER_CLEARING",
					currency: "KES",
					debit: 150_000,
					credit: 50_000,
					net: -100_000,
				});
				expect(find("PROVIDER_CLEARING", "USD")).toEqual({
					account: "PROVIDER_CLEARING",
					currency: "USD",
					debit: 9_999,
					credit: 0,
					net: -9_999,
				});
			}),
			120_000,
		);

		test(
			"lists all twelve accounts per currency sorted by currency",
			each(async ({ adapter }) => {
				const report = await buildLedgerBalances(adapter, JANUARY);

				expect(report.data.map((entry) => entry.currency)).toEqual([
					...ACCOUNTS.map(() => "KES"),
					...ACCOUNTS.map(() => "USD"),
				]);
				expect(report.data.map((entry) => entry.account)).toEqual([
					...ACCOUNTS,
					...ACCOUNTS,
				]);
			}),
			120_000,
		);

		test(
			"returns empty data when the range has no entries and no currency filter is given",
			each(async ({ adapter }) => {
				const report = await buildLedgerBalances(adapter, {
					created_gte: unix("2025-01-01T00:00:00Z"),
					created_lt: unix("2025-02-01T00:00:00Z"),
				});

				expect(report.data).toEqual([]);
			}),
			120_000,
		);

		test(
			"returns zero for all twelve accounts when filtering to a currency with no entries in the range",
			each(async ({ adapter }) => {
				const report = await buildLedgerBalances(adapter, {
					currency: "USD",
					created_gte: unix("2025-01-01T00:00:00Z"),
					created_lt: unix("2025-02-01T00:00:00Z"),
				});

				expect(report.data).toHaveLength(12);
				expect(
					report.data.every(
						(entry) =>
							entry.currency === "USD" &&
							entry.debit === 0 &&
							entry.credit === 0 &&
							entry.net === 0,
					),
				).toBe(true);
			}),
			120_000,
		);

		test(
			"sums every entry per currency when no range is given",
			each(async ({ adapter }) => {
				const report = await buildLedgerBalances(adapter, {});

				expect(report).toMatchObject({ created_gte: null, created_lt: null });
				const debitOf = (currency: string) =>
					report.data.find(
						(entry) =>
							entry.account === "PROVIDER_CLEARING" &&
							entry.currency === currency,
					)?.debit;
				expect(debitOf("KES")).toBe(220_000);
				expect(debitOf("USD")).toBe(9_999);
			}),
			120_000,
		);

		test(
			"matches payments_collected of the revenue report for every currency in the same range",
			each(async ({ adapter }) => {
				const balances = await buildLedgerBalances(adapter, JANUARY);
				const revenue = await buildRevenueReport(
					adapter,
					{
						start: JANUARY.created_gte,
						end: JANUARY.created_lt,
						interval: "month",
					},
					unix("2026-03-01T00:00:00Z"),
				);

				expect(revenue.data).toHaveLength(2);
				for (const currency of ["KES", "USD"]) {
					expect(
						balances.data.find(
							(entry) =>
								entry.account === "PROVIDER_CLEARING" &&
								entry.currency === currency,
						)?.debit,
					).toBe(
						revenue.data.find((row) => row.currency === currency)
							?.payments_collected,
					);
				}
			}),
			120_000,
		);
	},
);
