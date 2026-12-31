import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SenlyRuntimeEvent } from "@/core/runtime/events";
import { tunnelEventsToken } from "@/core/security/instance-key";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type {
	DomainContext,
	DomainLane,
	DomainRoute,
	DomainWriteCallables,
} from "../src/lanes/domain";
import {
	CUSTOMERS_LIMIT_DEFAULT,
	customerCreateInputSchema,
	customerUpdateInputSchema,
	DOMAIN_LANE_BASE,
	domainErrorCodeSchema,
	encodeCustomerListQuery,
} from "../src/lanes/domain/contract";
import type {
	CustomerListQueryInput,
	CustomerSummary,
} from "../src/lanes/domain/contract";
import {
	customerListQuerySchema,
	OVERVIEW_MONEY_WINDOW_MS,
	OVERVIEW_STUCK_AFTER_MS,
} from "../src/lanes/domain/contract";
import { DOMAIN_ERROR_STATUS, toDomainError } from "../src/lanes/domain/errors";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";
import { MPESA_REGISTRY } from "./support/payment-registry";
import { rejection } from "./support/rejection";

const skip = integrationUnavailableReason();

type RuntimeEvents = {
	subscribe(listener: (event: SenlyRuntimeEvent) => void): () => void;
};

const CUSTOMERS = [
	{
		email: "Ada@Example.com",
		first_name: "Ada",
		last_name: "Lovelace",
		phone_number: "+254700000001",
	},
	{
		email: "brian@example.com",
		first_name: "Brian",
		last_name: "Kernighan",
		phone_number: "+254700000002",
		external_id: "crm_brian",
	},
	{
		email: "carol@example.com",
		first_name: "Carol",
		last_name: "Shaw",
		phone_number: "+254700000003",
	},
	{
		email: "dennis@example.com",
		first_name: "Dennis",
		last_name: "Ritchie",
		phone_number: "+254700000004",
	},
	{
		email: "edsger@example.com",
		first_name: "Edsger",
		last_name: "Dijkstra",
		phone_number: "+254700000005",
	},
	{
		email: "tnjoroge@example.com",
		first_name: "Terry",
		last_name: "Njoroge",
		phone_number: "+254700000007",
	},
	{
		email: "ruth.tumbo@example.com",
		first_name: "Ruth",
		last_name: "Tumbo",
		phone_number: "+254700000008",
	},
	{
		email: "grace@example.com",
		first_name: "Grace",
		last_name: "Hopper",
		phone_number: "+254700000006",
	},
];

const routeFor = (routes: DomainRoute[], path: string, query = "") => {
	const url = new URL(
		`http://127.0.0.1${path}${query === "" ? "" : `?${query}`}`,
	);
	const match = matchDomainRoute(routes, url, "GET");
	if (!match.ok) throw new Error(`no domain route matched ${url.pathname}`);
	return { route: match.route, url };
};

describe.skipIf(skip !== null)("studio domain lane (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let lane: DomainLane;
	let routes: DomainRoute[];
	let newestFirst: string[];
	let deletedId: string;
	let ownerId: string;
	const now = new Date();

	beforeAll(async () => {
		kit = await createTestDatabase();

		const created: string[] = [];
		for (const customer of CUSTOMERS) {
			const response = await kit.internalAdapter.createCustomer(customer);
			created.push(response.id);
		}

		deletedId = created[0] ?? "";
		await kit.internalAdapter.deleteCustomer(deletedId);
		newestFirst = created.slice(1).reverse();
		ownerId = created[1] ?? "";
		const ownerUuid = ownerId.slice("cus_".length);

		const productIds: string[] = [];
		for (const [name, deleted] of [
			["Starter", false],
			["Growth", false],
			["Scale", false],
			["Retired", true],
		] as const) {
			const { rows } = await kit.pool.query<{ id: string }>(
				`insert into products
				 (id, name, normalized_name, type, images, tax, active, deleted, updated_at)
				 values (gen_random_uuid(), $1, $2, 'service', '[]'::jsonb, 0, true, $3, now())
				 returning id`,
				[name, name.toLowerCase(), deleted],
			);
			productIds.push(rows[0]?.id ?? "");
		}

		for (const [active, archived] of [
			[true, false],
			[false, false],
			[false, true],
		] as const) {
			await kit.pool.query(
				`insert into prices (currency, id, product_id, unit_amount, active, archived_at, updated_at)
				 values ('KES', gen_random_uuid(), $1, 1000, $2,
				         case when $3::boolean then now() else null end, now())`,
				[productIds[0], active, archived],
			);
		}

		for (const [code, active, deleted] of [
			["SAVE10", true, false],
			["SAVE20", false, false],
			["GONE", true, true],
		] as const) {
			await kit.pool.query(
				`insert into discounts
				 (id, code, normalized_code, value, amount_off, currency, minimum_amount, maximum_discount_amount,
				  active, deleted, updated_at)
				 values (gen_random_uuid(), $1, $1, 500, 500, 'KES', 0, 0, $2, $3, now())`,
				[code, active, deleted],
			);
		}

		for (const status of ["ACTIVE", "ACTIVE", "CANCELED"]) {
			await kit.pool.query(
				`insert into subscriptions
				 (currency, id, customer_id, status, current_period_start, current_period_end, updated_at)
				 values ('KES', gen_random_uuid(), $1, $2, now(), now() + interval '30 days', now())`,
				[ownerUuid, status],
			);
		}

		let invoiceNumber = 1000;
		for (const status of ["OPEN", "OPEN", "PAID"]) {
			invoiceNumber += 1;
			await kit.pool.query(
				`insert into invoices
				 (id, number, customer_id, status, subtotal, total, amount_due, currency, due_date, updated_at)
				 values (gen_random_uuid(), $1, $2, $3, 5000, 5000, 5000, 'KES', now() + interval '7 days', now())`,
				[`INV-${invoiceNumber}`, ownerUuid, status],
			);
		}

		for (const age of [
			"0 hours",
			"1 hours",
			"23 hours",
			"48 hours",
			"9 days",
		]) {
			await kit.pool.query(
				`insert into payment_intents
				 (id, customer_id, amount, currency, status,
				  completed_at, created_at, updated_at)
				 values (gen_random_uuid(), $1, 2500, 'KES', 'SUCCEEDED',
				         now() - $2::interval, now() - $2::interval, now())`,
				[ownerUuid, age],
			);
		}

		const { rows: endpointRows } = await kit.pool.query<{ id: string }>(
			`insert into webhook_endpoints
			 (id, url, enabled_events, api_version, secret_sealed, updated_at)
			 values (gen_random_uuid(), 'https://example.com/hook', '["customer.created"]'::jsonb, '2026-11-26', 'sealed-for-test', now())
			 returning id`,
		);
		const { rows: eventRows } = await kit.pool.query<{ id: string }>(
			`insert into events
			 (id, type, data, api_version, idempotency_key)
			 values (gen_random_uuid(), 'customer.created', '{}'::jsonb, '2026-11-26', 'seed-1')
			 returning id`,
		);

		for (const [status, age] of [
			["FAILED", "2 hours"],
			["FAILED", "20 hours"],
			["FAILED", "72 hours"],
			["SUCCEEDED", "3 hours"],
		] as const) {
			await kit.pool.query(
				`insert into webhook_deliveries
				 (id, endpoint_id, event_id, url, payload, status, created_at, updated_at)
				 values (gen_random_uuid(), $1, $2, 'https://example.com/hook', '{}'::jsonb, $3,
				         now() - $4::interval, now())`,
				[endpointRows[0]?.id, eventRows[0]?.id, status, age],
			);
		}

		lane = createDomainLane({
			ctxPromise: Promise.resolve({
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: MPESA_REGISTRY,
			}),
			api: null,
			now: () => now,
		});
		routes = domainRoutes(lane);
	}, 180_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	it("counts the seeded rows, excluding deleted rows and the 24h window", async () => {
		const overview = await lane.overview();

		expect(overview.counters).toEqual({
			customers: 7,
			products: 3,
			prices: 2,
			discounts: 2,
			activeSubscriptions: 2,
			openInvoices: 2,
			paymentIntents24h: 3,
			failedWebhooks24h: 2,
		});
		expect(overview.generatedAt).toBe(now.toISOString());
	});

	it("totals money per currency for the 30-day window and the stuck checks", async () => {
		expect(await lane.money()).toEqual({
			since: new Date(now.getTime() - OVERVIEW_MONEY_WINDOW_MS).toISOString(),
			stuckBefore: new Date(
				now.getTime() - OVERVIEW_STUCK_AFTER_MS,
			).toISOString(),
			received: [{ currency: "KES", amount: 12_500, count: 5 }],
			refunded: [],
			stuck: [
				"unfinished_payment_intents",
				"payment_intents_to_reconcile",
				"unmatched_receipts",
				"pending_payouts",
				"failed_payouts",
				"past_due_invoices",
			].map((kind) => ({ kind, count: 0, capped: false, totals: [] })),
		});
	});

	it("counts one list's unfiltered rows, excluding deleted rows", async () => {
		const totalOf = async (resource: string) => {
			const count = routeFor(
				routes,
				`${DOMAIN_LANE_BASE}/counts`,
				`resource=${resource}`,
			);
			return count.route.handle(count.url);
		};

		expect(await totalOf("invoices")).toEqual({
			status: 200,
			body: { resource: "invoices", total: 3 },
		});
		expect(await totalOf("promotion_codes")).toEqual({
			status: 200,
			body: { resource: "promotion_codes", total: 2 },
		});
		expect(await totalOf("webhook_endpoints")).toEqual({
			status: 200,
			body: { resource: "webhook_endpoints", total: 1 },
		});
		expect((await totalOf("customers")).status).toBe(400);
	});

	it("lists customers newest first, honouring the page size", async () => {
		const page = await lane.listCustomers(
			customerListQuerySchema.parse({ limit: 2 }),
		);

		expect(page.data.map((customer) => customer.id)).toEqual(
			newestFirst.slice(0, 2),
		);
		expect(page.hasMore).toBe(true);
		expect(page.data.map((customer) => customer.id)).not.toContain(deletedId);

		const grace = page.data[0];
		expect(grace).toMatchObject({
			email: "grace@example.com",
			firstName: "Grace",
			lastName: "Hopper",
			phoneNumber: "+254700000006",
			externalId: null,
		});
		expect(grace?.createdAt).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
		);
	});

	const walk = async (
		read: (
			page: Partial<CustomerListQueryInput>,
		) => Promise<{ data: Array<{ id: string }>; hasMore: boolean }>,
	) => {
		const forward = [await read({ limit: 2 })];
		for (let step = 0; step < 10; step += 1) {
			const current = forward[forward.length - 1];
			if (current === undefined || !current.hasMore) break;
			forward.push(
				await read({ limit: 2, startingAfter: current.data.at(-1)?.id }),
			);
		}
		const backward = [];
		let cursor = forward[forward.length - 1]?.data[0]?.id;
		for (let step = 0; step < forward.length - 1; step += 1) {
			const page = await read({ limit: 2, endingBefore: cursor });
			backward.push(page);
			cursor = page.data[0]?.id;
		}
		return { forward, backward };
	};

	const ids = (page: { data: Array<{ id: string }> }): string[] =>
		page.data.map((row) => row.id);

	it("pages forward with starting_after and back with ending_before", async () => {
		const { forward, backward } = await walk((page) =>
			lane.listCustomers(customerListQuerySchema.parse(page)),
		);

		expect(forward.flatMap(ids)).toEqual(newestFirst);
		expect(forward.map((page) => page.hasMore)).toEqual([
			true,
			true,
			true,
			false,
		]);
		expect(forward[3]?.data).toHaveLength(1);

		expect(backward.map(ids)).toEqual(forward.slice(0, -1).reverse().map(ids));
		expect(backward.map((page) => page.hasMore)).toEqual([true, true, false]);
	});

	it("reports hasMore exactly at the page boundary", async () => {
		const exact = await lane.listCustomers(
			customerListQuerySchema.parse({ limit: 7 }),
		);
		const short = await lane.listCustomers(
			customerListQuerySchema.parse({ limit: 6 }),
		);

		expect(exact.data).toHaveLength(7);
		expect(exact.hasMore).toBe(false);
		expect(short.data).toHaveLength(6);
		expect(short.hasMore).toBe(true);
	});

	const search = (term: string, page: Partial<CustomerListQueryInput> = {}) =>
		lane.listCustomers(
			customerListQuerySchema.parse({ ...page, search: term }),
		);

	it("matches a term inside a name, whatever case it is typed in", async () => {
		const lower = await search("terry");
		expect(lower.data.map((customer) => customer.email)).toEqual([
			"tnjoroge@example.com",
		]);
		expect(lower.hasMore).toBe(false);

		const upper = await search("TERRY");
		expect(upper.data).toEqual(lower.data);

		expect(
			(await search("tumbo")).data.map((customer) => customer.firstName),
		).toEqual(["Ruth"]);
	});

	it("matches a fragment of an email", async () => {
		const byEmail = await search("njoroge@exam");
		expect(byEmail.data.map((customer) => customer.firstName)).toEqual([
			"Terry",
		]);
	});

	it("matches a phone number typed with or without its leading +", async () => {
		const dialled = await search("+254700000007");
		const bare = await search("254700000007");

		expect(dialled.data.map((customer) => customer.firstName)).toEqual([
			"Terry",
		]);
		expect(bare.data).toEqual(dialled.data);

		expect(
			(await search("70000000")).data.map((customer) => customer.firstName),
		).toHaveLength(7);
	});

	it("never surfaces a soft-deleted customer the term matches", async () => {
		expect(await search("lovelace")).toEqual({ data: [], hasMore: false });
		expect(await search("ada@example.com")).toEqual({
			data: [],
			hasMore: false,
		});
	});

	it("answers an empty page for a term nobody matches", async () => {
		expect(await search("zzzzz")).toEqual({ data: [], hasMore: false });
	});

	it("pages a searched result set exactly like an unsearched one", async () => {
		const { forward, backward } = await walk((page) =>
			search("example.com", page),
		);

		expect(forward.flatMap(ids)).toEqual(newestFirst);
		expect(forward.map((page) => page.hasMore)).toEqual([
			true,
			true,
			true,
			false,
		]);
		expect(forward[3]?.data).toHaveLength(1);
		expect(backward.map(ids)).toEqual(forward.slice(0, -1).reverse().map(ids));
		expect(backward.map((page) => page.hasMore)).toEqual([true, true, false]);
	});

	it("reads a customer with its subscriptions, intents and invoices", async () => {
		const detail = await lane.getCustomer(ownerId);

		expect(detail.customer.id).toBe(ownerId);
		expect(detail.customer.email).toBe("brian@example.com");
		expect(detail.customer.externalId).toBe("crm_brian");
		expect(detail.customer.metadata).toEqual({});

		expect(detail.subscriptions.map((s) => s.status).sort()).toEqual([
			"ACTIVE",
			"ACTIVE",
			"CANCELED",
		]);
		const subscription = detail.subscriptions[0];
		expect(subscription?.cancelAtPeriodEnd).toBe(false);
		expect(subscription?.canceledAt).toBeNull();
		expect(subscription?.collectionMethod).toBe("SEND_INVOICE");
		expect(
			new Date(subscription?.currentPeriodEnd ?? "").getTime(),
		).toBeGreaterThan(
			new Date(subscription?.currentPeriodStart ?? "").getTime(),
		);

		expect(detail.paymentIntents).toHaveLength(5);
		expect(detail.paymentIntents[0]).toMatchObject({
			status: "SUCCEEDED",
			amount: 2500,
			currency: "KES",
		});

		expect(detail.invoices.map((invoice) => invoice.status).sort()).toEqual([
			"OPEN",
			"OPEN",
			"PAID",
		]);
		expect(detail.invoices[0]).toMatchObject({
			total: 5000,
			amountDue: 5000,
			currency: "KES",
		});
		expect(detail.invoices[0]?.number).toMatch(/^INV-100[123]$/);
		expect(detail.invoices[0]?.dueDate).toMatch(/Z$/);

		expect(JSON.parse(JSON.stringify(detail))).toEqual(detail);
	});

	it("rejects an unknown or soft-deleted customer", async () => {
		const unknown = await rejection(() =>
			lane.getCustomer("cus_0199a0a0-0000-7000-8000-000000000000"),
		);
		expect(unknown.code).toBe("unknown_customer");

		expect((await rejection(() => lane.getCustomer(deletedId))).code).toBe(
			"unknown_customer",
		);
	});

	it("names a malformed id as unknown, and never echoes the driver", async () => {
		for (const malformed of ["garbage", "cus_zzz", "40010000-0000-4000"]) {
			const failure = await rejection(() => lane.getCustomer(malformed));
			expect(failure.code).toBe("unknown_customer");
			expect(failure.message).not.toMatch(/select/i);
		}

		const badCursor = await rejection(() =>
			lane.listCustomers({ startingAfter: "oops" }),
		);
		expect(badCursor.code).toBe("invalid_query");
		expect(badCursor.message).not.toMatch(/select/i);
	});

	it("rejects ambiguous or malformed balance requests before accessing the SDK", async () => {
		const url = new URL(
			"http://127.0.0.1" + DOMAIN_LANE_BASE + "/payouts/balance",
		);
		const post = matchDomainRoute(routes, url, "POST");
		if (!post.ok) throw new Error("missing balance route");
		for (const body of [
			null,
			{ app: 12 },
			{ app: "unknown" },
			{ ap: "primary" },
		])
			expect((await post.route.handle(url, body)).status).toBe(400);
		url.search = "?app=primary";
		expect((await post.route.handle(url, { app: "b2c" })).status).toBe(400);
		url.search = "?app=b2c&app=primary";
		const get = matchDomainRoute(routes, url, "GET");
		if (!get.ok) throw new Error("missing balance route");
		expect((await get.route.handle(url)).status).toBe(400);
	});
	it("answers every route with its own status code", async () => {
		const overview = routeFor(routes, `${DOMAIN_LANE_BASE}/overview`);
		expect(await overview.route.handle(overview.url)).toMatchObject({
			status: 200,
		});

		const list = routeFor(
			routes,
			`${DOMAIN_LANE_BASE}/customers`,
			encodeCustomerListQuery({ limit: 2 } satisfies CustomerListQueryInput),
		);
		const listed = await list.route.handle(list.url);
		expect(listed.status).toBe(200);
		expect(listed.body).toMatchObject({ hasMore: true });

		const searched = routeFor(
			routes,
			`${DOMAIN_LANE_BASE}/customers`,
			encodeCustomerListQuery({
				search: "TERRY",
			} satisfies CustomerListQueryInput),
		);
		const found = await searched.route.handle(searched.url);
		expect(found.status).toBe(200);
		expect(found.body).toMatchObject({
			data: [{ firstName: "Terry" }],
			hasMore: false,
		});

		const blank = routeFor(
			routes,
			`${DOMAIN_LANE_BASE}/customers`,
			"search=%20%20",
		);
		expect((await blank.route.handle(blank.url)).status).toBe(400);

		const bad = routeFor(routes, `${DOMAIN_LANE_BASE}/customers`, "limit=500");
		expect(await bad.route.handle(bad.url)).toEqual({
			status: 400,
			body: {
				code: "invalid_query",
				message: expect.stringContaining("limit"),
			},
		});

		const junk = routeFor(routes, `${DOMAIN_LANE_BASE}/customers`, "limit=abc");
		expect((await junk.route.handle(junk.url)).status).toBe(400);

		const detail = routeFor(routes, `${DOMAIN_LANE_BASE}/customers/${ownerId}`);
		expect(await detail.route.handle(detail.url)).toMatchObject({
			status: 200,
		});

		const missing = routeFor(
			routes,
			`${DOMAIN_LANE_BASE}/customers/cus_0199a0a0-0000-7000-8000-000000000000`,
		);
		expect(await missing.route.handle(missing.url)).toEqual({
			status: 404,
			body: { code: "unknown_customer", message: expect.any(String) },
		});

		expect(
			matchDomainRoute(
				routes,
				new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/a/b`),
				"GET",
			),
		).toEqual({ ok: false, reason: "unknown_route" });
		expect(
			matchDomainRoute(
				routes,
				new URL("http://127.0.0.1/api/studio/other"),
				"GET",
			),
		).toEqual({ ok: false, reason: "unknown_route" });
	});

	it("defaults the page size to the contract's default", async () => {
		const page = await lane.listCustomers(customerListQuerySchema.parse({}));
		expect(CUSTOMERS_LIMIT_DEFAULT).toBeGreaterThan(newestFirst.length);
		expect(page.data).toHaveLength(newestFirst.length);
		expect(page.hasMore).toBe(false);
	});
});

describe("studio domain lane without a booted context", () => {
	it("degrades to domain_unavailable instead of crashing the connector", async () => {
		const lane = createDomainLane({
			ctxPromise: Promise.reject(
				new Error("senly failed to boot: no database\nat someFrame"),
			),
			api: null,
		});

		const overview = await rejection(() => lane.overview());
		expect(overview.code).toBe("domain_unavailable");
		expect(overview.message).toContain("senly failed to boot: no database");
		expect(overview.message).not.toContain("someFrame");

		expect(
			(
				await rejection(() =>
					lane.listCustomers(customerListQuerySchema.parse({})),
				)
			).code,
		).toBe("domain_unavailable");
		expect((await rejection(() => lane.getCustomer("cus_x"))).code).toBe(
			"domain_unavailable",
		);

		const routes = domainRoutes(lane);
		const url = new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/overview`);
		const match = matchDomainRoute(routes, url, "GET");
		expect(match.ok && (await match.route.handle(url))).toMatchObject({
			status: 501,
			body: { code: "domain_unavailable" },
		});
	});
});

describe("domain lane write contract", () => {
	it("takes its idea of a valid customer from the sdk's own schema", () => {
		expect(
			customerCreateInputSchema.safeParse({
				email: "ada@example.com",
				first_name: "Ada",
				phone_number: "0700000001",
			}).success,
		).toBe(false);

		expect(
			customerCreateInputSchema.safeParse({
				email: "ada@example.com",
				first_name: "Ada",
				phone_number: "+254700000001",
			}).success,
		).toBe(true);

		expect(
			customerCreateInputSchema.parse({
				id: "01923f3a-7c2e-7000-8000-000000000001",
				email: "ada@example.com",
				first_name: "Ada",
			}),
		).not.toHaveProperty("id");
	});

	it("refuses an update that changes nothing", () => {
		expect(customerUpdateInputSchema.safeParse({}).success).toBe(false);
		expect(
			customerUpdateInputSchema.safeParse({ email: "new@example.com" }).success,
		).toBe(true);
	});
});

describe("domain lane write failures", () => {
	const apiError = (statusCode: number, message: string): Error =>
		Object.assign(new Error(message), { statusCode });

	const wrapped = (cause: Error): Error =>
		Object.assign(new Error(cause.message), {
			name: "ENDPOINT_ERROR",
			cause,
		});

	it("passes the api's own verdict through as a code the form can act on", () => {
		expect(
			toDomainError(
				wrapped(apiError(404, "No customer found with id: 'cus_x'")),
				"write_failed",
			).code,
		).toBe("unknown_customer");

		const conflict = toDomainError(
			wrapped(apiError(409, "Customer with this phone number already exists")),
			"write_failed",
		);
		expect(conflict.code).toBe("invalid_input");
		expect(conflict.message).toBe(
			"Customer with this phone number already exists",
		);

		expect(
			toDomainError(
				apiError(400, "[body.email] Enter a valid email address"),
				"write_failed",
			).code,
		).toBe("invalid_input");
	});

	it("never lets a failed write describe itself on the wire", () => {
		const failure = toDomainError(
			new Error(
				'insert into "customers" ("id","email") values ($1,$2) — null value in column "first_name"\n    at Parser.parseErrorMessage',
			),
			"write_failed",
		);
		expect(failure.code).toBe("write_failed");
		expect(failure.message).not.toMatch(/insert into/i);
		expect(failure.message).not.toMatch(/Parser/);
	});

	it("does not report a rate-limited callable as a verdict on the payload", () => {
		const limited = Object.assign(
			apiError(429, "Rate limit exceeded. Maximum 200 requests per minute."),
			{ code: "RATE_LIMIT_EXCEEDED" },
		);

		const failure = toDomainError(limited, "write_failed");
		expect(failure.code).toBe("write_failed");
		expect(DOMAIN_ERROR_STATUS[failure.code]).toBe(500);
		expect(failure.message).toMatch(/try again/i);
		expect(failure.message).not.toMatch(/rate limit|maximum|requests per/i);

		expect(toDomainError(wrapped(limited), "write_failed").code).toBe(
			"write_failed",
		);
	});

	it("answers a constraint violation the way the http router does", () => {
		const duplicate = Object.assign(new Error("ENDPOINT_ERROR"), {
			cause: Object.assign(
				new Error('Failed query: insert into "customers" ...'),
				{
					cause: Object.assign(
						new Error(
							'duplicate key value violates unique constraint "customer_phone_number_idx"',
						),
						{
							code: "23505",
							table: "customers",
							detail: "Key (phone_number)=(+254700000001) already exists.",
						},
					),
				},
			),
		});

		const failure = toDomainError(duplicate, "write_failed");
		expect(failure.code).toBe("invalid_input");
		expect(failure.message).toBe(
			"Customer with this phone number already exists",
		);
		expect(failure.message).not.toMatch(
			/insert into|customer_phone_number_idx/i,
		);
	});

	it("still reports a read against a dead context as unavailable", () => {
		expect(toDomainError(new Error("connection refused")).code).toBe(
			"domain_unavailable",
		);
		expect(toDomainError(new Error("Customer not found")).code).toBe(
			"unknown_customer",
		);
	});

	it("answers every error code with exactly one status", () => {
		expect(DOMAIN_ERROR_STATUS.read_only).toBe(403);
		expect(DOMAIN_ERROR_STATUS.invalid_input).toBe(400);
		expect(DOMAIN_ERROR_STATUS.write_failed).toBe(500);
		for (const code of domainErrorCodeSchema.options) {
			expect(DOMAIN_ERROR_STATUS[code]).toBeGreaterThan(0);
		}
	});
});

describe("domain lane writes without an instance", () => {
	const recorder = () => {
		const calls: Array<{ op: string; context: unknown }> = [];
		const customer = {
			id: "cus_0199a0a0-0000-7000-8000-000000000001",
			email: "ada@example.com",
			phone_number: null,
			first_name: "Ada",
			last_name: null,
			external_id: null,
			created_at: 1_700_000_000,
		};
		const api: DomainWriteCallables = {
			customers: {
				create: async (context) => {
					calls.push({ op: "create", context });
					return customer;
				},
				update: async (context) => {
					calls.push({ op: "update", context });
					return customer;
				},
				delete: async (context) => {
					calls.push({ op: "delete", context });
					return { id: customer.id, object: "customer", deleted: true };
				},
			},
			webhookDeliveries: {
				replay: async () => {
					throw new Error("no delivery retry under test here");
				},
			},
			products: {
				create: async () => {
					throw new Error("no product write under test here");
				},
				update: async () => {
					throw new Error("no product write under test here");
				},
				delete: async () => {
					throw new Error("no product write under test here");
				},
				benefits: {
					attach: async () => {
						throw new Error("no benefit write under test here");
					},
					detach: async () => {
						throw new Error("no benefit write under test here");
					},
				},
			},
			prices: {
				create: async () => {
					throw new Error("no price write under test here");
				},
				update: async () => {
					throw new Error("no price write under test here");
				},
				archive: async () => {
					throw new Error("no price write under test here");
				},
				tiers: {
					create: async () => {
						throw new Error("no price write under test here");
					},
				},
			},
			discounts: {
				create: async () => {
					throw new Error("no discount write under test here");
				},
				update: async () => {
					throw new Error("no discount write under test here");
				},
				delete: async () => {
					throw new Error("no discount write under test here");
				},
			},
			invoices: {
				create: async () => {
					throw new Error("no invoice write under test here");
				},
				update: async () => {
					throw new Error("no invoice write under test here");
				},
				finalize: async () => {
					throw new Error("no invoice write under test here");
				},
				void: async () => {
					throw new Error("no invoice write under test here");
				},
				markUncollectible: async () => {
					throw new Error("no invoice write under test here");
				},
			},
			invoiceItems: {
				create: async () => {
					throw new Error("no invoice line write under test here");
				},
				retrieve: async () => {
					throw new Error("no invoice line write under test here");
				},
				update: async () => {
					throw new Error("no invoice line write under test here");
				},
				delete: async () => {
					throw new Error("no invoice line write under test here");
				},
			},
			subscriptions: {
				update: async () => {
					throw new Error("no subscription write under test here");
				},
				cancel: async () => {
					throw new Error("no subscription write under test here");
				},
				pause: async () => {
					throw new Error("no subscription write under test here");
				},
				resume: async () => {
					throw new Error("no subscription write under test here");
				},
			},
			checkout: {
				sessions: {
					create: async () => {
						throw new Error("no checkout write under test here");
					},
					expire: async () => {
						throw new Error("no checkout write under test here");
					},
				},
			},
			meters: {
				create: async () => {
					throw new Error("no meter write under test here");
				},
				update: async () => {
					throw new Error("no meter write under test here");
				},
				usage: async () => {
					throw new Error("no meter write under test here");
				},
			},
			meterEvents: {
				create: async () => {
					throw new Error("no meter write under test here");
				},
			},
			paymentMethods: {
				create: async () => {
					throw new Error("no payment method write under test here");
				},
				update: async () => {
					throw new Error("no payment method write under test here");
				},
				attach: async () => {
					throw new Error("no payment method write under test here");
				},
				detach: async () => {
					throw new Error("no payment method write under test here");
				},
				delete: async () => {
					throw new Error("no payment method write under test here");
				},
			},
			benefits: {
				create: async () => {
					throw new Error("no benefit write under test here");
				},
				update: async () => {
					throw new Error("no benefit write under test here");
				},
				delete: async () => {
					throw new Error("no benefit write under test here");
				},
			},
		};
		return { api, calls };
	};

	const laneWith = (api: DomainWriteCallables | null): DomainLane =>
		createDomainLane({
			ctxPromise: Promise.reject(new Error("no context in this test")),
			api,
		});

	it("refuses a payload the sdk's schema refuses, before the instance is touched", async () => {
		const { api, calls } = recorder();
		const failure = await rejection(() =>
			laneWith(api).createCustomer({
				email: "not-an-email",
				first_name: "Ada",
			}),
		);

		expect(failure.code).toBe("invalid_input");
		expect(failure.message).toMatch(/^email: /);
		expect(calls).toHaveLength(0);
	});

	it("names the field on an update that changes nothing", async () => {
		const { api } = recorder();
		const failure = await rejection(() =>
			laneWith(api).updateCustomer("cus_x", {}),
		);
		expect(failure.code).toBe("invalid_input");
		expect(failure.message).toMatch(/at least one field/i);
	});

	it("passes the id as a path parameter, not as a body field", async () => {
		const { api, calls } = recorder();
		const id = "cus_0199a0a0-0000-7000-8000-000000000002";
		await laneWith(api).updateCustomer(id, { last_name: "Lovelace" });
		await laneWith(api).deleteCustomer(id);

		expect(calls).toEqual([
			{
				op: "update",
				context: { params: { id }, body: { last_name: "Lovelace" } },
			},
			{ op: "delete", context: { params: { id } } },
		]);
	});

	it("degrades to domain_unavailable when the instance exposes no callables", async () => {
		const failure = await rejection(() =>
			laneWith(null).createCustomer({
				email: "ada@example.com",
				first_name: "Ada",
			}),
		);
		expect(failure.code).toBe("domain_unavailable");
		expect(failure.message).toMatch(/\$api/);
	});

	it("mounts a route per write, each carrying its op", async () => {
		const routes = domainRoutes(laneWith(recorder().api));
		expect(
			routes
				.filter((route) => !route.op.startsWith("related."))
				.map((route) => `${route.method} ${route.path} ${route.op}`),
		).toEqual([
			`GET ${DOMAIN_LANE_BASE}/overview overview.read`,
			`GET ${DOMAIN_LANE_BASE}/money money.read`,
			`GET ${DOMAIN_LANE_BASE}/counts counts.read`,
			`GET ${DOMAIN_LANE_BASE}/facets facets.read`,
			`GET ${DOMAIN_LANE_BASE}/provider_report provider_report.get`,
			`GET ${DOMAIN_LANE_BASE}/customers customers.list`,
			`GET ${DOMAIN_LANE_BASE}/customers/:id customers.get`,
			`GET ${DOMAIN_LANE_BASE}/customers/:id/state customers.state`,
			`GET ${DOMAIN_LANE_BASE}/customers/:id/balance-transactions customers.balance_transactions.list`,
			`POST ${DOMAIN_LANE_BASE}/customers/:id/balance-transactions customers.balance_transactions.create`,
			`POST ${DOMAIN_LANE_BASE}/customers customers.create`,
			`PUT ${DOMAIN_LANE_BASE}/customers/:id customers.update`,
			`DELETE ${DOMAIN_LANE_BASE}/customers/:id customers.delete`,
			`GET ${DOMAIN_LANE_BASE}/payment-intents payment_intents.list`,
			`GET ${DOMAIN_LANE_BASE}/payment-intents/:id payment_intents.get`,
			`GET ${DOMAIN_LANE_BASE}/transactions transactions.list`,
			`GET ${DOMAIN_LANE_BASE}/transactions/:id transactions.get`,
			`GET ${DOMAIN_LANE_BASE}/receipts receipts.list`,
			`GET ${DOMAIN_LANE_BASE}/receipts/:id receipts.get`,
			`GET ${DOMAIN_LANE_BASE}/refunds/:id refunds.get`,
			`POST ${DOMAIN_LANE_BASE}/refunds refunds.create`,
			`POST ${DOMAIN_LANE_BASE}/refunds/:id/process refunds.process`,
			`POST ${DOMAIN_LANE_BASE}/refunds/:id/cancel refunds.cancel`,
			`POST ${DOMAIN_LANE_BASE}/refunds/:id/attach refunds.attach`,
			`POST ${DOMAIN_LANE_BASE}/receipts/:id/credit receipts.credit`,
			`POST ${DOMAIN_LANE_BASE}/receipts/:id/resolve receipts.resolve`,
			`POST ${DOMAIN_LANE_BASE}/receipts/:id/reassign_credit receipts.reassign_credit`,
			`GET ${DOMAIN_LANE_BASE}/search search.correlation`,
			`GET ${DOMAIN_LANE_BASE}/payment-methods payment_methods.list`,
			`GET ${DOMAIN_LANE_BASE}/payment-methods/:id payment_methods.get`,
			`POST ${DOMAIN_LANE_BASE}/payment-methods payment_methods.create`,
			`PUT ${DOMAIN_LANE_BASE}/payment-methods/:id payment_methods.update`,
			`POST ${DOMAIN_LANE_BASE}/payment-methods/:id/attach payment_methods.attach`,
			`POST ${DOMAIN_LANE_BASE}/payment-methods/:id/detach payment_methods.detach`,
			`POST ${DOMAIN_LANE_BASE}/payment-methods/:id/default payment_methods.make_default`,
			`DELETE ${DOMAIN_LANE_BASE}/payment-methods/:id payment_methods.delete`,
			`GET ${DOMAIN_LANE_BASE}/benefits benefits.list`,
			`GET ${DOMAIN_LANE_BASE}/benefits/github-repositories benefits.github_repositories`,
			`GET ${DOMAIN_LANE_BASE}/benefits/:id benefits.get`,
			`POST ${DOMAIN_LANE_BASE}/benefits benefits.create`,
			`PUT ${DOMAIN_LANE_BASE}/benefits/:id benefits.update`,
			`DELETE ${DOMAIN_LANE_BASE}/benefits/:id benefits.delete`,
			`POST ${DOMAIN_LANE_BASE}/benefits/:id/products benefits.attach_product`,
			`DELETE ${DOMAIN_LANE_BASE}/benefits/:id/products/:id benefits.detach_product`,
			`GET ${DOMAIN_LANE_BASE}/benefit-grants benefit_grants.list`,
			`GET ${DOMAIN_LANE_BASE}/benefit-grants/:id benefit_grants.get`,
			`GET ${DOMAIN_LANE_BASE}/events events.list`,
			`GET ${DOMAIN_LANE_BASE}/events/:id events.get`,
			`GET ${DOMAIN_LANE_BASE}/webhooks webhook_endpoints.list`,
			`GET ${DOMAIN_LANE_BASE}/webhooks/:id webhook_endpoints.get`,
			`POST ${DOMAIN_LANE_BASE}/webhooks/:id/enable webhook_endpoints.enable`,
			`POST ${DOMAIN_LANE_BASE}/webhooks/:id/rotate_secret webhook_endpoints.rotate_secret`,
			`GET ${DOMAIN_LANE_BASE}/webhooks/:id/secret webhook_endpoints.reveal_secret`,
			`POST ${DOMAIN_LANE_BASE}/webhooks/:id/test webhook_endpoints.send_test`,
			`GET ${DOMAIN_LANE_BASE}/webhook-deliveries webhook_deliveries.list`,
			`GET ${DOMAIN_LANE_BASE}/webhook-deliveries/:id webhook_deliveries.get`,
			`POST ${DOMAIN_LANE_BASE}/webhook-deliveries/:id/retry webhook_deliveries.retry`,
			`GET ${DOMAIN_LANE_BASE}/products products.list`,
			`GET ${DOMAIN_LANE_BASE}/products/:id products.get`,
			`POST ${DOMAIN_LANE_BASE}/products products.create`,
			`PUT ${DOMAIN_LANE_BASE}/products/:id products.update`,
			`POST ${DOMAIN_LANE_BASE}/products/:id/archive products.archive`,
			`POST ${DOMAIN_LANE_BASE}/products/:id/unarchive products.update`,
			`DELETE ${DOMAIN_LANE_BASE}/products/:id products.delete`,
			`GET ${DOMAIN_LANE_BASE}/prices prices.list`,
			`GET ${DOMAIN_LANE_BASE}/prices/:id prices.get`,
			`POST ${DOMAIN_LANE_BASE}/prices prices.create`,
			`PUT ${DOMAIN_LANE_BASE}/prices/:id prices.update`,
			`POST ${DOMAIN_LANE_BASE}/prices/:id/archive prices.archive`,
			`GET ${DOMAIN_LANE_BASE}/meters meters.list`,
			`GET ${DOMAIN_LANE_BASE}/meters/:id meters.get`,
			`POST ${DOMAIN_LANE_BASE}/meters meters.create`,
			`POST ${DOMAIN_LANE_BASE}/meters/:id meters.update`,
			`GET ${DOMAIN_LANE_BASE}/meters/:id/usage meters.usage`,
			`GET ${DOMAIN_LANE_BASE}/usage-events usage_events.list`,
			`POST ${DOMAIN_LANE_BASE}/usage-events usage_events.create`,
			`GET ${DOMAIN_LANE_BASE}/discounts discounts.list`,
			`GET ${DOMAIN_LANE_BASE}/discounts/:id discounts.get`,
			`POST ${DOMAIN_LANE_BASE}/discounts discounts.create`,
			`PUT ${DOMAIN_LANE_BASE}/discounts/:id discounts.update`,
			`DELETE ${DOMAIN_LANE_BASE}/discounts/:id discounts.delete`,
			`GET ${DOMAIN_LANE_BASE}/invoices invoices.list`,
			`GET ${DOMAIN_LANE_BASE}/invoices/:id invoices.get`,
			`GET ${DOMAIN_LANE_BASE}/invoices/:id/email-deliveries invoices.email_deliveries`,
			`POST ${DOMAIN_LANE_BASE}/invoices invoices.create`,
			`PUT ${DOMAIN_LANE_BASE}/invoices/:id invoices.update`,
			`POST ${DOMAIN_LANE_BASE}/invoices/:id/finalize invoices.finalize`,
			`POST ${DOMAIN_LANE_BASE}/invoices/:id/void invoices.void`,
			`POST ${DOMAIN_LANE_BASE}/invoices/:id/mark_uncollectible invoices.mark_uncollectible`,
			`GET ${DOMAIN_LANE_BASE}/invoices/:id/pdf invoices.pdf`,
			`POST ${DOMAIN_LANE_BASE}/invoices/:id/lines invoice_lines.create`,
			`PUT ${DOMAIN_LANE_BASE}/invoices/:id/lines/:id invoice_lines.update`,
			`DELETE ${DOMAIN_LANE_BASE}/invoices/:id/lines/:id invoice_lines.delete`,
			`GET ${DOMAIN_LANE_BASE}/credit-notes credit_notes.list`,
			`GET ${DOMAIN_LANE_BASE}/credit-notes/:id credit_notes.retrieve`,
			`POST ${DOMAIN_LANE_BASE}/credit-notes credit_notes.create`,
			`POST ${DOMAIN_LANE_BASE}/credit-notes/:id/void credit_notes.void`,
			`GET ${DOMAIN_LANE_BASE}/credit-notes/:id/pdf credit_notes.pdf`,
			`GET ${DOMAIN_LANE_BASE}/payouts/balance payouts.balance`,
			`POST ${DOMAIN_LANE_BASE}/payouts/balance payouts.request_balance`,
			`GET ${DOMAIN_LANE_BASE}/payouts payouts.list`,
			`GET ${DOMAIN_LANE_BASE}/payouts/:id payouts.retrieve`,
			`POST ${DOMAIN_LANE_BASE}/payouts payouts.create`,
			`POST ${DOMAIN_LANE_BASE}/payouts/:id/process payouts.process`,
			`POST ${DOMAIN_LANE_BASE}/payouts/:id/cancel payouts.cancel`,
			`GET ${DOMAIN_LANE_BASE}/x402-payments x402_payments.list`,
			`GET ${DOMAIN_LANE_BASE}/x402-payments/:id x402_payments.retrieve`,
			`POST ${DOMAIN_LANE_BASE}/x402-payments/:id/keep x402_payments.keep`,
			`GET ${DOMAIN_LANE_BASE}/subscriptions subscriptions.list`,
			`GET ${DOMAIN_LANE_BASE}/subscriptions/:id subscriptions.get`,
			`POST ${DOMAIN_LANE_BASE}/subscriptions/:id/cancel subscriptions.cancel`,
			`POST ${DOMAIN_LANE_BASE}/subscriptions/:id/keep subscriptions.keep`,
			`POST ${DOMAIN_LANE_BASE}/subscriptions/:id/billing-threshold subscriptions.billing_threshold`,
			`POST ${DOMAIN_LANE_BASE}/subscriptions/:id/pause subscriptions.pause`,
			`POST ${DOMAIN_LANE_BASE}/subscriptions/:id/resume subscriptions.resume`,
			`POST ${DOMAIN_LANE_BASE}/subscriptions/:id/cancel_change subscriptions.cancel_change`,
			`GET ${DOMAIN_LANE_BASE}/checkout-sessions checkout_sessions.list`,
			`GET ${DOMAIN_LANE_BASE}/checkout-sessions/:id checkout_sessions.get`,
			`POST ${DOMAIN_LANE_BASE}/checkout-sessions checkout_sessions.create`,
			`POST ${DOMAIN_LANE_BASE}/checkout-sessions/:id/expire checkout_sessions.expire`,
			`GET ${DOMAIN_LANE_BASE}/payment-links payment_links.list`,
			`GET ${DOMAIN_LANE_BASE}/test-clocks test_clocks.list`,
			`GET ${DOMAIN_LANE_BASE}/test-clocks/:id test_clocks.retrieve`,
			`POST ${DOMAIN_LANE_BASE}/test-clocks test_clocks.create`,
			`POST ${DOMAIN_LANE_BASE}/test-clocks/:id/advance test_clocks.advance`,
			`DELETE ${DOMAIN_LANE_BASE}/test-clocks/:id test_clocks.delete`,
		]);

		const list = new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers`);
		expect(matchDomainRoute(routes, list, "POST")).toMatchObject({
			ok: true,
			route: { op: "customers.create" },
		});
		expect(matchDomainRoute(routes, list, "PATCH")).toEqual({
			ok: false,
			reason: "method_not_allowed",
			allow: ["GET", "POST"],
		});
		expect(
			matchDomainRoute(
				routes,
				new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/a/b`),
				"GET",
			),
		).toEqual({ ok: false, reason: "unknown_route" });
	});

	it("answers a create route with 201 and a delete route with the deleted row", async () => {
		const routes = domainRoutes(laneWith(recorder().api));
		const url = new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers`);
		const created = matchDomainRoute(routes, url, "POST");
		if (!created.ok) throw new Error("expected the create route to match");

		expect(
			await created.route.handle(url, {
				email: "ada@example.com",
				first_name: "Ada",
			}),
		).toEqual({
			status: 201,
			body: {
				id: "cus_0199a0a0-0000-7000-8000-000000000001",
				email: "ada@example.com",
				phoneNumber: null,
				firstName: "Ada",
				lastName: null,
				externalId: null,
				createdAt: new Date(1_700_000_000 * 1000).toISOString(),
			},
		});

		const detail = new URL(
			`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/cus_0199a0a0-0000-7000-8000-000000000001`,
		);
		const removed = matchDomainRoute(routes, detail, "DELETE");
		if (!removed.ok) throw new Error("expected the delete route to match");
		expect(await removed.route.handle(detail)).toEqual({
			status: 200,
			body: {
				id: "cus_0199a0a0-0000-7000-8000-000000000001",
				deleted: true,
			},
		});
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"studio domain lane writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<
				DomainContext & { runtimeEvents: RuntimeEvents; baseURL: string }
			>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
			handler(request: Request): Promise<Response>;
		};
		let runtimeEvents: RuntimeEvents;
		let lane: DomainLane;

		const capture = () => {
			const collected: SenlyRuntimeEvent[] = [];
			const unsubscribe = runtimeEvents.subscribe((event) =>
				collected.push(event),
			);
			return {
				stop: () => {
					unsubscribe();
					return collected;
				},
			};
		};

		const trail = async (customerId: string) => {
			const rowId = customerId.replace(/^cus_/, "");
			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1`,
				[rowId],
			);
			const audit = await kit.pool.query<{ action: string }>(
				`select "action" from "audit_logs" where "object_id" = $1`,
				[rowId],
			);
			return {
				events: events.rows.map((row) => row.type).sort(),
				audit: audit.rows.map((row) => row.action).sort(),
			};
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET = "studio-writes-test-secret-012345678";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: integration harness passes a real pg Pool and ioredis client into createSenly and narrows the returned handle to the fields read by this test.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-writes-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis Redis satisfies the structural client interface expected by ioRedisAdapter across workspace type versions.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			const ctx = await senly.$context;
			runtimeEvents = ctx.runtimeEvents;
			lane = createDomainLane({
				ctxPromise: Promise.resolve(ctx),
				api: senly.$api,
			});
		}, 240_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates a customer and answers the list row", async () => {
			const created = await lane.createCustomer({
				email: "wanjiru@example.com",
				first_name: "Wanjiru",
				last_name: "Kamau",
				phone_number: "+254711000001",
			});

			expect(created).toEqual({
				id: expect.stringMatching(/^cus_[0-9a-f-]{36}$/i),
				email: "wanjiru@example.com",
				phoneNumber: "+254711000001",
				firstName: "Wanjiru",
				lastName: "Kamau",
				externalId: null,
				createdAt: expect.any(String),
			});

			const detail = await lane.getCustomer(created.id);
			expect(detail.customer.email).toBe("wanjiru@example.com");
		});

		it("updates a customer and reports the row as it now stands", async () => {
			const created = await lane.createCustomer({
				email: "otieno@example.com",
				first_name: "Otieno",
			});

			const run = capture();
			const updated = await lane.updateCustomer(created.id, {
				last_name: "Ochieng",
				external_id: "crm_otieno",
			});
			const emitted = run.stop();

			expect(updated).toMatchObject({
				id: created.id,
				lastName: "Ochieng",
				externalId: "crm_otieno",
			});

			expect((await lane.getCustomer(created.id)).customer.lastName).toBe(
				"Ochieng",
			);

			expect(emitted.map((event) => event.type)).toEqual(["customer.updated"]);
			expect(await trail(created.id)).toEqual({
				events: ["customer.created", "customer.updated"],
				audit: ["CREATE", "UPDATE"],
			});
		});

		it("deletes a customer, and the read half stops finding it", async () => {
			const created = await lane.createCustomer({
				email: "gone@example.com",
				first_name: "Gone",
			});

			const run = capture();
			const removed = await lane.deleteCustomer(created.id);
			const emitted = run.stop();
			expect(removed).toEqual({
				id: created.id,
				deleted: true,
			});

			expect((await rejection(() => lane.getCustomer(created.id))).code).toBe(
				"unknown_customer",
			);
			expect(
				(await rejection(() => lane.deleteCustomer(created.id))).code,
			).toBe("unknown_customer");

			expect(emitted.map((event) => event.type)).toEqual(["customer.deleted"]);
			expect(await trail(created.id)).toEqual({
				events: ["customer.created", "customer.deleted"],
				audit: ["CREATE", "DELETE"],
			});
		});

		it("refuses a duplicate phone number with the api's own sentence", async () => {
			await lane.createCustomer({
				email: "first@example.com",
				first_name: "First",
				phone_number: "+254700000001",
			});
			const failure = await rejection(() =>
				lane.createCustomer({
					email: "second@example.com",
					first_name: "Second",
					phone_number: "+254700000001",
				}),
			);

			expect(failure.code).toBe("invalid_input");
			expect(failure.message).toMatch(/already exists/i);
		});

		it("emits the same event from the lane as the api does over http", async () => {
			const laneRun = capture();
			const created = await lane.createCustomer({
				email: "parity-lane@example.com",
				first_name: "Parity",
			});
			const fromLane = laneRun.stop();

			const apiRun = capture();
			const mountPath = new URL((await senly.$context).baseURL).pathname;
			const response = await senly.handler(
				new Request(`http://127.0.0.1:4983${mountPath}/customers`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						authorization: `Bearer ${tunnelEventsToken("studio-writes-test-secret-012345678")}`,
					},
					body: JSON.stringify({
						email: "parity-api@example.com",
						first_name: "Parity",
					}),
				}),
			);
			const fromApi = apiRun.stop();
			expect(response.status).toBe(201);
			// SAFETY: POST /customers returned HTTP 201 with the created customer JSON containing its string id.
			const overHttp = (await response.json()) as { id: string };

			expect(fromLane.map((event) => event.type)).toEqual(["customer.created"]);
			expect(fromApi.map((event) => event.type)).toEqual(["customer.created"]);

			const keys = (event: SenlyRuntimeEvent) => {
				if (!(event.data instanceof Object)) {
					throw new Error("expected object event payload");
				}
				return Object.keys(event.data).sort();
			};
			expect(keys(fromLane[0]!)).toEqual(keys(fromApi[0]!));

			const rowIds = [created.id, overHttp.id].map((id) =>
				id.replace(/^cus_/, ""),
			);
			const events = await kit.pool.query<{
				type: string;
				object_type: string;
				api_version: string;
				has_request_id: boolean;
			}>(
				`select "type", "object_type", "api_version", "request_id" is not null as has_request_id
				   from "events"
				  where "object_id" = any($1::text[])
				  order by "created_at"`,
				[rowIds],
			);
			expect(events.rows).toHaveLength(2);
			expect(events.rows[0]).toEqual(events.rows[1]);
			expect(events.rows[0]).toMatchObject({
				type: "customer.created",
				object_type: "customer",
				has_request_id: true,
			});

			const audit = await kit.pool.query<{
				actor_type: string;
				action: string;
			}>(
				`select "actor_type", "action" from "audit_logs"
				  where "object_id" = any($1::text[])`,
				[rowIds],
			);
			expect(audit.rows).toEqual([
				{ actor_type: "API", action: "CREATE" },
				{ actor_type: "API", action: "CREATE" },
			]);
		});

		it("creates a customer over the connector's http surface", async () => {
			const token = generatePairingToken();
			const server = await bootOnFreePort((port) =>
				startStudioConnector({
					port,
					token,
					handshake: buildHandshake({
						connectorVersion: "0.0.0",
						apiVersion: "2026-11-26",
						appName: "studio-writes-test",
						nodeEnv: "development",
						readOnly: false,
						testClocks: false,
						billingTimeZone: "Africa/Nairobi",
					}),
					domain: domainRoutes(lane),
				}),
			);

			try {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}/customers`,
					{
						method: "POST",
						headers: {
							"x-studio-token": token,
							"content-type": "application/json",
						},
						body: JSON.stringify({
							email: "over-http@example.com",
							first_name: "Http",
						}),
					},
				);

				expect(response.status).toBe(201);
				// SAFETY: POST /customers on the studio connector returned HTTP 201 with a CustomerSummary JSON body.
				const created = (await response.json()) as CustomerSummary;
				expect(created).toMatchObject({
					email: "over-http@example.com",
					firstName: "Http",
				});

				expect((await lane.getCustomer(created.id)).customer.email).toBe(
					"over-http@example.com",
				);
			} finally {
				await server.stop();
			}
		});
	},
);
