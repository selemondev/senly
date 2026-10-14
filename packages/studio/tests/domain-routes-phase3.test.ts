import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The retry boots the app's real instance, since it proves studio's retry and the api's replay share one code path.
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
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const publicId = (prefix: string, tail: string): string =>
	`${prefix}00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const PI_ID = publicId("pi_", "1000");
const WHD_ID = publicId("whd_", "6000");
const WE_ID = publicId("we_", "5000");
/** Receipts have no public prefix. */
const RECEIPT_ID = publicId("", "7000");
const PM_ID = publicId("pm_", "8000");
const CUS_ID = publicId("cus_", "9000");
const BEN_ID = publicId("ben_", "a000");
const BGR_ID = publicId("bgr_", "b000");
const PROD_ID = publicId("prod_", "c000");

type Recorded = { method: string; args: unknown[] };
const recordingLane = (): { lane: DomainLane; calls: Recorded[] } => {
	const calls: Recorded[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]): Promise<never> => {
			calls.push({ method, args });
			return Promise.resolve({ recorded: method } as never);
		};
	const lane = {
		overview: record("overview"),
		listCustomers: record("listCustomers"),
		getCustomer: record("getCustomer"),
		createCustomer: record("createCustomer"),
		updateCustomer: record("updateCustomer"),
		deleteCustomer: record("deleteCustomer"),
		listPaymentIntents: record("listPaymentIntents"),
		getPaymentIntent: record("getPaymentIntent"),
		listTransactions: record("listTransactions"),
		getTransaction: record("getTransaction"),
		listReceipts: record("listReceipts"),
		getReceipt: record("getReceipt"),
		listPaymentMethods: record("listPaymentMethods"),
		getPaymentMethod: record("getPaymentMethod"),
		createPaymentMethod: record("createPaymentMethod"),
		updatePaymentMethod: record("updatePaymentMethod"),
		attachPaymentMethod: record("attachPaymentMethod"),
		detachPaymentMethod: record("detachPaymentMethod"),
		makeDefaultPaymentMethod: record("makeDefaultPaymentMethod"),
		deletePaymentMethod: record("deletePaymentMethod"),
		listBenefits: record("listBenefits"),
		getBenefit: record("getBenefit"),
		createBenefit: record("createBenefit"),
		updateBenefit: record("updateBenefit"),
		deleteBenefit: record("deleteBenefit"),
		attachBenefitProduct: record("attachBenefitProduct"),
		detachBenefitProduct: record("detachBenefitProduct"),
		listBenefitGrants: record("listBenefitGrants"),
		getBenefitGrant: record("getBenefitGrant"),
		listEvents: record("listEvents"),
		getEvent: record("getEvent"),
		listWebhookEndpoints: record("listWebhookEndpoints"),
		getWebhookEndpoint: record("getWebhookEndpoint"),
		listWebhookDeliveries: record("listWebhookDeliveries"),
		getWebhookDelivery: record("getWebhookDelivery"),
		retryWebhookDelivery: record("retryWebhookDelivery"),
	} as unknown as DomainLane;
	return { lane, calls };
};

const routeByOp = (routes: DomainRoute[], op: string): DomainRoute => {
	const route = routes.find((candidate) => candidate.op === op);
	if (route === undefined) throw new Error(`no route with op ${op}`);
	return route;
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain phase 3 route table", () => {
	const { lane } = recordingLane();
	const routes = domainRoutes(lane);

	it("resolves each list and detail path to its op", () => {
		const cases: Array<[string, string, string]> = [
			["/payment-intents", "GET", "payment_intents.list"],
			[`/payment-intents/${PI_ID}`, "GET", "payment_intents.get"],
			["/transactions", "GET", "transactions.list"],
			[`/transactions/${publicId("txn_", "2000")}`, "GET", "transactions.get"],
			["/receipts", "GET", "receipts.list"],
			[`/receipts/${RECEIPT_ID}`, "GET", "receipts.get"],
			["/events", "GET", "events.list"],
			[`/events/${publicId("evt_", "4000")}`, "GET", "events.get"],
			["/webhooks", "GET", "webhook_endpoints.list"],
			[`/webhooks/${WE_ID}`, "GET", "webhook_endpoints.get"],
			["/webhook-deliveries", "GET", "webhook_deliveries.list"],
			[`/webhook-deliveries/${WHD_ID}`, "GET", "webhook_deliveries.get"],
			[
				`/webhook-deliveries/${WHD_ID}/retry`,
				"POST",
				"webhook_deliveries.retry",
			],
		];
		for (const [path, method, op] of cases) {
			const match = matchDomainRoute(routes, domainUrl(path), method);
			expect(match.ok).toBe(true);
			if (!match.ok) throw new Error(`expected ${path} ${method} to match`);
			expect(match.route.op).toBe(op);
		}
	});

	it("distinguishes the wrong verb from the wrong path", () => {
		expect(
			matchDomainRoute(routes, domainUrl(`/payment-intents/${PI_ID}`), "POST"),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["GET"] });

		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/webhook-deliveries/${WHD_ID}/retry`),
				"GET",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["POST"] });

		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/webhook-deliveries/${WHD_ID}/retry/extra`),
				"POST",
			),
		).toEqual({ ok: false, reason: "unknown_route" });
	});

	it("refuses a malformed query with invalid_query, before the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const route = routeByOp(domainRoutes(fake), "payment_intents.list");

		const result = await route.handle(
			domainUrl("/payment-intents?status=NOPE"),
		);

		expect(result.status).toBe(400);
		expect(result.body).toMatchObject({ code: "invalid_query" });
		expect(calls).toEqual([]);
	});

	it("passes a delivery list's own query through to the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const route = routeByOp(domainRoutes(fake), "webhook_deliveries.list");

		const result = await route.handle(
			domainUrl(`/webhook-deliveries?endpoint_id=${WE_ID}`),
		);

		expect(result.status).toBe(200);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.method).toBe("listWebhookDeliveries");
		expect(calls[0]?.args[0]).toMatchObject({ limit: 50, endpointId: WE_ID });
	});

	it("refuses a malformed receipt query with invalid_query, before the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const route = routeByOp(domainRoutes(fake), "receipts.list");

		for (const query of ["?match=paid", "?starting_after=in_123"]) {
			const result = await route.handle(domainUrl(`/receipts${query}`));
			expect(result.status).toBe(400);
			expect(result.body).toMatchObject({ code: "invalid_query" });
		}
		expect(calls).toEqual([]);
	});

	it("passes a receipt list's match and search through to the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const route = routeByOp(domainRoutes(fake), "receipts.list");

		const result = await route.handle(
			domainUrl("/receipts?match=unmatched&search=SLK4"),
		);

		expect(result.status).toBe(200);
		expect(calls).toEqual([
			{
				method: "listReceipts",
				args: [{ limit: 50, match: "unmatched", search: "SLK4" }],
			},
		]);
	});

	it("hands the receipt detail its bare id", async () => {
		const { lane: fake, calls } = recordingLane();
		const route = routeByOp(domainRoutes(fake), "receipts.get");

		const result = await route.handle(domainUrl(`/receipts/${RECEIPT_ID}`));

		expect(result.status).toBe(200);
		expect(calls).toEqual([{ method: "getReceipt", args: [RECEIPT_ID] }]);
	});
});

describe("studio domain payment method routes", () => {
	const { lane } = recordingLane();
	const routes = domainRoutes(lane);

	it("resolves each payment method path and verb to its op", () => {
		const cases: Array<[string, string, string]> = [
			["/payment-methods", "GET", "payment_methods.list"],
			[`/payment-methods/${PM_ID}`, "GET", "payment_methods.get"],
			["/payment-methods", "POST", "payment_methods.create"],
			[`/payment-methods/${PM_ID}`, "PUT", "payment_methods.update"],
			[`/payment-methods/${PM_ID}/attach`, "POST", "payment_methods.attach"],
			[`/payment-methods/${PM_ID}/detach`, "POST", "payment_methods.detach"],
			[
				`/payment-methods/${PM_ID}/default`,
				"POST",
				"payment_methods.make_default",
			],
			[`/payment-methods/${PM_ID}`, "DELETE", "payment_methods.delete"],
		];
		for (const [path, method, op] of cases) {
			const match = matchDomainRoute(routes, domainUrl(path), method);
			if (!match.ok) throw new Error(`expected ${path} ${method} to match`);
			expect(match.route.op).toBe(op);
		}

		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/payment-methods/${PM_ID}/detach`),
				"GET",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["POST"] });
	});

	it("refuses a malformed payment method query with invalid_query, before the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const route = routeByOp(domainRoutes(fake), "payment_methods.list");

		for (const query of [
			"?state=active",
			"?customer=pm_123",
			`?starting_after=${CUS_ID}`,
		]) {
			const result = await route.handle(domainUrl(`/payment-methods${query}`));
			expect(result.status, query).toBe(400);
			expect(result.body).toMatchObject({ code: "invalid_query" });
		}
		expect(calls).toEqual([]);
	});

	it("passes the customer, state and phone search through to the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const route = routeByOp(domainRoutes(fake), "payment_methods.list");

		const result = await route.handle(
			domainUrl(
				`/payment-methods?customer=${CUS_ID}&state=detached&search=0712`,
			),
		);

		expect(result.status).toBe(200);
		expect(calls).toEqual([
			{
				method: "listPaymentMethods",
				args: [
					{ limit: 50, customer: CUS_ID, state: "detached", search: "0712" },
				],
			},
		]);
	});

	it("hands each write its id and body, and answers a create with 201", async () => {
		const { lane: fake, calls } = recordingLane();
		const table = domainRoutes(fake);
		const create = { customer_id: CUS_ID, phone_number: "+254712345678" };
		const patch = { metadata: { label: "Work" } };
		const attach = { customer_id: CUS_ID };

		const created = await routeByOp(table, "payment_methods.create").handle(
			domainUrl("/payment-methods"),
			create,
		);
		expect(created.status).toBe(201);
		await routeByOp(table, "payment_methods.get").handle(
			domainUrl(`/payment-methods/${PM_ID}`),
		);
		await routeByOp(table, "payment_methods.update").handle(
			domainUrl(`/payment-methods/${PM_ID}`),
			patch,
		);
		await routeByOp(table, "payment_methods.attach").handle(
			domainUrl(`/payment-methods/${PM_ID}/attach`),
			attach,
		);
		await routeByOp(table, "payment_methods.detach").handle(
			domainUrl(`/payment-methods/${PM_ID}/detach`),
		);
		await routeByOp(table, "payment_methods.make_default").handle(
			domainUrl(`/payment-methods/${PM_ID}/default`),
		);
		await routeByOp(table, "payment_methods.delete").handle(
			domainUrl(`/payment-methods/${PM_ID}`),
		);

		expect(calls).toEqual([
			{ method: "createPaymentMethod", args: [create] },
			{ method: "getPaymentMethod", args: [PM_ID] },
			{ method: "updatePaymentMethod", args: [PM_ID, patch] },
			{ method: "attachPaymentMethod", args: [PM_ID, attach] },
			{ method: "detachPaymentMethod", args: [PM_ID] },
			{ method: "makeDefaultPaymentMethod", args: [PM_ID] },
			{ method: "deletePaymentMethod", args: [PM_ID] },
		]);
	});
});

describe("studio domain benefit routes", () => {
	const { lane } = recordingLane();
	const routes = domainRoutes(lane);

	it("resolves each benefit and grant path and verb to its op", () => {
		const cases: Array<[string, string, string]> = [
			["/benefits", "GET", "benefits.list"],
			[`/benefits/${BEN_ID}`, "GET", "benefits.get"],
			["/benefits", "POST", "benefits.create"],
			[`/benefits/${BEN_ID}`, "PUT", "benefits.update"],
			[`/benefits/${BEN_ID}`, "DELETE", "benefits.delete"],
			[`/benefits/${BEN_ID}/products`, "POST", "benefits.attach_product"],
			[
				`/benefits/${BEN_ID}/products/${PROD_ID}`,
				"DELETE",
				"benefits.detach_product",
			],
			["/benefit-grants", "GET", "benefit_grants.list"],
			[`/benefit-grants/${BGR_ID}`, "GET", "benefit_grants.get"],
		];
		for (const [path, method, op] of cases) {
			const match = matchDomainRoute(routes, domainUrl(path), method);
			if (!match.ok) throw new Error(`expected ${path} ${method} to match`);
			expect(match.route.op).toBe(op);
		}

		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/benefits/${BEN_ID}/products`),
				"GET",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["POST"] });
		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/benefits/${BEN_ID}/products/${PROD_ID}`),
				"POST",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["DELETE"] });
		expect(
			matchDomainRoute(routes, domainUrl(`/benefit-grants/${BGR_ID}`), "PUT"),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["GET"] });
		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/benefits/${BEN_ID}/files/${PROD_ID}`),
				"DELETE",
			),
		).toEqual({ ok: false, reason: "unknown_route" });
	});

	it("refuses a malformed benefit or grant query with invalid_query, before the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const table = domainRoutes(fake);

		for (const query of [
			"?type=PHYSICAL",
			"?state=archived",
			`?starting_after=${BGR_ID}`,
		]) {
			const result = await routeByOp(table, "benefits.list").handle(
				domainUrl(`/benefits${query}`),
			);
			expect(result.status, query).toBe(400);
			expect(result.body).toMatchObject({ code: "invalid_query" });
		}
		for (const query of [
			"?status=ACTIVE",
			`?benefit=${PROD_ID}`,
			"?fulfillment=SENT",
		]) {
			const result = await routeByOp(table, "benefit_grants.list").handle(
				domainUrl(`/benefit-grants${query}`),
			);
			expect(result.status, query).toBe(400);
			expect(result.body).toMatchObject({ code: "invalid_query" });
		}
		expect(calls).toEqual([]);
	});

	it("passes each list's filters through to the lane", async () => {
		const { lane: fake, calls } = recordingLane();
		const table = domainRoutes(fake);

		await routeByOp(table, "benefits.list").handle(
			domainUrl("/benefits?type=CREDITS&state=inactive&search=api"),
		);
		await routeByOp(table, "benefit_grants.list").handle(
			domainUrl(
				`/benefit-grants?status=GRANTED&benefit=${BEN_ID}&customer=${CUS_ID}&fulfillment=FAILED`,
			),
		);

		expect(calls).toEqual([
			{
				method: "listBenefits",
				args: [
					{ limit: 50, type: "CREDITS", state: "inactive", search: "api" },
				],
			},
			{
				method: "listBenefitGrants",
				args: [
					{
						limit: 50,
						status: "GRANTED",
						benefit: BEN_ID,
						customer: CUS_ID,
						fulfillment: "FAILED",
					},
				],
			},
		]);
	});

	it("hands each read and write its ids and body, and answers a create with 201", async () => {
		const { lane: fake, calls } = recordingLane();
		const table = domainRoutes(fake);
		const create = {
			type: "FEATURE_FLAG",
			name: "Beta",
			slug: "beta",
			properties: { flag: "beta" },
		};
		const patch = { active: false };
		const attach = { productId: PROD_ID };

		const created = await routeByOp(table, "benefits.create").handle(
			domainUrl("/benefits"),
			create,
		);
		expect(created.status).toBe(201);
		await routeByOp(table, "benefits.get").handle(
			domainUrl(`/benefits/${BEN_ID}`),
		);
		await routeByOp(table, "benefits.update").handle(
			domainUrl(`/benefits/${BEN_ID}`),
			patch,
		);
		await routeByOp(table, "benefits.attach_product").handle(
			domainUrl(`/benefits/${BEN_ID}/products`),
			attach,
		);
		await routeByOp(table, "benefits.detach_product").handle(
			domainUrl(`/benefits/${BEN_ID}/products/${PROD_ID}`),
		);
		await routeByOp(table, "benefits.delete").handle(
			domainUrl(`/benefits/${BEN_ID}`),
		);
		await routeByOp(table, "benefit_grants.get").handle(
			domainUrl(`/benefit-grants/${BGR_ID}`),
		);

		expect(calls).toEqual([
			{ method: "createBenefit", args: [create] },
			{ method: "getBenefit", args: [BEN_ID] },
			{ method: "updateBenefit", args: [BEN_ID, patch] },
			{ method: "attachBenefitProduct", args: [BEN_ID, attach] },
			{ method: "detachBenefitProduct", args: [BEN_ID, PROD_ID] },
			{ method: "deleteBenefit", args: [BEN_ID] },
			{ method: "getBenefitGrant", args: [BGR_ID] },
		]);
	});
});

describe("studio domain payment method writes on a read-only connector", () => {
	const sandboxes: string[] = [];

	afterAll(async () => {
		await Promise.all(
			sandboxes.map((root) => rm(root, { recursive: true, force: true })),
		);
	});

	const readEntries = async (root: string): Promise<RpcJournalEntry[]> =>
		(await readFile(journalPath(root), "utf8").catch(() => ""))
			.split("\n")
			.filter((line) => line !== "")
			// SAFETY: the journal writes one entry per line.
			.map((line) => JSON.parse(line) as RpcJournalEntry);

	// The journal lands from the `finish` listener a tick after `fetch` resolves, so poll instead of sleeping.
	const entries = async (
		root: string,
		expected: number,
	): Promise<RpcJournalEntry[]> => {
		for (let attempt = 0; attempt < 80; attempt++) {
			const found = await readEntries(root);
			if (found.length >= expected) return found;
			const { promise, resolve } = Promise.withResolvers<void>();
			setTimeout(resolve, 25);
			await promise;
		}
		throw new Error(`the journal never reached ${expected} entries`);
	};

	it("refuses every payment method and benefit write with 403 before the lane, and journals each op", async () => {
		const { lane, calls } = recordingLane();
		const token = generatePairingToken();
		const root = join(
			tmpdir(),
			`senly-studio-payment-methods-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(root, { recursive: true });
		sandboxes.push(root);
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-08-27",
					appName: "studio-payment-methods-read-only-test",
					nodeEnv: "development",
					readOnly: true,
				}),
				domain: domainRoutes(lane),
				journal: createRpcJournal({ root }),
			}),
		);

		const writes: Array<[string, string, unknown]> = [
			[
				"POST",
				"/payment-methods",
				{ customer_id: CUS_ID, phone_number: "+254712345678" },
			],
			["PUT", `/payment-methods/${PM_ID}`, { metadata: { label: "Work" } }],
			["POST", `/payment-methods/${PM_ID}/attach`, { customer_id: CUS_ID }],
			["POST", `/payment-methods/${PM_ID}/detach`, {}],
			["POST", `/payment-methods/${PM_ID}/default`, undefined],
			["DELETE", `/payment-methods/${PM_ID}`, undefined],
			[
				"POST",
				"/benefits",
				{
					type: "FEATURE_FLAG",
					name: "Beta",
					slug: "beta",
					properties: { flag: "beta" },
				},
			],
			["PUT", `/benefits/${BEN_ID}`, { active: false }],
			["DELETE", `/benefits/${BEN_ID}`, undefined],
			["POST", `/benefits/${BEN_ID}/products`, { productId: PROD_ID }],
			["DELETE", `/benefits/${BEN_ID}/products/${PROD_ID}`, undefined],
		];

		try {
			for (const [method, path, body] of writes) {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}${path}`,
					{
						method,
						headers: {
							"x-studio-token": token,
							"content-type": "application/json",
						},
						...(body === undefined ? {} : { body: JSON.stringify(body) }),
					},
				);
				expect(response.status, `${method} ${path}`).toBe(403);
				expect(await response.json()).toMatchObject({ code: "read_only" });
			}

			const journaled = await entries(root, writes.length);
			expect(journaled.map((entry) => [entry.op, entry.status])).toEqual([
				["payment_methods.create", 403],
				["payment_methods.update", 403],
				["payment_methods.attach", 403],
				["payment_methods.detach", 403],
				["payment_methods.make_default", 403],
				["payment_methods.delete", 403],
				["benefits.create", 403],
				["benefits.update", 403],
				["benefits.delete", 403],
				["benefits.attach_product", 403],
				["benefits.detach_product", 403],
			]);
			expect(calls).toEqual([]);
		} finally {
			await server.stop();
		}
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"studio domain delivery retry (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let lane: DomainLane;

		const deliveryUuid = "00000000-0000-4000-8000-0000000000cc";
		const endpointUuid = "00000000-0000-4000-8000-0000000000aa";
		const eventUuid = "00000000-0000-4000-8000-0000000000bb";
		const deliveryPublicId = `whd_${deliveryUuid}`;

		const sandboxes: string[] = [];
		const makeRoot = async (): Promise<string> => {
			const root = join(
				tmpdir(),
				`senly-studio-retry-${process.pid}-${Math.random().toString(36).slice(2)}`,
			);
			await mkdir(root, { recursive: true });
			sandboxes.push(root);
			return root;
		};

		const readEntries = async (root: string): Promise<RpcJournalEntry[]> =>
			(await readFile(journalPath(root), "utf8").catch(() => ""))
				.split("\n")
				.filter((line) => line !== "")
				// SAFETY: the journal writes one entry per line.
				.map((line) => JSON.parse(line) as RpcJournalEntry);

		// The entry lands after `fetch` returns, through real http and fs work fake timers can't drive, so poll instead of sleeping.
		const lastEntry = async (root: string): Promise<RpcJournalEntry> => {
			for (let attempt = 0; attempt < 80; attempt++) {
				const entries = await readEntries(root);
				const last = entries.at(-1);
				if (last !== undefined) return last;
				const { promise, resolve } = Promise.withResolvers<void>();
				setTimeout(resolve, 25);
				await promise;
			}
			throw new Error("the journal never recorded an entry");
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// Same switches launchStudio sets: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio never imports, so the suite reads it structurally.
			senly = createSenly({
				appName: "studio-retry-test",
				baseURL: "http://127.0.0.1:4984",
				secret: "studio-retry-test-secret",
				database: kit.pool,
				// SAFETY: bridges ioredis' overloaded signatures onto the adapter's structural client, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			// A failed delivery on an active endpoint is the natural retry candidate.
			await kit.pool.query(
				`insert into webhook_endpoints
				 (id, url, description, enabled_events, is_active, api_version,
				  deleted, deleted_at, created_at, updated_at)
				 values ($1, $2, $3, $4::jsonb, true, '2026-08-27', false, null, now(), now())`,
				[
					endpointUuid,
					"https://hooks.example.test/retry",
					"the retry target",
					JSON.stringify(["payment_intent.succeeded"]),
				],
			);
			await kit.pool.query(
				`insert into events
				 (id, type, data, object_type, object_id, api_version, idempotency_key,
				  delivery_count, successful_deliveries, failed_deliveries,
				  last_delivery_status, last_delivered_at, created_at)
				 values ($1, 'payment_intent.succeeded', '{}'::jsonb, null, null,
				         '2026-08-27', 'retry-seed', 1, 0, 1, 'FAILED', null, now())`,
				[eventUuid],
			);
			await kit.pool.query(
				`insert into webhook_deliveries
				 (id, endpoint_id, event_id, url, payload, headers, status_code,
				  response_body, response_time_ms, error, status, attempts,
				  delivered_at, trigger, created_at, updated_at)
				 values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 502, null, null,
				         'upstream connect error', 'FAILED'::webhook_event_status, 2,
				         null, 'SYSTEM'::webhook_trigger, now(), now())`,
				[
					deliveryUuid,
					endpointUuid,
					eventUuid,
					"https://hooks.example.test/retry",
					JSON.stringify({ event: "payment_intent.succeeded" }),
					JSON.stringify({ "x-senly-event": "payment_intent.succeeded" }),
				],
			);

			const ctx = await senly.$context;
			lane = createDomainLane({
				ctxPromise: Promise.resolve(ctx),
				api: senly.$api,
			});
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite hangs.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
			await Promise.all(
				sandboxes
					.splice(0)
					.map((root) =>
						rm(root, { recursive: true, force: true }).catch(() => {}),
					),
			);
		});

		it("retries a delivery: it flips to PENDING with a next-retry stamp", async () => {
			const summary = await lane.retryWebhookDelivery(deliveryPublicId);

			// The api's own verdict, not an echo: the row really moved.
			expect(summary.status).toBe("PENDING");
			const row = await kit.pool.query<{ next_retry_at: Date | null }>(
				`select "next_retry_at" from "webhook_deliveries" where "id" = $1`,
				[deliveryUuid],
			);
			expect(row.rows[0]?.next_retry_at).not.toBeNull();
		});

		it("routes the retry over http and journals the write", async () => {
			const token = generatePairingToken();
			const root = await makeRoot();
			const journal = createRpcJournal({ root });
			const server = await bootOnFreePort((port) =>
				startStudioConnector({
					port,
					token,
					handshake: buildHandshake({
						connectorVersion: "0.0.0",
						apiVersion: "2026-08-27",
						appName: "studio-retry-test",
						nodeEnv: "development",
						readOnly: false,
					}),
					domain: domainRoutes(lane),
					journal,
				}),
			);

			try {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}/webhook-deliveries/${encodeURIComponent(
						deliveryPublicId,
					)}/retry`,
					{ method: "POST", headers: { "x-studio-token": token } },
				);
				expect(response.status).toBe(200);
				expect(await response.json()).toMatchObject({ status: "PENDING" });

				expect(await lastEntry(root)).toMatchObject({
					lane: "domain",
					op: "webhook_deliveries.retry",
					outcome: "ok",
					status: 200,
					method: "POST",
				});
			} finally {
				await server.stop();
			}
		});

		it("refuses the retry on a read-only connector and journals the 403", async () => {
			const token = generatePairingToken();
			const root = await makeRoot();
			const journal = createRpcJournal({ root });
			const server = await bootOnFreePort((port) =>
				startStudioConnector({
					port,
					token,
					handshake: buildHandshake({
						connectorVersion: "0.0.0",
						apiVersion: "2026-08-27",
						appName: "studio-retry-test",
						nodeEnv: "development",
						readOnly: true,
					}),
					domain: domainRoutes(lane),
					journal,
				}),
			);

			try {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}/webhook-deliveries/${encodeURIComponent(
						deliveryPublicId,
					)}/retry`,
					{ method: "POST", headers: { "x-studio-token": token } },
				);
				expect(response.status).toBe(403);
				expect(await response.json()).toMatchObject({ code: "read_only" });

				// The path is known, so the journal still names the op it refused.
				expect(await lastEntry(root)).toMatchObject({
					op: "webhook_deliveries.retry",
					status: 403,
				});
			} finally {
				await server.stop();
			}
		});
	},
);
