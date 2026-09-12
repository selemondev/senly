/**
 * The domain lane against real PostgreSQL.
 *
 * The lane's whole job is to agree with the SDK about what a customer is, so
 * there is nothing to learn from a stubbed adapter: the counters are real
 * `count(*)`s over real enum columns, `has_more` comes from the SDK's
 * over-fetch-by-one, and the cursors compare real uuidv7 ids. The harness
 * spins a throwaway `postgres:16-alpine`, applies the generated Senly schema,
 * and hands back the same `internalAdapter` / `adapter` pair a booted
 * `PaymentContext` carries.
 *
 * Customers are seeded through `internalAdapter.createCustomer` — the SDK's own
 * write path, which is what makes their ids time-ordered and their emails
 * normalized. The surrounding objects (products, subscriptions, invoices,
 * payment intents, webhook deliveries) are seeded with explicit SQL so each
 * counter's filter can be proven against rows that should and should not
 * match.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type { DomainLane, DomainRoute } from "../src/lanes/domain";
import {
	CUSTOMERS_LIMIT_DEFAULT,
	customerCreateInputSchema,
	customerUpdateInputSchema,
	DOMAIN_LANE_BASE,
	domainErrorCodeSchema,
	encodeCustomerListQuery,
} from "../src/lanes/domain/contract";
import type { CustomerListQueryInput } from "../src/lanes/domain/contract";
import { customerListQuerySchema } from "../src/lanes/domain/contract";
import {
	DOMAIN_ERROR_STATUS,
	StudioDomainError,
	toDomainError,
} from "../src/lanes/domain/errors";

const skip = integrationUnavailableReason();

/** Seeded newest-last: `createCustomer` mints uuidv7 ids, so ids ascend. */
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

/** Assert the lane rejected, and hand back the error for code assertions. */
const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the lane to reject, but it resolved");
};

const routeFor = (routes: DomainRoute[], path: string, query = "") => {
	const url = new URL(
		`http://127.0.0.1${path}${query === "" ? "" : `?${query}`}`,
	);
	const route = matchDomainRoute(routes, url);
	if (route === null)
		throw new Error(`no domain route matched ${url.pathname}`);
	return { route, url };
};

describe.skipIf(skip !== null)("studio domain lane (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let lane: DomainLane;
	let routes: DomainRoute[];
	/** Live customers, newest first — the order the lane lists them in. */
	let newestFirst: string[];
	/** The soft-deleted customer: invisible to both list and detail. */
	let deletedId: string;
	/** The customer every seeded subscription/invoice/intent belongs to. */
	let ownerId: string;
	/** The lane's clock, frozen so the 24h window is exactly assertable. */
	const now = new Date();

	beforeAll(async () => {
		kit = await createTestDatabase();

		const created: string[] = [];
		for (const customer of CUSTOMERS) {
			const response = await kit.internalAdapter.createCustomer(customer);
			created.push(response.id);
		}

		// The oldest customer is soft-deleted: it must vanish from the counter,
		// from the list, and from the detail route.
		deletedId = created[0] ?? "";
		await kit.internalAdapter.deleteCustomer(deletedId);
		newestFirst = created.slice(1).reverse();
		ownerId = created[1] ?? "";
		// The lane's payloads carry prefixed ids; the columns hold bare uuids.
		const ownerUuid = ownerId.slice("cus_".length);

		// Three live products and one soft-deleted one.
		for (const [name, deleted] of [
			["Starter", false],
			["Growth", false],
			["Scale", false],
			["Retired", true],
		] as const) {
			await kit.pool.query(
				`insert into products
				 (id, name, normalized_name, type, images, tax, active, deleted, updated_at)
				 values (gen_random_uuid(), $1, $2, 'service', '[]'::jsonb, 0, true, $3, now())`,
				[name, name.toLowerCase(), deleted],
			);
		}

		// Two ACTIVE subscriptions and one CANCELED.
		for (const status of ["ACTIVE", "ACTIVE", "CANCELED"]) {
			await kit.pool.query(
				`insert into subscriptions
				 (id, customer_id, status, current_period_start, current_period_end, updated_at)
				 values (gen_random_uuid(), $1, $2, now(), now() + interval '30 days', now())`,
				[ownerUuid, status],
			);
		}

		// Two OPEN invoices and one PAID.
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

		// Three payment intents inside the 24h window and two outside it.
		for (const age of [
			"0 hours",
			"1 hours",
			"23 hours",
			"48 hours",
			"9 days",
		]) {
			// A SUCCEEDED intent must carry a `completed_at`: the table's own
			// check constraint, and one more reason to seed real columns.
			await kit.pool.query(
				`insert into payment_intents
				 (id, customer_id, amount, currency, phone_number, payment_provider, status,
				  completed_at, created_at, updated_at)
				 values (gen_random_uuid(), $1, 2500, 'KES', '+254700000002', 'DARAJA', 'SUCCEEDED',
				         now() - $2::interval, now() - $2::interval, now())`,
				[ownerUuid, age],
			);
		}

		const { rows: endpointRows } = await kit.pool.query<{ id: string }>(
			`insert into webhook_endpoints
			 (id, url, enabled_events, api_version, updated_at)
			 values (gen_random_uuid(), 'https://example.com/hook', '["customer.created"]'::jsonb, '2026-08-27', now())
			 returning id`,
		);
		const { rows: eventRows } = await kit.pool.query<{ id: string }>(
			`insert into events
			 (id, type, data, api_version, idempotency_key)
			 values (gen_random_uuid(), 'customer.created', '{}'::jsonb, '2026-08-27', 'seed-1')
			 returning id`,
		);

		// Two FAILED deliveries inside the window; a third FAILED outside it and
		// a SUCCEEDED one inside prove both halves of the filter.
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
			}),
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
			// Eight created, one soft-deleted.
			customers: 7,
			// Four inserted, one soft-deleted.
			products: 3,
			// Two ACTIVE, one CANCELED.
			activeSubscriptions: 2,
			// Two OPEN, one PAID.
			openInvoices: 2,
			// Five intents, two of them older than 24h.
			paymentIntents24h: 3,
			// Three FAILED deliveries, one older than 24h; the SUCCEEDED one
			// inside the window is not a failure.
			failedWebhooks24h: 2,
		});
		expect(overview.generatedAt).toBe(now.toISOString());
	});

	it("lists customers newest first, honouring the page size", async () => {
		const page = await lane.listCustomers(
			customerListQuerySchema.parse({ limit: 2 }),
		);

		expect(page.data.map((customer) => customer.id)).toEqual(
			newestFirst.slice(0, 2),
		);
		expect(page.hasMore).toBe(true);
		// The soft-deleted customer is gone from the surface entirely.
		expect(page.data.map((customer) => customer.id)).not.toContain(deletedId);

		const grace = page.data[0];
		expect(grace).toMatchObject({
			email: "grace@example.com",
			firstName: "Grace",
			lastName: "Hopper",
			phoneNumber: "+254700000006",
			externalId: null,
		});
		// Timestamps cross the wire as ISO strings, not unix seconds.
		expect(grace?.createdAt).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
		);
	});

	it("pages forward with ending_before, and keeps starting_after's window", async () => {
		const first = await lane.listCustomers(
			customerListQuerySchema.parse({ limit: 2 }),
		);
		const second = await lane.listCustomers(
			customerListQuerySchema.parse({
				limit: 2,
				endingBefore: first.data[1]?.id,
			}),
		);
		const third = await lane.listCustomers(
			customerListQuerySchema.parse({
				limit: 2,
				endingBefore: second.data[1]?.id,
			}),
		);
		const fourth = await lane.listCustomers(
			customerListQuerySchema.parse({
				limit: 2,
				endingBefore: third.data[1]?.id,
			}),
		);

		// Seven live customers walked in pages of two: no gaps, no repeats.
		expect(
			[...first.data, ...second.data, ...third.data, ...fourth.data].map(
				(c) => c.id,
			),
		).toEqual(newestFirst);
		expect(third.hasMore).toBe(true);
		// The last page is partial, and the over-fetch says so.
		expect(fourth.data).toHaveLength(1);
		expect(fourth.hasMore).toBe(false);

		// starting_after selects rows NEWER than the cursor — but under the
		// SDK's descending sort that window is the newest rows above it, not
		// the page immediately before it. Pinned deliberately: studio forwards
		// `listCustomers`' own cursor semantics rather than inventing a second
		// pagination model for the same ids. From the last page, "one page
		// back" therefore lands on the first page.
		const back = await lane.listCustomers(
			customerListQuerySchema.parse({
				limit: 2,
				startingAfter: newestFirst[6],
			}),
		);
		expect(back.data.map((customer) => customer.id)).toEqual(
			newestFirst.slice(0, 2),
		);
		expect(back.hasMore).toBe(true);
	});

	it("reports hasMore exactly at the page boundary", async () => {
		const exact = await lane.listCustomers(
			customerListQuerySchema.parse({ limit: 7 }),
		);
		const short = await lane.listCustomers(
			customerListQuerySchema.parse({ limit: 6 }),
		);

		expect(exact.data).toHaveLength(7);
		// Seven live rows and a page of seven: nothing left over.
		expect(exact.hasMore).toBe(false);
		expect(short.data).toHaveLength(6);
		expect(short.hasMore).toBe(true);
	});

	/** Every searched read, by the name the wire and the lane share. */
	const search = (term: string, page: Partial<CustomerListQueryInput> = {}) =>
		lane.listCustomers(
			customerListQuerySchema.parse({ ...page, search: term }),
		);

	it("matches a term inside a name, whatever case it is typed in", async () => {
		// "Terry" appears in no email or phone here, so only the first-name
		// column can answer this.
		const lower = await search("terry");
		expect(lower.data.map((customer) => customer.email)).toEqual([
			"tnjoroge@example.com",
		]);
		expect(lower.hasMore).toBe(false);

		// The point of the feature: `contains` compiles to a case-SENSITIVE
		// LIKE, so an upper-cased term finding the same stored "Terry" is the
		// thing that proves the fold works rather than the column's case.
		const upper = await search("TERRY");
		expect(upper.data).toEqual(lower.data);

		// A surname the reader only half remembers.
		expect(
			(await search("tumbo")).data.map((customer) => customer.firstName),
		).toEqual(["Ruth"]);
	});

	it("matches a fragment of an email", async () => {
		// This substring exists only in the email column: no name contains it.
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

		// A partial number, which the exact filter this replaced could never
		// answer.
		expect(
			(await search("70000000")).data.map((customer) => customer.firstName),
		).toHaveLength(7);
	});

	it("never surfaces a soft-deleted customer the term matches", async () => {
		// Ada Lovelace is soft-deleted, and her name and address still sit in
		// the table. The soft-delete filter is AND-connected while the four
		// column matches are OR-connected: if the adapter folded them into one
		// flat disjunction, this term would resurrect her.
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
		// Every live customer's email is at example.com, so this term selects
		// the same seven rows the unsearched list walks — which is what makes
		// the two pagers directly comparable.
		const term = "example.com";
		const pages = [];
		let cursor: string | undefined;
		for (let step = 0; step < 4; step += 1) {
			const page = await search(term, { limit: 2, endingBefore: cursor });
			pages.push(page);
			cursor = page.data[page.data.length - 1]?.id;
		}

		expect(pages.flatMap((page) => page.data).map((c) => c.id)).toEqual(
			newestFirst,
		);
		expect(pages.map((page) => page.hasMore)).toEqual([
			true,
			true,
			true,
			false,
		]);
		expect(pages[3]?.data).toHaveLength(1);

		// And starting_after keeps the SDK's window: newer than the cursor,
		// newest first — the first page, not the previous one.
		const back = await search(term, {
			limit: 2,
			startingAfter: newestFirst[6],
		});
		expect(back.data.map((customer) => customer.id)).toEqual(
			newestFirst.slice(0, 2),
		);
		expect(back.hasMore).toBe(true);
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
		expect(subscription?.collectionMethod).toBe("CHARGE_AUTOMATICALLY");
		expect(
			new Date(subscription?.currentPeriodEnd ?? "").getTime(),
		).toBeGreaterThan(
			new Date(subscription?.currentPeriodStart ?? "").getTime(),
		);

		// All five intents: the detail lists a customer's history, it does not
		// apply the overview's 24h window.
		expect(detail.paymentIntents).toHaveLength(5);
		expect(detail.paymentIntents[0]).toMatchObject({
			status: "SUCCEEDED",
			provider: "DARAJA",
			// Minor units, integer, with its currency alongside.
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

		// The whole payload is JSON-safe as-is: no Dates, no bigints.
		expect(JSON.parse(JSON.stringify(detail))).toEqual(detail);
	});

	it("rejects an unknown or soft-deleted customer", async () => {
		const unknown = await rejection(() =>
			lane.getCustomer("cus_0199a0a0-0000-7000-8000-000000000000"),
		);
		expect(unknown.code).toBe("unknown_customer");

		// A soft-deleted customer is unknown to the domain, not merely empty.
		expect((await rejection(() => lane.getCustomer(deletedId))).code).toBe(
			"unknown_customer",
		);
	});

	it("names a malformed id as unknown, and never echoes the driver", async () => {
		// A mistyped id or stale bookmark is a caller error. Reaching the uuid
		// comparison instead would come back as `domain_unavailable`, which
		// tells the reader their instance never booted.
		for (const malformed of ["garbage", "cus_zzz", "40010000-0000-4000"]) {
			const failure = await rejection(() => lane.getCustomer(malformed));
			expect(failure.code).toBe("unknown_customer");
			expect(failure.message).not.toMatch(/select/i);
		}

		// Cursors are the same shape, and are rejected before the read.
		const badCursor = await rejection(() =>
			lane.listCustomers({ startingAfter: "oops" }),
		);
		expect(badCursor.code).toBe("invalid_query");
		expect(badCursor.message).not.toMatch(/select/i);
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

		// The term survives the round trip through the query string, which is
		// the only thing that makes a searched list shareable as a link.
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

		// A blank term is a malformed link, not "everybody".
		const blank = routeFor(
			routes,
			`${DOMAIN_LANE_BASE}/customers`,
			"search=%20%20",
		);
		expect((await blank.route.handle(blank.url)).status).toBe(400);

		// A limit past the contract's maximum is the caller's mistake.
		const bad = routeFor(routes, `${DOMAIN_LANE_BASE}/customers`, "limit=500");
		expect(await bad.route.handle(bad.url)).toEqual({
			status: 400,
			body: {
				code: "invalid_query",
				message: expect.stringContaining("limit"),
			},
		});

		// So is an unparseable one, rather than silently using the default.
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

		// Nothing beyond the lane's three urls is claimed by the table.
		expect(
			matchDomainRoute(
				routes,
				new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/a/b`),
			),
		).toBeNull();
		expect(
			matchDomainRoute(routes, new URL("http://127.0.0.1/api/studio/other")),
		).toBeNull();
	});

	it("defaults the page size to the contract's default", async () => {
		const page = await lane.listCustomers(customerListQuerySchema.parse({}));
		expect(CUSTOMERS_LIMIT_DEFAULT).toBeGreaterThan(newestFirst.length);
		// Fewer rows than the default page: the SDK still says there is no more.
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
		});

		const overview = await rejection(() => lane.overview());
		expect(overview.code).toBe("domain_unavailable");
		expect(overview.message).toContain("senly failed to boot: no database");
		// Only the first line: no stack reaches the wire.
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

		// And the routes answer it as a server-side limitation, not a 4xx.
		const routes = domainRoutes(lane);
		const url = new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/overview`);
		const route = matchDomainRoute(routes, url);
		expect(await route?.handle(url)).toMatchObject({
			status: 501,
			body: { code: "domain_unavailable" },
		});
	});
});

describe("domain lane write contract", () => {
	it("takes its idea of a valid customer from the sdk's own schema", () => {
		// A phone number the API refuses must not pass the form: if the lane
		// keeps its own copy of this rule, studio accepts payloads the
		// instance then rejects, and the user sees a 400 from nowhere.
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

		// Studio never pins the row's uuid: that is a machine-to-machine
		// affordance with no field behind it, and a pinned id can collide.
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
	/** An `ApiError` as the SDK throws it: the status is a plain property. */
	const apiError = (statusCode: number, message: string): Error =>
		Object.assign(new Error(message), { statusCode });

	/** The endpoint factory wraps every handler failure one link deep. */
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

		// The duplicate-email case: the route answers 409 and the sentence it
		// answers with is the one the public API hands any caller, so it is
		// safe here — and it is the only thing that tells the form what to fix.
		const conflict = toDomainError(
			wrapped(apiError(409, "Customer with this email already exists")),
			"write_failed",
		);
		expect(conflict.code).toBe("invalid_input");
		expect(conflict.message).toBe("Customer with this email already exists");

		// A body better-call refused before the handler arrives unwrapped.
		expect(
			toDomainError(
				apiError(400, "[body.email] Must be valid email"),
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

	it("still reports a read against a dead context as unavailable", () => {
		// The default fallback is unchanged: a read must not start reporting
		// itself as a failed write.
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
		// A code the schema names but the table cannot answer would reach the
		// connector as `undefined` and serialize as a 200.
		for (const code of domainErrorCodeSchema.options) {
			expect(DOMAIN_ERROR_STATUS[code]).toBeGreaterThan(0);
		}
	});
});
