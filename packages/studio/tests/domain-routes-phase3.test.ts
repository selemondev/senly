import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The payment, event and webhook domain routes: the route table the
 * connector mounts, and the one write on this half of the lane — a delivery
 * retry — round-tripped through a booted connector against real PostgreSQL
 * and Redis.
 *
 * The route-table half needs no instance: `matchDomainRoute` is pure and each
 * route answers its own malformed query, so a lane whose methods only record
 * their calls is enough to prove which op a path and verb resolve to, and
 * that a bad query is refused before the lane is ever reached.
 *
 * The retry half is worthless against a hand-built context: what it asserts
 * is that studio's retry and the api's replay are the same code path, so it
 * boots the app's own instance and drives the real `$api` callable.
 */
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

/** A public id of the given resource: a fixed uuid behind the sdk's prefix. */
const publicId = (prefix: string, tail: string): string =>
	`${prefix}00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const PI_ID = publicId("pi_", "1000");
const WHD_ID = publicId("whd_", "6000");
const WE_ID = publicId("we_", "5000");

/** A lane whose every method records its call and answers a marker. */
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
		// The detail path exists; POST does not — the connector owes a 405.
		expect(
			matchDomainRoute(routes, domainUrl(`/payment-intents/${PI_ID}`), "POST"),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["GET"] });

		// The retry path exists under POST only — GET is a 405, not a 404.
		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/webhook-deliveries/${WHD_ID}/retry`),
				"GET",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["POST"] });

		// A segment past the retry tail is a url that names no route at all.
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
		// The decode failed first: the lane was never asked to read.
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

		/** The seeded delivery's bare uuid (the column value) and public id. */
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

		// The journal lands from the response's `finish` listener a tick after
		// `fetch` resolves, and through a serialized append chain, so the entry
		// arrives after `fetch` returns. Fake timers cannot drive this: the work
		// awaited is a real http server plus real filesystem writes, not a timer
		// in code under test — so poll the observable condition and let a
		// failure name it, rather than sleep a guessed duration.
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

			// The same two switches launchStudio sets before importing the app
			// module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio never
			// imports; the suite reaches the members the lane reaches, structurally.
			senly = createSenly({
				appName: "studio-retry-test",
				baseURL: "http://127.0.0.1:4984",
				secret: "studio-retry-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the adapter's
				// structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			// A failed delivery is the natural retry candidate: an active
			// endpoint, the event it carried, and the delivery that missed.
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
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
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
