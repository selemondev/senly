import { randomUUID } from "node:crypto";

import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import {
	MIGRATIONS_TABLE,
	runPendingSteps,
} from "../../src/migrations/run-steps";
import {
	MIGRATION_STEPS,
	reverseProviderLedgerAccounts,
} from "../../src/migrations/steps";
import { providerLedgerAccounts } from "../../src/migrations/steps/2026-11-22-01-provider-ledger-accounts";

const fullPhase3Schema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});

const ALL_SCHEMA_TABLES = new Set(
	fullPhase3Schema.tables.map((table) => table.name),
);

const BIG_AMOUNT = 3_000_000_000;

const PHASE3_ROWS = [
	["PROVIDER_CLEARING", "DEBIT", "payment_intent", BIG_AMOUNT, "DARAJA"],
	["REVENUE", "CREDIT", "payment_intent", BIG_AMOUNT, null],
	["PAYOUTS_PAYABLE", "DEBIT", "payout", BIG_AMOUNT, null],
	["PROVIDER_PAYOUT_FLOAT", "CREDIT", "payout", BIG_AMOUNT, "DARAJA"],
	["PROVIDER_FEES", "DEBIT", "payout_fee", 250, "DARAJA"],
	["PROVIDER_PAYOUT_FLOAT", "CREDIT", "payout_fee", 250, "DARAJA"],
	["ROUNDING_DIFFERENCES", "DEBIT", "invoice_rounding", 15, null],
	["REVENUE", "CREDIT", "invoice_rounding", 15, null],
] as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the reverse provider ledger accounts step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const schemaOf = dialect === "postgres" ? "current_schema()" : "database()";
		const statements = reverseProviderLedgerAccounts.statements(dialect, null);
		const effectiveAt = new Date("2026-11-25T12:00:00.000Z");
		const legacyNullProviderSource = `legacy_null_provider_${randomUUID().slice(0, 8)}`;

		const insertLeg = (leg: {
			account: string;
			source_type: string;
			source_id: string;
			direction?: string;
			amount?: number;
			provider?: string | null;
			effective_at?: Date | null;
		}) =>
			db.insert("ledger_entries", {
				id: randomUUID(),
				entry_group_id: randomUUID(),
				currency: "KES",
				direction: "DEBIT",
				amount: 1_500,
				...leg,
			});

		const accepts = async (label: string) =>
			Number(
				(
					await db.query(
						dialect === "postgres"
							? `select count(*) as total from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'ledger_account' and t.typnamespace = to_regnamespace(current_schema())::oid and e.enumlabel = '${label}'`
							: `select count(*) as total from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and column_name = 'account' and column_type like '%''${label}''%'`,
					)
				).rows[0]?.total,
			) > 0;

		const refusesSecondLeg = async (
			[newLabel, oldLabel]: readonly [string, string],
			sourceType: string,
		) => {
			const account = (await accepts(oldLabel)) ? oldLabel : newLabel;
			const leg = {
				account,
				source_type: sourceType,
				source_id: randomUUID(),
				provider: "DARAJA",
			};
			await insertLeg(leg);
			return (await refusalOf(insertLeg(leg))).kind;
		};

		const recordedMigrationIds = async (): Promise<string[]> =>
			(
				await db.query(`select id from ${MIGRATIONS_TABLE} order by id`)
			).rows.map((row) => String(row.id));

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, fullPhase3Schema);
			for (const [
				account,
				direction,
				sourceType,
				amount,
				provider,
			] of PHASE3_ROWS) {
				await insertLeg({
					account,
					direction,
					source_type: sourceType,
					source_id: `${sourceType}_phase3`,
					amount,
					provider,
					effective_at: sourceType === "payment_intent" ? effectiveAt : null,
				});
			}
			const recorded = await runPendingSteps(
				{
					query: db.query,
					dialect,
					steps: MIGRATION_STEPS,
					schemaTables: ALL_SCHEMA_TABLES,
					rerun: "npx @senly/cli migrate",
				},
				"before_diff",
			);
			expect(recorded).toContain(providerLedgerAccounts.id);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("is exported as a named reverse step only and issues no UPDATE statements", () => {
			expect(
				MIGRATION_STEPS.some(
					(step) => step.id === reverseProviderLedgerAccounts.id,
				),
			).toBe(false);
			expect(
				statements.filter((statement) => /^\s*update\b/i.test(statement.sql)),
			).toEqual([]);
			expect(
				providerLedgerAccounts
					.statements(dialect, null)
					.filter((statement) => /^\s*update\b/i.test(statement.sql)),
			).toEqual([]);
		});

		it("survives a crash after every statement, clears senly_migrations tracking, is idempotent, and keeps widened and added columns intact", async () => {
			expect(
				await reverseProviderLedgerAccounts.isApplied(db.query, dialect),
			).toBe(false);
			expect(await recordedMigrationIds()).toContain(providerLedgerAccounts.id);

			for (let index = 0; index < statements.length - 1; index += 1) {
				await db.query(statements[index]!.sql);
				for (const [pos, finished] of statements
					.slice(0, index + 1)
					.entries()) {
					if (dialect === "postgres" && pos === 0) continue;
					expect(await finished.done?.(db.query), finished.sql).toBe(true);
				}
				expect(
					await refusesSecondLeg(
						["PROVIDER_CLEARING", "MPESA_CLEARING"],
						"payment_intent",
					),
				).toBe("unique");
				expect(
					await refusesSecondLeg(
						["PROVIDER_PAYOUT_FLOAT", "MPESA_B2C_UTILITY"],
						"payout",
					),
				).toBe("unique");
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [reverseProviderLedgerAccounts],
						schemaTables: new Set(["ledger_entries"]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([reverseProviderLedgerAccounts.id]);
			expect(
				await reverseProviderLedgerAccounts.isApplied(db.query, dialect),
			).toBe(true);
			expect(await recordedMigrationIds()).not.toContain(
				providerLedgerAccounts.id,
			);

			for (const statement of statements) {
				expect(await statement.done?.(db.query), statement.sql).toBe(true);
			}
			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [reverseProviderLedgerAccounts],
						schemaTables: new Set(["ledger_entries"]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([]);

			const reversed = await db.query(
				"select account, direction, source_type, amount, currency, provider from ledger_entries where source_id in ('payment_intent_phase3', 'payout_phase3', 'payout_fee_phase3', 'invoice_rounding_phase3') order by source_type, account, direction",
			);
			expect(
				reversed.rows.map((row) => ({
					account: String(row.account),
					direction: String(row.direction),
					source_type: String(row.source_type),
					amount: Number(row.amount),
					currency: String(row.currency),
					provider: row.provider ? String(row.provider) : null,
				})),
			).toEqual([
				{
					account: "REVENUE",
					direction: "CREDIT",
					source_type: "invoice_rounding",
					amount: 15,
					currency: "KES",
					provider: null,
				},
				{
					account: "ROUNDING_DIFFERENCES",
					direction: "DEBIT",
					source_type: "invoice_rounding",
					amount: 15,
					currency: "KES",
					provider: null,
				},
				{
					account: "MPESA_CLEARING",
					direction: "DEBIT",
					source_type: "payment_intent",
					amount: BIG_AMOUNT,
					currency: "KES",
					provider: "DARAJA",
				},
				{
					account: "REVENUE",
					direction: "CREDIT",
					source_type: "payment_intent",
					amount: BIG_AMOUNT,
					currency: "KES",
					provider: null,
				},
				{
					account: "MPESA_B2C_UTILITY",
					direction: "CREDIT",
					source_type: "payout",
					amount: BIG_AMOUNT,
					currency: "KES",
					provider: "DARAJA",
				},
				{
					account: "PAYOUTS_PAYABLE",
					direction: "DEBIT",
					source_type: "payout",
					amount: BIG_AMOUNT,
					currency: "KES",
					provider: null,
				},
				{
					account: "MPESA_B2C_UTILITY",
					direction: "CREDIT",
					source_type: "payout_fee",
					amount: 250,
					currency: "KES",
					provider: "DARAJA",
				},
				{
					account: "MPESA_FEES",
					direction: "DEBIT",
					source_type: "payout_fee",
					amount: 250,
					currency: "KES",
					provider: "DARAJA",
				},
			]);

			const columns = (
				await db.query(
					`select column_name as name, data_type as type from information_schema.columns where table_schema = ${schemaOf} and table_name = 'ledger_entries' and column_name in ('amount', 'currency', 'provider', 'effective_at') order by column_name`,
				)
			).rows.map((row) => ({
				name: String(row.name),
				type: String(row.type),
			}));
			expect(columns).toEqual([
				{ name: "amount", type: "bigint" },
				{
					name: "currency",
					type: dialect === "postgres" ? "character varying" : "varchar",
				},
				{
					name: "effective_at",
					type:
						dialect === "postgres" ? "timestamp with time zone" : "datetime",
				},
				{
					name: "provider",
					type: dialect === "postgres" ? "character varying" : "varchar",
				},
			]);
		}, 300_000);

		it("accepts pre-Phase-3 MPESA_* writes with null provider while keeping unique and immutability guards", async () => {
			await insertLeg({
				account: "MPESA_CLEARING",
				source_type: "payment_intent",
				source_id: legacyNullProviderSource,
				amount: BIG_AMOUNT,
				provider: null,
			});

			expect(
				(
					await refusalOf(
						insertLeg({
							account: "MPESA_CLEARING",
							source_type: "payment_intent",
							source_id: legacyNullProviderSource,
							provider: null,
						}),
					)
				).kind,
			).toBe("unique");

			expect(
				(
					await refusalOf(
						db.query(
							"update ledger_entries set amount = 1 where source_id = 'payment_intent_phase3'",
						),
					)
				).kind,
			).toBe("guard");
			expect(
				(
					await refusalOf(
						db.query(
							"delete from ledger_entries where source_id = 'payment_intent_phase3'",
						),
					)
				).kind,
			).toBe("guard");
		});

		it("re-runs providerLedgerAccounts via MIGRATION_STEPS, backfills null-provider rollback rows, and converges db.plan() to zero diff", async () => {
			expect(await providerLedgerAccounts.isApplied(db.query, dialect)).toBe(
				false,
			);
			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: MIGRATION_STEPS,
						schemaTables: ALL_SCHEMA_TABLES,
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([providerLedgerAccounts.id]);
			expect(await providerLedgerAccounts.isApplied(db.query, dialect)).toBe(
				true,
			);
			expect(await recordedMigrationIds()).toContain(providerLedgerAccounts.id);

			await db.apply(await db.plan());
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);

			const reapplied = await db.query(
				`select account, amount, provider from ledger_entries where source_id in ('payment_intent_phase3', 'payout_phase3', 'payout_fee_phase3', 'invoice_rounding_phase3', '${legacyNullProviderSource}') order by source_type, account, direction, source_id`,
			);
			expect(
				reapplied.rows.map((row) => ({
					account: String(row.account),
					amount: Number(row.amount),
					provider: row.provider ? String(row.provider) : null,
				})),
			).toEqual([
				{ account: "REVENUE", amount: 15, provider: null },
				{ account: "ROUNDING_DIFFERENCES", amount: 15, provider: null },
				{
					account: "PROVIDER_CLEARING",
					amount: BIG_AMOUNT,
					provider: "DARAJA",
				},
				{
					account: "PROVIDER_CLEARING",
					amount: BIG_AMOUNT,
					provider: "DARAJA",
				},
				{ account: "REVENUE", amount: BIG_AMOUNT, provider: null },
				{
					account: "PROVIDER_PAYOUT_FLOAT",
					amount: BIG_AMOUNT,
					provider: "DARAJA",
				},
				{ account: "PAYOUTS_PAYABLE", amount: BIG_AMOUNT, provider: null },
				{ account: "PROVIDER_PAYOUT_FLOAT", amount: 250, provider: "DARAJA" },
				{ account: "PROVIDER_FEES", amount: 250, provider: "DARAJA" },
			]);
		}, 300_000);
	},
);

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"reverseProviderLedgerAccounts preflight refusal on %s",
	(engine) => {
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";

		const providerCheckExists = async (
			db: MigratedDatabase,
		): Promise<boolean> =>
			Number(
				(
					await db.query(
						dialect === "postgres"
							? "select count(*) as total from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = current_schema() and t.relname = 'ledger_entries' and c.conname = 'ledger_entries_provider_check'"
							: "select count(*) as total from information_schema.table_constraints where constraint_schema = database() and table_name = 'ledger_entries' and constraint_type = 'CHECK' and constraint_name = 'ledger_entries_provider_check'",
					)
				).rows[0]?.total ?? 0,
			) > 0;

		it("refuses reversal when a non-DARAJA provider row exists and leaves ledger_entries_provider_check intact", async () => {
			const db = await startMigratedDatabase(engine, fullPhase3Schema);
			try {
				await db.insert("ledger_entries", {
					id: randomUUID(),
					entry_group_id: randomUUID(),
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 5_000,
					currency: "USD",
					source_type: "payment_intent",
					source_id: randomUUID(),
					provider: "EVM",
				});

				if (dialect === "mysql") {
					await db.query("set session sql_mode = ''");
				}
				await expect(
					runPendingSteps(
						{
							query: db.query,
							dialect,
							steps: [reverseProviderLedgerAccounts],
							schemaTables: new Set(["ledger_entries"]),
							rerun: "npx @senly/cli migrate",
						},
						"before_diff",
					),
				).rejects.toThrow();

				expect(await providerCheckExists(db)).toBe(true);
				expect(
					await reverseProviderLedgerAccounts.isApplied(db.query, dialect),
				).toBe(false);
			} finally {
				await db.teardown();
			}
		}, 300_000);

		it("refuses reversal when a PROVIDER_* row has a NULL provider even under non-strict sql_mode", async () => {
			const db = await startMigratedDatabase(engine, fullPhase3Schema);
			try {
				await db.query(
					dialect === "postgres"
						? 'alter table "ledger_entries" drop constraint "ledger_entries_provider_check"'
						: "alter table `ledger_entries` drop check `ledger_entries_provider_check`",
				);
				await db.insert("ledger_entries", {
					id: randomUUID(),
					entry_group_id: randomUUID(),
					account: "PROVIDER_FEES",
					direction: "DEBIT",
					amount: 100,
					currency: "KES",
					source_type: "payout_fee",
					source_id: randomUUID(),
					provider: null,
				});

				if (dialect === "mysql") {
					await db.query("set session sql_mode = ''");
				}
				await expect(
					runPendingSteps(
						{
							query: db.query,
							dialect,
							steps: [reverseProviderLedgerAccounts],
							schemaTables: new Set(["ledger_entries"]),
							rerun: "npx @senly/cli migrate",
						},
						"before_diff",
					),
				).rejects.toThrow();

				expect(
					await reverseProviderLedgerAccounts.isApplied(db.query, dialect),
				).toBe(false);
			} finally {
				await db.teardown();
			}
		}, 300_000);
	},
);
