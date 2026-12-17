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

import { runPendingSteps } from "../../src/migrations/run-steps";
import { captureSourceIds } from "../../src/migrations/steps/2026-11-28-05-capture-source-ids";

const schema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});

const lone = randomUUID();
const twin = randomUUID();
const refund = randomUUID();

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the capture source ids step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";

		const insertLeg = (leg: {
			account: string;
			source_type: string;
			source_id: string;
			direction?: string;
		}) =>
			db.insert("ledger_entries", {
				currency: "KES",
				id: randomUUID(),
				entry_group_id: randomUUID(),
				direction: "DEBIT",
				amount: 1_500,
				provider: leg.account === "PROVIDER_CLEARING" ? "DARAJA" : null,
				...leg,
			});

		const sourceIds = async (account: string) =>
			(
				await db.query(
					`select source_id from ledger_entries where source_type = 'payment_intent' and account = '${account}' order by source_id`,
				)
			).rows.map((row) => String(row.source_id));

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schema);
			await insertLeg({
				account: "PROVIDER_CLEARING",
				source_type: "payment_intent",
				source_id: `pi_${lone}`,
			});
			await insertLeg({
				account: "REVENUE",
				direction: "CREDIT",
				source_type: "payment_intent",
				source_id: `pi_${lone}`,
			});
			await insertLeg({
				account: "PROVIDER_CLEARING",
				source_type: "payment_intent",
				source_id: twin,
			});
			await insertLeg({
				account: "PROVIDER_CLEARING",
				source_type: "payment_intent",
				source_id: `pi_${twin}`,
			});
			await insertLeg({
				account: "REFUNDS_PAYABLE",
				source_type: "refund",
				source_id: `pi_${refund}`,
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("strips the prefix from lone captures, keeps both twin captures for review and leaves other sources alone", async () => {
			expect(await captureSourceIds.isApplied(db.query, dialect)).toBe(false);
			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [captureSourceIds],
						schemaTables: new Set(["ledger_entries"]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([captureSourceIds.id]);
			expect(await captureSourceIds.isApplied(db.query, dialect)).toBe(true);
			expect(await sourceIds("PROVIDER_CLEARING")).toEqual(
				[lone, twin, `pi_${twin}`].toSorted(),
			);
			expect(await sourceIds("REVENUE")).toEqual([lone]);
			expect(
				(
					await db.query(
						"select source_id from ledger_entries where source_type = 'refund'",
					)
				).rows.map((row) => String(row.source_id)),
			).toEqual([`pi_${refund}`]);
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 300_000);

		it("still refuses a second capture for one intent", async () => {
			expect(
				(
					await refusalOf(
						insertLeg({
							account: "PROVIDER_CLEARING",
							source_type: "payment_intent",
							source_id: lone,
						}),
					)
				).kind,
			).toBe("unique");
		});

		it("still refuses UPDATE on ledger_entries", async () => {
			expect(
				(
					await refusalOf(
						db.query(
							`update ledger_entries set amount = 1 where source_id = '${lone}'`,
						),
					)
				).kind,
			).toBe("guard");
		});
	},
);
