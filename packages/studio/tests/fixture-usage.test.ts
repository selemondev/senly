// The SDK meters only events on an active meter's name, for a live customer by external id, with an integer quantity.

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

describe.skipIf(skip !== null)("studio fixture usage", () => {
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

	it("seeds a meter per aggregation, each with usage, one retired", async () => {
		const { rows } = await kit.pool.query(
			`select m.slug, m.aggregation::text as aggregation,
			        m.aggregation_property as property, m.active,
			        (select count(*)::int from usage_events e where e.name = m.event_name) as events,
			        (select count(*)::int from prices p where p.meter_id = m.id) as prices
			   from meters m order by m.id`,
		);
		const meter = (
			slug: string,
			aggregation: string,
			property: string | null,
			active: boolean,
			events: number,
			prices: number,
		) => ({ slug, aggregation, property, active, events, prices });
		expect(rows).toEqual([
			meter("api-calls", "SUM", "quantity", true, 428, 1),
			meter("sms-sent", "COUNT", null, false, 304, 1),
			meter("ai-tokens", "SUM", "tokens", true, 385, 1),
			meter("storage", "MAX", "gb", true, 90, 1),
			meter("voice-minutes", "SUM", "seconds", true, 366, 1),
			meter("report-exports", "COUNT", null, true, 196, 1),
			meter("pos-terminals", "LAST_DURING_PERIOD", "terminals", true, 90, 1),
			meter("payout-requests", "COUNT", null, true, 136, 1),
		]);
	});

	it("bills every metered price per unit, monthly, on an active product with its meter's aggregation, archived with its meter", async () => {
		const { rows } = await kit.pool.query(
			`select count(*)::int as prices,
			        count(*) filter (where not (pr.active and p.active = m.active
			                                    and p.model = 'PER_UNIT'
			                                    and p.usage_aggregation = m.aggregation
			                                    and p.billing_interval = 'MONTH'
			                                    and p.billing_interval_count = 1))::int as wrong
			   from prices p
			   join products pr on pr.id = p.product_id
			   join meters m on m.id = p.meter_id
			  where p.type = 'METERED'`,
		);
		expect(rows).toEqual([{ prices: 8, wrong: 0 }]);
	});

	it("meters usage only for customers whose subscription carries the meter, from before their first event", async () => {
		const { rows } = await kit.pool.query(
			`select count(*)::int as events,
			        count(*) filter (where not exists (
			          select 1 from subscriptions s
			            join subscription_items si on si.subscription_id = s.id
			            join prices p on p.id = si.price_id
			           where s.customer_id = e.customer_id and si.meter_id = m.id
			             and p.meter_id = m.id and si.created_at <= e."timestamp"
			        ))::int as unbilled
			   from usage_events e join meters m on m.event_name = e.name`,
		);
		expect(rows).toEqual([{ events: 1_995, unbilled: 0 }]);
	});

	it("sends every event for a live customer by its external id, to a meter not yet retired, with an integer property", async () => {
		// The metered property is checked as text so a string or fraction doesn't abort the query at a cast.
		const { rows } = await kit.pool.query(
			`select count(*)::int as events,
			        count(*) filter (where c.external_id is distinct from e.external_customer_id
			                            or c.deleted)::int as wrong_customer,
			        count(*) filter (where not m.active and e."timestamp" >= m.updated_at)::int as inactive_meter,
			        count(*) filter (where m.aggregation_property is not null
			                           and (jsonb_typeof(e.properties->m.aggregation_property) is distinct from 'number'
			                                or e.properties->>m.aggregation_property !~ '^[0-9]+$'))::int as bad_property
			   from usage_events e
			   join meters m on m.event_name = e.name
			   left join customers c on c.id = e.customer_id`,
		);
		expect(rows).toEqual([
			{ events: 1_995, wrong_customer: 0, inactive_meter: 0, bad_property: 0 },
		]);
	});

	it("spreads usage over every day of the 30 before the seed clock, quieter at weekends", async () => {
		const { rows } = await kit.pool.query(
			`select count(distinct date_trunc('day', "timestamp"))::int as days,
			        min("timestamp") >= '2025-12-06T00:00:00Z' as from_window,
			        max("timestamp") < '2026-01-05T09:00:00Z' as before_clock,
			        avg(per_day) filter (where weekend) < avg(per_day) filter (where not weekend) as quiet_weekends
			   from (select "timestamp",
			                count(*) over (partition by date_trunc('day', "timestamp")) as per_day,
			                extract(isodow from "timestamp") >= 6 as weekend
			           from usage_events where name = 'api.call') t`,
		);
		expect(rows).toEqual([
			{ days: 30, from_window: true, before_clock: true, quiet_weekends: true },
		]);
	});

	// The SDK pages events on id, so ids must follow creation order.
	it("numbers events and their idempotency keys in timestamp order", async () => {
		const { rows } = await kit.pool.query<{
			ordered: boolean | null;
			keyed: boolean | null;
		}>(
			`select bool_and(coalesce(prev_at < "timestamp", true)) as ordered,
			        bool_and(idempotency_key = format('usage_%s', lpad((rank - 1)::text, 5, '0'))) as keyed
			   from (select "timestamp", idempotency_key,
			                lag("timestamp") over (order by id) as prev_at,
			                row_number() over (order by id) as rank
			           from usage_events) t`,
		);
		expect(rows).toEqual([{ ordered: true, keyed: true }]);
	});
});
