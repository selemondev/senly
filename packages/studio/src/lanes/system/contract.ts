/**
 * Wire contract for the system lane: the two SSE tails — the logger's default
 * stream and the booted context's runtime-event bus — as query schemas, frame
 * schemas and constants.
 *
 * Imported by BOTH the connector routes and the studio shell, so this module
 * stays free of node/browser APIs: zod schemas, inferred types and constants
 * only. The SSE byte format itself lives in `stream.ts`, which is
 * connector-side.
 *
 * One convention carries over from the domain lane: query keys cross the wire
 * in snake_case (`last_event_id`, `object_type`) while the parsed fields stay
 * camelCase inside studio — and a filter term that is nothing but whitespace
 * is a caller error, never a silent "match everything".
 */
import * as z from "zod";

export const SYSTEM_LANE_BASE = "/api/studio/system";

export const LOGS_STREAM_PATH = `${SYSTEM_LANE_BASE}/logs/stream`;

export const EVENTS_STREAM_PATH = `${SYSTEM_LANE_BASE}/events/stream`;

/**
 * SSE keepalive cadence, in SDK parity with the instance's own stream routes:
 * a dead connection is detected by write failure, not by silence, and proxies
 * time both tails out alike.
 */
export const STREAM_HEARTBEAT_MS = 15_000;

/**
 * What `GET …/logs/stream` accepts. The three filters are the logger's own
 * and apply to the replayed buffer and the live half alike, so the history a
 * reader sees matches the filter they set. `lastEventId` is the query's half
 * of resumption — second to the `Last-Event-ID` request header, exactly as
 * the SDK's own log route orders them.
 */
export const logStreamQuerySchema = z.object({
	level: z.enum(["debug", "info", "warn", "error"]).optional(),
	domain: z.string().trim().min(1).optional(),
	outcome: z.string().trim().min(1).optional(),
	lastEventId: z.string().trim().min(1).optional(),
});
export type LogStreamQuery = z.infer<typeof logStreamQuerySchema>;
export type LogStreamQueryInput = z.input<typeof logStreamQuerySchema>;

/** Serialize a logs stream query into the query string the route accepts. */
export const encodeLogStreamQuery = (query: LogStreamQueryInput): string => {
	const params = new URLSearchParams();
	if (query.level !== undefined) params.set("level", query.level);
	if (query.domain !== undefined) params.set("domain", query.domain);
	if (query.outcome !== undefined) params.set("outcome", query.outcome);
	if (query.lastEventId !== undefined) {
		params.set("last_event_id", query.lastEventId);
	}
	return params.toString();
};

/** Parse the query string produced by {@link encodeLogStreamQuery}. */
export const decodeLogStreamQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<LogStreamQuery> =>
	logStreamQuerySchema.safeParse({
		level: params.get("level") ?? undefined,
		domain: params.get("domain") ?? undefined,
		outcome: params.get("outcome") ?? undefined,
		lastEventId: params.get("last_event_id") ?? undefined,
	});

/**
 * What `GET …/events/stream` accepts. The runtime bus keeps no buffer, so
 * there is no resumption half — only the filters a live frame is matched
 * against.
 */
export const eventStreamQuerySchema = z.object({
	type: z.string().trim().min(1).optional(),
	objectType: z.string().trim().min(1).optional(),
	objectId: z.string().trim().min(1).optional(),
});
export type EventStreamQuery = z.infer<typeof eventStreamQuerySchema>;
export type EventStreamQueryInput = z.input<typeof eventStreamQuerySchema>;

/** Serialize an events stream query into the query string the route accepts. */
export const encodeEventStreamQuery = (
	query: EventStreamQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.type !== undefined) params.set("type", query.type);
	if (query.objectType !== undefined) {
		params.set("object_type", query.objectType);
	}
	if (query.objectId !== undefined) params.set("object_id", query.objectId);
	return params.toString();
};

/** Parse the query string produced by {@link encodeEventStreamQuery}. */
export const decodeEventStreamQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<EventStreamQuery> =>
	eventStreamQuerySchema.safeParse({
		type: params.get("type") ?? undefined,
		objectType: params.get("object_type") ?? undefined,
		objectId: params.get("object_id") ?? undefined,
	});

/** The three frames a system stream sends; the `connected` sentinel opens it. */
export const streamFrameEventSchema = z.enum(["connected", "log", "event"]);
export type StreamFrameEvent = z.infer<typeof streamFrameEventSchema>;

/**
 * One frame off the context's runtime-event bus: the SDK's own runtime event
 * shape, declared structurally so an app's newer or older core still fits.
 */
export const runtimeEventFrameSchema = z.object({
	id: z.string(),
	type: z.string(),
	timestamp: z.number(),
	data: z.unknown(),
});
export type RuntimeEventFrame = z.infer<typeof runtimeEventFrameSchema>;

/**
 * Failures the lane answers as json, before any stream opens — once the
 * headers flush, the only failure mode left is the connection itself.
 */
export const systemErrorCodeSchema = z.enum([
	"invalid_query",
	"method_not_allowed",
	"no_context",
]);
export type SystemErrorCode = z.infer<typeof systemErrorCodeSchema>;

export const systemErrorSchema = z.object({
	code: systemErrorCodeSchema,
	message: z.string(),
});
export type SystemErrorBody = z.infer<typeof systemErrorSchema>;

/** HTTP status per lane error code. */
export const SYSTEM_ERROR_STATUS: Record<SystemErrorCode, number> = {
	invalid_query: 400,
	method_not_allowed: 405,
	no_context: 501,
};
