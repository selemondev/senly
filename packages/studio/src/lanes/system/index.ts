/**
 * The connector's system lane: two GET-only SSE tails under
 * `/api/studio/system` — the logger's default stream (replay plus live) and
 * the booted context's runtime-event bus. Server-only by construction: this
 * module touches node:http and the logger, and must never reach the studio
 * shell; the wire contract it serves lives in `contract.ts`, which is the
 * shared half.
 *
 * The connector mounts these routes behind its existing guard (token header,
 * origin pinning) and reads the CORS origin it already resolved. A route
 * answers its own failures as json before any stream opens; from headers on,
 * the only failure mode is the connection itself, and settlement — counts
 * only, never frame text — reaches the connector's journal through
 * {@link StreamSettler}, exactly once per stream.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

import { getRecentLogs, subscribeToLogs } from "@senly/logger/stream";
import * as z from "zod";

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

/**
 * The booted instance's `$context`, reached structurally: the events tail
 * needs exactly its runtime-event bus, and an app's newer or older core still
 * fits.
 */
export type SystemContext = {
	runtimeEvents: {
		subscribe(listener: (event: RuntimeEventFrame) => void): () => void;
	};
};

/**
 * The logger's default stream, reached structurally: `recent` replays the
 * record buffer and `subscribe` follows live. The lane filters itself, on the
 * normalized record ({@link logRecordFrom}), so the source is asked for
 * everything. Typed through the alias so tests inject fakes while the real
 * `@senly/logger/stream` stays the default.
 */
export type LogStreamSource = {
	recent(): Array<Record<string, unknown>>;
	subscribe(listener: (event: Record<string, unknown>) => void): () => void;
};

/** One entry of the table the connector mounts. */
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

/**
 * What {@link resolveSystemRoute} decides. A path that exists under another
 * verb is a different answer from a path that does not exist: the first is a
 * bug in the caller's request, the second is a bug in its url.
 */
export type SystemMatch =
	| { ok: true; route: SystemRoute }
	| { ok: false; reason: "unknown_route" }
	| { ok: false; reason: "method_not_allowed"; allow: string[] };

/**
 * Resolve a request against the lane's route table, exact path match only:
 * these urls carry no ids, so anything else — a trailing slash included — is
 * simply not a route.
 */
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

/**
 * Answer a lane failure as json, before any stream opens. `statusCode` and
 * `setHeader`, never `writeHead`: whether `writeHead` ran stays a marker for
 * "a stream opened", in the connector and in the tests alike.
 */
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

/**
 * Open the stream and own its lifecycle: the `connected` sentinel, the
 * heartbeat comment, and exactly one settlement — on client disconnect
 * (`close` before `writableFinished`), or on a socket that refused or threw
 * on a write. `open` subscribes the tail's own source and returns its
 * unsubscribe; the sentinel frame counts, keepalive comments never do.
 */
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
	// The unsubscribe handle is late-bound — `open` hands it back only after
	// the sentinel frame — so it lives in a cell that a stream dying on that
	// very frame finds empty, never half-initialized.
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

	// A write that returns false or throws is a dead connection caught by the
	// heartbeat rather than by silence: settle, then end once — quietly,
	// because a socket that cannot take a frame cannot take an error either.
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
	// Subscribe only if the sentinel frame landed. A client that vanished
	// between flushHeaders and this point already drove sendFrame → finish,
	// so settled is set; opening here would leak a listener on a
	// process-lifetime stream into the now-inert cleanup cell.
	if (!settled) cleanup.unsubscribe = open(sendFrame);

	response.on("close", () => {
		if (!response.writableFinished) finish();
	});
};

/** The record's own `id`, when it has one — what `Last-Event-ID` names. */
const recordId = (record: Record<string, unknown>): string | null =>
	typeof record.id === "string" ? record.id : null;

/**
 * The resumption point: the `Last-Event-ID` header first, the query's
 * `last_event_id` second — the SDK route's own ordering.
 */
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

/** A text field that reads as absent when it is missing or the wrong shape. */
const optionalText = z.string().optional().catch(undefined);

/**
 * Where a runtime-event record — the SDK's `emitEvent` — keeps its summary:
 * `domain`, `action` and `outcome` in `event.data`, the message in
 * `requestLogs`. Every part is optional and a wrong shape reads as absent, so
 * any other record parses to nothing to lift instead of failing.
 */
const nestedSummarySchema = z.object({
	event: z
		.object({
			type: optionalText,
			data: z
				.object({
					domain: optionalText,
					action: optionalText,
					outcome: optionalText,
				})
				.optional()
				.catch(undefined),
		})
		.optional()
		.catch(undefined),
	requestLogs: z
		.array(z.object({ message: optionalText }).catch({}))
		.optional()
		.catch(undefined),
});

/** The facets a runtime-event record keeps in its event payload. */
const PAYLOAD_FACETS = ["domain", "action", "outcome"] as const;

/**
 * One log record in the shape the tail renders and the filters match: the
 * summary facets at the top level. A runtime-event record keeps them nested
 * ({@link nestedSummarySchema}), so they are lifted here, once, for display
 * and filter alike. A field the record already carries at the top level wins,
 * the nested originals stay where they are, and a record with nothing to lift
 * is returned as is.
 */
const logRecordFrom = (
	record: Record<string, unknown>,
): Record<string, unknown> => {
	const nested = nestedSummarySchema.parse(record);
	const lifted: Record<string, string> = {};
	let lifts = false;
	for (const key of PAYLOAD_FACETS) {
		const value = nested.event?.data?.[key];
		if (record[key] === undefined && value !== undefined) {
			lifted[key] = value;
			lifts = true;
		}
	}
	if (record.message === undefined) {
		const message = nested.requestLogs?.at(-1)?.message ?? nested.event?.type;
		if (message !== undefined) {
			lifted.message = message;
			lifts = true;
		}
	}
	return lifts ? { ...record, ...lifted } : record;
};

/** The logs filter, read off the normalized record's top-level facets. */
const matchesLogFilters = (
	record: Record<string, unknown>,
	query: LogStreamQuery,
): boolean =>
	(query.level === undefined || record.level === query.level) &&
	(query.domain === undefined || record.domain === query.domain) &&
	(query.outcome === undefined || record.outcome === query.outcome);

/**
 * The buffer half of resumption, on the SDK route's exact rule: slice after
 * the id when the buffer holds it, replay everything when it does not — a
 * reader that fell off the world gets the whole history, not nothing.
 */
const replayAfter = (
	records: Array<Record<string, unknown>>,
	lastEventId: string | undefined,
): Array<Record<string, unknown>> => {
	if (lastEventId === undefined) return records;
	const seen = records.findIndex((record) => recordId(record) === lastEventId);
	return seen >= 0 ? records.slice(seen + 1) : records;
};

/**
 * The events filter, on the SDK stream's own matches: `type` is the frame's
 * own field, while the object ref lives where the runtime event keeps it, in
 * the structured payload's `apiEvent`.
 */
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
	/**
	 * The booted instance's `$context`, as a promise: the events tail resolves
	 * it before any headers move, and a context that never boots answers as
	 * `no_context` json rather than as a stream that never frames.
	 */
	ctxPromise: Promise<SystemContext>;
	/**
	 * The logger's default stream. Injectable so tests fake it; the default
	 * is the real `@senly/logger/stream` — the same module-level stream the
	 * SDK's own log route reads, so the connector sees the instance's records
	 * exactly when both resolve the same module.
	 */
	logStream?: LogStreamSource;
}): { routes: SystemRoute[] } => {
	// Fold the rejection once, at construction: a context that never boots
	// would otherwise leave an unhandled rejection behind and kill the
	// connector before any request arrives.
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
				// Replay the buffer, then subscribe — the SDK route's own
				// ordering, with the same one-record miss a reader between the
				// two halves accepts there. The last-seen id is looked up among
				// the matching records, as the SDK route does.
				const replay = replayAfter(
					source
						.recent()
						.map(logRecordFrom)
						.filter((record) => matchesLogFilters(record, query)),
					lastEventIdFrom(request, query),
				);
				for (const record of replay) sendRecord(record);
				return source.subscribe((event) => {
					const record = logRecordFrom(event);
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
