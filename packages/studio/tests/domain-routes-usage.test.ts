import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

/**
 * The meter and usage event routes: which op and lane method each path and
 * verb resolve to, the 404/405 split, the query each read forwards, the
 * status each refusal answers with, and the read-only connector refusing
 * every write before it reaches the lane while the journal still names the
 * op. No database: `matchDomainRoute` is pure, the refusals come from fake
 * callables, and the connector gate runs before any lane method.
 */
import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type {
	DomainContext,
	DomainLane,
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const METER_ID = "mtr_00000000-0000-4000-8000-000000007600";
const CUSTOMER_ID = "cus_00000000-0000-4000-8000-000000007601";
const EVENT_ID = "uev_00000000-0000-4000-8000-000000007602";
const SEPT = "2026-09-01T00:00:00.000Z";
const OCT = "2026-10-01T00:00:00.000Z";
const CREATE = {
	name: "API calls",
	slug: "api-calls",
	eventName: "api.call",
	aggregation: "SUM",
	aggregationProperty: "quantity",
};
const RECORD = {
	customerId: CUSTOMER_ID,
	eventName: "api.call",
	properties: { quantity: 1 },
	idempotencyKey: "studio-1",
};
const USAGE = `/meters/${METER_ID}/usage?customer=${CUSTOMER_ID}&start=${SEPT}&end=${OCT}`;

type Recorded = { method: string; args: unknown[] };

/** A lane whose every method records its call and answers a marker. */
const recordingLane = (): { lane: DomainLane; calls: Recorded[] } => {
	const calls: Recorded[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]): Promise<never> => {
			calls.push({ method, args });
			// SAFETY: the routes only forward what the lane answers, so a marker
			// stands in for every return type.
			return Promise.resolve({ recorded: method } as never);
		};
	// SAFETY: only the meter and usage event routes run here, and each
	// reaches only the methods this lane defines.
	const lane = {
		listMeters: record("listMeters"),
		getMeter: record("getMeter"),
		createMeter: record("createMeter"),
		updateMeter: record("updateMeter"),
		getMeterUsage: record("getMeterUsage"),
		listUsageEvents: record("listUsageEvents"),
		createUsageEvent: record("createUsageEvent"),
	} as unknown as DomainLane;
	return { lane, calls };
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain meter and usage event routes", () => {
	it("resolves every meter and usage event path and verb to its op and lane method", async () => {
		const cases: Array<{
			path: string;
			method: string;
			body?: unknown;
			op: string;
			status: number;
			call: Recorded;
		}> = [
			{
				path: "/meters",
				method: "GET",
				op: "meters.list",
				status: 200,
				call: { method: "listMeters", args: [{ limit: 25 }] },
			},
			{
				path: `/meters/${METER_ID}`,
				method: "GET",
				op: "meters.get",
				status: 200,
				call: { method: "getMeter", args: [METER_ID] },
			},
			{
				path: "/meters",
				method: "POST",
				body: CREATE,
				op: "meters.create",
				status: 201,
				call: { method: "createMeter", args: [CREATE] },
			},
			{
				path: `/meters/${METER_ID}`,
				method: "POST",
				body: { active: false },
				op: "meters.update",
				status: 200,
				call: { method: "updateMeter", args: [METER_ID, { active: false }] },
			},
			{
				path: USAGE,
				method: "GET",
				op: "meters.usage",
				status: 200,
				call: {
					method: "getMeterUsage",
					args: [METER_ID, { customer: CUSTOMER_ID, start: SEPT, end: OCT }],
				},
			},
			{
				path: "/usage-events",
				method: "GET",
				op: "usage_events.list",
				status: 200,
				call: { method: "listUsageEvents", args: [{ limit: 25 }] },
			},
			{
				path: "/usage-events",
				method: "POST",
				body: RECORD,
				op: "usage_events.create",
				status: 201,
				call: { method: "createUsageEvent", args: [RECORD] },
			},
		];

		for (const { path, method, body, op, status, call } of cases) {
			const { lane, calls } = recordingLane();
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			expect(match.route.op, `${method} ${path}`).toBe(op);

			const result = await match.route.handle(url, body);

			expect(result, `${method} ${path}`).toEqual({
				status,
				body: { recorded: call.method },
			});
			expect(calls, `${method} ${path}`).toEqual([call]);
		}
	});

	it("answers a verb a path lacks with its allow list", () => {
		const routes = domainRoutes(recordingLane().lane);
		const allowed = (path: string, method: string) => {
			const match = matchDomainRoute(routes, domainUrl(path), method);
			if (match.ok || match.reason !== "method_not_allowed") {
				throw new Error(`expected ${method} ${path} to be a 405`);
			}
			return match.allow;
		};

		expect(allowed("/meters", "DELETE")).toEqual(["GET", "POST"]);
		expect(allowed(`/meters/${METER_ID}`, "PUT")).toEqual(["GET", "POST"]);
		expect(allowed(`/meters/${METER_ID}/usage`, "POST")).toEqual(["GET"]);
		expect(allowed("/usage-events", "DELETE")).toEqual(["GET", "POST"]);
	});

	it("has no event detail route and no retire route", () => {
		const routes = domainRoutes(recordingLane().lane);
		expect(
			matchDomainRoute(routes, domainUrl(`/usage-events/${EVENT_ID}`), "GET"),
		).toEqual({ ok: false, reason: "unknown_route" });
		expect(
			matchDomainRoute(routes, domainUrl(`/meters/${METER_ID}/retire`), "POST"),
		).toEqual({ ok: false, reason: "unknown_route" });
	});

	it("passes each read's own query through, and refuses a bad one first", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const get = (path: string) => {
			const url = domainUrl(path);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error(`expected GET ${path} to match`);
			return match.route.handle(url);
		};

		expect(
			await get(
				`/meters?limit=50&active=false&event_name=api.call&ending_before=${METER_ID}`,
			),
		).toMatchObject({ status: 200 });
		expect(
			await get(
				`/usage-events?customer=${CUSTOMER_ID}&event_name=api.call&from=${SEPT}&to=${OCT}`,
			),
		).toMatchObject({ status: 200 });
		expect(await get(USAGE)).toMatchObject({ status: 200 });
		expect(calls).toEqual([
			{
				method: "listMeters",
				args: [
					{
						limit: 50,
						active: false,
						eventName: "api.call",
						endingBefore: METER_ID,
					},
				],
			},
			{
				method: "listUsageEvents",
				args: [
					{
						limit: 25,
						customer: CUSTOMER_ID,
						eventName: "api.call",
						from: SEPT,
						to: OCT,
					},
				],
			},
			{
				method: "getMeterUsage",
				args: [METER_ID, { customer: CUSTOMER_ID, start: SEPT, end: OCT }],
			},
		]);

		for (const path of [
			"/meters?active=maybe",
			`/meters?starting_after=${EVENT_ID}`,
			`/meters?starting_after=${METER_ID}&ending_before=${METER_ID}`,
			"/usage-events?from=2026-09-01",
			"/usage-events?customer=nope",
			`/meters/${METER_ID}/usage?start=${SEPT}&end=${OCT}`,
			`/meters/${METER_ID}/usage?customer=${CUSTOMER_ID}&start=${OCT}&end=${SEPT}`,
		]) {
			const refused = await get(path);
			expect(refused.status, path).toBe(400);
			expect(refused.body, path).toMatchObject({ code: "invalid_query" });
		}
		// Each decode failed first: the lane was never asked to read.
		expect(calls).toHaveLength(3);
	});
});

describe("studio domain meter and usage event refusals over the routes", () => {
	/** An `ApiError` as the SDK throws it, wrapped one link deep. */
	const apiError = (
		statusCode: number,
		errorCode: string,
		message: string,
	): Error =>
		Object.assign(new Error(message), {
			name: "ENDPOINT_ERROR",
			cause: Object.assign(new Error(message), { statusCode, errorCode }),
		});

	/**
	 * A real lane over callables that all refuse with `refusal`. `writes`
	 * records which write callables were reached. Its one customer carries
	 * `externalId`.
	 */
	const refusingLane = (
		refusal: Error,
		externalId: string | null = "ada-ext",
	) => {
		const writes: string[] = [];
		const reject =
			(op: string): DomainWriteCallable =>
			async () => {
				writes.push(op);
				throw refusal;
			};
		const unexpected: DomainWriteCallable = async () => {
			throw new Error("no such write under test here");
		};
		const api: DomainWriteCallables = {
			customers: { create: unexpected, update: unexpected, delete: unexpected },
			webhookDeliveries: { replay: unexpected },
			products: { create: unexpected, update: unexpected, delete: unexpected },
			prices: {
				create: unexpected,
				update: unexpected,
				archive: unexpected,
				tiers: { create: unexpected },
			},
			discounts: { create: unexpected, update: unexpected, delete: unexpected },
			invoices: {
				create: unexpected,
				update: unexpected,
				finalize: unexpected,
				void: unexpected,
				markUncollectible: unexpected,
			},
			invoiceItems: {
				create: unexpected,
				retrieve: unexpected,
				update: unexpected,
				delete: unexpected,
			},
			subscriptions: {
				update: unexpected,
				cancel: unexpected,
				pause: unexpected,
				resume: unexpected,
			},
			checkout: { sessions: { create: unexpected, expire: unexpected } },
			meters: {
				create: reject("meters.create"),
				update: reject("meters.update"),
				usage: reject("meters.usage"),
			},
			meterEvents: { create: reject("meterEvents.create") },
		};
		// SAFETY: only `createUsageEvent` reads the context, and it reads only
		// this customer.
		const ctx = {
			internalAdapter: {
				findCustomerById: async () => ({
					id: CUSTOMER_ID,
					email: "ada@example.com",
					phone_number: null,
					first_name: "Ada",
					last_name: "Lovelace",
					external_id: externalId,
					created_at: 1_700_000_000,
				}),
			},
		} as unknown as DomainContext;
		const lane = createDomainLane({ ctxPromise: Promise.resolve(ctx), api });
		const request = async (
			method: "GET" | "POST",
			path: string,
			body?: unknown,
		) => {
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			return match.route.handle(url, body);
		};
		return { request, writes };
	};

	it("answers each meter refusal with its code, its status and the api's sentence", async () => {
		const cases: Array<{
			refusal: [number, string];
			method: "GET" | "POST";
			path: string;
			body?: unknown;
			answer: [number, string];
		}> = [
			{
				refusal: [400, "VALIDATION_ERROR"],
				method: "POST",
				path: "/meters",
				body: CREATE,
				answer: [400, "invalid_input"],
			},
			{
				refusal: [404, "METER_NOT_FOUND"],
				method: "POST",
				path: `/meters/${METER_ID}`,
				body: { name: "API requests" },
				answer: [404, "unknown_meter"],
			},
			{
				refusal: [404, "METER_NOT_FOUND"],
				method: "GET",
				path: USAGE,
				answer: [404, "unknown_meter"],
			},
			{
				refusal: [400, "NO_ACTIVE_METER"],
				method: "POST",
				path: "/usage-events",
				body: RECORD,
				answer: [400, "invalid_input"],
			},
			{
				refusal: [404, "CUSTOMER_NOT_FOUND"],
				method: "POST",
				path: "/usage-events",
				body: RECORD,
				answer: [400, "invalid_input"],
			},
		];

		for (const { refusal, method, path, body, answer } of cases) {
			const sentence = `the api's sentence for ${refusal[1]}`;
			const { request } = refusingLane(
				apiError(refusal[0], refusal[1], sentence),
			);
			expect(
				await request(method, path, body),
				`${method} ${path} ${refusal[1]}`,
			).toEqual({
				status: answer[0],
				body: { code: answer[1], message: sentence },
			});
		}
	});

	it("refuses a bad body, a malformed id and a customer without an external id before any write", async () => {
		const { request, writes } = refusingLane(new Error("unreachable"));

		expect(
			await request("POST", "/meters", { ...CREATE, aggregation: "COUNT" }),
		).toMatchObject({ status: 400, body: { code: "invalid_input" } });
		expect(
			await request("POST", `/meters/${METER_ID}`, {
				eventName: "api.request",
			}),
		).toMatchObject({ status: 400, body: { code: "invalid_input" } });
		expect(
			await request("POST", "/meters/mtr_nope", { name: "x" }),
		).toMatchObject({ status: 404, body: { code: "unknown_meter" } });
		expect(
			await request(
				"GET",
				`/meters/mtr_nope/usage?customer=${CUSTOMER_ID}&start=${SEPT}&end=${OCT}`,
			),
		).toMatchObject({ status: 404, body: { code: "unknown_meter" } });
		expect(writes).toEqual([]);

		const bare = refusingLane(new Error("unreachable"), null);
		expect(await bare.request("POST", "/usage-events", RECORD)).toMatchObject({
			status: 400,
			body: { code: "customer_has_no_external_id" },
		});
		expect(bare.writes).toEqual([]);
	});
});

describe("studio domain meter and usage event writes on a read-only connector", () => {
	const sandboxes: string[] = [];
	const makeRoot = async (): Promise<string> => {
		const root = join(
			tmpdir(),
			`senly-studio-usage-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(root, { recursive: true });
		sandboxes.push(root);
		return root;
	};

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

	// The journal lands from the response's `finish` listener a tick after
	// `fetch` resolves, so poll the observable condition and let a failure
	// name it, rather than sleep a guessed duration.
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

	it("refuses every meter and usage event write before the lane, and journals each op", async () => {
		const { lane, calls } = recordingLane();
		const token = generatePairingToken();
		const root = await makeRoot();
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-08-27",
					appName: "studio-usage-read-only-test",
					nodeEnv: "development",
					readOnly: true,
				}),
				domain: domainRoutes(lane),
				journal: createRpcJournal({ root }),
			}),
		);

		const writes: Array<[string, unknown]> = [
			["/meters", CREATE],
			[`/meters/${METER_ID}`, { active: false }],
			["/usage-events", RECORD],
		];

		try {
			for (const [path, body] of writes) {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}${path}`,
					{
						method: "POST",
						headers: {
							"x-studio-token": token,
							"content-type": "application/json",
						},
						body: JSON.stringify(body),
					},
				);
				expect(response.status, path).toBe(403);
				expect(await response.json()).toMatchObject({ code: "read_only" });
			}

			const journaled = await entries(root, writes.length);
			expect(journaled.map((entry) => [entry.op, entry.status])).toEqual([
				["meters.create", 403],
				["meters.update", 403],
				["usage_events.create", 403],
			]);
			expect(calls).toEqual([]);
		} finally {
			await server.stop();
		}
	});
});
