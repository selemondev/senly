/**
 * Studio's subscription detail reads each subscription's items and seats, and
 * its cancel/keep/pause flows run the SDK against them, so the fixture must
 * seed rows the SDK would accept. Runs the real seed script against a
 * throwaway database.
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

type ItemRow = {
	subscription_id: string;
	item_count: number;
	quantity: number | null;
	seats: number | null;
	price_type: string | null;
	billing_interval: string | null;
	billing_interval_count: number | null;
	assigned: number;
};

describe.skipIf(skip !== null)("studio fixture subscription items", () => {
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

	it("seeds 13 items and 6 seats", async () => {
		const { rows } = await kit.pool.query<{ items: number; seats: number }>(
			`select (select count(*)::int from subscription_items) as items,
			        (select count(*)::int from subscription_seats) as seats`,
		);
		expect(rows).toEqual([{ items: 13, seats: 6 }]);
	});

	it("gives every subscription one monthly recurring plan item sized to its seats", async () => {
		const { rows } = await kit.pool.query<ItemRow>(
			`select s.id::text as subscription_id,
			        count(si.id)::int as item_count,
			        min(si.quantity) as quantity,
			        (s.metadata->>'seats')::int as seats,
			        min(p.type::text) as price_type,
			        min(p.billing_interval::text) as billing_interval,
			        min(p.billing_interval_count) as billing_interval_count,
			        (select count(*)::int from subscription_seats ss
			          where ss.subscription_item_id = min(si.id::text)::uuid
			            and ss.status = 'ASSIGNED') as assigned
			   from subscriptions s
			   left join (subscription_items si
			              join prices p on p.id = si.price_id and p.type <> 'METERED')
			     on si.subscription_id = s.id
			  group by s.id
			  order by s.id`,
		);
		expect(rows).toHaveLength(10);

		for (const row of rows) {
			const { subscription_id: id } = row;
			expect({
				id,
				items: row.item_count,
				quantity: row.quantity,
				type: row.price_type,
				interval: row.billing_interval,
				count: row.billing_interval_count,
			}).toEqual({
				id,
				items: 1,
				quantity: row.seats,
				type: "RECURRING",
				interval: "MONTH",
				count: 1,
			});
			expect({ id, overAssigned: row.assigned > (row.quantity ?? 0) }).toEqual({
				id,
				overAssigned: false,
			});
		}
		// Without assigned seats the bound above would hold on nothing.
		expect(rows.some((row) => row.assigned > 0)).toBe(true);
	});

	it("links invoice lines only to their own subscription's item at its price and quantity", async () => {
		const { rows } = await kit.pool.query<{
			linked: number;
			mismatched: number;
		}>(
			`select count(*)::int as linked,
			        count(*) filter (
			          where si.subscription_id is distinct from i.subscription_id
			             or si.price_id is distinct from l.price_id
			             or si.quantity is distinct from l.quantity
			        )::int as mismatched
			   from invoice_line_items l
			   join invoices i on i.id = l.invoice_id
			   join subscription_items si on si.id = l.subscription_item_id`,
		);
		expect(rows[0]?.mismatched).toBe(0);
		expect(rows[0]?.linked).toBeGreaterThan(0);
	});
});
