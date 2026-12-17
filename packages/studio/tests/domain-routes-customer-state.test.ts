import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { domainRoutes, matchDomainRoute } from "../src/lanes/domain";
import type { DomainLane } from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const CUSTOMER_ID = "cus_00000000-0000-4000-8000-000000007701";
const STATE_PATH = `/customers/${CUSTOMER_ID}/state`;

type Recorded = { method: string; args: unknown[] };

const recordingLane = () => {
	const calls: Recorded[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]): Promise<never> => {
			calls.push({ method, args });
			// SAFETY: tests assert the route forwards the raw sentinel payload from this lane double.
			return Promise.resolve({ recorded: method } as never);
		};
	const partial: Partial<DomainLane> = {
		getCustomer: record("getCustomer"),
		getCustomerState: record("getCustomerState"),
	};
	// SAFETY: only the customer state routes under test are invoked on this recording double.
	const lane = partial as DomainLane;
	return { lane, calls };
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain customer state route", () => {
	it("resolves GET /customers/:id/state to customers.state and the lane's state read", async () => {
		const { lane, calls } = recordingLane();
		const url = domainUrl(STATE_PATH);
		const match = matchDomainRoute(domainRoutes(lane), url, "GET");
		if (!match.ok) throw new Error(`expected GET ${STATE_PATH} to match`);
		expect(match.route.op).toBe("customers.state");

		expect(await match.route.handle(url)).toEqual({
			status: 200,
			body: { recorded: "getCustomerState" },
		});
		expect(calls).toEqual([
			{ method: "getCustomerState", args: [CUSTOMER_ID] },
		]);
	});

	it("leaves the customer detail route on customers.get", () => {
		const match = matchDomainRoute(
			domainRoutes(recordingLane().lane),
			domainUrl(`/customers/${CUSTOMER_ID}`),
			"GET",
		);
		if (!match.ok) throw new Error("expected the customer route to match");
		expect(match.route.op).toBe("customers.get");
	});

	it("answers a verb the state path lacks with its allow list", () => {
		const match = matchDomainRoute(
			domainRoutes(recordingLane().lane),
			domainUrl(STATE_PATH),
			"POST",
		);
		if (match.ok || match.reason !== "method_not_allowed") {
			throw new Error(`expected POST ${STATE_PATH} to be a 405`);
		}
		expect(match.allow).toEqual(["GET"]);
	});
});

describe("studio domain customer state on a read-only connector", () => {
	const sandboxes: string[] = [];
	const makeRoot = async (): Promise<string> => {
		const root = join(
			tmpdir(),
			`senly-studio-state-${process.pid}-${Math.random().toString(36).slice(2)}`,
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

	const entries = async (root: string): Promise<RpcJournalEntry[]> => {
		for (let attempt = 0; attempt < 80; attempt++) {
			const found = (await readFile(journalPath(root), "utf8").catch(() => ""))
				.split("\n")
				.filter((line) => line !== "")
				.map((line) => {
					// SAFETY: createRpcJournal serializes RpcJournalEntry objects as JSONL lines.
					return JSON.parse(line) as RpcJournalEntry;
				});
			if (found.length >= 1) return found;
			const { promise, resolve } = Promise.withResolvers<void>();
			setTimeout(resolve, 25);
			await promise;
		}
		throw new Error("the journal never reached 1 entry");
	};

	it("serves the state read and journals customers.state", async () => {
		const { lane, calls } = recordingLane();
		const token = generatePairingToken();
		const root = await makeRoot();
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-11-26",
					appName: "studio-state-read-only-test",
					nodeEnv: "development",
					readOnly: true,
					testClocks: false,
					billingTimeZone: "Africa/Nairobi",
				}),
				domain: domainRoutes(lane),
				journal: createRpcJournal({ root }),
			}),
		);

		try {
			const response = await fetch(
				`${server.url}${DOMAIN_LANE_BASE}${STATE_PATH}`,
				{ headers: { "x-studio-token": token } },
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ recorded: "getCustomerState" });
			expect(calls).toEqual([
				{ method: "getCustomerState", args: [CUSTOMER_ID] },
			]);

			const journaled = await entries(root);
			expect(journaled.map((entry) => [entry.op, entry.status])).toEqual([
				["customers.state", 200],
			]);
		} finally {
			await server.stop();
		}
	});
});
