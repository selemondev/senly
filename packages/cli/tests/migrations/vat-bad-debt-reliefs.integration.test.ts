import { randomUUID } from "node:crypto";

import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	classifyRefusal,
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { vatBadDebtReliefs } from "../../src/migrations/steps/2026-11-26-06-vat-bad-debt-reliefs";

const currentTables = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const fullSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: currentTables,
	plugins: [],
});
const schemaTables = new Set(fullSchema.tables.map((table) => table.name));
const STEPS = [vatBadDebtReliefs] as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"vat_bad_debt_reliefs migration step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(
				engine,
				schemaWithout(["vat_bad_debt_reliefs"]),
			);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("creates vat_bad_debt_reliefs via diff, records the step, enforces constraints and immutability, and plans nothing on a second migrate", async () => {
			const plan = await db.plan();
			expect(plan.upToDate).toBe(false);
			await db.apply(plan);

			const applied = await db.withConnection((query) =>
				runPendingSteps(
					{
						query,
						dialect: db.dialect,
						steps: STEPS,
						schemaTables,
						rerun: "senly migrate",
					},
					"after_diff",
				),
			);
			expect(applied).toEqual(["2026-11-26-06-vat-bad-debt-reliefs"]);

			const secondPlan = await db.plan();
			expect(secondPlan.upToDate).toBe(true);
			const secondRun = await db.withConnection((query) =>
				runPendingSteps(
					{
						query,
						dialect: db.dialect,
						steps: STEPS,
						schemaTables,
						rerun: "senly migrate",
					},
					"after_diff",
				),
			);
			expect(secondRun).toEqual([]);

			const customerId = randomUUID();
			const invoiceId = randomUUID();
			await db.insert("customers", {
				id: customerId,
				email: `relief-mig-${customerId.slice(0, 8)}@example.com`,
				first_name: "Amina",
				phone_number: "+254700300001",
			});
			await db.insert("invoices", {
				id: invoiceId,
				number: "INV-2026-0001",
				customer_id: customerId,
				currency: "KES",
				status: "UNCOLLECTIBLE",
				subtotal: 129_310,
				tax: 20_690,
				discount: 0,
				total: 150_000,
				amount_paid: 0,
				amount_due: 150_000,
				balance_applied: 0,
				amount_credited: 0,
				tax_credited: 0,
				finalized_at: new Date("2026-11-20T10:00:00Z"),
				marked_uncollectible_at: new Date("2026-11-25T10:00:00Z"),
				vat_basis: "accrual",
			});

			const reliefId = randomUUID();
			const key = `relief-${reliefId}`;
			await db.insert("vat_bad_debt_reliefs", {
				id: reliefId,
				invoice_id: invoiceId,
				currency: "KES",
				amount: 20_690,
				actor: "finance@example.com",
				note: "statutory write-off",
				idempotency_key: key,
				recorded_at: new Date("2026-11-26T10:00:00Z"),
			});

			await expect(
				db
					.insert("vat_bad_debt_reliefs", {
						id: randomUUID(),
						invoice_id: invoiceId,
						currency: "KES",
						amount: 20_690,
						actor: "finance@example.com",
						note: "dup",
						idempotency_key: key,
						recorded_at: new Date("2026-11-26T10:00:00Z"),
					})
					.catch((error) => {
						throw classifyRefusal(error).kind;
					}),
			).rejects.toBe("unique");

			await expect(
				db
					.insert("vat_bad_debt_reliefs", {
						id: randomUUID(),
						invoice_id: invoiceId,
						currency: "KES",
						amount: 0,
						actor: "finance@example.com",
						note: "zero",
						idempotency_key: `zero-${randomUUID()}`,
						recorded_at: new Date("2026-11-26T10:00:00Z"),
					})
					.catch((error) => {
						throw classifyRefusal(error).kind;
					}),
			).rejects.toBe("check");

			await expect(
				db
					.update(
						"vat_bad_debt_reliefs",
						{ note: "tampered" },
						{ id: reliefId },
					)
					.catch((error) => {
						throw classifyRefusal(error).kind;
					}),
			).rejects.toBe("guard");
		}, 120_000);
	},
);
