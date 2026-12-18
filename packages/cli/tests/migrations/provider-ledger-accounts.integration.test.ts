import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	check,
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
} from "@senly/schema";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { providerLedgerAccounts } from "../../src/migrations/steps/2026-11-22-01-provider-ledger-accounts";
import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";

const ledgerEntriesBeforeProviderAccounts = defineTable(
	"ledger_entries",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		entryGroupId: column.uuid("entry_group_id").notNull(),
		account: column
			.enum(
				"account",
				[
					"MPESA_CLEARING",
					"CUSTOMER_RECEIVABLE",
					"REVENUE",
					"DEFERRED_REVENUE",
					"REFUNDS_PAYABLE",
					"CREDITS_LIABILITY",
					"VAT_PAYABLE",
					"CUSTOMER_BALANCE",
					"MPESA_B2C_UTILITY",
					"PAYOUTS_PAYABLE",
					"MPESA_FEES",
				] as const,
				{ enumName: "ledger_account" },
			)
			.notNull(),
		direction: column
			.enum("direction", ["DEBIT", "CREDIT"] as const, {
				enumName: "ledger_direction",
			})
			.notNull(),
		amount: column.bigint("amount").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		sourceType: column.string("source_type", { length: 50 }).notNull(),
		sourceId: column.string("source_id", { length: 255 }).notNull(),
		transactionId: column.uuid("transaction_id"),
		description: column.text("description"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		ledgerEntriesCurrencyCheck: check(
			"ledger_entries_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		ledgerEntriesEntryGroupIdxIndex: index("ledger_entries_entry_group_idx").on(
			table.entryGroupId,
		),
		ledgerEntriesAccountIdxIndex: index("ledger_entries_account_idx").on(
			table.account,
			table.createdAt,
		),
		ledgerEntriesSourceIdxIndex: index("ledger_entries_source_idx").on(
			table.sourceType,
			table.sourceId,
		),
		ledgerEntriesSourceClearingIdxUnique: unique(
			"ledger_entries_source_clearing_idx",
		)
			.on(table.sourceType, table.sourceId)
			.when(table.account.eq("MPESA_CLEARING")),
		ledgerEntriesSourceB2cUtilityIdxUnique: unique(
			"ledger_entries_source_b2c_utility_idx",
		)
			.on(table.sourceType, table.sourceId)
			.when(table.account.eq("MPESA_B2C_UTILITY")),
		ledgerEntriesAmountCheck: positive(
			"ledger_entries_amount_check",
			table.amount,
		),
		ledgerEntriesTransactionIdTransactionsIdFk0ForeignKey: foreignKey(
			"ledger_entries_transaction_id_transactions_id_fk_0",
		)
			.columns(table.transactionId)
			.references((schema) => schema.transactionSchema!.id!)
			.onDelete("restrict"),
		ledgerEntriesImmutable: immutable(),
	}),
);

const schemaBeforeProviderAccounts = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
		ledgerEntrySchema: ledgerEntriesBeforeProviderAccounts,
	},
	plugins: [],
});

const EXISTING = [
	["MPESA_CLEARING", "DEBIT", "payment_intent"],
	["REVENUE", "CREDIT", "payment_intent"],
	["PAYOUTS_PAYABLE", "DEBIT", "payout"],
	["MPESA_B2C_UTILITY", "CREDIT", "payout"],
	["MPESA_FEES", "DEBIT", "payout_fee"],
	["MPESA_B2C_UTILITY", "CREDIT", "payout_fee"],
] as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the provider ledger accounts step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const statements = providerLedgerAccounts.statements(dialect, null);

		const insertLeg = (leg: {
			account: string;
			source_type: string;
			source_id: string;
			direction?: string;
			provider?: string;
		}) =>
			db.insert("ledger_entries", {
				currency: "KES",
				id: randomUUID(),
				entry_group_id: randomUUID(),
				direction: "DEBIT",
				amount: 1_500,
				...leg,
			});

		const accepts = async (label: string) =>
			Number(
				(
					await db.query(
						dialect === "postgres"
							? `select count(*) as total from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'ledger_account' and e.enumlabel = '${label}'`
							: `select count(*) as total from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and column_name = 'account' and column_type like '%''${label}''%'`,
					)
				).rows[0]?.total,
			) > 0;

		const refusesSecondLeg = async (
			[oldLabel, newLabel]: readonly [string, string],
			sourceType: string,
		) => {
			const account = (await accepts(newLabel)) ? newLabel : oldLabel;
			const leg = { account, source_type: sourceType, source_id: randomUUID() };
			await insertLeg(leg);
			return (await refusalOf(insertLeg(leg))).kind;
		};

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeProviderAccounts);
			for (const [account, direction, sourceType] of EXISTING) {
				await insertLeg({
					account,
					direction,
					source_type: sourceType,
					source_id: `${sourceType}_existing`,
				});
			}
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("issues no UPDATE, so ledger_entries guards never fire during the step", () => {
			expect(
				statements.filter((statement) => /^\s*update\b/i.test(statement.sql)),
			).toEqual([]);
		});

		it("keeps both unique constraints after every statement and finishes on a re-run after a kill", async () => {
			for (let index = 0; index < statements.length - 1; index += 1) {
				await db.query(statements[index]!.sql);
				for (const finished of statements.slice(0, index + 1)) {
					expect(await finished.done?.(db.query), finished.sql).toBe(true);
				}
				expect(
					await refusesSecondLeg(
						["MPESA_CLEARING", "PROVIDER_CLEARING"],
						"payment_intent",
					),
				).toBe("unique");
				expect(
					await refusesSecondLeg(
						["MPESA_B2C_UTILITY", "PROVIDER_PAYOUT_FLOAT"],
						"payout",
					),
				).toBe("unique");
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [providerLedgerAccounts],
						schemaTables: new Set(["ledger_entries"]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([providerLedgerAccounts.id]);
			expect(await providerLedgerAccounts.isApplied(db.query, dialect)).toBe(
				true,
			);
			await db.apply(await db.plan());
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 300_000);

		it("names the new labels in both partial unique indexes", async () => {
			const predicates =
				dialect === "postgres"
					? await db.query(
							"select indexname as name, indexdef as definition from pg_indexes where tablename = 'ledger_entries' and indexname in ('ledger_entries_source_clearing_idx', 'ledger_entries_source_b2c_utility_idx') order by indexname",
						)
					: await db.query(
							"select column_name as name, generation_expression as definition from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and column_name in ('senly_ledger_entries_source_b2c_utility_idx', 'senly_ledger_entries_source_clearing_idx') order by column_name",
						);
			const [payoutFloat, clearing] = predicates.rows.map((row) =>
				String(row.definition),
			);
			expect(clearing).toContain("PROVIDER_CLEARING");
			expect(payoutFloat).toContain("PROVIDER_PAYOUT_FLOAT");
			expect(`${clearing}${payoutFloat}`).not.toContain("MPESA");
		});

		it("refuses a second capture and a second payout float leg for one source", async () => {
			expect(
				(
					await refusalOf(
						insertLeg({
							account: "PROVIDER_CLEARING",
							provider: "DARAJA",
							source_type: "payment_intent",
							source_id: "payment_intent_existing",
						}),
					)
				).kind,
			).toBe("unique");
			expect(
				(
					await refusalOf(
						insertLeg({
							account: "PROVIDER_PAYOUT_FLOAT",
							provider: "DARAJA",
							direction: "CREDIT",
							source_type: "payout",
							source_id: "payout_existing",
						}),
					)
				).kind,
			).toBe("unique");
		});

		it("refuses a provider account leg without a provider and accepts any other leg without one", async () => {
			expect(
				(
					await refusalOf(
						insertLeg({
							account: "PROVIDER_FEES",
							source_type: "payout_fee",
							source_id: randomUUID(),
						}),
					)
				).kind,
			).toBe("check");
			await insertLeg({
				account: "REVENUE",
				source_type: "invoice",
				source_id: randomUUID(),
			});
		});

		it("reads the existing rows under the new names with provider DARAJA", async () => {
			const existing = await db.query(
				`select account, direction, source_type, provider from ledger_entries where source_id in ('payment_intent_existing', 'payout_existing', 'payout_fee_existing') order by source_type, account, direction`,
			);
			expect(existing.rows.map((row) => ({ ...row }))).toEqual([
				{
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					source_type: "payment_intent",
					provider: "DARAJA",
				},
				{
					account: "REVENUE",
					direction: "CREDIT",
					source_type: "payment_intent",
					provider: "DARAJA",
				},
				{
					account: "PROVIDER_PAYOUT_FLOAT",
					direction: "CREDIT",
					source_type: "payout",
					provider: "DARAJA",
				},
				{
					account: "PAYOUTS_PAYABLE",
					direction: "DEBIT",
					source_type: "payout",
					provider: "DARAJA",
				},
				{
					account: "PROVIDER_PAYOUT_FLOAT",
					direction: "CREDIT",
					source_type: "payout_fee",
					provider: "DARAJA",
				},
				{
					account: "PROVIDER_FEES",
					direction: "DEBIT",
					source_type: "payout_fee",
					provider: "DARAJA",
				},
			]);
		});

		it("still refuses UPDATE, DELETE and TRUNCATE on ledger_entries", async () => {
			const count = async () =>
				Number(
					(await db.query("select count(*) as total from ledger_entries"))
						.rows[0]?.total,
				);
			const before = await count();
			expect(
				(
					await refusalOf(
						db.query(
							"update ledger_entries set amount = 1 where source_id = 'payment_intent_existing'",
						),
					)
				).kind,
			).toBe("guard");
			expect(
				(
					await refusalOf(
						db.query(
							"delete from ledger_entries where source_id = 'payment_intent_existing'",
						),
					)
				).kind,
			).toBe("guard");
			await refusalOf(db.query("truncate table ledger_entries"));
			expect(await count()).toBe(before);
		});
	},
);

const PREVIEW_KEY = "__senlyProviderLedgerPreview";
const PREVIEW_ENGINES = (["postgres:16", "mysql:8.4"] as const).filter(
	(engine) => MIGRATED_ENGINES.includes(engine),
);

describe.skipIf(integrationUnavailableReason() !== null).each(PREVIEW_ENGINES)(
	"previewing the provider ledger accounts step on %s",
	(engine) => {
		useNpxRunner();
		let db: MigratedDatabase;
		let cwd: string;
		let last: CliRun;

		const run = async (args: string[]): Promise<number> => {
			last = await runMain([...args, "--cwd", cwd, "--config", "billing.ts"]);
			return last.code;
		};
		const document = () => JSON.parse(last.stdout);

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeProviderAccounts);
			const pool = Object.assign(Object.create(db.pool), {
				end: async () => {},
			});
			Object.assign(globalThis, {
				[PREVIEW_KEY]: { schema: schemaWithout([]), pool },
			});
			cwd = await mkdtemp(join(tmpdir(), "senly-ledger-preview-"));
			await writeFile(
				join(cwd, "billing.ts"),
				`const database = globalThis.${PREVIEW_KEY};\nexport const billing = { $schema: database.schema, options: { database: database.pool } };\n`,
			);
		}, 300_000);

		afterAll(async () => {
			Reflect.deleteProperty(globalThis, PREVIEW_KEY);
			await db?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		it("lists the step on migrate --dry-run instead of refusing", async () => {
			expect(await run(["migrate", "--dry-run", "--json"])).toBe(0);
			expect(document().outcome).toBe("planned");
			expect(document().migration).toMatchObject({
				statements: [],
				damage: [],
				steps: expect.arrayContaining([providerLedgerAccounts.id]),
			});
			expect(
				await providerLedgerAccounts.isApplied(
					db.query,
					engine === "postgres:16" ? "postgres" : "mysql",
				),
			).toBe(false);
		}, 120_000);

		it("writes no file on generate and names the step", async () => {
			const before = await readdir(cwd);
			expect(await run(["generate", "--yes", "--json"])).toBe(0);
			expect(await readdir(cwd)).toEqual(before);
			expect(document().outcome).toBe("pending");
			expect(document().migration).toEqual({
				path: null,
				statements: [],
				steps: expect.arrayContaining([providerLedgerAccounts.id]),
			});
		}, 120_000);
	},
);
