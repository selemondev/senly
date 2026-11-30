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
import { usageEventCustomerNameIndex } from "../../src/migrations/steps/2026-11-30-01-usage-event-customer-name-index";
import { paymentAttemptPayerIndex } from "../../src/migrations/steps/2026-11-30-02-payment-attempt-payer-index";
import { checkoutSessionPaymentLinkIndex } from "../../src/migrations/steps/2026-11-30-03-checkout-session-payment-link-index";
import { eventTypeCreatedIndex } from "../../src/migrations/steps/2026-11-30-04-event-type-created-index";

const STEPS = [
	{
		step: usageEventCustomerNameIndex,
		builder: "usageEventSchema",
		table: "usage_events",
		index: "usage_events_customer_id_name_timestamp_idx",
		columns: ["customer_id", "name", "timestamp"],
	},
	{
		step: paymentAttemptPayerIndex,
		builder: "paymentAttemptSchema",
		table: "payment_attempts",
		index: "payment_attempt_payer_created_idx",
		columns: ["payer_identifier", "payer_type", "created_at"],
	},
	{
		step: checkoutSessionPaymentLinkIndex,
		builder: "checkoutSessionSchema",
		table: "checkout_sessions",
		index: "checkout_session_payment_link_idx",
		columns: ["payment_link_id", "status", "expires_at"],
	},
	{
		step: eventTypeCreatedIndex,
		builder: "eventSchema",
		table: "events",
		index: "events_type_created_idx",
		columns: ["type", "created_at", "id"],
	},
];

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const releasedTables = { ...current };
for (const { builder, index } of STEPS) {
	const table = current[builder];
	if (table === undefined || !("$ir" in table)) {
		throw new Error(`No table builder named ${builder}`);
	}
	const ir: TableIR = table.$ir();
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
	"the online index steps on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";

		const indexColumns = async (
			table: string,
			index: string,
		): Promise<string[]> =>
			(
				await db.query(
					dialect === "postgres"
						? `select a.attname as name from pg_index i join pg_class c on c.oid = i.indexrelid join lateral unnest(i.indkey) with ordinality as k(attnum, position) on true join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where c.relname = '${index}' and i.indisvalid order by k.position`
						: `select column_name as name from information_schema.statistics where table_schema = database() and table_name = '${table}' and index_name = '${index}' order by seq_in_index`,
				)
			).rows.map((row) => String(row.name));

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it.each(STEPS)(
			"builds $index, replacing one a broken concurrent build left invalid, and records the step",
			async ({ step, table, index, columns }) => {
				expect(await step.isApplied(db.query, dialect)).toBe(false);
				if (dialect === "postgres") {
					await db.query(
						`create index "${index}" on "${table}" ("${columns[0]}")`,
					);
					await db.query(
						`update pg_index set indisvalid = false where indexrelid = '${index}'::regclass`,
					);
				}

				expect(
					await runPendingSteps(
						{
							query: db.query,
							dialect,
							steps: [step],
							schemaTables: new Set([table]),
							rerun: "npx @senly/cli migrate",
						},
						"before_diff",
					),
				).toEqual([step.id]);

				expect(await step.isApplied(db.query, dialect)).toBe(true);
				expect(await indexColumns(table, index)).toEqual(columns);
			},
			300_000,
		);

		it("leaves nothing for a second migrate to plan", async () => {
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 120_000);
	},
);
