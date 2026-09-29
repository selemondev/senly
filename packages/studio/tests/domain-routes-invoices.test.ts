import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

/**
 * The invoice routes: which op and lane method each path and verb resolve
 * to, the 404/405 split, the query the list forwards, the status each
 * invoice refusal answers with, and the read-only connector refusing every
 * invoice write before it reaches the lane while the journal still names
 * the op. No database: `matchDomainRoute` is pure, the refusals come from
 * fake callables, and the connector gate runs before any lane method.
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

const INVOICE_ID = "in_00000000-0000-4000-8000-000000007300";
const CUSTOMER_ID = "cus_00000000-0000-4000-8000-000000007301";
const LINE_ID = "il_7";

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
	// SAFETY: only the invoice routes run here, and each reaches only the
	// invoice methods this lane defines.
	const lane = {
		listInvoices: record("listInvoices"),
		getInvoice: record("getInvoice"),
		createInvoice: record("createInvoice"),
		updateInvoice: record("updateInvoice"),
		finalizeInvoice: record("finalizeInvoice"),
		voidInvoice: record("voidInvoice"),
		markInvoiceUncollectible: record("markInvoiceUncollectible"),
		createInvoiceLine: record("createInvoiceLine"),
		updateInvoiceLine: record("updateInvoiceLine"),
		deleteInvoiceLine: record("deleteInvoiceLine"),
	} as unknown as DomainLane;
	return { lane, calls };
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain invoice routes", () => {
	it("resolves every invoice path and verb to its op and lane method", async () => {
		const body = { description: "Retainer" };
		const detail = `/invoices/${INVOICE_ID}`;
		const line = `${detail}/lines/${LINE_ID}`;
		const cases: Array<{
			path: string;
			method: string;
			op: string;
			status: number;
			call: Recorded;
		}> = [
			{
				path: "/invoices",
				method: "GET",
				op: "invoices.list",
				status: 200,
				call: { method: "listInvoices", args: [{ limit: 25 }] },
			},
			{
				path: detail,
				method: "GET",
				op: "invoices.get",
				status: 200,
				call: { method: "getInvoice", args: [INVOICE_ID] },
			},
			{
				path: "/invoices",
				method: "POST",
				op: "invoices.create",
				status: 201,
				call: { method: "createInvoice", args: [body] },
			},
			{
				path: detail,
				method: "PUT",
				op: "invoices.update",
				status: 200,
				call: { method: "updateInvoice", args: [INVOICE_ID, body] },
			},
			{
				path: `${detail}/finalize`,
				method: "POST",
				op: "invoices.finalize",
				status: 200,
				call: { method: "finalizeInvoice", args: [INVOICE_ID] },
			},
			{
				path: `${detail}/void`,
				method: "POST",
				op: "invoices.void",
				status: 200,
				call: { method: "voidInvoice", args: [INVOICE_ID] },
			},
			{
				path: `${detail}/mark_uncollectible`,
				method: "POST",
				op: "invoices.mark_uncollectible",
				status: 200,
				call: { method: "markInvoiceUncollectible", args: [INVOICE_ID] },
			},
			{
				path: `${detail}/lines`,
				method: "POST",
				op: "invoice_lines.create",
				status: 201,
				call: { method: "createInvoiceLine", args: [INVOICE_ID, body] },
			},
			{
				path: line,
				method: "PUT",
				op: "invoice_lines.update",
				status: 200,
				call: {
					method: "updateInvoiceLine",
					args: [INVOICE_ID, LINE_ID, body],
				},
			},
			{
				path: line,
				method: "DELETE",
				op: "invoice_lines.delete",
				status: 200,
				call: { method: "deleteInvoiceLine", args: [INVOICE_ID, LINE_ID] },
			},
		];

		for (const { path, method, op, status, call } of cases) {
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
			return [...match.allow].sort();
		};

		expect(allowed(`/invoices/${INVOICE_ID}`, "PATCH")).toEqual(["GET", "PUT"]);
		expect(allowed(`/invoices/${INVOICE_ID}/finalize`, "GET")).toEqual([
			"POST",
		]);
		expect(allowed(`/invoices/${INVOICE_ID}/lines`, "GET")).toEqual(["POST"]);
		expect(allowed(`/invoices/${INVOICE_ID}/lines/${LINE_ID}`, "POST")).toEqual(
			["DELETE", "PUT"],
		);
	});

	it("has no pay route, and no deeper line path", () => {
		const routes = domainRoutes(recordingLane().lane);
		for (const path of [
			`/invoices/${INVOICE_ID}/pay`,
			`/invoices/${INVOICE_ID}/lines/${LINE_ID}/extra`,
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
			const url = domainUrl(`/invoices?${query}`);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error("expected the invoice list to match");
			return match.route.handle(url);
		};

		expect(
			await list(`status=OPEN&customer=${CUSTOMER_ID}&number=%20inv-1001%20`),
		).toMatchObject({ status: 200 });
		expect(calls).toEqual([
			{
				method: "listInvoices",
				args: [
					{
						limit: 25,
						status: "OPEN",
						customer: CUSTOMER_ID,
						number: "INV-1001",
					},
				],
			},
		]);

		const refused = await list("status=PENDING");
		expect(refused.status).toBe(400);
		expect(refused.body).toMatchObject({ code: "invalid_query" });
		// The decode failed first: the lane was never asked to read.
		expect(calls).toHaveLength(1);
	});
});

describe("studio domain invoice refusals over the routes", () => {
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
	 * A real lane over callables that all refuse with `refusal`, except the
	 * line lookup, which finds the line on {@link INVOICE_ID}. `writes` records
	 * which write callables were reached.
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
				create: reject("invoices.create"),
				update: reject("invoices.update"),
				finalize: reject("invoices.finalize"),
				void: reject("invoices.void"),
				markUncollectible: reject("invoices.markUncollectible"),
			},
			invoiceItems: {
				create: reject("invoiceItems.create"),
				retrieve: async () => ({ id: LINE_ID, invoice_id: INVOICE_ID }),
				update: reject("invoiceItems.update"),
				delete: reject("invoiceItems.delete"),
			},
			subscriptions: {
				update: unexpected,
				cancel: unexpected,
				pause: unexpected,
				resume: unexpected,
			},
			checkout: { sessions: { create: unexpected, expire: unexpected } },
			meters: { create: unexpected, update: unexpected, usage: unexpected },
			meterEvents: { create: unexpected },
		};
		// SAFETY: every case here fails inside a write, before any read.
		const lane = createDomainLane({
			ctxPromise: Promise.resolve({} as DomainContext),
			api,
		});
		const request = async (method: string, path: string, body?: unknown) => {
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			return match.route.handle(url, body);
		};
		return { request, writes };
	};

	it("answers each invoice refusal with its code, its status and the api's sentence", async () => {
		const cases: Array<{
			refusal: [number, string];
			method: string;
			path: string;
			body?: unknown;
			answer: [number, string];
		}> = [
			{
				refusal: [400, "INVOICE_NO_LINE_ITEMS"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/finalize`,
				answer: [400, "invoice_has_no_lines"],
			},
			{
				refusal: [400, "INVOICE_NOT_DRAFT"],
				method: "PUT",
				path: `/invoices/${INVOICE_ID}`,
				body: { description: "Late" },
				answer: [409, "invoice_not_draft"],
			},
			{
				refusal: [409, "INVOICE_NOT_DRAFT"],
				method: "PUT",
				path: `/invoices/${INVOICE_ID}/lines/${LINE_ID}`,
				body: { quantity: 2 },
				answer: [409, "invoice_not_draft"],
			},
			{
				refusal: [400, "INVOICE_ALREADY_VOIDED"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/void`,
				answer: [409, "invoice_status_changed"],
			},
			{
				refusal: [409, "INVALID_STATUS_TRANSITION"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/mark_uncollectible`,
				answer: [409, "invoice_status_changed"],
			},
			{
				refusal: [404, "INVOICE_NOT_FOUND"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/finalize`,
				answer: [404, "unknown_invoice"],
			},
		];

		for (const { refusal, method, path, body, answer } of cases) {
			const sentence = `the api's sentence for ${refusal[1]}`;
			const { request } = refusingLane(
				apiError(refusal[0], refusal[1], sentence),
			);
			expect(await request(method, path, body), `${method} ${path}`).toEqual({
				status: answer[0],
				body: { code: answer[1], message: sentence },
			});
		}
	});

	it("refuses malformed ids with 404 before any write", async () => {
		const { request, writes } = refusingLane(new Error("unreachable"));

		expect(await request("POST", "/invoices/in_nope/finalize")).toMatchObject({
			status: 404,
			body: { code: "unknown_invoice" },
		});
		expect(
			await request("DELETE", `/invoices/${INVOICE_ID}/lines/il_x`),
		).toMatchObject({ status: 404, body: { code: "unknown_invoice_line" } });
		expect(writes).toEqual([]);
	});
});

describe("studio domain invoice writes on a read-only connector", () => {
	const sandboxes: string[] = [];
	const makeRoot = async (): Promise<string> => {
		const root = join(
			tmpdir(),
			`senly-studio-invoices-${process.pid}-${Math.random().toString(36).slice(2)}`,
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

	it("refuses every invoice write before the lane, and journals each op", async () => {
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
					appName: "studio-invoices-read-only-test",
					nodeEnv: "development",
					readOnly: true,
				}),
				domain: domainRoutes(lane),
				journal: createRpcJournal({ root }),
			}),
		);

		const writes: Array<[string, string, string]> = [
			["POST", "/invoices", "invoices.create"],
			["PUT", `/invoices/${INVOICE_ID}`, "invoices.update"],
			["POST", `/invoices/${INVOICE_ID}/finalize`, "invoices.finalize"],
			["POST", `/invoices/${INVOICE_ID}/void`, "invoices.void"],
			[
				"POST",
				`/invoices/${INVOICE_ID}/mark_uncollectible`,
				"invoices.mark_uncollectible",
			],
			["POST", `/invoices/${INVOICE_ID}/lines`, "invoice_lines.create"],
			[
				"PUT",
				`/invoices/${INVOICE_ID}/lines/${LINE_ID}`,
				"invoice_lines.update",
			],
			[
				"DELETE",
				`/invoices/${INVOICE_ID}/lines/${LINE_ID}`,
				"invoice_lines.delete",
			],
		];

		try {
			for (const [method, path] of writes) {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}${path}`,
					{
						method,
						headers: {
							"x-studio-token": token,
							"content-type": "application/json",
						},
						body: method === "DELETE" ? undefined : "{}",
					},
				);
				expect(response.status, `${method} ${path}`).toBe(403);
				expect(await response.json()).toMatchObject({ code: "read_only" });
			}

			const journaled = await entries(root, writes.length);
			expect(journaled.map((entry) => [entry.op, entry.status])).toEqual(
				writes.map(([, , op]) => [op, 403]),
			);
			expect(calls).toEqual([]);
		} finally {
			await server.stop();
		}
	});
});
