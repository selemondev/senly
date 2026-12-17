import { randomUUID } from "node:crypto";

import type { TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getAdapterOperations } from "@/core/db/hooks";
import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import {
	assertInvariants,
	type InvoiceRow,
	vatBasisStamped,
	vatConservationAccrual,
	vatConservationCash,
} from "@/core/invariants";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import {
	invoiceVatBasisClearDrafts,
	invoiceVatBasisColumn,
} from "../../src/migrations/steps/2026-11-25-01-invoice-vat-basis";

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const withoutVatBasis = (table: TableIR): TableIR => {
	if (table.name !== "invoices") return table;
	return {
		...table,
		columns: Object.fromEntries(
			Object.entries(table.columns).filter(
				([, col]) => col.name !== "vat_basis",
			),
		),
	};
};

const beforeSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: Object.fromEntries(
		Object.entries(current).map(([key, builder]) => [
			key,
			"$ir" in builder ? withoutVatBasis(builder.$ir()) : builder,
		]),
	),
	plugins: [],
});

const schemaTables = new Set(beforeSchema.tables.map((table) => table.name));
const STEPS = [invoiceVatBasisColumn, invoiceVatBasisClearDrafts] as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"invoice vat_basis migration steps on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, beforeSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("adds vat_basis with default 'cash', drops the default, and clears drafts in after_diff", async () => {
			const customerId = randomUUID();
			await db.insert("customers", {
				id: customerId,
				email: `vat-mig-${customerId.slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				phone_number: "+254700100001",
			});

			const finalizedAt = new Date("2026-11-20T10:00:00Z");
			const openId = randomUUID();
			const paidId = randomUUID();
			const uncollectibleId = randomUUID();
			const voidFinalizedId = randomUUID();
			const draftId = randomUUID();
			const voidDraftId = randomUUID();

			const base = {
				customer_id: customerId,
				currency: "KES",
				subtotal: 129_310,
				tax: 20_690,
				discount: 0,
				total: 150_000,
				amount_paid: 0,
				amount_due: 150_000,
				collection_method: "SEND_INVOICE",
			};

			await db.insert("invoices", {
				...base,
				id: openId,
				number: "INV-MIG-001",
				status: "OPEN",
				finalized_at: finalizedAt,
			});
			await db.insert("invoices", {
				...base,
				id: paidId,
				number: "INV-MIG-002",
				status: "PAID",
				subtotal: 150_000,
				tax: 0,
				total: 150_000,
				amount_paid: 150_000,
				amount_due: 0,
				finalized_at: finalizedAt,
				paid_at: finalizedAt,
			});
			await db.insert("invoices", {
				...base,
				id: uncollectibleId,
				number: "INV-MIG-003",
				status: "UNCOLLECTIBLE",
				finalized_at: finalizedAt,
				marked_uncollectible_at: finalizedAt,
			});
			await db.insert("invoices", {
				...base,
				id: voidFinalizedId,
				number: "INV-MIG-004",
				status: "VOID",
				finalized_at: finalizedAt,
				voided_at: finalizedAt,
			});
			await db.insert("invoices", {
				...base,
				id: draftId,
				status: "DRAFT",
				finalized_at: null,
			});
			await db.insert("invoices", {
				...base,
				id: voidDraftId,
				status: "VOID",
				finalized_at: null,
				voided_at: finalizedAt,
			});

			const run = {
				query: db.query,
				dialect: db.dialect,
				steps: STEPS,
				schemaTables,
				rerun: "senly migrate",
			};

			const beforeRan = await runPendingSteps(run, "before_diff");
			expect(beforeRan).toEqual([invoiceVatBasisColumn.id]);

			const plan = await db.plan();
			expect(plan.refusals).toEqual([]);
			expect(plan.statements.map((entry) => entry.sql)).toEqual([]);
			expect(plan.upToDate).toBe(true);

			const afterRan = await runPendingSteps(run, "after_diff");
			expect(afterRan).toEqual([invoiceVatBasisClearDrafts.id]);

			const readBasis = async (id: string) =>
				(await db.select("invoices", { id }))[0]?.vat_basis ?? null;

			expect(await readBasis(openId)).toBe("cash");
			expect(await readBasis(paidId)).toBe("cash");
			expect(await readBasis(uncollectibleId)).toBe("cash");
			expect(await readBasis(voidFinalizedId)).toBe("cash");
			expect(await readBasis(draftId)).toBeNull();
			expect(await readBasis(voidDraftId)).toBeNull();

			const newDraftId = randomUUID();
			await db.insert("invoices", {
				...base,
				id: newDraftId,
				status: "DRAFT",
				finalized_at: null,
			});
			expect(await readBasis(newDraftId)).toBeNull();

			expect(await invoiceVatBasisColumn.isApplied(db.query, db.dialect)).toBe(
				true,
			);
			expect(
				await invoiceVatBasisClearDrafts.isApplied(db.query, db.dialect),
			).toBe(true);
			expect(await runPendingSteps(run, "before_diff")).toEqual([]);
			expect(await runPendingSteps(run, "after_diff")).toEqual([]);

			const invoices = await getAdapterOperations(db.adapter).findAll(
				"invoices",
			);
			const invoiceRows: InvoiceRow[] = invoices.map((row) => ({
				id: String(row.id),
				subtotal: Number(row.subtotal),
				tax: Number(row.tax),
				discount: Number(row.discount),
				total: Number(row.total),
				amountPaid: Number(row.amount_paid),
				amountCredited: Number(row.amount_credited ?? 0),
				taxCredited: Number(row.tax_credited ?? 0),
				amountDue: Number(row.amount_due),
				status: String(row.status),
				currency: String(row.currency),
				finalizedAt: row.finalized_at ?? null,
				vatBasis: row.vat_basis ?? null,
			}));
			assertInvariants({ invoices: invoiceRows, ledgerLegs: [] }, [
				vatBasisStamped,
				vatConservationCash,
				vatConservationAccrual,
			]);
		}, 120_000);
	},
);
