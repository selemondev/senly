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
import { unscopedEventsIndex } from "../../src/migrations/steps/2026-11-30-13-unscoped-events-index";

const currentSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the unscoped events index step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, currentSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("builds the partial index on PostgreSQL only, records the step, and leaves nothing for a second migrate", async () => {
			expect(await unscopedEventsIndex.isApplied(db.query, db.dialect)).toBe(
				db.dialect === "mysql",
			);
			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [unscopedEventsIndex],
				schemaTables: new Set(unscopedEventsIndex.tables),
				rerun: "npx @senly/cli migrate",
			};
			expect(await runPendingSteps(runContext, "before_diff")).toEqual([
				unscopedEventsIndex.id,
			]);
			expect(await unscopedEventsIndex.isApplied(db.query, db.dialect)).toBe(
				true,
			);
			const definitions = (
				await db.query(
					db.dialect === "postgres"
						? "select indexdef as definition from pg_indexes where schemaname = current_schema() and indexname = 'events_unscoped_idx'"
						: "select index_name as definition from information_schema.statistics where table_schema = database() and table_name = 'events' and index_name = 'events_unscoped_idx'",
				)
			).rows.map((row) => String(row.definition));
			expect(definitions).toEqual(
				db.dialect === "postgres"
					? [
							expect.stringMatching(
								/ON \S*events USING btree \(id\) WHERE \(object_id IS NULL\)$/,
							),
						]
					: [],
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
