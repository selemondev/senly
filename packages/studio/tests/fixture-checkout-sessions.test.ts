/**
 * Studio's checkout pages list and open sessions in every state the SDK leaves
 * behind, and link COMPLETE ones to the payment intent that paid them, so the
 * fixture must seed rows the SDK would write. Runs the real seed script
 * against a throwaway database.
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

describe.skipIf(skip !== null)("studio fixture checkout sessions", () => {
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

	it("seeds 12 sessions across every status, expiry and link case", async () => {
		const { rows } = await kit.pool.query(
			`select mode::text as mode, status::text as status, expires_at < now() as past,
			        public_token is not null as linked, count(*)::int as total
			   from checkout_sessions group by 1, 2, 3, 4 order by 1, 2, 3, 4`,
		);
		const row = (
			mode: string,
			status: string,
			past: boolean,
			linked: boolean,
			total: number,
		) => ({ mode, status, past, linked, total });
		expect(rows).toEqual([
			row("PAYMENT", "COMPLETE", true, false, 1),
			row("PAYMENT", "COMPLETE", true, true, 1),
			row("PAYMENT", "EXPIRED", true, false, 1),
			row("PAYMENT", "EXPIRED", true, true, 1),
			row("PAYMENT", "OPEN", false, false, 2),
			row("PAYMENT", "OPEN", false, true, 3),
			row("PAYMENT", "OPEN", true, false, 1),
			row("PAYMENT", "OPEN", true, true, 1),
			row("SUBSCRIPTION", "OPEN", false, true, 1),
		]);
	});

	it("pays every COMPLETE session, and only those, with its own customer's succeeded intent", async () => {
		const { rows } = await kit.pool.query(
			`select cs.status::text as status, count(*)::int as sessions,
			        count(cs.payment_intent_id)::int as with_intent,
			        count(cs.completed_at)::int as completed,
			        count(*) filter (where pi.status = 'SUCCEEDED'
			                           and pi.customer_id = cs.customer_id)::int as paid
			   from checkout_sessions cs
			   left join payment_intents pi on pi.id = cs.payment_intent_id
			  group by 1 order by 1`,
		);
		expect(rows).toEqual([
			{
				status: "COMPLETE",
				sessions: 2,
				with_intent: 2,
				completed: 2,
				paid: 2,
			},
			{ status: "EXPIRED", sessions: 2, with_intent: 0, completed: 0, paid: 0 },
			{ status: "OPEN", sessions: 8, with_intent: 0, completed: 0, paid: 0 },
		]);
	});

	it("bills PAYMENT sessions only on active one-time prices", async () => {
		// The left joins turn a session with no lines into a null-typed row.
		const { rows } = await kit.pool.query(
			`select cs.mode::text as mode, p.type::text as type, p.active,
			        count(l.id)::int as lines, count(distinct cs.id)::int as sessions
			   from checkout_sessions cs
			   left join checkout_session_line_items l on l.session_id = cs.id
			   left join prices p on p.id = l.price_id
			  group by 1, 2, 3 order by 1, 2, 3`,
		);
		expect(rows).toEqual([
			{
				mode: "PAYMENT",
				type: "ONE_TIME",
				active: true,
				lines: 13,
				sessions: 11,
			},
			{
				mode: "SUBSCRIPTION",
				type: "RECURRING",
				active: true,
				lines: 1,
				sessions: 1,
			},
		]);
	});

	it("copies each live customer's email onto the session", async () => {
		const { rows } = await kit.pool.query<{ wrong: number }>(
			`select count(*) filter (where cs.customer_email <> c.email or c.deleted)::int as wrong
			   from checkout_sessions cs join customers c on c.id = cs.customer_id`,
		);
		expect(rows).toEqual([{ wrong: 0 }]);
	});

	// The SDK lists sessions by id, descending, so newest-first needs ids that
	// rise with created_at.
	it("gives sessions ids in creation order", async () => {
		const { rows } = await kit.pool.query<{ ordered: boolean | null }>(
			`select bool_and(coalesce(prev_created <= created_at, true)) as ordered
			   from (select created_at, lag(created_at) over (order by id) as prev_created
			           from checkout_sessions) t`,
		);
		expect(rows).toEqual([{ ordered: true }]);
	});

	it("moves the line-item sequence past the seeded ids", async () => {
		const { rows } = await kit.pool.query<{ past: boolean | null }>(
			`select nextval(pg_get_serial_sequence('checkout_session_line_items', 'id'))
			        > (select max(id) from checkout_session_line_items) as past`,
		);
		expect(rows).toEqual([{ past: true }]);
	});
});
