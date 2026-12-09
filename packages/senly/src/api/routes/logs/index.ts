import {
	getRecentLogs,
	normalizeLogRecord,
	subscribeToLogs,
} from "@senly/logger/stream";
import type { WideEvent } from "evlog";
import * as z from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { openapi } from "@/core/api/utils/openapi";
import { createSseResponse } from "@/core/api/utils/sse";
import { realClock } from "@/core/context/clock";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const streamLogsQuerySchema = z.object({
	level: z
		.enum(["debug", "info", "warn", "error"])
		.optional()
		.describe("Only stream records with this log level."),
	domain: z
		.string()
		.optional()
		.describe(
			"Only stream records from this domain (for example provider, payment, queue).",
		),
	outcome: z
		.string()
		.optional()
		.describe(
			"Only stream records with this outcome (for example success, failed, duplicate for logger records; succeeded, started, failed, info for runtime events).",
		),
	last_event_id: z
		.string()
		.optional()
		.describe(
			"Replay buffered records emitted after this record ID. The " +
				"Last-Event-ID request header takes precedence.",
		),
});

type LogSseEvent =
	| WideEvent
	| {
			id: string;
			timestamp: string;
			level: "info";
			message: string;
			domain: string;
			request: { requestId: string | null };
	  };

const serializeLogSseEvent = (event: LogSseEvent): string => {
	const parsedId = z.string().safeParse(event.id);
	const eventId = parsedId.success ? parsedId.data : crypto.randomUUID();
	return [
		`id: ${eventId}`,
		"event: log",
		`data: ${JSON.stringify(event)}`,
		"",
		"",
	].join("\n");
};

export const streamLogs = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/logs/stream",
		{
			method: "GET",
			operationId: "streamLogs",
			use: [requestIdMiddleware, rateLimiter.read],
			query: streamLogsQuerySchema,
			metadata: {
				$Infer: {
					// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
					query: {} as z.infer<typeof streamLogsQuerySchema>,
				},
				openapi: openapi({
					summary: "Stream logs",
					tags: ["Logs"],
					description:
						"Stream redacted runtime log records over Server-Sent Events. " +
						"On connect, recent buffered records are replayed (after " +
						"Last-Event-ID when provided), followed by live records. Records " +
						"are observability data only; durable domain events are exposed " +
						"under /events.",
					responses: {
						"200": {
							description: "SSE log stream established successfully",
							headers: {
								...commonHeaders,
								"Content-Type": {
									schema: { type: "string" },
									description: "text/event-stream",
								},
							},
						},
					},
				}),
			},
		},
		async (ctx) => {
			const filters = ctx.query;

			const matchesFilters = (event: WideEvent) => {
				const record = normalizeLogRecord(event);
				if (filters.level && record.level !== filters.level) return false;
				if (filters.domain && record.domain !== filters.domain) return false;
				if (filters.outcome && record.outcome !== filters.outcome) return false;
				return true;
			};

			const lastEventId =
				ctx.request?.headers?.get("last-event-id") ?? filters.last_event_id;

			return createSseResponse(
				(connection) => {
					connection.send(
						serializeLogSseEvent({
							id: crypto.randomUUID(),
							timestamp: realClock.now().toISOString(),
							level: "info",
							message: "Log stream connected",
							domain: "logger",
							request: { requestId: ctx.context.requestId ?? null },
						}),
					);

					let replayRecords = getRecentLogs(matchesFilters);
					if (lastEventId) {
						const lastSeenIndex = replayRecords.findIndex(
							(event) => event.id === lastEventId,
						);
						if (lastSeenIndex >= 0) {
							replayRecords = replayRecords.slice(lastSeenIndex + 1);
						}
					}
					for (const event of replayRecords) {
						connection.send(serializeLogSseEvent(event));
					}

					return subscribeToLogs(
						(event) => {
							connection.send(serializeLogSseEvent(event));
						},
						{ filter: matchesFilters },
					);
				},
				{ signal: ctx.request?.signal },
			);
		},
	);
