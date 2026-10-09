// Studio's checkout pages show sessions in every state the SDK leaves, so the fixture must seed rows the SDK would write.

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
	let seededAt: Date;

	beforeAll(async () => {
		kit = await createTestDatabase();

		seededAt = new Date();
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

	// Measured against the seed's run, not the wall clock, so the split holds however late this runs.
	it("seeds 25 sessions across every status, expiry and link case", async () => {
		const { rows } = await kit.pool.query(
			`select mode::text as mode, status::text as status, expires_at < $1 as past,
			        public_token is not null as linked, count(*)::int as total
			   from checkout_sessions group by 1, 2, 3, 4 order by 1, 2, 3, 4`,
			[seededAt],
		);
		const row = (
			mode: string,
			status: string,
			past: boolean,
			linked: boolean,
			total: number,
		) => ({ mode, status, past, linked, total });
		expect(rows).toEqual([
			row("PAYMENT", "COMPLETE", true, false, 7),
			row("PAYMENT", "COMPLETE", true, true, 8),
			row("PAYMENT", "EXPIRED", true, false, 1),
			row("PAYMENT", "EXPIRED", true, true, 1),
			row("PAYMENT", "OPEN", false, false, 2),
			row("PAYMENT", "OPEN", false, true, 3),
			row("PAYMENT", "OPEN", true, false, 1),
			row("PAYMENT", "OPEN", true, true, 1),
			row("SUBSCRIPTION", "OPEN", false, true, 1),
		]);
	});

	it("expires still-open sessions within a month of the seed run", async () => {
		const { rows } = await kit.pool.query(
			`select min(expires_at) as earliest, max(expires_at) as latest
			   from checkout_sessions where status = 'OPEN' and expires_at >= $1`,
			[seededAt],
		);
		const day = 86_400_000;
		const start = seededAt.getTime();
		expect(rows[0].earliest.getTime()).toBeGreaterThan(start + 28 * day);
		expect(rows[0].latest.getTime()).toBeLessThanOrEqual(Date.now() + 30 * day);
	});

	it("links every session to its own customer's intent, and only COMPLETE sessions to a succeeded one", async () => {
		const { rows } = await kit.pool.query(
			`select cs.status::text as status, count(*)::int as sessions,
			        count(cs.payment_intent_id)::int as with_intent,
			        count(cs.completed_at)::int as completed,
			        count(*) filter (where pi.customer_id = cs.customer_id)::int as own,
			        count(*) filter (where pi.status = 'SUCCEEDED')::int as paid
			   from checkout_sessions cs
			   left join payment_intents pi on pi.id = cs.payment_intent_id
			  group by 1 order by 1`,
		);
		const sessions = (status: string, total: number, paid: number) => ({
			status,
			sessions: total,
			with_intent: total,
			completed: paid,
			own: total,
			paid,
		});
		expect(rows).toEqual([
			sessions("COMPLETE", 15, 15),
			sessions("EXPIRED", 2, 0),
			sessions("OPEN", 8, 0),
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
				lines: 29,
				sessions: 24,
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

	// The SDK lists sessions by id descending, so ids must rise with created_at.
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
