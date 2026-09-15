/**
 * The connector's system-lane mount, against a real connector booted on a
 * free port: the guard, the 404/405/501 translations and the one journal
 * line a stream settles into are socket facts, and only the booted
 * connector proves them. The lane's own suite covers frame shape through
 * fake responses; this one covers the wiring between http, guard, lane and
 * journal, so every case here drives the fake sources through a real
 * socket.
 */
import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createSystemLane } from "../src/lanes/system";
import type {
	LogStreamSource,
	SystemContext,
	SystemRoute,
} from "../src/lanes/system";
import {
	EVENTS_STREAM_PATH,
	LOGS_STREAM_PATH,
	SYSTEM_LANE_BASE,
} from "../src/lanes/system/contract";
import type { RuntimeEventFrame } from "../src/lanes/system/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const servers: Array<() => Promise<void>> = [];
const sandboxes: string[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((stop) => stop()));
	await Promise.all(
		sandboxes
			.splice(0)
			.map((root) =>
				rm(root, { recursive: true, force: true }).catch(() => {}),
			),
	);
});

/**
 * Wait for a condition the connector reaches on its own schedule.
 *
 * The journal line lands from the response's close listener through a
 * serialized append chain, after `fetch` has already resolved — there is no
 * promise the test can await for it. Fake timers cannot drive the work
 * either: it is a real http server and real filesystem writes, not a timer
 * in code under test. So the case polls the observable condition instead
 * of sleeping a guessed duration — a failure then names the condition, not
 * a timeout.
 */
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

const readEntries = async (root: string): Promise<RpcJournalEntry[]> =>
	(await readFile(journalPath(root), "utf8").catch(() => ""))
		.split("\n")
		.filter((line) => line !== "")
		// SAFETY: the journal writes one entry per line.
		.map((line) => JSON.parse(line) as RpcJournalEntry);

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

const record = (
	id: string,
	level: string,
	message: string,
): Record<string, unknown> => ({
	id,
	level,
	domain: "billing",
	outcome: "ok",
	message,
});

/** Fakes @senly/logger's default stream; `push` is its live half. */
const fakeLogSource = (records: Array<Record<string, unknown>>) => {
	const subscriptions: Array<{
		listener: (event: Record<string, unknown>) => void;
		options?: { filter?: (event: Record<string, unknown>) => boolean };
	}> = [];
	const source: LogStreamSource = {
		recent: (filter) =>
			filter === undefined ? [...records] : records.filter(filter),
		subscribe: (listener, options) => {
			subscriptions.push({ listener, options });
			return () => {
				const at = subscriptions.findIndex(
					(subscription) => subscription.listener === listener,
				);
				if (at >= 0) subscriptions.splice(at, 1);
			};
		},
	};
	const push = (entry: Record<string, unknown>): void => {
		for (const subscription of [...subscriptions]) {
			if (subscription.options?.filter && !subscription.options.filter(entry)) {
				continue;
			}
			subscription.listener(entry);
		}
	};
	return { source, push };
};

/** Fakes the booted context's runtime-event bus; `emit` is its live half. */
const fakeContext = () => {
	const listeners: Array<(event: RuntimeEventFrame) => void> = [];
	const ctx: SystemContext = {
		runtimeEvents: {
			subscribe(listener: (event: RuntimeEventFrame) => void): () => void {
				listeners.push(listener);
				return () => {
					const at = listeners.indexOf(listener);
					if (at >= 0) listeners.splice(at, 1);
				};
			},
		},
	};
	const emit = (frame: RuntimeEventFrame): void => {
		for (const listener of [...listeners]) listener(frame);
	};
	return { ctx, emit };
};

const handshake = () =>
	buildHandshake({
		connectorVersion: "0.0.0",
		apiVersion: "2026-08-27",
		appName: "system-routes-test",
		nodeEnv: "development",
		readOnly: false,
	});

/**
 * Boot a connector with a system lane over the fake sources. `ctxPromise`
 * defaults to a resolved fake context; a rejecting one exercises the lane's
 * `no_context` degrade through the real socket.
 */
const bootSystem = async (
	records: Array<Record<string, unknown>> = [],
	ctxPromise?: Promise<SystemContext>,
): Promise<{
	url: string;
	token: string;
	root: string;
	push(entry: Record<string, unknown>): void;
}> => {
	const root = mkdtempSync(join(tmpdir(), "senly-studio-system-"));
	sandboxes.push(root);
	const token = generatePairingToken();
	const logs = fakeLogSource(records);
	const system: { routes: SystemRoute[] } = createSystemLane({
		ctxPromise: ctxPromise ?? Promise.resolve(fakeContext().ctx),
		logStream: logs.source,
	});
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake: handshake(),
			system,
			journal: createRpcJournal({ root }),
		}),
	);
	servers.push(server.stop);
	return { url: server.url, token, root, push: logs.push };
};

const bootBare = async (): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const server = await bootOnFreePort((port) =>
		startStudioConnector({ port, token, handshake: handshake() }),
	);
	servers.push(server.stop);
	return { url: server.url, token };
};

/**
 * One opened tail: the reader pumps the body while `seen` accumulates the
 * decoded bytes, so a case can wait for a frame by its text and then keep
 * asserting over everything that crossed the wire.
 */
const openStream = async (input: {
	url: string;
	token: string;
	headers?: Record<string, string>;
}): Promise<{
	response: Response;
	reader: ReadableStreamDefaultReader<Uint8Array>;
	seen: { text: string };
	abort(): void;
}> => {
	const controller = new AbortController();
	const response = await fetch(input.url, {
		headers: {
			"x-studio-token": input.token,
			accept: "text/event-stream",
			...input.headers,
		},
		signal: controller.signal,
	});
	if (response.body === null) throw new Error("the stream has no body");
	return {
		response,
		reader: response.body.getReader(),
		seen: { text: "" },
		abort: () => controller.abort(),
	};
};

/** Read until `arrived` accepts everything pumped so far. */
const tail = async (
	reader: ReadableStreamDefaultReader<Uint8Array>,
	seen: { text: string },
	arrived: (text: string) => boolean,
): Promise<void> => {
	while (!arrived(seen.text)) {
		const { done, value } = await reader.read();
		if (done) throw new Error("the stream ended before the expected frame");
		seen.text += new TextDecoder().decode(value, { stream: true });
	}
};

describe("studio connector system routes", () => {
	it("journals an unauthenticated stream attempt as a system error", async () => {
		const { url, root } = await bootSystem();

		const denied = await fetch(`${url}${LOGS_STREAM_PATH}`);

		expect(denied.status).toBe(401);
		const [entry] = await entries(root, 1);
		expect(entry).toMatchObject({
			lane: "system",
			op: "logs.stream",
			actor: "studio:dev",
			outcome: "error",
			status: 401,
			method: "GET",
			path: LOGS_STREAM_PATH,
		});
	});

	it("tells a wrong verb apart from a wrong url on the system prefix", async () => {
		const { url, token } = await bootSystem();

		const posted = await fetch(`${url}${LOGS_STREAM_PATH}`, {
			method: "POST",
			headers: { "x-studio-token": token },
		});
		expect(posted.status).toBe(405);
		expect(posted.headers.get("allow")).toBe("GET");
		expect(await posted.json()).toMatchObject({ code: "method_not_allowed" });

		const missing = await fetch(`${url}${SYSTEM_LANE_BASE}/nothing`, {
			headers: { "x-studio-token": token },
		});
		expect(missing.status).toBe(404);
		expect(await missing.json()).toMatchObject({ code: "unknown_route" });
	});

	it("streams live frames, then journals one line with counts", async () => {
		const { url, token, root, push } = await bootSystem();

		const stream = await openStream({
			url: `${url}${LOGS_STREAM_PATH}`,
			token,
		});
		expect(stream.response.status).toBe(200);
		expect(stream.response.headers.get("content-type")).toBe(
			"text/event-stream",
		);

		await tail(stream.reader, stream.seen, (text) =>
			text.includes("event: connected\n"),
		);

		push(record("live-1", "info", "pushed live"));

		await tail(stream.reader, stream.seen, (text) =>
			text.includes("pushed live"),
		);

		stream.abort();
		const lines = await entries(root, 1);
		const entry = lines[lines.length - 1];
		if (entry === undefined) throw new Error("the stream left no journal line");
		// The sentinel counts with the lane's own rule, so connected plus one
		// log frame is two events — the number Task 2 pinned.
		expect(entry).toMatchObject({
			lane: "system",
			op: "logs.stream",
			actor: "studio:dev",
			outcome: "ok",
			status: 200,
			method: "GET",
			path: LOGS_STREAM_PATH,
			events: 2,
		});
		expect(typeof entry.streamMs).toBe("number");
		expect(entry.streamMs).toBeGreaterThanOrEqual(0);
		expect(entry.writeCount).toBeUndefined();
		expect(entry.applied).toBeUndefined();
	});

	it("answers no_context on the events tail when the context never booted", async () => {
		const { url, token } = await bootSystem(
			[],
			Promise.reject(new Error("never booted")),
		);

		const response = await fetch(`${url}${EVENTS_STREAM_PATH}`, {
			headers: { "x-studio-token": token, accept: "text/event-stream" },
		});

		expect(response.status).toBe(501);
		expect(await response.json()).toMatchObject({ code: "no_context" });
	});

	it("refuses both tails on a connector started without a system lane", async () => {
		const { url, token } = await bootBare();

		for (const path of [LOGS_STREAM_PATH, EVENTS_STREAM_PATH]) {
			const response = await fetch(`${url}${path}`, {
				headers: { "x-studio-token": token, accept: "text/event-stream" },
			});
			expect(response.status).toBe(501);
			expect(await response.json()).toEqual({
				code: "no_context",
				message:
					"this connector was started without a system lane, so nothing can be streamed.",
			});
		}
	});

	it("forwards the last-event-id header into the replay slice", async () => {
		const { url, token } = await bootSystem([
			record("r1", "info", "first"),
			record("r2", "info", "second"),
			record("r3", "info", "third"),
		]);

		const stream = await openStream({
			url: `${url}${LOGS_STREAM_PATH}`,
			token,
			headers: { "last-event-id": "r2" },
		});
		await tail(stream.reader, stream.seen, (text) => text.includes("third"));

		// The replay section is record 3 only: the sentinel carries no id, and
		// exactly one log frame crossed the wire.
		expect(stream.seen.text).not.toContain("first");
		expect(stream.seen.text).not.toContain("second");
		expect(stream.seen.text.match(/event: log\n/g)).toHaveLength(1);
		expect(stream.seen.text).toContain("id: r3\n");

		stream.abort();
	});
});
