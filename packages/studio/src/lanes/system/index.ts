import {
	getRecentLogs,
	normalizeLogRecord,
	subscribeToLogs,
} from "@senly/logger/stream";
import * as z from "zod";

import type { StudioRequest, StudioResponse } from "../../server/transport";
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

export type StreamSettler = (info: {
	events: number;
	streamMs: number;
}) => void;

export type SystemContext = {
	runtimeEvents: {
		subscribe(listener: (event: RuntimeEventFrame) => void): () => void;
	};
};

export interface LogRecord {
	id?: unknown;
	level?: unknown;
	domain?: unknown;
	outcome?: unknown;
}

export type LogStreamSource = {
	recent(): Array<LogRecord>;
	subscribe(listener: (event: LogRecord) => void): () => void;
};

export type SystemLane = {
	routes: SystemRoute[];
};

export type SystemRoute = {
	method: "GET";
	op: "logs.stream" | "events.stream";
	path: string;
	handle(
		request: StudioRequest,
		response: StudioResponse,
		url: URL,
		corsOrigin: string | null,
		settle: StreamSettler,
	): Promise<void>;
};

export type SystemMatch =
	| { ok: true; route: SystemRoute }
	| { ok: false; reason: "unknown_route" }
	| { ok: false; reason: "method_not_allowed"; allow: string[] };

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

const answerJson = (
	response: StudioResponse,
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

const queryMessage = (error: z.ZodError): string => {
	const issue = error.issues[0];
	return issue === undefined
		? "the stream query could not be parsed."
		: `${issue.path.join(".") || "query"}: ${issue.message}`;
};

const NO_CONTEXT =
	"the instance's context never booted, so its runtime events cannot be streamed.";

const serveStream = (
	response: StudioResponse,
	corsOrigin: string | null,
	settle: StreamSettler,
	open: (send: (frame: StreamFrame) => void) => () => void,
): void => {
	const baseHeaders = {
		"content-type": "text/event-stream",
		"cache-control": "no-store",
		"x-accel-buffering": "no",
	};
	response.writeHead(
		200,
		corsOrigin !== null
			? { ...baseHeaders, "access-control-allow-origin": corsOrigin }
			: baseHeaders,
	);
	response.flushHeaders?.();

	let frames = 0;
	let settled = false;
	let ended = false;
	let unsubscribe: (() => void) | undefined;
	const openedAt = Date.now();

	const end = (): void => {
		if (ended) return;
		ended = true;
		try {
			response.end();
		} catch {}
	};

	const finish = (): void => {
		if (settled) return;
		settled = true;
		clearInterval(heartbeat);
		unsubscribe?.();
		settle({ events: frames, streamMs: Date.now() - openedAt });
	};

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
	if (!settled) unsubscribe = open(sendFrame);

	response.on("close", () => {
		if (!response.writableFinished) finish();
	});
};

const stringSchema = z.string();

const recordId = (record: LogRecord): string | null => {
	const parsed = stringSchema.safeParse(record.id);
	return parsed.success ? parsed.data : null;
};

const lastEventIdFrom = (
	request: StudioRequest,
	query: LogStreamQuery,
): string | undefined => {
	const header = request.headers["last-event-id"];
	const headerId = Array.isArray(header) ? header[0] : header;
	return headerId !== undefined && headerId !== ""
		? headerId
		: query.lastEventId;
};

const matchesLogFilters = (record: LogRecord, query: LogStreamQuery): boolean =>
	(query.level === undefined || record.level === query.level) &&
	(query.domain === undefined || record.domain === query.domain) &&
	(query.outcome === undefined || record.outcome === query.outcome);

const replayAfter = (
	records: Array<LogRecord>,
	lastEventId: string | undefined,
): Array<LogRecord> => {
	if (lastEventId === undefined) return records;
	const seen = records.findIndex((record) => recordId(record) === lastEventId);
	return seen >= 0 ? records.slice(seen + 1) : records;
};

const eventFrameDataSchema = z.object({
	apiEvent: z
		.object({
			objectType: z.unknown().optional(),
			objectId: z.unknown().optional(),
		})
		.optional(),
});

const matchesEventFilters = (
	frame: RuntimeEventFrame,
	query: EventStreamQuery,
): boolean => {
	if (query.type !== undefined && frame.type !== query.type) return false;
	if (query.objectType === undefined && query.objectId === undefined) {
		return true;
	}
	const parsed = eventFrameDataSchema.safeParse(frame.data);
	const apiEvent = parsed.success ? parsed.data.apiEvent : undefined;
	if (
		query.objectType !== undefined &&
		apiEvent?.objectType !== query.objectType
	) {
		return false;
	}
	if (query.objectId !== undefined && apiEvent?.objectId !== query.objectId) {
		return false;
	}
	return true;
};

export const createSystemLane = (input: {
	ctxPromise: Promise<SystemContext>;
	logStream?: LogStreamSource;
}): SystemLane => {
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
				const sendRecord = (record: LogRecord): void =>
					send({ id: recordId(record), event: "log", data: record });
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
