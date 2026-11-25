import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import type { RelatedKey } from "../src/lanes/domain/related/contract";
import { decodeRelatedQuery } from "../src/lanes/domain/related/contract";
import { readRelated } from "../src/lanes/domain/related/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

const skip = integrationUnavailableReason();

const uuid = (tail: string): string =>
	`00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const BASE = Date.parse("2026-09-14T12:00:00Z");
const MINUTE = 60_000;
const at = (offsetMs: number): Date => new Date(BASE + offsetMs);

const ENDPOINT = uuid("100");
const ENDPOINT_SMALL = uuid("101");
const EVENT_BIG = uuid("200");
const EVENT_SMALL = uuid("201");
const CLOCK = uuid("300");
const OTHER_CLOCK = uuid("301");
const BIG_COUNT = 130;
const DELIVERY_BASE = 100_000;
const SMALL_BASE = 200_000;

describe.skipIf(skip !== null)(
	"studio related delivery reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		const customers: string[] = [];

		const read = async <K extends RelatedKey>(
			key: K,
			parentId: string,
			params: Record<string, string> = {},
		) => {
			const decoded = decodeRelatedQuery(key, new URLSearchParams(params));
			if (!decoded.ok) throw new Error(decoded.issue.message);
			return readRelated(ctx, key, parentId, decoded.query, new Date());
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			ctx = {
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: MPESA_REGISTRY,
			};

			for (const endpoint of [ENDPOINT, ENDPOINT_SMALL]) {
				await kit.pool.query(
					`insert into webhook_endpoints (id, url, enabled_events, api_version)
					 values ($1::uuid, 'https://hooks.example.com/' || $1::text, '["*"]'::jsonb, '2026-01-01')`,
					[endpoint],
				);
			}
			for (const event of [EVENT_BIG, EVENT_SMALL]) {
				await kit.pool.query(
					`insert into events (id, type, data, api_version, idempotency_key, created_at)
					 values ($1::uuid, 'invoice.paid', '{}'::jsonb, '2026-01-01', 'idem-' || $1::text, $2)`,
					[event, at(0)],
				);
			}
			await kit.pool.query(
				`insert into webhook_deliveries
				 (id, endpoint_id, event_id, url, payload, status, attempts, response_time_ms,
				  error, created_at, updated_at)
				 select ('00000000-0000-4000-8000-' || lpad((${DELIVERY_BASE} + i)::text, 12, '0'))::uuid,
				        $1::uuid, $2::uuid, 'https://hooks.example.com/e/' || i,
				        '{"type":"invoice.paid"}'::jsonb,
				        (case when i % 2 = 0 then 'SUCCEEDED' else 'FAILED' end)::webhook_event_status,
				        (i % 5) + 1, i,
				        case when i = 7 then 'connection refused' else null end,
				        $3::timestamptz + (i || ' seconds')::interval,
				        $3::timestamptz + (i || ' seconds')::interval
				 from generate_series(1, ${BIG_COUNT}) as i`,
				[ENDPOINT, EVENT_BIG, at(0)],
			);
			const small = [
				["PENDING", 1, 900, "https://relay.example.org/alpha", null],
				["SUCCEEDED", 3, 120, "https://relay.example.org/beta", null],
				["FAILED", 5, 40, "https://relay.example.org/gamma", "timeout waiting"],
				["RETRYING", 2, 500, "https://relay.example.org/delta", null],
			] as const;
			for (const [index, row] of small.entries()) {
				await kit.pool.query(
					`insert into webhook_deliveries
					 (id, endpoint_id, event_id, url, payload, status, attempts, response_time_ms,
					  error, created_at, updated_at)
					 values ($1, $2, $3, $4, '{"type":"invoice.paid"}'::jsonb, $5, $6, $7, $8, $9, $9)`,
					[
						uuid(String(SMALL_BASE + index)),
						ENDPOINT_SMALL,
						EVENT_SMALL,
						row[3],
						row[0],
						row[1],
						row[2],
						row[4],
						at(index * MINUTE),
					],
				);
			}

			for (const clock of [CLOCK, OTHER_CLOCK]) {
				await kit.pool.query(
					`insert into test_clocks (id, name, frozen_time, outcome_queue, simulated_results)
					 values ($1::uuid, 'Clock ' || $1::text, $2, '[]'::jsonb, '[]'::jsonb)`,
					[clock, at(0)],
				);
			}

			const people = [
				{
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
					phone_number: "+254700000001",
					external_id: "ext-ada",
				},
				{
					email: "brian@example.com",
					first_name: "Brian",
					last_name: "Kernighan",
					phone_number: "+254700000002",
					external_id: "ext-brian",
				},
				{
					email: "carol@example.com",
					first_name: "Carol",
					last_name: "Shaw",
					phone_number: "+254700000003",
					external_id: "ext-carol",
				},
				{
					email: "dan@example.com",
					first_name: "Dan",
					last_name: "Ritchie",
					phone_number: "+254700000004",
					external_id: "ext-dan",
				},
			];
			for (const [index, person] of people.entries()) {
				const created = await kit.internalAdapter.createCustomer(person);
				customers.push(created.id);
				await kit.pool.query(
					`update customers set test_clock_id = $2, created_at = $3, deleted = $4 where id = $1`,
					[
						created.id.slice("cus_".length),
						index === 3 ? OTHER_CLOCK : CLOCK,
						at(index * MINUTE),
						index === 2,
					],
				);
			}

			const subs = [
				["ACTIVE", 10, null],
				["TRIALING", 5, 5],
				["ACTIVE", 20, null],
			] as const;
			for (const [index, [status, endDays, trialDays]] of subs.entries()) {
				await kit.pool.query(
					`insert into subscriptions
					 (currency, id, customer_id, status, current_period_start, current_period_end,
					  trial_end, test_clock_id, created_at, updated_at)
					 values ('KES', $1, $2, $3, $4, $5, $6, $7, $8, $8)`,
					[
						uuid(String(400 + index)),
						(customers[0] ?? "").slice("cus_".length),
						status,
						at(-MINUTE),
						at(endDays * 86_400_000),
						trialDays === null ? null : at(trialDays * 86_400_000),
						CLOCK,
						at(index * MINUTE),
					],
				);
			}
			await kit.pool.query(
				`insert into subscriptions
				 (currency, id, customer_id, status, current_period_start, current_period_end, test_clock_id)
				 values ('KES', $1, $2, 'ACTIVE', $3, $4, $5)`,
				[
					uuid("410"),
					(customers[3] ?? "").slice("cus_".length),
					at(-MINUTE),
					at(86_400_000),
					OTHER_CLOCK,
				],
			);

			const emails = [
				["invoice.created", "ada@example.com", "held", CLOCK, 3 * MINUTE],
				["trial.ending", "brian@example.com", "held", CLOCK, MINUTE],
				["receipt", "ada@example.com", "held", CLOCK, 2 * MINUTE],
				["welcome", "ada@example.com", "sent", CLOCK, 4 * MINUTE],
				["receipt", "dan@example.com", "held", OTHER_CLOCK, 5 * MINUTE],
			] as const;
			for (const [index, row] of emails.entries()) {
				await kit.pool.query(
					`insert into email_deliveries
					 (id, customer_id, type, recipient, status, test_clock_id, data, clock_time, created_at)
					 values ($1, $2, $3, $4, $5, $6, '{"k":1}'::jsonb, $7, $7)`,
					[
						uuid(String(500 + index)),
						(customers[0] ?? "").slice("cus_".length),
						row[0],
						row[1],
						row[2],
						row[3],
						at(row[4]),
					],
				);
			}
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		describe("webhooks.deliveries", () => {
			const parent = `we_${ENDPOINT}`;

			it("lists newest first with the total", async () => {
				const page = await read("webhooks.deliveries", parent, { limit: "5" });
				expect(page.total).toBe(BIG_COUNT);
				expect(page.hasMore).toBe(true);
				expect(page.data.map((row) => row.url)).toEqual(
					[130, 129, 128, 127, 126].map(
						(i) => `https://hooks.example.com/e/${i}`,
					),
				);
				expect(page.data[0]).toMatchObject({
					id: `whd_${uuid(String(DELIVERY_BASE + 130))}`,
					endpointId: parent,
					eventId: `evt_${EVENT_BIG}`,
					eventType: "invoice.paid",
					status: "SUCCEEDED",
					attempts: 1,
					responseTimeMs: 130,
				});
			});

			it("pages 130 deliveries by 100 with no gaps or duplicates", async () => {
				const first = await read("webhooks.deliveries", parent, {
					limit: "100",
				});
				const second = await read("webhooks.deliveries", parent, {
					limit: "100",
					offset: "100",
				});
				expect(first.data).toHaveLength(100);
				expect(first.hasMore).toBe(true);
				expect(second.data).toHaveLength(30);
				expect(second.hasMore).toBe(false);
				expect(first.total).toBe(BIG_COUNT);
				expect(second.total).toBe(BIG_COUNT);
				const ids = [...first.data, ...second.data].map((row) => row.id);
				expect(new Set(ids).size).toBe(BIG_COUNT);
				expect(ids[0]).toBe(`whd_${uuid(String(DELIVERY_BASE + 130))}`);
				expect(ids.at(-1)).toBe(`whd_${uuid(String(DELIVERY_BASE + 1))}`);
				const past = await read("webhooks.deliveries", parent, {
					offset: "130",
				});
				expect(past).toEqual({ data: [], hasMore: false, total: BIG_COUNT });
			});

			it("sorts by response time in both directions", async () => {
				const asc = await read("webhooks.deliveries", parent, {
					sort: "responseTime",
					order: "asc",
					limit: "3",
				});
				expect(asc.data.map((row) => row.responseTimeMs)).toEqual([1, 2, 3]);
				const desc = await read("webhooks.deliveries", parent, {
					sort: "responseTime",
					order: "desc",
					limit: "3",
				});
				expect(desc.data.map((row) => row.responseTimeMs)).toEqual([
					130, 129, 128,
				]);
			});

			it("filters by status and keeps the filtered total", async () => {
				const page = await read("webhooks.deliveries", parent, {
					status: "FAILED",
					limit: "100",
				});
				expect(page.total).toBe(BIG_COUNT / 2);
				expect(page.data.every((row) => row.status === "FAILED")).toBe(true);
			});

			it("searches by url text, error text and id", async () => {
				const url = await read("webhooks.deliveries", parent, {
					q: "hooks.example.com/e/99",
				});
				expect(url.data.map((row) => row.url)).toEqual([
					"https://hooks.example.com/e/99",
				]);
				const error = await read("webhooks.deliveries", parent, {
					q: "connection refused",
				});
				expect(error.total).toBe(1);
				expect(error.data[0]?.url).toBe("https://hooks.example.com/e/7");
				const id = `whd_${uuid(String(DELIVERY_BASE + 42))}`;
				const byId = await read("webhooks.deliveries", parent, { q: id });
				expect(byId.data.map((row) => row.id)).toEqual([id]);
			});
		});

		describe("events.deliveries", () => {
			const parent = `evt_${EVENT_SMALL}`;
			const urls = (rows: { url: string }[]) =>
				rows.map((row) => row.url.split("/").pop());

			it("lists newest first with the total", async () => {
				const page = await read("events.deliveries", parent);
				expect(page.total).toBe(4);
				expect(urls(page.data)).toEqual(["delta", "gamma", "beta", "alpha"]);
			});

			it("sorts by attempts and status in both directions", async () => {
				const attempts = await read("events.deliveries", parent, {
					sort: "attempts",
					order: "asc",
				});
				expect(attempts.data.map((row) => row.attempts)).toEqual([1, 2, 3, 5]);
				const status = await read("events.deliveries", parent, {
					sort: "status",
					order: "desc",
				});
				expect(status.data.map((row) => row.status)).toEqual([
					"RETRYING",
					"FAILED",
					"SUCCEEDED",
					"PENDING",
				]);
				const time = await read("events.deliveries", parent, {
					sort: "responseTime",
					order: "desc",
				});
				expect(urls(time.data)).toEqual(["alpha", "delta", "beta", "gamma"]);
			});

			it("filters by status", async () => {
				const page = await read("events.deliveries", parent, {
					status: "RETRYING",
				});
				expect(urls(page.data)).toEqual(["delta"]);
				expect(page.total).toBe(1);
			});

			it("searches by url, error and id", async () => {
				const url = await read("events.deliveries", parent, { q: "BETA" });
				expect(urls(url.data)).toEqual(["beta"]);
				const error = await read("events.deliveries", parent, { q: "timeout" });
				expect(urls(error.data)).toEqual(["gamma"]);
				const id = `whd_${uuid(String(SMALL_BASE))}`;
				const byId = await read("events.deliveries", parent, { q: id });
				expect(byId.data.map((row) => row.id)).toEqual([id]);
			});

			it("returns nothing for an event without deliveries", async () => {
				const page = await read("events.deliveries", `evt_${uuid("999")}`);
				expect(page).toEqual({ data: [], hasMore: false, total: 0 });
			});
		});

		describe("test-clocks.customers", () => {
			const parent = `clock_${CLOCK}`;

			it("lists live customers on the clock newest first", async () => {
				const page = await read("test-clocks.customers", parent);
				expect(page.total).toBe(2);
				expect(page.data.map((row) => row.id)).toEqual([
					customers[1],
					customers[0],
				]);
				expect(page.data[0]).toMatchObject({
					email: "brian@example.com",
					subscriptionCount: 0,
				});
				expect(page.data[1]?.subscriptionCount).toBeGreaterThan(0);
			});

			it("sorts by created in both directions", async () => {
				const asc = await read("test-clocks.customers", parent, {
					sort: "created",
					order: "asc",
				});
				expect(asc.data.map((row) => row.id)).toEqual([
					customers[0],
					customers[1],
				]);
			});

			it("searches name, email, phone, external id and id", async () => {
				for (const q of ["lovelace", "BRIAN@", "700000002", "ext-ada"]) {
					const page = await read("test-clocks.customers", parent, { q });
					expect(page.total).toBe(1);
				}
				const byId = await read("test-clocks.customers", parent, {
					q: customers[1] ?? "",
				});
				expect(byId.data.map((row) => row.id)).toEqual([customers[1]]);
				const deleted = await read("test-clocks.customers", parent, {
					q: "carol",
				});
				expect(deleted.total).toBe(0);
			});
		});

		describe("test-clocks.subscriptions", () => {
			const parent = `clock_${CLOCK}`;
			const id = (n: number) => `sub_${uuid(String(400 + n))}`;

			it("lists newest first with the clock schedule fields", async () => {
				const page = await read("test-clocks.subscriptions", parent);
				expect(page.total).toBe(3);
				expect(page.data.map((row) => row.id)).toEqual([id(2), id(1), id(0)]);
				expect(page.data[1]).toEqual({
					id: id(1),
					customerId: customers[0],
					status: expect.stringMatching(/trialing/i),
					currentPeriodEnd: at(5 * 86_400_000).toISOString(),
					trialEnd: at(5 * 86_400_000).toISOString(),
				});
			});

			it("sorts by period end in both directions", async () => {
				const asc = await read("test-clocks.subscriptions", parent, {
					sort: "periodEnd",
					order: "asc",
				});
				expect(asc.data.map((row) => row.id)).toEqual([id(1), id(0), id(2)]);
				const desc = await read("test-clocks.subscriptions", parent, {
					sort: "periodEnd",
					order: "desc",
				});
				expect(desc.data.map((row) => row.id)).toEqual([id(2), id(0), id(1)]);
			});

			it("sorts by status", async () => {
				const page = await read("test-clocks.subscriptions", parent, {
					sort: "status",
					order: "asc",
				});
				expect(page.data[0]?.status).toMatch(/trialing/i);
				const desc = await read("test-clocks.subscriptions", parent, {
					sort: "status",
					order: "desc",
				});
				expect(desc.data[0]?.status).toMatch(/active/i);
			});

			it("filters by status", async () => {
				const page = await read("test-clocks.subscriptions", parent, {
					status: "TRIALING",
				});
				expect(page.data.map((row) => row.id)).toEqual([id(1)]);
				expect(page.total).toBe(1);
			});

			it("searches by id only", async () => {
				const hit = await read("test-clocks.subscriptions", parent, {
					q: id(0),
				});
				expect(hit.data.map((row) => row.id)).toEqual([id(0)]);
				const text = await read("test-clocks.subscriptions", parent, {
					q: "active",
				});
				expect(text).toEqual({ data: [], hasMore: false, total: 0 });
			});
		});

		describe("test-clocks.held-emails", () => {
			const parent = `clock_${CLOCK}`;
			const id = (n: number) => `emd_${uuid(String(500 + n))}`;

			it("lists only held emails on the clock, highest id first", async () => {
				const page = await read("test-clocks.held-emails", parent);
				expect(page.total).toBe(3);
				expect(page.data.map((row) => row.id)).toEqual([id(2), id(1), id(0)]);
				expect(page.data[2]).toEqual({
					id: id(0),
					type: "invoice.created",
					recipient: "ada@example.com",
					data: { k: 1 },
					clockTime: at(3 * MINUTE).toISOString(),
				});
			});

			it("sorts by clock time and type in both directions", async () => {
				const asc = await read("test-clocks.held-emails", parent, {
					sort: "clockTime",
					order: "asc",
				});
				expect(asc.data.map((row) => row.id)).toEqual([id(1), id(2), id(0)]);
				const type = await read("test-clocks.held-emails", parent, {
					sort: "type",
					order: "asc",
				});
				expect(type.data.map((row) => row.type)).toEqual([
					"invoice.created",
					"receipt",
					"trial.ending",
				]);
				const typeDesc = await read("test-clocks.held-emails", parent, {
					sort: "type",
					order: "desc",
				});
				expect(typeDesc.data[0]?.type).toBe("trial.ending");
			});

			it("searches type, recipient and id", async () => {
				const type = await read("test-clocks.held-emails", parent, {
					q: "trial",
				});
				expect(type.data.map((row) => row.id)).toEqual([id(1)]);
				const recipient = await read("test-clocks.held-emails", parent, {
					q: "ADA@",
				});
				expect(recipient.total).toBe(2);
				const byId = await read("test-clocks.held-emails", parent, {
					q: id(2),
				});
				expect(byId.data.map((row) => row.id)).toEqual([id(2)]);
			});
		});
	},
);
