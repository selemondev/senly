/**
 * The system lane, against fake sources: the SSE frame shape, replay-then-live
 * ordering, Last-Event-ID slicing, filters applied to both halves, the
 * heartbeat comment, and the settle-once lifecycle. No database and no
 * socket — the route writes into a recording response, so the assertions
 * read exactly the bytes a client would.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, it, vi } from "vitest";

import { createSystemLane, resolveSystemRoute } from "../src/lanes/system";
import type {
	LogStreamSource,
	StreamSettler,
	SystemContext,
	SystemRoute,
} from "../src/lanes/system";
import {
	EVENTS_STREAM_PATH,
	LOGS_STREAM_PATH,
	STREAM_HEARTBEAT_MS,
	SYSTEM_LANE_BASE,
} from "../src/lanes/system/contract";
import type { RuntimeEventFrame } from "../src/lanes/system/contract";
import { serializeComment, serializeFrame } from "../src/lanes/system/stream";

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

const fakeRequest = (headers: Record<string, string> = {}): IncomingMessage =>
	({ headers }) as unknown as IncomingMessage;

/**
 * A ServerResponse stand-in: records what the route would put on the wire.
 * `writeHead` is recorded separately from `statusCode`/`setHeader` because
 * the lane reserves `writeHead` for opening a stream — "did it run" is the
 * observable difference between an answered error and an opened tail.
 */
const fakeResponse = () => {
	const written: string[] = [];
	const bodies: string[] = [];
	const headerCalls: Array<{
		status: number;
		headers: Record<string, string>;
	}> = [];
	const setHeaders = new Map<string, string>();
	const listeners = new Map<string, Array<() => void>>();
	const raw = {
		statusCode: 200,
		writableFinished: false,
		writeHead(status: number, headers: Record<string, string> = {}) {
			headerCalls.push({ status, headers: { ...headers } });
			raw.statusCode = status;
		},
		flushHeaders() {},
		setHeader(name: string, value: string) {
			setHeaders.set(name.toLowerCase(), value);
		},
		write(chunk: string) {
			written.push(chunk);
			return true;
		},
		end(chunk?: string) {
			if (chunk !== undefined) bodies.push(chunk);
		},
		on(event: string, listener: () => void) {
			const current = listeners.get(event) ?? [];
			current.push(listener);
			listeners.set(event, current);
		},
	};
	const emit = (event: string): void => {
		for (const listener of [...(listeners.get(event) ?? [])]) listener();
	};
	return {
		raw,
		response: raw as unknown as ServerResponse,
		written,
		bodies,
		headerCalls,
		setHeaders,
		emit,
	};
};

const settleRecorder = (): {
	settlements: Array<{ events: number; streamMs: number }>;
	settle: StreamSettler;
} => {
	const settlements: Array<{ events: number; streamMs: number }> = [];
	return {
		settlements,
		settle: (info) => {
			settlements.push(info);
		},
	};
};

/**
 * Fakes @senly/logger's default stream, filter semantics included: `recent`
 * takes a filter, `subscribe` applies its own options filter, exactly as the
 * real module does.
 */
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
	return { source, subscriptions, push };
};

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
	return { ctx, listeners, emit };
};

const laneRoutes = (
	logStream: LogStreamSource,
	ctx: SystemContext,
): Array<SystemRoute> =>
	createSystemLane({
		ctxPromise: Promise.resolve(ctx),
		logStream,
	}).routes;

const routeFor = (
	routes: Array<SystemRoute>,
	op: "logs.stream" | "events.stream",
): SystemRoute => {
	const route = routes.find((candidate) => candidate.op === op);
	if (route === undefined) throw new Error(`${op} route missing`);
	return route;
};

const countFrames = (written: string[], event: string): number =>
	written.filter((chunk) => chunk.includes(`event: ${event}\n`)).length;

const local = (path: string, query = ""): URL =>
	new URL(`http://studio.local${path}${query}`);

describe("system lane streams", () => {
	it("replays the buffered records, then follows live pushes, in order", async () => {
		const logs = fakeLogSource([
			record("log-1", "error", "first"),
			record("log-2", "info", "second"),
			record("log-3", "warn", "third"),
		]);
		const route = routeFor(
			laneRoutes(logs.source, fakeContext().ctx),
			"logs.stream",
		);
		const harness = fakeResponse();
		const { settlements, settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(LOGS_STREAM_PATH),
			null,
			settle,
		);

		const replayed = harness.written.join("");
		expect(replayed.startsWith("event: connected")).toBe(true);
		expect(countFrames(harness.written, "log")).toBe(3);
		expect(
			replayed.indexOf('"message":"first"') <
				replayed.indexOf('"message":"second"') &&
				replayed.indexOf('"message":"second"') <
					replayed.indexOf('"message":"third"'),
		).toBe(true);

		logs.push(record("log-4", "error", "fourth"));
		expect(countFrames(harness.written, "log")).toBe(4);

		harness.emit("close");
		expect(settlements).toHaveLength(1);
		expect(settlements[0]?.events).toBe(5);
	});

	it("slices replay after the last event id, header over query, unknown id replays all", async () => {
		const logs = fakeLogSource([
			record("log-1", "error", "first"),
			record("log-2", "info", "second"),
			record("log-3", "warn", "third"),
		]);
		const route = routeFor(
			laneRoutes(logs.source, fakeContext().ctx),
			"logs.stream",
		);
		const { settle } = settleRecorder();

		const byQuery = fakeResponse();
		await route.handle(
			fakeRequest(),
			byQuery.response,
			local(LOGS_STREAM_PATH, "?last_event_id=log-2"),
			null,
			settle,
		);
		const sliced = byQuery.written.join("");
		expect(countFrames(byQuery.written, "log")).toBe(1);
		expect(sliced.includes('"message":"third"')).toBe(true);
		expect(sliced.includes('"message":"second"')).toBe(false);

		const byHeader = fakeResponse();
		await route.handle(
			fakeRequest({ "last-event-id": "log-2" }),
			byHeader.response,
			local(LOGS_STREAM_PATH, "?last_event_id=log-1"),
			null,
			settle,
		);
		expect(countFrames(byHeader.written, "log")).toBe(1);
		expect(byHeader.written.join("").includes('"message":"third"')).toBe(true);

		const byUnknown = fakeResponse();
		await route.handle(
			fakeRequest({ "last-event-id": "log-gone" }),
			byUnknown.response,
			local(LOGS_STREAM_PATH),
			null,
			settle,
		);
		expect(countFrames(byUnknown.written, "log")).toBe(3);

		byQuery.emit("close");
		byHeader.emit("close");
		byUnknown.emit("close");
	});

	it("applies the level filter to the replay and to the live subscription", async () => {
		const logs = fakeLogSource([
			record("log-1", "error", "first"),
			record("log-2", "info", "second"),
			record("log-3", "error", "third"),
		]);
		const route = routeFor(
			laneRoutes(logs.source, fakeContext().ctx),
			"logs.stream",
		);
		const harness = fakeResponse();
		const { settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(LOGS_STREAM_PATH, "?level=error"),
			null,
			settle,
		);
		expect(countFrames(harness.written, "log")).toBe(2);
		expect(harness.written.join("").includes('"message":"second"')).toBe(false);

		logs.push(record("log-4", "info", "fourth"));
		expect(countFrames(harness.written, "log")).toBe(2);

		logs.push(record("log-5", "error", "fifth"));
		expect(countFrames(harness.written, "log")).toBe(3);

		expect(logs.subscriptions[0]?.options?.filter).toBeTypeOf("function");
		harness.emit("close");
	});

	it("settles once on client disconnect, with the frame count", async () => {
		const logs = fakeLogSource([
			record("log-1", "error", "first"),
			record("log-2", "info", "second"),
			record("log-3", "warn", "third"),
		]);
		const route = routeFor(
			laneRoutes(logs.source, fakeContext().ctx),
			"logs.stream",
		);
		const harness = fakeResponse();
		const { settlements, settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(LOGS_STREAM_PATH),
			null,
			settle,
		);

		harness.emit("close");
		expect(settlements).toHaveLength(1);
		expect(settlements[0]?.events).toBe(4);
		expect(settlements[0]?.streamMs).toBeGreaterThanOrEqual(0);

		harness.emit("close");
		expect(settlements).toHaveLength(1);

		logs.push(record("log-9", "error", "ninth"));
		expect(countFrames(harness.written, "log")).toBe(3);
	});

	it("comments a keepalive on the heartbeat cadence, uncounted", async () => {
		const logs = fakeLogSource([
			record("log-1", "error", "first"),
			record("log-2", "info", "second"),
			record("log-3", "warn", "third"),
		]);
		const route = routeFor(
			laneRoutes(logs.source, fakeContext().ctx),
			"logs.stream",
		);
		const harness = fakeResponse();
		const { settlements, settle } = settleRecorder();

		vi.useFakeTimers();
		try {
			await route.handle(
				fakeRequest(),
				harness.response,
				local(LOGS_STREAM_PATH),
				null,
				settle,
			);

			vi.advanceTimersByTime(STREAM_HEARTBEAT_MS - 1);
			expect(harness.written.join("").includes(": keepalive ")).toBe(false);

			vi.advanceTimersByTime(1);
			expect(harness.written.join("").includes(": keepalive ")).toBe(true);

			harness.emit("close");
		} finally {
			vi.useRealTimers();
		}

		expect(settlements[0]?.events).toBe(4);
	});

	it("answers an unparseable query as json 400, before any stream opens", async () => {
		const route = routeFor(
			laneRoutes(fakeLogSource([]).source, fakeContext().ctx),
			"logs.stream",
		);
		const harness = fakeResponse();
		const { settlements, settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(LOGS_STREAM_PATH, "?level=verbose"),
			"https://ui.local",
			settle,
		);

		expect(harness.headerCalls).toHaveLength(0);
		expect(harness.raw.statusCode).toBe(400);
		expect(harness.setHeaders.get("content-type")).toBe("application/json");
		expect(harness.setHeaders.get("access-control-allow-origin")).toBe(
			"https://ui.local",
		);
		const body = JSON.parse(harness.bodies[0] ?? "");
		expect(body.code).toBe("invalid_query");
		expect(String(body.message)).toContain("level");
		expect(settlements).toHaveLength(0);
	});

	it("answers a context that never booted as no_context 501, opening nothing", async () => {
		const routes = createSystemLane({
			ctxPromise: Promise.reject(new Error("never booted")),
			logStream: fakeLogSource([]).source,
		}).routes;
		const route = routeFor(routes, "events.stream");
		const harness = fakeResponse();
		const { settlements, settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(EVENTS_STREAM_PATH),
			null,
			settle,
		);

		expect(harness.headerCalls).toHaveLength(0);
		expect(harness.raw.statusCode).toBe(501);
		expect(JSON.parse(harness.bodies[0] ?? "")).toEqual({
			code: "no_context",
			message:
				"the instance's context never booted, so its runtime events cannot be streamed.",
		});
		expect(harness.written).toEqual([]);
		expect(settlements).toHaveLength(0);
	});

	it("streams live runtime frames, filtered on the frame's own type", async () => {
		const live = fakeContext();
		const route = routeFor(
			laneRoutes(fakeLogSource([]).source, live.ctx),
			"events.stream",
		);
		const harness = fakeResponse();
		const { settlements, settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(EVENTS_STREAM_PATH, "?type=payment_intent.succeeded"),
			null,
			settle,
		);
		expect(harness.written.join("").startsWith("event: connected")).toBe(true);

		live.emit({
			id: "run-1",
			type: "payment_intent.succeeded",
			timestamp: 1_758_000_000_000,
			data: { apiEvent: { objectType: "payment_intent", objectId: "pi_1" } },
		});
		expect(countFrames(harness.written, "event")).toBe(1);
		expect(harness.written.join("").includes("id: run-1")).toBe(true);

		live.emit({
			id: "run-2",
			type: "customer.created",
			timestamp: 1_758_000_000_001,
			data: {},
		});
		expect(countFrames(harness.written, "event")).toBe(1);

		harness.emit("close");
		expect(settlements[0]?.events).toBe(2);
	});

	it("filters runtime frames on the structured payload's object ref", async () => {
		const live = fakeContext();
		const route = routeFor(
			laneRoutes(fakeLogSource([]).source, live.ctx),
			"events.stream",
		);
		const harness = fakeResponse();
		const { settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(EVENTS_STREAM_PATH, "?object_type=payment_intent"),
			null,
			settle,
		);

		live.emit({
			id: "run-1",
			type: "payment_intent.succeeded",
			timestamp: 1,
			data: { apiEvent: { objectType: "payment_intent", objectId: "pi_1" } },
		});
		expect(countFrames(harness.written, "event")).toBe(1);

		live.emit({
			id: "run-2",
			type: "customer.created",
			timestamp: 2,
			data: { apiEvent: { objectType: "customer", objectId: "cus_1" } },
		});
		live.emit({
			id: "run-3",
			type: "tunnel.connected",
			timestamp: 3,
			data: {},
		});
		expect(countFrames(harness.written, "event")).toBe(1);

		harness.emit("close");
	});

	it("never subscribes to the source when the sentinel write fails first", async () => {
		const logs = fakeLogSource([record("log-1", "error", "first")]);
		const route = routeFor(
			laneRoutes(logs.source, fakeContext().ctx),
			"logs.stream",
		);
		const harness = fakeResponse();
		// The client vanished between flushHeaders and the sentinel: the very
		// first write throws, driving finish() before open() would run.
		let writes = 0;
		harness.raw.write = () => {
			writes += 1;
			if (writes === 1) throw new Error("EPIPE");
			return true;
		};
		const { settlements, settle } = settleRecorder();

		await route.handle(
			fakeRequest(),
			harness.response,
			local(LOGS_STREAM_PATH),
			null,
			settle,
		);

		// No listener leaked onto the process-lifetime source, and the stream
		// settled exactly once.
		expect(logs.subscriptions).toHaveLength(0);
		expect(settlements).toHaveLength(1);
	});

	it("serializes frames and comments to the sse byte format", () => {
		expect(serializeFrame({ id: null, event: "log", data: { a: 1 } })).toBe(
			'event: log\ndata: {"a":1}\n\n',
		);
		expect(
			serializeFrame({ id: "log-7", event: "event", data: { b: 2 } }),
		).toBe('id: log-7\nevent: event\ndata: {"b":2}\n\n');
		expect(serializeComment("keepalive 12")).toBe(": keepalive 12\n\n");
	});
});

describe("resolveSystemRoute", () => {
	const routes = laneRoutes(fakeLogSource([]).source, fakeContext().ctx);

	it("matches a known path and verb", () => {
		const match = resolveSystemRoute(routes, local(LOGS_STREAM_PATH), "GET");
		if (!match.ok) throw new Error("expected a match");
		expect(match.route.op).toBe("logs.stream");
		expect(match.route.method).toBe("GET");
	});

	it("answers another verb as method_not_allowed with GET", () => {
		expect(
			resolveSystemRoute(routes, local(EVENTS_STREAM_PATH), "POST"),
		).toEqual({
			ok: false,
			reason: "method_not_allowed",
			allow: ["GET"],
		});
	});

	it("answers an unmatched path as unknown_route, trailing slash included", () => {
		expect(
			resolveSystemRoute(routes, local(`${LOGS_STREAM_PATH}/`), "GET"),
		).toEqual({ ok: false, reason: "unknown_route" });
		expect(
			resolveSystemRoute(routes, local(`${SYSTEM_LANE_BASE}/nope`), "GET"),
		).toEqual({ ok: false, reason: "unknown_route" });
	});
});
