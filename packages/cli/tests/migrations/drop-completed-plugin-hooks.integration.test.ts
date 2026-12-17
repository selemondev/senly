import { randomUUID } from "node:crypto";

import { column, defineTable } from "@senly/schema";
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
import { dropCompletedPluginHooks } from "../../src/migrations/steps/2026-11-28-09-drop-completed-plugin-hooks";

const releasedStatus = defineTable("before", {
	status: column
		.enum("status", ["pending", "completed", "failed"] as const, {
			enumName: "plugin_hook_delivery_status",
		})
		.default("pending")
		.notNull(),
}).columns.status;

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const deliveries = current.pluginHookDeliverySchema;
if (deliveries === undefined || !("$ir" in deliveries)) {
	throw new Error("No table builder named pluginHookDeliverySchema");
}
const deliveriesIr: TableIR = deliveries.$ir();
const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		pluginHookDeliverySchema: {
			...deliveriesIr,
			columns: { ...deliveriesIr.columns, status: releasedStatus },
		},
	},
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the completed plugin hook drop step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const eventId = randomUUID();
		const ids = {
			pending: randomUUID(),
			completed: randomUUID(),
			failed: randomUUID(),
		};

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
			await db.insert("events", {
				id: eventId,
				type: "customer.created",
				data: "{}",
				api_version: SENLY_TABLES_VERSION,
				idempotency_key: randomUUID(),
			});
			for (const [status, id] of Object.entries(ids)) {
				await db.insert("plugin_hook_deliveries", {
					id,
					event_id: eventId,
					plugin_id: `acme-crm-sync-${status}`,
					hook: "onCustomerCreated",
					status,
					error: status === "failed" ? "CRM API returned 503" : null,
				});
			}
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("deletes completed rows, keeps pending and failed rows, and removes the completed status after a kill", async () => {
			expect(await dropCompletedPluginHooks.isApplied(db.query, dialect)).toBe(
				false,
			);
			const [first] = dropCompletedPluginHooks.statements(dialect, null);
			await db.query(first!.sql);
			expect(await first!.done?.(db.query)).toBe(true);

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [dropCompletedPluginHooks],
						schemaTables: new Set(["plugin_hook_deliveries"]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([dropCompletedPluginHooks.id]);
			expect(await dropCompletedPluginHooks.isApplied(db.query, dialect)).toBe(
				true,
			);

			const kept = await db.select("plugin_hook_deliveries", {
				event_id: eventId,
			});
			expect(
				kept
					.map((row) => ({ id: row.id, status: row.status, error: row.error }))
					.sort((a, b) => String(a.status).localeCompare(String(b.status))),
			).toEqual([
				{ id: ids.failed, status: "failed", error: "CRM API returned 503" },
				{ id: ids.pending, status: "pending", error: null },
			]);

			if (dialect === "postgres") {
				const labels = await db.query(
					"select t.typname as name, e.enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname like 'plugin_hook_delivery_status%' order by e.enumsortorder",
				);
				expect(labels.rows.map((row) => [row.name, row.label])).toEqual([
					["plugin_hook_delivery_status", "pending"],
					["plugin_hook_delivery_status", "failed"],
				]);
			} else {
				const column = await db.query(
					"select column_type as type from information_schema.columns where table_schema = database() and table_name = 'plugin_hook_deliveries' and column_name = 'status'",
				);
				expect(String(column.rows[0]?.type)).toBe("enum('pending','failed')");
			}
		}, 300_000);

		it("leaves nothing for a second migrate to plan", async () => {
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 120_000);

		it("refuses a completed status on a new row", async () => {
			await expect(
				db.insert("plugin_hook_deliveries", {
					id: randomUUID(),
					event_id: eventId,
					plugin_id: "acme-analytics",
					hook: "onCustomerCreated",
					status: "completed",
				}),
			).rejects.toThrow();
		});
	},
);
