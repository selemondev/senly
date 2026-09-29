/**
 * Studio's usage pages list meters and usage events and ask the SDK for one
 * customer's usage in a period, so the fixture must seed events the SDK can
 * meter: on an active meter's event name, for a live customer resolved by
 * external id, with an integer quantity. Runs the real seed script against a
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

	it("seeds an active SUM meter with 90 events and a retired COUNT meter with none", async () => {
		const { rows } = await kit.pool.query(
			`select m.slug, m.aggregation::text as aggregation,
			        m.aggregation_property as property, m.active,
			        (select count(*)::int from usage_events e where e.name = m.event_name) as events,
			        (select count(*)::int from prices p where p.meter_id = m.id) as prices
			   from meters m order by m.id`,
		);
		expect(rows).toEqual([
			{
				slug: "api-calls",
				aggregation: "SUM",
				property: "quantity",
				active: true,
				events: 90,
				prices: 1,
			},
			{
				slug: "sms-sent",
				aggregation: "COUNT",
				property: null,
				active: false,
				events: 0,
				prices: 0,
			},
		]);
	});

	it("bills the API calls meter through one active monthly per-unit price on an active product", async () => {
		const { rows } = await kit.pool.query(
			`select pr.name as product, pr.active as product_active, p.active,
			        p.model::text as model, m.active as meter_active,
			        p.usage_aggregation = m.aggregation as aggregation_matches,
			        p.billing_interval::text as interval,
			        p.billing_interval_count as interval_count, p.unit_amount
			   from prices p
			   join products pr on pr.id = p.product_id
			   join meters m on m.id = p.meter_id
			  where p.type = 'METERED'`,
		);
		expect(rows).toEqual([
			{
				product: "Usage Credits",
				product_active: true,
				active: true,
				model: "PER_UNIT",
				meter_active: true,
				aggregation_matches: true,
				interval: "MONTH",
				interval_count: 1,
				unit_amount: 50,
			},
		]);
	});

	it("adds the metered price to three subscriptions of customers with an external id", async () => {
		const { rows } = await kit.pool.query(
			`select s.status::text as status, c.external_id, si.quantity,
			        si.meter_id = p.meter_id as meter_copied,
			        si.created_at < s.current_period_start
			          - (s.current_period_end - s.current_period_start) as before_previous_period
			   from subscription_items si
			   join prices p on p.id = si.price_id
			   join subscriptions s on s.id = si.subscription_id
			   join customers c on c.id = s.customer_id
			  where p.type = 'METERED'
			  order by s.id`,
		);
		const item = (status: string, externalId: string) => ({
			status,
			external_id: externalId,
			quantity: 1,
			meter_copied: true,
			before_previous_period: true,
		});
		expect(rows).toEqual([
			item("ACTIVE", "crm_004000"),
			item("PAST_DUE", "crm_004003"),
			item("ACTIVE", "crm_004006"),
		]);
	});

	it("sends every event for a live customer by its external id, to an active meter, with an integer quantity", async () => {
		// `quantity` is tested on its text form, so a string or fraction never
		// reaches a cast that would abort the query instead of counting it.
		const { rows } = await kit.pool.query(
			`select count(*)::int as events,
			        count(*) filter (where c.external_id is distinct from e.external_customer_id
			                            or c.deleted)::int as wrong_customer,
			        count(*) filter (where not exists (
			          select 1 from meters m where m.event_name = e.name and m.active
			        ))::int as no_active_meter,
			        count(*) filter (where jsonb_typeof(e.properties->'quantity') is distinct from 'number'
			                            or e.properties->>'quantity' !~ '^[0-9]+$')::int as bad_quantity
			   from usage_events e
			   left join customers c on c.id = e.customer_id`,
		);
		expect(rows).toEqual([
			{ events: 90, wrong_customer: 0, no_active_meter: 0, bad_quantity: 0 },
		]);
	});

	it("spreads each customer's usage over its previous and current period, before the seed clock", async () => {
		const { rows } = await kit.pool.query(
			`select e.external_customer_id as customer,
			        case when e."timestamp" >= '2026-01-05T09:00:00Z' then 'after seed clock'
			             when e."timestamp" >= s.current_period_start then 'current'
			             when e."timestamp" >= s.current_period_start
			                    - (s.current_period_end - s.current_period_start) then 'previous'
			             else 'earlier' end as period,
			        count(*)::int as events,
			        sum((e.properties->>'quantity')::int)::int as quantity
			   from usage_events e
			   join subscriptions s on s.customer_id = e.customer_id
			  group by 1, 2 order by 1, 2`,
		);
		const usage = (
			customer: string,
			period: string,
			events: number,
			quantity: number,
		) => ({ customer, period, events, quantity });
		expect(rows).toEqual([
			usage("crm_004000", "current", 12, 1494),
			usage("crm_004000", "previous", 18, 1701),
			usage("crm_004003", "current", 11, 1031),
			usage("crm_004003", "previous", 19, 2314),
			usage("crm_004006", "current", 10, 1145),
			usage("crm_004006", "previous", 20, 1990),
		]);
	});

	// The SDK meters a period by paging events on id, and every seeded table
	// numbers rows in creation order.
	it("numbers events and their idempotency keys in timestamp order", async () => {
		const { rows } = await kit.pool.query<{
			ordered: boolean | null;
			keyed: boolean | null;
		}>(
			`select bool_and(coalesce(prev_at < "timestamp", true)) as ordered,
			        bool_and(idempotency_key = format('api_call_%s', lpad((rank - 1)::text, 4, '0'))) as keyed
			   from (select "timestamp", idempotency_key,
			                lag("timestamp") over (order by id) as prev_at,
			                row_number() over (order by id) as rank
			           from usage_events) t`,
		);
		expect(rows).toEqual([{ ordered: true, keyed: true }]);
	});
});
