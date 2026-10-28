import { ApiError } from "@senly/errors";
import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import type { SenlyStructuredEventData } from "@/core/api/utils/event-schema";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { createSseResponse } from "@/core/api/utils/sse";
import { realClock } from "@/core/context/clock";
import { serializeSseEvent } from "@/core/runtime/events";
import type { EventListRequest, EventType } from "@/core/schemas";
import {
	EventListRequestSchema,
	EventRetrieveRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const streamEventsQuerySchema = z.object({
	type: z.string().optional(),
	domain: z.string().optional(),
	action: z.string().optional(),
	outcome: z.enum(["started", "succeeded", "failed", "info"]).optional(),
	object_type: z.string().optional(),
	object_id: z.string().optional(),
	payment_intent_id: z.string().optional(),
});

const getKnownEventTypes = (context: Pick<PaymentContext, "pluginEvents">) => {
	const known = new Set<string>(Object.values(EventsEnum));

	for (const pluginEvents of Object.values(context.pluginEvents)) {
		for (const definition of Object.values(pluginEvents)) {
			known.add(definition.name);
		}
	}

	return known;
};
export const retrieveEvent = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/events/:id",
		{
			method: "GET",
			operationId: "retrieveEvent",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: EventRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve an event",
					tags: ["Events"],
					description:
						"Retrieve an event by its ID. Events are created when actions happen " +
						"in your application (e.g. a payment intent succeeds, a subscription is created). " +
						"Use this to inspect event payloads for debugging or replaying missed webhooks.",
					responses: {
						"200": {
							description: "Event retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Event" },
								},
							},
						},
						"404": {
							description: "Event not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: ["EVENT_NOT_FOUND"],
													},
													message: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
										},
									},
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;

			const event = await ctx.context.internalAdapter.findEventById(id);
			if (!event) {
				throw new ApiError(`Event ${id} not found`, "EVENT_NOT_FOUND", 404);
			}

			return ctx.json(event, { status: 200 });
		},
	);
export const listEvents = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/events",
		{
			method: "GET",
			operationId: "listEvents",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: EventListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as EventListRequest,
				},
				openapi: openapi({
					summary: "List events",
					tags: ["Events"],
					description:
						"List events with optional filtering by type, object type, and object ID. " +
						"Events are returned in reverse chronological order (newest first). " +
						"Use this to audit activity, debug webhook delivery, or replay missed events.",
					parameters: [
						{
							name: "type",
							in: "query",
							required: false,
							schema: { type: "string" },
							description:
								"Filter by event type (e.g. payment_intent.succeeded, subscription.created)",
						},
						{
							name: "object_type",
							in: "query",
							required: false,
							schema: { type: "string" },
							description:
								"Filter by the type of object the event relates to (e.g. payment_intent, invoice)",
						},
						{
							name: "object_id",
							in: "query",
							required: false,
							schema: { type: "string" },
							description:
								"Filter by the ID of the object the event relates to",
						},
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: "10",
							},
							description: "Number of results to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: { type: "string", format: "uuid" },
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "string", format: "uuid" },
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Events retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/EventListResponse" },
								},
							},
						},
						"400": {
							description: "Invalid query parameters",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: [
															"INVALID_FIELD_TYPE",
															"INVALID_EVENT_TYPE",
															"MUTUALLY_EXCLUSIVE_PARAMS",
														],
													},
													message: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
										},
									},
								},
							},
						},
						"422": {
							description: "Validation failed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: { type: "string", enum: ["validation_error"] },
													code: {
														type: "string",
														enum: [
															"INVALID_UUID",
															"INVALID_LIMIT",
															"INVALID_EVENT_TYPE",
														],
													},
													message: { type: "string" },
													param: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
										},
									},
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const {
				type,
				object_type,
				object_id,
				limit,
				starting_after,
				ending_before,
			} = ctx.query;

			if (type && !getKnownEventTypes(ctx.context).has(type)) {
				throw new ApiError(
					`Invalid event type '${type}'`,
					"INVALID_EVENT_TYPE",
					400,
					{ param: "type" },
				);
			}

			const result = await ctx.context.internalAdapter.listEvents(
				limit,
				starting_after,
				ending_before,
				{
					type: type as EventType,
					object_type,
					object_id,
				},
			);

			return ctx.json(result, { status: 200 });
		},
	);

export const streamEvents = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/events/stream",
		{
			method: "GET",
			operationId: "streamEvents",
			use: [requestIdMiddleware, rateLimiter.read],
			query: streamEventsQuerySchema,
			metadata: {
				$Infer: {
					query: {} as z.infer<typeof streamEventsQuerySchema>,
				},
				openapi: openapi({
					summary: "Stream events",
					tags: ["Events"],
					description:
						"Stream live Senly runtime events over Server-Sent Events.",
					parameters: [
						{
							name: "type",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: "Only stream this exact event type.",
						},
						{
							name: "domain",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: "Only stream events from this domain.",
						},
						{
							name: "action",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: "Only stream events with this action.",
						},
						{
							name: "outcome",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: ["started", "succeeded", "failed", "info"],
							},
							description: "Only stream events with this outcome.",
						},
						{
							name: "object_type",
							in: "query",
							required: false,
							schema: { type: "string" },
							description:
								"Only stream events for this API object type (for example payment_intent or invoice).",
						},
						{
							name: "object_id",
							in: "query",
							required: false,
							schema: { type: "string" },
							description:
								"Only stream events for this specific API object ID.",
						},
						{
							name: "payment_intent_id",
							in: "query",
							required: false,
							schema: { type: "string" },
							description:
								"Convenience filter for payment_intent events tied to a single payment intent ID.",
						},
					],
					responses: {
						"200": {
							description: "SSE stream established successfully",
							headers: {
								...commonHeaders,
								"Content-Type": {
									schema: { type: "string" },
									description: "text/event-stream",
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const filters = ctx.query;

			const matchesFilters = (event: {
				type: string;
				data: SenlyStructuredEventData | unknown;
			}) => {
				if (filters.type && event.type !== filters.type) {
					return false;
				}

				const eventData =
					event.data as Partial<SenlyStructuredEventData> | null;
				const apiEvent = eventData?.apiEvent ?? null;

				if (filters.payment_intent_id) {
					if (
						apiEvent?.objectType !== "payment_intent" ||
						apiEvent.objectId !== filters.payment_intent_id
					) {
						return false;
					}
				}

				if (filters.domain && eventData?.domain !== filters.domain) {
					return false;
				}

				if (filters.action && eventData?.action !== filters.action) {
					return false;
				}

				if (filters.outcome && eventData?.outcome !== filters.outcome) {
					return false;
				}

				if (
					filters.object_type &&
					apiEvent?.objectType !== filters.object_type
				) {
					return false;
				}

				if (filters.object_id && apiEvent?.objectId !== filters.object_id) {
					return false;
				}

				return true;
			};

			return createSseResponse(
				(connection) => {
					connection.send(
						serializeSseEvent({
							id: crypto.randomUUID(),
							type: "stream.connected",
							timestamp: realClock.now().getTime(),
							data: {
								requestId: ctx.context.requestId ?? null,
							},
						}),
					);

					return ctx.context.runtimeEvents.subscribe((event) => {
						if (!matchesFilters(event)) {
							return;
						}

						connection.send(serializeSseEvent(event));
					});
				},
				{ signal: ctx.request?.signal },
			);
		},
	);
