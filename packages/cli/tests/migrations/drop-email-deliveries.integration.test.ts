import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { dropEmailDeliveries } from "../../src/migrations/steps/2026-11-28-08-drop-email-deliveries";

const CREATE = {
	postgres: [
		`create type "email_delivery_status" as enum ('sent', 'failed', 'held')`,
		`create table "email_deliveries" ("id" uuid primary key, "recipient" varchar(320) not null, "status" "email_delivery_status" not null)`,
		`insert into "email_deliveries" values ('01937a00-0000-7000-8000-000000000001', 'wanjiru@example.com', 'held')`,
	],
	mysql: [
		"create table `email_deliveries` (`id` char(36) primary key, `recipient` varchar(320) not null, `status` enum('sent', 'failed', 'held') not null)",
		"insert into `email_deliveries` values ('01937a00-0000-7000-8000-000000000001', 'wanjiru@example.com', 'held')",
	],
} as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the email delivery drop step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			for (const sql of CREATE[dialect]) await db.query(sql);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("drops the email delivery table and its status type", async () => {
			expect(await dropEmailDeliveries.isApplied(db.query, dialect)).toBe(
				false,
			);
			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [dropEmailDeliveries],
						schemaTables: new Set(["customers"]),
						rerun: "npx @senly/cli migrate",
					},
					"after_diff",
				),
			).toEqual([dropEmailDeliveries.id]);
			expect(await dropEmailDeliveries.isApplied(db.query, dialect)).toBe(true);
		}, 300_000);
	},
);
