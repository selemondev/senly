import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DOMAIN_LANE_BASE } from "../src/lanes/domain";
import type { DomainRoute } from "../src/lanes/domain";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const sandboxes: string[] = [];

const makeRoot = async (): Promise<string> => {
	const root = join(
		tmpdir(),
		`senly-studio-journal-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(root, { recursive: true });
	sandboxes.push(root);
	return root;
};

afterEach(async () => {
	await Promise.all(
		sandboxes
			.splice(0)
			.map((root) =>
				rm(root, { recursive: true, force: true }).catch(() => {}),
			),
	);
});

const until = async (
	what: string,
	reached: () => Promise<boolean> | boolean,
): Promise<void> => {
	for (let attempt = 0; attempt < 80; attempt++) {
		if (await reached()) return;
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, 25);
		await promise;
	}
	throw new Error(`${what} never happened`);
};

const ROUTES: DomainRoute[] = [
	{
		method: "GET",
		path: `${DOMAIN_LANE_BASE}/customers`,
		op: "customers.list",
		handle: async () => ({ status: 200, body: { data: [], hasMore: false } }),
	},
	{
		method: "POST",
		path: `${DOMAIN_LANE_BASE}/customers`,
		op: "customers.create",
		handle: async () => ({
			status: 201,
			body: { id: "cus_00000000-0000-4000-8000-000000000000" },
		}),
	},
];

const parseEntry = (line: string): RpcJournalEntry => {
	// SAFETY: createRpcJournal writes one JSON-serialized RpcJournalEntry per line.
	return JSON.parse(line) as RpcJournalEntry;
};

const readEntries = async (root: string): Promise<RpcJournalEntry[]> =>
	(await readFile(journalPath(root), "utf8").catch(() => ""))
		.split("\n")
		.filter((line) => line !== "")
		.map(parseEntry);

const entries = async (
	root: string,
	expected: number,
): Promise<RpcJournalEntry[]> => {
	await until(
		`the journal reaching ${expected} entries`,
		async () => (await readEntries(root)).length >= expected,
	);
	return readEntries(root);
};

const bootJournalled = async (
	root: string,
): Promise<{
	url: string;
	token: string;
	failures: unknown[];
	stop(): Promise<void>;
}> => {
	const token = generatePairingToken();
	const failures: unknown[] = [];
	const journal = createRpcJournal({
		root,
		onError: (error) => {
			failures.push(error);
		},
	});
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-11-26",
				appName: "journal-test",
				nodeEnv: "development",
				readOnly: false,
				testClocks: false,
				billingTimeZone: "Africa/Nairobi",
			}),
			domain: ROUTES,
			journal,
		}),
	);
	return { url: server.url, token, failures, stop: server.stop };
};

describe("studio rpc journal", () => {
	it("appends one entry per rpc, naming lane, op and actor", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			const answered = await fetch(
				`${connector.url}${DOMAIN_LANE_BASE}/customers?limit=5`,
				{ headers: { "x-studio-token": connector.token } },
			);
			expect(answered.status).toBe(200);

			const journaled = await entries(root, 1);
			expect(journaled).toHaveLength(1);
			expect(journaled[0]).toMatchObject({
				lane: "domain",
				op: "customers.list",
				actor: "studio:development",
				outcome: "ok",
				status: 200,
				method: "GET",
				path: `${DOMAIN_LANE_BASE}/customers`,
			});
			expect(journaled[0]?.at).toMatch(
				/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
			);
		} finally {
			await connector.stop();
		}
	});

	it("records the development environment as the actor on a domain write", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			const answered = await fetch(
				`${connector.url}${DOMAIN_LANE_BASE}/customers`,
				{
					method: "POST",
					headers: {
						"x-studio-token": connector.token,
						"content-type": "application/json",
					},
					body: JSON.stringify({ email: "ada@example.com" }),
				},
			);
			expect(answered.status).toBe(201);

			const journaled = await entries(root, 1);
			expect(journaled[0]).toMatchObject({
				lane: "domain",
				op: "customers.create",
				actor: "studio:development",
				outcome: "ok",
				status: 201,
				method: "POST",
			});
		} finally {
			await connector.stop();
		}
	});

	it("appends across requests instead of rewriting, and records a miss", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			await fetch(`${connector.url}${DOMAIN_LANE_BASE}/customers`, {
				headers: { "x-studio-token": connector.token },
			});
			await entries(root, 1);
			const afterFirst = await readFile(journalPath(root), "utf8");

			const missed = await fetch(`${connector.url}${DOMAIN_LANE_BASE}/nope`, {
				headers: { "x-studio-token": connector.token },
			});
			expect(missed.status).toBe(404);

			const journaled = await entries(root, 2);
			expect(journaled).toHaveLength(2);
			expect(
				(await readFile(journalPath(root), "utf8")).startsWith(afterFirst),
			).toBe(true);
			expect(journaled[0]?.op).toBe("customers.list");
			expect(journaled[1]).toMatchObject({
				lane: "domain",
				op: "unknown",
				outcome: "error",
				status: 404,
			});
		} finally {
			await connector.stop();
		}
	});

	it("never journals the shell or its assets", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			const page = await fetch(connector.url);
			expect(page.status).toBe(200);

			const answered = await fetch(
				`${connector.url}${DOMAIN_LANE_BASE}/customers`,
				{ headers: { "x-studio-token": connector.token } },
			);
			expect(answered.status).toBe(200);

			const journaled = await entries(root, 1);
			expect(journaled).toHaveLength(1);
			expect(journaled[0]?.path).toBe(`${DOMAIN_LANE_BASE}/customers`);
		} finally {
			await connector.stop();
		}
	});

	it("keeps serving when the journal cannot be written", async () => {
		const root = await makeRoot();
		await writeFile(join(root, ".senly"), "not a directory\n");
		const connector = await bootJournalled(root);
		try {
			const answered = await fetch(
				`${connector.url}${DOMAIN_LANE_BASE}/customers`,
				{ headers: { "x-studio-token": connector.token } },
			);
			expect(answered.status).toBe(200);
			expect(await answered.json()).toEqual({ data: [], hasMore: false });

			await until(
				"the journal reporting its write failure",
				() => connector.failures.length > 0,
			);
		} finally {
			await connector.stop();
		}
	});

	it("rotates once past its size cap without rewriting entries", async () => {
		const root = await makeRoot();
		const first: RpcJournalEntry = {
			at: "2026-09-12T00:00:00.000Z",
			lane: "domain",
			op: "customers.list",
			actor: "studio:development",
			outcome: "ok",
			status: 200,
			method: "GET",
			path: `${DOMAIN_LANE_BASE}/customers`,
		};
		const width = Buffer.byteLength(`${JSON.stringify(first)}\n`);
		const journal = createRpcJournal({ root, maxBytes: width + 1 });
		journal.record(first);
		journal.record({ ...first, op: "customers.get", status: 200 });
		await journal.flush();

		const live = await readFile(journalPath(root), "utf8");
		const rotated = await readFile(`${journalPath(root)}.1`, "utf8");
		expect(live.trim().split("\n")).toHaveLength(1);
		expect(parseEntry(live.trim()).op).toBe("customers.get");
		expect(parseEntry(rotated.trim()).op).toBe("customers.list");
	});
});
