import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import type {
	WebhookEndpointCreateRequest,
	WebhookEndpointListRequest,
	WebhookEndpointUpdateRequest,
} from "@/core/schemas";
import {
	webhookEndpointCreateRequestSchema,
	webhookEndpointListRequestSchema,
	webhookEndpointUpdateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const isWebhookUrlConflict = (error: unknown): boolean =>
	error instanceof Error &&
	(() => {
		const message = error.message.toLowerCase();
		return (
			message.includes("webhook_endpoint_url_idx") ||
			message.includes("duplicate key") ||
			message.includes("unique constraint")
		);
	})();

const getKnownEventTypes = (context: Pick<PaymentContext, "pluginEvents">) => {
	const known = new Set<string>(Object.values(EventsEnum));

	for (const pluginEvents of Object.values(context.pluginEvents)) {
		for (const definition of Object.values(pluginEvents)) {
			known.add(definition.name);
		}
	}

	return known;
};

const assertKnownEventTypes = (
	context: Pick<PaymentContext, "pluginEvents">,
	eventTypes: string[],
) => {
	const known = getKnownEventTypes(context);

	for (const eventType of eventTypes) {
		if (!known.has(eventType)) {
			throw new ApiError(
				`Invalid event type '${eventType}'`,
				"INVALID_EVENT_TYPE",
				422,
				{ param: "enabled_events" },
			);
		}
	}
};
const webhookEndpointExample = {
	id: "we_01923f3a-7c2e-7000-8000-000000000070",
	object: "webhook_endpoint",
	url: "https://hooks.example.co.ke/senly",
	description: "Production listener",
	enabled_events: ["payment_intent.succeeded", "invoice.paid"],
	is_active: true,
	event_shape: "snapshot",
	api_version: "2026-08-27",
	metadata: {},
	deleted: false,
	deleted_at: null,
	created_at: 1756290000,
	updated_at: null,
};

export const createWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints",
		{
			method: "POST",
			operationId: "createWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: webhookEndpointCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as WebhookEndpointCreateRequest,
				},
				openapi: openapi({
					summary: "Create a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Create a webhook endpoint to receive event notifications. " +
						"The URL must use HTTPS. You must specify at least one event type to listen for. " +
						"Outbound webhook signatures follow the Standard Webhooks format and use the Senly instance webhook secret configured on your server. " +
						"Use that same shared secret in your consumer application to verify deliveries.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["url", "enabled_events", "api_version"],
									properties: {
										url: {
											type: "string",
											format: "uri",
											description:
												"The HTTPS URL that will receive webhook POST requests",
										},
										description: {
											type: "string",
											description:
												"Optional description of this webhook endpoint",
										},
										enabled_events: {
											type: "array",
											minItems: 1,
											items: {
												type: "string",
												description: "Event type to subscribe to",
											},
											description:
												"List of event types this endpoint should receive. At least one is required.",
										},
										event_shape: {
											type: "string",
											enum: ["snapshot", "thin"],
											default: "snapshot",
											description:
												"How event payloads are delivered. Use thin to receive event metadata and fetch the latest resource state from the API.",
										},
										api_version: {
											type: "string",
											description:
												"The API version events will be rendered in (e.g. '2026-08-27')",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description: "Arbitrary key-value pairs",
										},
									},
								},
								example: {
									url: "https://hooks.example.co.ke/senly",
									description: "Production listener",
									enabled_events: ["payment_intent.succeeded", "invoice.paid"],
									event_shape: "snapshot",
									api_version: "2026-08-27",
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Webhook endpoint created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string", format: "uuid" },
											object: { type: "string", enum: ["webhook_endpoint"] },
											url: { type: "string", format: "uri" },
											description: { type: "string", nullable: true },
											enabled_events: {
												type: "array",
												items: { type: "string" },
											},
											is_active: { type: "boolean" },
											event_shape: {
												type: "string",
												enum: ["snapshot", "thin"],
											},
											api_version: { type: "string" },
											metadata: {
												type: "object",
												additionalProperties: { type: "string" },
											},
											deleted: { type: "boolean" },
											deleted_at: { type: "integer", nullable: true },
											created_at: {
												type: "integer",
												description: "Unix timestamp",
											},
											updated_at: { type: "integer", nullable: true },
										},
										required: [
											"id",
											"object",
											"url",
											"enabled_events",
											"is_active",
											"event_shape",
											"api_version",
											"metadata",
											"deleted",
											"deleted_at",
											"created_at",
										],
									},
									example: webhookEndpointExample,
								},
							},
						},
						"400": {
							description: "Invalid request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_JSON",
										"INVALID_FIELD_TYPE",
										"INVALID_URL",
										"URL_NOT_HTTPS",
										"INVALID_EVENT_TYPE",
									]),
								},
							},
						},
						"409": {
							description: "A webhook endpoint with this URL already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"DUPLICATE_WEBHOOK_URL",
									]),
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
															"INVALID_URL",
															"URL_NOT_HTTPS",
															"EVENTS_REQUIRED",
															"INVALID_EVENT_TYPE",
															"INVALID_API_VERSION",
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
				url,
				description,
				enabled_events,
				event_shape,
				api_version,
				metadata,
			} = ctx.body;

			try {
				assertKnownEventTypes(ctx.context, enabled_events);

				const existingByUrl =
					await ctx.context.internalAdapter.findWebhookEndpointByUrl(url);
				if (existingByUrl) {
					throw new ApiError(
						`A webhook endpoint with URL ${url} already exists`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createWebhookEndpoint({
								url,
								description,
								enabled_events,
								event_shape,
								api_version,
								metadata,
							}),
						event: (webhookEndpoint) => ({
							type: EventsEnum.WEBHOOK_ENDPOINT_CREATED,
							data: { webhook_endpoint: webhookEndpoint },
							object_type: "webhook_endpoint",
							object_id: webhookEndpoint.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.WEBHOOK_ENDPOINT_CREATED,
								webhookEndpoint.id,
							),
						}),
						afterEvent: async ({ result: webhookEndpoint, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "webhook_endpoint",
								object_id: webhookEndpoint.id,
								changes: { after: webhookEndpoint },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "webhook_endpoint.create",
						task: async () => {},
					},
				);

				return ctx.json(result, { status: 201 });
			} catch (error) {
				if (isWebhookUrlConflict(error)) {
					throw new ApiError(
						`A webhook endpoint with URL ${url} already exists`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}

				throw error;
			}
		},
	);
export const retrieveWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id",
		{
			method: "GET",
			operationId: "retrieveWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				openapi: openapi({
					summary: "Retrieve a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Retrieve a webhook endpoint by its ID. Returns the full webhook endpoint " +
						"object including enabled events, active status, and metadata. " +
						"Signing uses the Senly instance webhook secret; no per-endpoint secret is generated.",
					responses: {
						"200": {
							description: "Webhook endpoint retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string", format: "uuid" },
											object: { type: "string", enum: ["webhook_endpoint"] },
											url: { type: "string", format: "uri" },
											description: { type: "string", nullable: true },
											enabled_events: {
												type: "array",
												items: { type: "string" },
											},
											is_active: { type: "boolean" },
											event_shape: {
												type: "string",
												enum: ["snapshot", "thin"],
											},
											api_version: { type: "string" },
											metadata: {
												type: "object",
												additionalProperties: { type: "string" },
											},
											deleted: { type: "boolean" },
											deleted_at: { type: "integer", nullable: true },
											created_at: {
												type: "integer",
												description: "Unix timestamp",
											},
											updated_at: { type: "integer", nullable: true },
										},
										required: [
											"id",
											"object",
											"url",
											"enabled_events",
											"is_active",
											"event_shape",
											"api_version",
											"metadata",
											"deleted",
											"deleted_at",
											"created_at",
										],
									},
									example: webhookEndpointExample,
								},
							},
						},
						"404": {
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
									]),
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

			const webhookEndpoint =
				await ctx.context.internalAdapter.findWebhookEndpointById(id);
			if (!webhookEndpoint) {
				throw new ApiError(
					`Webhook endpoint ${id} not found`,
					"WEBHOOK_ENDPOINT_NOT_FOUND",
					404,
				);
			}

			return ctx.json(webhookEndpoint, { status: 200 });
		},
	);
export const updateWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id",
		{
			method: "PUT",
			operationId: "updateWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			body: webhookEndpointUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as WebhookEndpointUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Update a webhook endpoint. You can change the URL, enabled events, " +
						"active status, description, and metadata. At least one field must be provided. " +
						"If changing the URL, the new URL must use HTTPS and must not already be in use. ",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										url: {
											type: "string",
											format: "uri",
											description: "Updated HTTPS URL for webhook delivery",
										},
										description: {
											type: "string",
											nullable: true,
											description: "Updated description. Set to null to clear.",
										},
										enabled_events: {
											type: "array",
											minItems: 1,
											items: { type: "string" },
											description:
												"Updated list of event types. Replaces all existing events.",
										},
										is_active: {
											type: "boolean",
											description:
												"Set to false to disable this endpoint without deleting it",
										},
										event_shape: {
											type: "string",
											enum: ["snapshot", "thin"],
											description:
												"Choose snapshot to receive full event data or thin to receive event metadata and fetch the latest resource state.",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description:
												"Updated metadata. Replaces the entire metadata object.",
										},
									},
								},
								example: {
									description: "Production listener (v2)",
									enabled_events: [
										"payment_intent.succeeded",
										"invoice.paid",
										"subscription.updated",
									],
									is_active: true,
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Webhook endpoint updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string", format: "uuid" },
											object: { type: "string", enum: ["webhook_endpoint"] },
											url: { type: "string", format: "uri" },
											description: { type: "string", nullable: true },
											enabled_events: {
												type: "array",
												items: { type: "string" },
											},
											is_active: { type: "boolean" },
											event_shape: {
												type: "string",
												enum: ["snapshot", "thin"],
											},
											api_version: { type: "string" },
											metadata: {
												type: "object",
												additionalProperties: { type: "string" },
											},
											deleted: { type: "boolean" },
											deleted_at: { type: "integer", nullable: true },
											created_at: {
												type: "integer",
												description: "Unix timestamp",
											},
											updated_at: { type: "integer", nullable: true },
										},
										required: [
											"id",
											"object",
											"url",
											"enabled_events",
											"is_active",
											"event_shape",
											"api_version",
											"metadata",
											"deleted",
											"deleted_at",
											"created_at",
										],
									},
									example: {
										...webhookEndpointExample,
										description: "Production listener (v2)",
										enabled_events: [
											"payment_intent.succeeded",
											"invoice.paid",
											"subscription.updated",
										],
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description: "Invalid request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_JSON",
										"INVALID_FIELD_TYPE",
										"INVALID_URL",
										"URL_NOT_HTTPS",
										"INVALID_EVENT_TYPE",
										"NO_FIELDS_PROVIDED",
									]),
								},
							},
						},
						"404": {
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Another webhook endpoint already uses this URL",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"DUPLICATE_WEBHOOK_URL",
									]),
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
															"INVALID_URL",
															"URL_NOT_HTTPS",
															"EVENTS_REQUIRED",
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
			const { id } = ctx.params;
			const {
				url,
				description,
				enabled_events,
				is_active,
				event_shape,
				metadata,
			} = ctx.body;

			const existing =
				await ctx.context.internalAdapter.findWebhookEndpointById(id);
			if (!existing) {
				throw new ApiError(
					`Webhook endpoint ${id} not found`,
					"WEBHOOK_ENDPOINT_NOT_FOUND",
					404,
				);
			}

			if (url !== undefined && url !== existing.url) {
				const existingByUrl =
					await ctx.context.internalAdapter.findWebhookEndpointByUrl(url);
				if (existingByUrl && existingByUrl.id !== id) {
					throw new ApiError(
						`Another webhook endpoint already uses URL ${url}`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}
			}

			if (enabled_events !== undefined) {
				assertKnownEventTypes(ctx.context, enabled_events);
			}

			const updateData: Record<string, unknown> = {};
			if (url !== undefined) updateData.url = url;
			if (description !== undefined) updateData.description = description;
			if (enabled_events !== undefined)
				updateData.enabled_events = enabled_events;
			if (is_active !== undefined) updateData.is_active = is_active;
			if (event_shape !== undefined) updateData.event_shape = event_shape;
			if (metadata !== undefined) updateData.metadata = metadata;

			const previousAttributes: Record<string, unknown> = {};
			if (url !== undefined) previousAttributes.url = existing.url;
			if (description !== undefined)
				previousAttributes.description = existing.description;
			if (enabled_events !== undefined)
				previousAttributes.enabled_events = existing.enabled_events;
			if (is_active !== undefined)
				previousAttributes.is_active = existing.is_active;
			if (event_shape !== undefined)
				previousAttributes.event_shape = existing.event_shape;
			if (metadata !== undefined)
				previousAttributes.metadata = existing.metadata;

			try {
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const updated =
								await ctx.context.internalAdapter.updateWebhookEndpoint(
									id,
									updateData,
								);
							if (!updated) {
								throw new ApiError(
									`Webhook endpoint ${id} not found`,
									"WEBHOOK_ENDPOINT_NOT_FOUND",
									404,
								);
							}
							return updated;
						},
						event: (updated) => ({
							type: EventsEnum.WEBHOOK_ENDPOINT_UPDATED,
							data: {
								webhook_endpoint: updated,
								previous_attributes: previousAttributes,
							},
							object_type: "webhook_endpoint",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.WEBHOOK_ENDPOINT_UPDATED,
								id,
							),
						}),
						afterEvent: async ({ event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "webhook_endpoint",
								object_id: id,
								changes: {
									before: previousAttributes,
									after: updateData,
								},
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "webhook_endpoint.update",
						task: async () => {},
					},
				);

				return ctx.json(result, { status: 200 });
			} catch (error) {
				if (isWebhookUrlConflict(error)) {
					throw new ApiError(
						`Another webhook endpoint already uses URL ${url}`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}

				throw error;
			}
		},
	);
export const deleteWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id",
		{
			method: "DELETE",
			operationId: "deleteWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			metadata: {
				openapi: openapi({
					summary: "Delete a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Soft delete a webhook endpoint in Senly. Any pending webhook deliveries " +
						"for this endpoint will be canceled. Deleted endpoints are no longer returned by active API lookups.",
					responses: {
						"200": {
							description: "Webhook endpoint deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: {
												type: "string",
												format: "uuid",
												description: "ID of the deleted webhook endpoint",
											},
											object: {
												type: "string",
												enum: ["webhook_endpoint"],
											},
											deleted: {
												type: "boolean",
												enum: [true],
											},
										},
										required: ["id", "object", "deleted"],
									},
									example: {
										id: "we_01923f3a-7c2e-7000-8000-000000000070",
										object: "webhook_endpoint",
										deleted: true,
									},
								},
							},
						},
						"404": {
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
									]),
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

			const existing =
				await ctx.context.internalAdapter.findWebhookEndpointById(id);
			if (!existing) {
				throw new ApiError(
					`Webhook endpoint ${id} not found`,
					"WEBHOOK_ENDPOINT_NOT_FOUND",
					404,
				);
			}

			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const deleted =
							await ctx.context.internalAdapter.deleteWebhookEndpoint(id);
						if (!deleted) {
							throw new ApiError(
								`Webhook endpoint ${id} not found`,
								"WEBHOOK_ENDPOINT_NOT_FOUND",
								404,
							);
						}
						return deleted;
					},
					event: () => ({
						type: EventsEnum.WEBHOOK_ENDPOINT_DELETED,
						data: { webhook_endpoint: existing },
						object_type: "webhook_endpoint",
						object_id: id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.WEBHOOK_ENDPOINT_DELETED,
							id,
						),
					}),
					afterEvent: async ({ event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.DELETE,
							actor_type: AuditActor.API,
							object_type: "webhook_endpoint",
							object_id: id,
							changes: { before: existing },
							api_version: event.api_version,
							metadata: { request_id: ctx.context.requestId },
						});
					},
				},
			);

			await runPostCommitEffects(
				{ context: ctx.context },
				{
					event,
					scope: "webhook_endpoint.delete",
					task: async () => {},
				},
			);

			return ctx.json(result, { status: 200 });
		},
	);
export const listWebhookEndpoints = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints",
		{
			method: "GET",
			operationId: "listWebhookEndpoints",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: webhookEndpointListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as WebhookEndpointListRequest,
				},
				openapi: openapi({
					summary: "List webhook endpoints",
					tags: ["Webhooks"],
					description:
						"List webhook endpoints with optional filtering by active status. " +
						"Results are sorted by creation date descending and support cursor-based pagination.",
					parameters: [
						{
							name: "is_active",
							in: "query",
							required: false,
							schema: { type: "boolean" },
							description: "Filter by active status",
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
							description:
								"Cursor for forward pagination. Returns results after this webhook endpoint ID.",
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "string", format: "uuid" },
							description:
								"Cursor for backward pagination. Returns results before this webhook endpoint ID. " +
								"Mutually exclusive with starting_after.",
						},
					],
					responses: {
						"200": {
							description: "Webhook endpoints retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: {
													type: "object",
													properties: {
														id: { type: "string", format: "uuid" },
														object: {
															type: "string",
															enum: ["webhook_endpoint"],
														},
														url: { type: "string", format: "uri" },
														description: { type: "string", nullable: true },
														enabled_events: {
															type: "array",
															items: { type: "string" },
														},
														is_active: { type: "boolean" },
														event_shape: {
															type: "string",
															enum: ["snapshot", "thin"],
														},
														api_version: { type: "string" },
														metadata: {
															type: "object",
															additionalProperties: { type: "string" },
														},
														deleted: { type: "boolean" },
														deleted_at: { type: "integer", nullable: true },
														created_at: { type: "integer" },
														updated_at: { type: "integer", nullable: true },
													},
												},
											},
											has_more: {
												type: "boolean",
												description:
													"Whether there are more results available after this page",
											},
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [webhookEndpointExample],
										has_more: false,
										url: "/v1/webhook_endpoints",
									},
								},
							},
						},
						"422": {
							description: "Validation failed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"validation_error",
										["INVALID_UUID", "INVALID_LIMIT"],
										{ includeParam: true },
									),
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
			const { is_active, limit, starting_after, ending_before } = ctx.query;

			const result = await ctx.context.internalAdapter.listWebhookEndpoints(
				limit,
				starting_after,
				ending_before,
				{
					is_active,
				},
			);

			return ctx.json(result, { status: 200 });
		},
	);
