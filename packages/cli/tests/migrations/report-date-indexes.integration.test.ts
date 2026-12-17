import type { TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { pendingSteps, runPendingSteps } from "../../src/migrations/run-steps";
import { reportDateIndexes } from "../../src/migrations/steps/2026-11-30-07-report-date-indexes";

const INDEXES = [
	{
		builder: "invoiceSchema",
		table: "invoices",
		index: "invoices_finalized_at_idx",
		columns: ["finalized_at"],
	},
	{
		builder: "invoiceSchema",
		table: "invoices",
		index: "invoices_voided_at_idx",
		columns: ["voided_at"],
	},
	{
		builder: "invoiceSchema",
		table: "invoices",
		index: "invoices_marked_uncollectible_at_idx",
		columns: ["marked_uncollectible_at"],
	},
	{
		builder: "creditNoteSchema",
		table: "credit_notes",
		index: "credit_notes_created_at_idx",
		columns: ["created_at"],
	},
	{
		builder: "creditNoteSchema",
		table: "credit_notes",
		index: "credit_notes_voided_at_idx",
		columns: ["voided_at"],
	},
	{
		builder: "ledgerEntrySchema",
		table: "ledger_entries",
		index: "ledger_entries_currency_created_idx",
		columns: ["currency", "created_at"],
	},
];

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const releasedTables = { ...current };
for (const { builder, index } of INDEXES) {
	const table = releasedTables[builder];
	if (table === undefined) throw new Error(`No table builder named ${builder}`);
	const ir: TableIR = "$ir" in table ? table.$ir() : table;
	releasedTables[builder] = {
		...ir,
		indexes: ir.indexes.filter((entry) => entry.name !== index),
	};
}
const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: releasedTables,
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the report date index step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("builds all 6 report indexes, records the step, and leaves nothing for a second migrate", async () => {
			expect(await reportDateIndexes.isApplied(db.query, db.dialect)).toBe(
				false,
			);
			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [reportDateIndexes],
				schemaTables: new Set(reportDateIndexes.tables),
				rerun: "npx @senly/cli migrate",
			};
			expect(await runPendingSteps(runContext, "before_diff")).toEqual([
				reportDateIndexes.id,
			]);
			expect(await reportDateIndexes.isApplied(db.query, db.dialect)).toBe(
				true,
			);
			const built: Record<string, string[]> = {};
			for (const { table, index } of INDEXES) {
				built[index] = (
					await db.query(
						db.dialect === "postgres"
							? `select a.attname as name from pg_index i join pg_class c on c.oid = i.indexrelid join lateral unnest(i.indkey) with ordinality as k(attnum, position) on true join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where c.relname = '${index}' and i.indisvalid order by k.position`
							: `select column_name as name from information_schema.statistics where table_schema = database() and table_name = '${table}' and index_name = '${index}' order by seq_in_index`,
					)
				).rows.map((row) => String(row.name));
			}
			expect(built).toEqual(
				Object.fromEntries(
					INDEXES.map(({ index, columns }) => [index, columns]),
				),
			);
			expect(await pendingSteps(runContext)).toEqual([]);
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 300_000);
	},
);
