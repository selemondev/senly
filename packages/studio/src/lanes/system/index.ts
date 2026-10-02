// Server-only: this module touches node:http and the logger, so it must never reach the studio shell.
import type { IncomingMessage, ServerResponse } from "node:http";

import {
	getRecentLogs,
	normalizeLogRecord,
	subscribeToLogs,
} from "@senly/logger/stream";
import type * as z from "zod";

import {
	decodeEventStreamQuery,
	decodeLogStreamQuery,
	EVENTS_STREAM_PATH,
	LOGS_STREAM_PATH,
	STREAM_HEARTBEAT_MS,
	SYSTEM_ERROR_STATUS,
	type EventStreamQuery,
	type LogStreamQuery,
	type RuntimeEventFrame,
	type SystemErrorCode,
} from "./contract";
import { serializeComment, serializeFrame } from "./stream";
import type { StreamFrame } from "./stream";

export {
	decodeEventStreamQuery,
	decodeLogStreamQuery,
	encodeEventStreamQuery,
	encodeLogStreamQuery,
	EVENTS_STREAM_PATH,
	LOGS_STREAM_PATH,
	STREAM_HEARTBEAT_MS,
	SYSTEM_LANE_BASE,
	SYSTEM_ERROR_STATUS,
} from "./contract";
export type {
	EventStreamQuery,
	EventStreamQueryInput,
	LogStreamQuery,
	LogStreamQueryInput,
	RuntimeEventFrame,
	StreamFrameEvent,
	SystemErrorBody,
	SystemErrorCode,
} from "./contract";
export { serializeComment, serializeFrame } from "./stream";
export type { StreamFrame } from "./stream";

/** How a stream reports its close to the connector: counts only. */
export type StreamSettler = (info: {
	events: number;
	streamMs: number;
}) => void;

/** Typed structurally so an app on a newer or older core still fits. */
export type SystemContext = {
	runtimeEvents: {
		subscribe(listener: (event: RuntimeEventFrame) => void): () => void;
	};
};

/** The lane filters normalized records itself, so the source returns everything. */
export type LogStreamSource = {
	recent(): Array<Record<string, unknown>>;
	subscribe(listener: (event: Record<string, unknown>) => void): () => void;
};

export type SystemRoute = {
	method: "GET";
	op: "logs.stream" | "events.stream";
	path: string;
	handle(
		request: IncomingMessage,
		response: ServerResponse,
		url: URL,
		corsOrigin: string | null,
		settle: StreamSettler,
	): Promise<void>;
};

export type SystemMatch =
	| { ok: true; route: SystemRoute }
	| { ok: false; reason: "unknown_route" }
	| { ok: false; reason: "method_not_allowed"; allow: string[] };

/** Exact path match only, because these urls carry no ids; a trailing slash is not a route. */
export const resolveSystemRoute = (
	routes: SystemRoute[],
	url: URL,
	method: string,
): SystemMatch => {
	const onPath = routes.filter((route) => route.path === url.pathname);
	if (onPath.length === 0) return { ok: false, reason: "unknown_route" };

	const route = onPath.find((candidate) => candidate.method === method);
	if (route !== undefined) return { ok: true, route };

	return {
		ok: false,
		reason: "method_not_allowed",
		allow: onPath.map((candidate) => candidate.method),
	};
};

// Uses statusCode and setHeader, not writeHead, because writeHead marks that a stream opened.
const answerJson = (
	response: ServerResponse,
	corsOrigin: string | null,
	code: SystemErrorCode,
	message: string,
): void => {
	response.statusCode = SYSTEM_ERROR_STATUS[code];
	response.setHeader("content-type", "application/json");
	if (corsOrigin !== null) {
		response.setHeader("access-control-allow-origin", corsOrigin);
	}
	response.end(JSON.stringify({ code, message }));
};

/** One issue is what a caller can act on; the rest repeat the same mistake. */
const queryMessage = (error: z.ZodError): string => {
	const issue = error.issues[0];
	return issue === undefined
		? "the stream query could not be parsed."
		: `${issue.path.join(".") || "query"}: ${issue.message}`;
};

const NO_CONTEXT =
	"the instance's context never booted, so its runtime events cannot be streamed.";

// Settles exactly once, on client disconnect or a failed write; the sentinel frame counts, keepalives never do.
const serveStream = (
	response: ServerResponse,
	corsOrigin: string | null,
	settle: StreamSettler,
	open: (send: (frame: StreamFrame) => void) => () => void,
): void => {
	response.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-store",
		"x-accel-buffering": "no",
		...(corsOrigin !== null
			? { "access-control-allow-origin": corsOrigin }
			: {}),
	});
	response.flushHeaders();

	let frames = 0;
	let settled = false;
	let ended = false;
	// `open` returns the unsubscribe only after the sentinel, so a stream dying on that frame finds this cell empty.
	const cleanup: { unsubscribe?: () => void } = {};
	const openedAt = Date.now();

	const end = (): void => {
		if (ended) return;
		ended = true;
		try {
			response.end();
		} catch {
			// The socket is already gone; the settle line is the evidence.
		}
	};

	const finish = (): void => {
		if (settled) return;
		settled = true;
		clearInterval(heartbeat);
		cleanup.unsubscribe?.();
		settle({ events: frames, streamMs: Date.now() - openedAt });
	};

	// A failed write means a dead connection: settle, then end quietly, since the socket cannot take an error either.
	const writeChunk = (chunk: string): boolean => {
		if (settled) return false;
		try {
			return response.write(chunk);
		} catch {
			finish();
			end();
			return false;
		}
	};

	const sendFrame = (frame: StreamFrame): void => {
		if (writeChunk(serializeFrame(frame))) {
			frames += 1;
			return;
		}
		finish();
		end();
	};

	const heartbeat = setInterval(() => {
		if (!writeChunk(serializeComment(`keepalive ${Date.now()}`))) {
			finish();
			end();
		}
	}, STREAM_HEARTBEAT_MS);

	sendFrame({
		id: null,
		event: "connected",
		data: { at: new Date().toISOString() },
	});
	// Subscribe only if the sentinel landed; otherwise the stream already settled and the listener would leak.
	if (!settled) cleanup.unsubscribe = open(sendFrame);

	response.on("close", () => {
		if (!response.writableFinished) finish();
	});
};

const recordId = (record: Record<string, unknown>): string | null =>
	typeof record.id === "string" ? record.id : null;

// The `Last-Event-ID` header wins over `last_event_id`, as in the SDK route.
const lastEventIdFrom = (
	request: IncomingMessage,
	query: LogStreamQuery,
): string | undefined => {
	const header = request.headers["last-event-id"];
	const headerId = Array.isArray(header) ? header[0] : header;
	return headerId !== undefined && headerId !== ""
		? headerId
		: query.lastEventId;
};

const matchesLogFilters = (
	record: Record<string, unknown>,
	query: LogStreamQuery,
): boolean =>
	(query.level === undefined || record.level === query.level) &&
	(query.domain === undefined || record.domain === query.domain) &&
	(query.outcome === undefined || record.outcome === query.outcome);

// Same rule as the SDK route: when the id is not in the buffer, replay everything rather than nothing.
const replayAfter = (
	records: Array<Record<string, unknown>>,
	lastEventId: string | undefined,
): Array<Record<string, unknown>> => {
	if (lastEventId === undefined) return records;
	const seen = records.findIndex((record) => recordId(record) === lastEventId);
	return seen >= 0 ? records.slice(seen + 1) : records;
};

// As in the SDK stream, the object ref lives in the payload's `apiEvent`, not on the frame.
const matchesEventFilters = (
	frame: RuntimeEventFrame,
	query: EventStreamQuery,
): boolean => {
	if (query.type !== undefined && frame.type !== query.type) return false;
	const data = frame.data as {
		apiEvent?: { objectType?: unknown; objectId?: unknown };
	} | null;
	if (
		query.objectType !== undefined &&
		data?.apiEvent?.objectType !== query.objectType
	) {
		return false;
	}
	if (
		query.objectId !== undefined &&
		data?.apiEvent?.objectId !== query.objectId
	) {
		return false;
	}
	return true;
};

export const createSystemLane = (input: {
	/** A context that never boots answers `no_context` json instead of a stream that never frames. */
	ctxPromise: Promise<SystemContext>;
	/** Defaults to `@senly/logger/stream`, the same module-level stream the SDK's log route reads. */
	logStream?: LogStreamSource;
}): { routes: SystemRoute[] } => {
	// Fold the rejection now, or a context that never boots leaves an unhandled rejection that kills the connector.
	const context = input.ctxPromise.then(
		(ctx) => ({ ok: true as const, ctx }),
		(cause: unknown) => ({ ok: false as const, cause }),
	);

	const source: LogStreamSource = input.logStream ?? {
		recent: () => getRecentLogs(),
		subscribe: (listener) => subscribeToLogs(listener),
	};

	const logsRoute: SystemRoute = {
		method: "GET",
		op: "logs.stream",
		path: LOGS_STREAM_PATH,
		handle: async (request, response, url, corsOrigin, settle) => {
			const parsed = decodeLogStreamQuery(url.searchParams);
			if (!parsed.success) {
				answerJson(
					response,
					corsOrigin,
					"invalid_query",
					queryMessage(parsed.error),
				);
				return;
			}
			const query = parsed.data;
			serveStream(response, corsOrigin, settle, (send) => {
				const sendRecord = (record: Record<string, unknown>): void =>
					send({ id: recordId(record), event: "log", data: record });
				// Replay then subscribe, as the SDK route does, accepting the same one-record gap between the two.
				const replay = replayAfter(
					source
						.recent()
						.map(normalizeLogRecord)
						.filter((record) => matchesLogFilters(record, query)),
					lastEventIdFrom(request, query),
				);
				for (const record of replay) sendRecord(record);
				return source.subscribe((event) => {
					const record = normalizeLogRecord(event);
					if (matchesLogFilters(record, query)) sendRecord(record);
				});
			});
		},
	};

	const eventsRoute: SystemRoute = {
		method: "GET",
		op: "events.stream",
		path: EVENTS_STREAM_PATH,
		handle: async (_request, response, url, corsOrigin, settle) => {
			const parsed = decodeEventStreamQuery(url.searchParams);
			if (!parsed.success) {
				answerJson(
					response,
					corsOrigin,
					"invalid_query",
					queryMessage(parsed.error),
				);
				return;
			}
			const booted = await context;
			if (!booted.ok) {
				answerJson(response, corsOrigin, "no_context", NO_CONTEXT);
				return;
			}
			serveStream(response, corsOrigin, settle, (send) =>
				booted.ctx.runtimeEvents.subscribe((frame) => {
					if (matchesEventFilters(frame, parsed.data)) {
						send({ id: frame.id, event: "event", data: frame });
					}
				}),
			);
		},
	};

	return { routes: [logsRoute, eventsRoute] };
};
