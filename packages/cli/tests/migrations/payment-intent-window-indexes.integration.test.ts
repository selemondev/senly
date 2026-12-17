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

import { runPendingSteps } from "../../src/migrations/run-steps";
import { paymentIntentWindowIndexes } from "../../src/migrations/steps/2026-11-28-16-payment-intent-window-indexes";

const WINDOW_INDEXES = [
	"payment_intent_status_updated_idx",
	"payment_intent_status_completed_idx",
];

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const intents = current.paymentIntentSchema;
if (intents === undefined || !("$ir" in intents)) {
	throw new Error("No table builder named paymentIntentSchema");
}
const intentsIr: TableIR = intents.$ir();
const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		paymentIntentSchema: {
			...intentsIr,
			indexes: intentsIr.indexes.filter(
				(index) => !WINDOW_INDEXES.includes(index.name),
			),
		},
	},
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the payment intent window index step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";

		const indexColumns = async (name: string): Promise<string[]> =>
			(
				await db.query(
					dialect === "postgres"
						? `select a.attname as name from pg_index i join pg_class c on c.oid = i.indexrelid join lateral unnest(i.indkey) with ordinality as k(attnum, position) on true join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where c.relname = '${name}' and i.indisvalid order by k.position`
						: `select column_name as name from information_schema.statistics where table_schema = database() and table_name = 'payment_intents' and index_name = '${name}' order by seq_in_index`,
				)
			).rows.map((row) => String(row.name));

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("builds both indexes, replacing one a broken concurrent build left invalid, and records the step", async () => {
			expect(
				await paymentIntentWindowIndexes.isApplied(db.query, dialect),
			).toBe(false);
			if (dialect === "postgres") {
				await db.query(
					`create index "payment_intent_status_updated_idx" on "payment_intents" ("status")`,
				);
				await db.query(
					`update pg_index set indisvalid = false where indexrelid = 'payment_intent_status_updated_idx'::regclass`,
				);
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [paymentIntentWindowIndexes],
						schemaTables: new Set(["payment_intents"]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([paymentIntentWindowIndexes.id]);

			expect(
				await paymentIntentWindowIndexes.isApplied(db.query, dialect),
			).toBe(true);
			expect(await indexColumns("payment_intent_status_updated_idx")).toEqual([
				"status",
				"updated_at",
			]);
			expect(await indexColumns("payment_intent_status_completed_idx")).toEqual(
				["status", "completed_at"],
			);
		}, 300_000);

		it("leaves nothing for a second migrate to plan", async () => {
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 120_000);
	},
);
