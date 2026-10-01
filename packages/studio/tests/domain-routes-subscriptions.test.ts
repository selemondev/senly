import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

/**
 * The subscription routes: which op and lane method each path and verb
 * resolve to, the 404/405 split, the query the list forwards, the status
 * each refusal answers with, and the read-only connector refusing every
 * action before it reaches the lane while the journal still names the op.
 * No database: `matchDomainRoute` is pure, the refusals come from fake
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

const SUBSCRIPTION_ID = "sub_00000000-0000-4000-8000-000000007400";
const CUSTOMER_ID = "cus_00000000-0000-4000-8000-000000007401";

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
	// SAFETY: only the subscription routes run here, and each reaches only
	// the subscription methods this lane defines.
	const lane = {
		listSubscriptions: record("listSubscriptions"),
		getSubscription: record("getSubscription"),
		cancelSubscription: record("cancelSubscription"),
		keepSubscription: record("keepSubscription"),
		pauseSubscription: record("pauseSubscription"),
		resumeSubscription: record("resumeSubscription"),
	} as unknown as DomainLane;
	return { lane, calls };
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain subscription routes", () => {
	it("resolves every subscription path and verb to its op and lane method", async () => {
		const detail = `/subscriptions/${SUBSCRIPTION_ID}`;
		const cases: Array<{
			path: string;
			method: string;
			body?: unknown;
			op: string;
			call: Recorded;
		}> = [
			{
				path: "/subscriptions",
				method: "GET",
				op: "subscriptions.list",
				call: { method: "listSubscriptions", args: [{ limit: 50 }] },
			},
			{
				path: detail,
				method: "GET",
				op: "subscriptions.get",
				call: { method: "getSubscription", args: [SUBSCRIPTION_ID] },
			},
			{
				path: `${detail}/cancel`,
				method: "POST",
				body: { atPeriodEnd: true, prorate: false },
				op: "subscriptions.cancel",
				call: {
					method: "cancelSubscription",
					args: [SUBSCRIPTION_ID, { atPeriodEnd: true, prorate: false }],
				},
			},
			{
				path: `${detail}/keep`,
				method: "POST",
				body: {},
				op: "subscriptions.keep",
				call: { method: "keepSubscription", args: [SUBSCRIPTION_ID] },
			},
			{
				path: `${detail}/pause`,
				method: "POST",
				body: { invoices: "void" },
				op: "subscriptions.pause",
				call: {
					method: "pauseSubscription",
					args: [SUBSCRIPTION_ID, { invoices: "void" }],
				},
			},
			{
				path: `${detail}/resume`,
				method: "POST",
				body: { billRestOfPeriod: true },
				op: "subscriptions.resume",
				call: {
					method: "resumeSubscription",
					args: [SUBSCRIPTION_ID, { billRestOfPeriod: true }],
				},
			},
		];

		for (const { path, method, body, op, call } of cases) {
			const { lane, calls } = recordingLane();
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			expect(match.route.op, `${method} ${path}`).toBe(op);

			const result = await match.route.handle(url, body);

			expect(result, `${method} ${path}`).toEqual({
				status: 200,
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

		expect(allowed("/subscriptions", "POST")).toEqual(["GET"]);
		expect(allowed(`/subscriptions/${SUBSCRIPTION_ID}`, "PUT")).toEqual([
			"GET",
		]);
		for (const action of ["cancel", "keep", "pause", "resume"]) {
			expect(
				allowed(`/subscriptions/${SUBSCRIPTION_ID}/${action}`, "GET"),
				action,
			).toEqual(["POST"]);
		}
	});

	it("has no create, update or item route", () => {
		const routes = domainRoutes(recordingLane().lane);
		for (const path of [
			`/subscriptions/${SUBSCRIPTION_ID}/items`,
			`/subscriptions/${SUBSCRIPTION_ID}/cancel/now`,
		]) {
			expect(matchDomainRoute(routes, domainUrl(path), "POST"), path).toEqual({
				ok: false,
				reason: "unknown_route",
			});
		}
	});

	it("passes the list's own query through, and refuses a bad one first", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const list = (query: string) => {
			const url = domainUrl(`/subscriptions?${query}`);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error("expected the subscription list to match");
			return match.route.handle(url);
		};

		expect(
			await list(
				`limit=50&status=PAST_DUE&customer=${CUSTOMER_ID}&starting_after=${SUBSCRIPTION_ID}`,
			),
		).toMatchObject({ status: 200 });
		expect(calls).toEqual([
			{
				method: "listSubscriptions",
				args: [
					{
						limit: 50,
						status: "PAST_DUE",
						customer: CUSTOMER_ID,
						startingAfter: SUBSCRIPTION_ID,
					},
				],
			},
		]);

		for (const query of [
			"status=EXPIRED",
			"customer=nope",
			`starting_after=${SUBSCRIPTION_ID}&ending_before=${SUBSCRIPTION_ID}`,
		]) {
			const refused = await list(query);
			expect(refused.status, query).toBe(400);
			expect(refused.body, query).toMatchObject({ code: "invalid_query" });
		}
		// Each decode failed first: the lane was never asked to read.
		expect(calls).toHaveLength(1);
	});
});

describe("studio domain subscription refusals over the routes", () => {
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
	 * records which write callables were reached.
	 */
	const refusingLane = (refusal: Error) => {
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
				update: reject("subscriptions.update"),
				cancel: reject("subscriptions.cancel"),
				pause: reject("subscriptions.pause"),
				resume: reject("subscriptions.resume"),
			},
			checkout: { sessions: { create: unexpected, expire: unexpected } },
			meters: { create: unexpected, update: unexpected, usage: unexpected },
			meterEvents: { create: unexpected },
		};
		// SAFETY: every case here fails inside a write or before it, so no
		// read ever reaches the context.
		const lane = createDomainLane({
			ctxPromise: Promise.resolve({} as DomainContext),
			api,
		});
		const request = async (path: string, body?: unknown) => {
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, "POST");
			if (!match.ok) throw new Error(`expected POST ${path} to match`);
			return match.route.handle(url, body);
		};
		return { request, writes };
	};

	const detail = `/subscriptions/${SUBSCRIPTION_ID}`;

	it("answers each subscription refusal with its code, its status and the api's sentence", async () => {
		const cases: Array<{
			refusal: [number, string];
			path: string;
			body?: unknown;
			answer: [number, string];
		}> = [
			{
				refusal: [400, "SUBSCRIPTION_ALREADY_CANCELED"],
				path: `${detail}/cancel`,
				body: { atPeriodEnd: false, prorate: false },
				answer: [409, "subscription_already_canceled"],
			},
			{
				refusal: [400, "PRORATION_CREDIT_NOT_SUPPORTED"],
				path: `${detail}/cancel`,
				body: { atPeriodEnd: false, prorate: true },
				answer: [400, "proration_credit_not_supported"],
			},
			{
				refusal: [400, "SUBSCRIPTION_ALREADY_CANCELED"],
				path: `${detail}/keep`,
				body: {},
				answer: [409, "subscription_already_canceled"],
			},
			{
				refusal: [400, "INVALID_STATUS_TRANSITION"],
				path: `${detail}/pause`,
				body: { invoices: "draft" },
				answer: [409, "subscription_status_changed"],
			},
			{
				refusal: [400, "SUBSCRIPTION_NOT_PAUSED"],
				path: `${detail}/resume`,
				body: { billRestOfPeriod: false },
				answer: [409, "subscription_status_changed"],
			},
			{
				refusal: [404, "SUBSCRIPTION_NOT_FOUND"],
				path: `${detail}/resume`,
				body: { billRestOfPeriod: false },
				answer: [404, "unknown_subscription"],
			},
		];

		for (const { refusal, path, body, answer } of cases) {
			const sentence = `the api's sentence for ${refusal[1]}`;
			const { request } = refusingLane(
				apiError(refusal[0], refusal[1], sentence),
			);
			expect(await request(path, body), path).toEqual({
				status: answer[0],
				body: { code: answer[1], message: sentence },
			});
		}
	});

	it("refuses a bad body with invalid_input and a malformed id with 404, before any write", async () => {
		const { request, writes } = refusingLane(new Error("unreachable"));

		for (const [path, body] of [
			[`${detail}/cancel`, { atPeriodEnd: true }],
			[`${detail}/cancel`, undefined],
			[`${detail}/pause`, { invoices: "delete" }],
			[`${detail}/resume`, { billRestOfPeriod: "yes" }],
		] as const) {
			expect(await request(path, body), path).toMatchObject({
				status: 400,
				body: { code: "invalid_input" },
			});
		}
		for (const action of ["cancel", "keep", "pause", "resume"]) {
			expect(
				await request(`/subscriptions/sub_nope/${action}`, {
					atPeriodEnd: true,
					prorate: false,
					invoices: "draft",
					billRestOfPeriod: false,
				}),
				action,
			).toMatchObject({ status: 404, body: { code: "unknown_subscription" } });
		}
		expect(writes).toEqual([]);
	});
});

describe("studio domain subscription actions on a read-only connector", () => {
	const sandboxes: string[] = [];
	const makeRoot = async (): Promise<string> => {
		const root = join(
			tmpdir(),
			`senly-studio-subscriptions-${process.pid}-${Math.random().toString(36).slice(2)}`,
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

	it("refuses every subscription action before the lane, and journals each op", async () => {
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
					appName: "studio-subscriptions-read-only-test",
					nodeEnv: "development",
					readOnly: true,
				}),
				domain: domainRoutes(lane),
				journal: createRpcJournal({ root }),
			}),
		);

		const actions = ["cancel", "keep", "pause", "resume"];

		try {
			for (const action of actions) {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}/subscriptions/${SUBSCRIPTION_ID}/${action}`,
					{
						method: "POST",
						headers: {
							"x-studio-token": token,
							"content-type": "application/json",
						},
						body: "{}",
					},
				);
				expect(response.status, action).toBe(403);
				expect(await response.json()).toMatchObject({ code: "read_only" });
			}

			const journaled = await entries(root, actions.length);
			expect(journaled.map((entry) => [entry.op, entry.status])).toEqual(
				actions.map((action) => [`subscriptions.${action}`, 403]),
			);
			expect(calls).toEqual([]);
		} finally {
			await server.stop();
		}
	});
});
