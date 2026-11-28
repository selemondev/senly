import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { portalSessions } from "../../src/migrations/steps/2026-11-28-13-portal-sessions";
import { tableExists } from "../../src/migrations/tables";

const OLD_TABLES = ["customer_portal_sessions", "benefit_portal_sessions"];

const createOld = (dialect: "postgres" | "mysql", table: string): string =>
	dialect === "postgres"
		? `create table "${table}" ("id" uuid primary key, "customer_id" uuid not null references "customers" ("id"), "expires_at" timestamp(6) with time zone not null, "revoked_at" timestamp(6) with time zone, "created_at" timestamp(6) with time zone not null, "updated_at" timestamp(6) with time zone not null)`
		: `create table \`${table}\` (\`id\` char(36) primary key, \`customer_id\` char(36) not null, \`expires_at\` datetime(6) not null, \`revoked_at\` datetime(6), \`created_at\` datetime(6) not null, \`updated_at\` datetime(6) not null)`;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the portal session merge step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const customerId = randomUUID();
		const billingId = randomUUID();
		const revokedBillingId = randomUUID();
		const benefitsId = randomUUID();
		const at = new Date("2026-11-28T09:00:00.000Z");
		const expires = new Date("2026-11-29T09:00:00.000Z");

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			await db.insert("customers", {
				id: customerId,
				email: `portal-${customerId}@example.com`,
				first_name: "Achieng",
				created_at: at,
				updated_at: at,
			});
			for (const table of OLD_TABLES) {
				await db.query(createOld(dialect, table));
			}
			const rows = [
				["customer_portal_sessions", billingId, null],
				["customer_portal_sessions", revokedBillingId, at],
				["benefit_portal_sessions", benefitsId, null],
			] as const;
			for (const [table, id, revokedAt] of rows) {
				await db.insert(table, {
					id,
					customer_id: customerId,
					expires_at: expires,
					revoked_at: revokedAt,
					created_at: at,
					updated_at: at,
				});
			}
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("moves both tables into portal_sessions with their ids and kinds and drops them after a kill", async () => {
			expect(await portalSessions.isApplied(db.query, dialect)).toBe(false);
			const [first] = portalSessions.statements(dialect, null);
			await db.query(first!.sql);
			expect(await first!.done?.(db.query)).toBe(true);

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [portalSessions],
						schemaTables: new Set(["portal_sessions", "customers"]),
						rerun: "npx @senly/cli migrate",
					},
					"after_diff",
				),
			).toEqual([portalSessions.id]);
			expect(await portalSessions.isApplied(db.query, dialect)).toBe(true);
			for (const table of OLD_TABLES) {
				expect(await tableExists(db.query, dialect, table)).toBe(false);
			}

			const moved = await db.select("portal_sessions", {
				customer_id: customerId,
			});
			expect(
				moved
					.map((row) => ({
						id: String(row.id),
						kind: row.kind,
						revoked: row.revoked_at !== null,
					}))
					.sort((a, b) => a.id.localeCompare(b.id)),
			).toEqual(
				[
					{ id: billingId, kind: "billing", revoked: false },
					{ id: revokedBillingId, kind: "billing", revoked: true },
					{ id: benefitsId, kind: "benefits", revoked: false },
				].sort((a, b) => a.id.localeCompare(b.id)),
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
