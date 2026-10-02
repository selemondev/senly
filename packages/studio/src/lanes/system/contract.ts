/** Shared by the connector routes and the studio shell, so it holds only zod schemas, types and constants. */
import * as z from "zod";

export const SYSTEM_LANE_BASE = "/api/studio/system";

export const LOGS_STREAM_PATH = `${SYSTEM_LANE_BASE}/logs/stream`;

export const EVENTS_STREAM_PATH = `${SYSTEM_LANE_BASE}/events/stream`;

/** Matches the SDK's own stream heartbeat, so proxies time out both tails alike. */
export const STREAM_HEARTBEAT_MS = 15_000;

/** Filters apply to the replay and the live tail alike; the `Last-Event-ID` header wins over `lastEventId`, as in the SDK. */
export const logStreamQuerySchema = z.object({
	level: z.enum(["debug", "info", "warn", "error"]).optional(),
	domain: z.string().trim().min(1).optional(),
	outcome: z.string().trim().min(1).optional(),
	lastEventId: z.string().trim().min(1).optional(),
});
export type LogStreamQuery = z.infer<typeof logStreamQuerySchema>;
export type LogStreamQueryInput = z.input<typeof logStreamQuerySchema>;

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

export const decodeLogStreamQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<LogStreamQuery> =>
	logStreamQuerySchema.safeParse({
		level: params.get("level") ?? undefined,
		domain: params.get("domain") ?? undefined,
		outcome: params.get("outcome") ?? undefined,
		lastEventId: params.get("last_event_id") ?? undefined,
	});

/** The runtime bus keeps no buffer, so this query has no resume id. */
export const eventStreamQuerySchema = z.object({
	type: z.string().trim().min(1).optional(),
	objectType: z.string().trim().min(1).optional(),
	objectId: z.string().trim().min(1).optional(),
});
export type EventStreamQuery = z.infer<typeof eventStreamQuerySchema>;
export type EventStreamQueryInput = z.input<typeof eventStreamQuerySchema>;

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

/** Declared structurally so an app on a newer or older core still fits. */
export const runtimeEventFrameSchema = z.object({
	id: z.string(),
	type: z.string(),
	timestamp: z.number(),
	data: z.unknown(),
});
export type RuntimeEventFrame = z.infer<typeof runtimeEventFrameSchema>;

/** Answered as json before a stream opens; once headers flush, only the connection can fail. */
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

export const SYSTEM_ERROR_STATUS: Record<SystemErrorCode, number> = {
	invalid_query: 400,
	method_not_allowed: 405,
	no_context: 501,
};
