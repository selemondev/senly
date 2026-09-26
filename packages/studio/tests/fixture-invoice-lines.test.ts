/**
 * The studio fixture's invoices must agree with their seeded line items the
 * way the SDK computes them, or Studio's invoice detail shows totals that its
 * own lines contradict. Runs the real seed script against a throwaway
 * database.
 */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const FIXTURE_DIR = fileURLToPath(
	new URL("../../../apps/studio-fixture", import.meta.url),
);

type InvoiceTotalsRow = {
	number: string;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_paid: number;
	amount_due: number;
	line_count: number;
	line_amount: number;
	line_tax: number;
	line_discount: number;
};

type LineRow = {
	id: string;
	quantity: number;
	unit_amount: number;
	amount: number;
	discount_amount: number;
	tax_amount: number;
	product_tax: number | null;
};

describe.skipIf(skip !== null)("studio fixture invoice lines", () => {
	let kit: TestDatabase;

	beforeAll(async () => {
		kit = await createTestDatabase();

		const seeded = spawnSync("bun", ["src/seed.ts"], {
			cwd: FIXTURE_DIR,
			env: { ...process.env, DATABASE_URL: kit.connectionString },
			encoding: "utf8",
		});
		if (seeded.status !== 0) {
			throw new Error(`seed failed:\n${seeded.stderr}`);
		}
	}, 180_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	it("adds every invoice's lines up to its stored totals", async () => {
		const { rows } = await kit.pool.query<InvoiceTotalsRow>(
			`select i.number, i.subtotal, i.tax, i.discount, i.total,
			        i.amount_paid, i.amount_due,
			        count(l.id)::int as line_count,
			        coalesce(sum(l.amount), 0)::int as line_amount,
			        coalesce(sum(l.tax_amount), 0)::int as line_tax,
			        coalesce(sum(l.discount_amount), 0)::int as line_discount
			   from invoices i
			   left join invoice_line_items l on l.invoice_id = i.id
			  group by i.id
			  order by i.number`,
		);
		expect(rows.length).toBeGreaterThan(0);

		for (const invoice of rows) {
			const { number } = invoice;
			expect({ number, hasLines: invoice.line_count > 0 }).toEqual({
				number,
				hasLines: true,
			});
			expect({
				number,
				subtotal: invoice.line_amount,
				tax: invoice.line_tax,
				discount: invoice.line_discount,
			}).toEqual({
				number,
				subtotal: invoice.subtotal,
				tax: invoice.tax,
				discount: invoice.discount,
			});
			expect({ number, total: invoice.total }).toEqual({
				number,
				total: invoice.subtotal + invoice.tax - invoice.discount,
			});
			expect({ number, amountDue: invoice.amount_due }).toEqual({
				number,
				amountDue: invoice.total - invoice.amount_paid,
			});
		}
	});

	it("taxes each priced line by its product's VAT and free-text lines not at all", async () => {
		const { rows } = await kit.pool.query<LineRow>(
			`select l.id::text as id, l.quantity, l.unit_amount, l.amount,
			        l.discount_amount, l.tax_amount, p.tax as product_tax
			   from invoice_line_items l
			   left join prices pr on pr.id = l.price_id
			   left join products p on p.id = pr.product_id
			  order by l.id`,
		);

		for (const line of rows) {
			const tax =
				line.product_tax === null
					? 0
					: Math.floor(
							((line.amount - line.discount_amount) * line.product_tax) / 100,
						);
			expect({
				id: line.id,
				amount: line.amount,
				tax: line.tax_amount,
			}).toEqual({
				id: line.id,
				amount: line.quantity * line.unit_amount,
				tax,
			});
		}
		// With no taxed line the VAT rule above would pass on nothing.
		expect(rows.some((line) => line.tax_amount > 0)).toBe(true);
	});

	it("moves the line id sequence past the seeded lines", async () => {
		const { rows } = await kit.pool.query<{ past: boolean | null }>(
			`select nextval(pg_get_serial_sequence('invoice_line_items', 'id'))
			        > (select max(id) from invoice_line_items) as past`,
		);
		expect(rows).toEqual([{ past: true }]);
	});
});
