import { ApiError } from "@senly/errors";
import { WebHookStatus } from "@senly/shared";
import * as z from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import {
	idempotencyKeyParameter,
	openapi,
	publicIdOpenApi,
} from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
import { claimRouteIdempotencyKey } from "@/core/api/utils/route-idempotency";
import { stripPrefix } from "@/core/db/utils";
import { readIdempotencyKey } from "@/core/idempotency";
import {
	replayWebhookDeliveryJob,
	webhookDeliveryJobData,
} from "@/core/queue/queues/jobs";
import type {
	WebhookDeliveryListRequest,
	WebhookDeliveryResponse,
} from "@/core/schemas";
import {
	webhookDeliveryListRequestSchema,
	webhookDeliveryRetrieveRequestSchema,
	webhookEndpointRetrieveRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const base = (operationId: string, method: "GET" | "POST") => ({
	method,
	operationId,
});

const REPLAY_FAILED_PAGE_SIZE = 100;

const queueWebhookDeliveryReplay = async (
	context: Pick<PaymentContext, "internalAdapter" | "internalQueues">,
	publicId: string,
): Promise<WebhookDeliveryResponse> => {
	let result: WebhookDeliveryResponse;
	try {
		result = await context.internalAdapter.retryWebhookDelivery(
			stripPrefix(publicId),
		);
	} catch (error) {
		if (error instanceof Error && error.message.includes("not found"))
			throw new ApiError(
				`Webhook delivery ${publicId} not found`,
				"WEBHOOK_DELIVERY_NOT_FOUND",
				404,
			);
		throw error;
	}
	if (context.internalQueues) {
		await replayWebhookDeliveryJob(
			context.internalQueues,
			webhookDeliveryJobData(result),
		);
	}
	return result;
};

export const retrieveWebhookDelivery = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-deliveries/:id",
		{
			...base("retrieveWebhookDelivery", "GET"),
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: webhookDeliveryRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a webhook delivery",
					tags: ["Webhook Deliveries"],
					responses: {
						"200": {
							description: "Webhook delivery retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/WebhookDelivery" },
								},
							},
						},
						"404": errorResponseOpenApi(404, "Webhook delivery not found", [
							"WEBHOOK_DELIVERY_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const delivery =
				await ctx.context.internalAdapter.findWebhookDeliveryById(
					stripPrefix(ctx.params.id),
				);
			if (!delivery)
				throw new ApiError(
					`Webhook delivery ${ctx.params.id} not found`,
					"WEBHOOK_DELIVERY_NOT_FOUND",
					404,
				);
			return ctx.json(delivery, { status: 200 });
		},
	);

export const listWebhookDeliveries = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-deliveries",
		{
			...base("listWebhookDeliveries", "GET"),
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: webhookDeliveryListRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as WebhookDeliveryListRequest },
				openapi: openapi({
					summary: "List webhook deliveries",
					tags: ["Webhook Deliveries"],
					description: "List webhook deliveries, newest first.",
					responses: {
						"200": {
							description: "Webhook deliveries listed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/WebhookDeliveryList" },
								},
							},
						},
					},
				}),
			},
		},
		async (ctx) => {
			const {
				limit,
				starting_after,
				ending_before,
				endpoint_id,
				event_id,
				status,
			} = ctx.query;
			const result = await ctx.context.internalAdapter.listWebhookDeliveries(
				limit,
				starting_after && stripPrefix(starting_after),
				ending_before && stripPrefix(ending_before),
				{
					endpoint_id: endpoint_id && stripPrefix(endpoint_id),
					event_id: event_id && stripPrefix(event_id),
					status,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const replayWebhookDelivery = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-deliveries/:id/replay",
		{
			...base("replayWebhookDelivery", "POST"),
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: webhookDeliveryRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Replay a webhook delivery",
					tags: ["Webhook Deliveries"],
					responses: {
						"200": {
							description: "Webhook delivery queued for replay",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/WebhookDelivery" },
								},
							},
						},
						"404": errorResponseOpenApi(
							404,
							"Webhook delivery not found, or its endpoint was deleted",
							["WEBHOOK_DELIVERY_NOT_FOUND", "WEBHOOK_ENDPOINT_NOT_FOUND"],
						),
						"409": errorResponseOpenApi(
							409,
							"Webhook delivery is being sent, its endpoint is disabled, or its payload was removed by retention",
							[
								"WEBHOOK_DELIVERY_IN_PROGRESS",
								"WEBHOOK_DELIVERY_PAYLOAD_REDACTED",
								"WEBHOOK_ENDPOINT_DISABLED",
							],
							{
								context: {
									type: "object",
									properties: {
										object_type: {
											type: "string",
											nullable: true,
										},
										object_id: {
											type: "string",
											nullable: true,
										},
									},
								},
							},
						),
					},
				}),
			},
		},
		async (ctx) => {
			const delivery =
				await ctx.context.internalAdapter.findWebhookDeliveryById(
					stripPrefix(ctx.params.id),
				);
			if (!delivery)
				throw new ApiError(
					`Webhook delivery ${ctx.params.id} not found`,
					"WEBHOOK_DELIVERY_NOT_FOUND",
					404,
				);
			const endpoint =
				await ctx.context.internalAdapter.findWebhookEndpointById(
					stripPrefix(delivery.endpoint_id),
				);
			if (!endpoint)
				throw new ApiError(
					`Webhook endpoint ${delivery.endpoint_id} of delivery ${ctx.params.id} was deleted`,
					"WEBHOOK_ENDPOINT_NOT_FOUND",
					404,
				);
			if (!endpoint.is_active)
				throw new ApiError(
					`Webhook endpoint ${delivery.endpoint_id} is disabled; enable it before replaying delivery ${ctx.params.id}`,
					"WEBHOOK_ENDPOINT_DISABLED",
					409,
				);
			if (delivery.payload_redacted_at !== null) {
				const objectType = z.string().safeParse(delivery.payload.object_type);
				const objectId = z.string().safeParse(delivery.payload.object_id);
				throw new ApiError(
					`Webhook delivery ${ctx.params.id} payload was removed after the retention window`,
					"WEBHOOK_DELIVERY_PAYLOAD_REDACTED",
					409,
					{
						object_type: objectType.success ? objectType.data : null,
						object_id: objectId.success ? objectId.data : null,
					},
				);
			}
			const result = await queueWebhookDeliveryReplay(
				ctx.context,
				ctx.params.id,
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const replayFailedWebhookDeliveries = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id/replay_failed",
		{
			...base("replayFailedWebhookDeliveries", "POST"),
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: webhookEndpointRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Replay every failed delivery of a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Queue each FAILED delivery of the webhook endpoint, starting each at attempt 1, and return the count queued. " +
						"Deliveries whose payload was removed by retention stay out of the count. " +
						"A disabled endpoint is refused with WEBHOOK_ENDPOINT_DISABLED. " +
						"Accepts an Idempotency-Key header; a repeat with the same key returns the first count and queues nothing.",
					parameters: [idempotencyKeyParameter(false)],
					responses: {
						"200": {
							description: "Failed deliveries queued for replay",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										required: ["object", "endpoint_id", "queued"],
										properties: {
											object: {
												type: "string",
												enum: ["webhook_delivery_replay"],
											},
											endpoint_id: publicIdOpenApi("we"),
											queued: { type: "integer", minimum: 0 },
										},
									},
								},
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid path parameter or Idempotency-Key",
							["IDEMPOTENCY_KEY_TOO_LONG"],
						),
						"404": errorResponseOpenApi(404, "Webhook endpoint not found", [
							"WEBHOOK_ENDPOINT_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(409, "Webhook endpoint is disabled", [
							"WEBHOOK_ENDPOINT_DISABLED",
						]),
						"422": errorResponseOpenApi(
							422,
							"Idempotency key reused with a different request",
							["IDEMPOTENCY_KEY_REUSE"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const idempotency = readIdempotencyKey(ctx)
				? await claimRouteIdempotencyKey<WebhookDeliveryReplayResponse>(ctx, {
						scope: "webhook_endpoint.replay_failed",
						request: { endpoint_id: ctx.params.id },
					})
				: null;
			if (idempotency?.replay) {
				return ctx.json(idempotency.replay.body, {
					status: idempotency.replay.status ?? 200,
				});
			}
			try {
				const endpoint =
					await ctx.context.internalAdapter.findWebhookEndpointById(
						stripPrefix(ctx.params.id),
					);
				if (!endpoint)
					throw new ApiError(
						`Webhook endpoint ${ctx.params.id} not found`,
						"WEBHOOK_ENDPOINT_NOT_FOUND",
						404,
					);
				if (!endpoint.is_active)
					throw new ApiError(
						`Webhook endpoint ${endpoint.id} is disabled; enable it before replaying its failed deliveries`,
						"WEBHOOK_ENDPOINT_DISABLED",
						409,
					);

				const replayable: string[] = [];
				let cursor: string | undefined;
				for (;;) {
					const page = await ctx.context.internalAdapter.listWebhookDeliveries(
						REPLAY_FAILED_PAGE_SIZE,
						cursor,
						undefined,
						{
							endpoint_id: stripPrefix(endpoint.id),
							status: WebHookStatus.FAILED,
						},
					);
					for (const delivery of page.data) {
						if (delivery.payload_redacted_at === null) {
							replayable.push(delivery.id);
						}
					}
					const last = page.data.at(-1);
					if (!page.has_more || !last) break;
					cursor = stripPrefix(last.id);
				}

				let queued = 0;
				for (
					let start = 0;
					start < replayable.length;
					start += REPLAY_FAILED_PAGE_SIZE
				) {
					const retried =
						await ctx.context.internalAdapter.retryWebhookDeliveries(
							replayable
								.slice(start, start + REPLAY_FAILED_PAGE_SIZE)
								.map(stripPrefix),
						);
					const queues = ctx.context.internalQueues;
					if (queues) {
						for (const delivery of retried) {
							await replayWebhookDeliveryJob(
								queues,
								webhookDeliveryJobData(delivery),
							);
						}
					}
					queued += retried.length;
					await idempotency?.renew();
				}

				const response: WebhookDeliveryReplayResponse = {
					object: "webhook_delivery_replay",
					endpoint_id: endpoint.id,
					queued,
				};
				await idempotency?.complete(response, 200);
				return ctx.json(response, { status: 200 });
			} catch (error) {
				throw idempotency ? await idempotency.fail(error) : error;
			}
		},
	);

type WebhookDeliveryReplayResponse = {
	object: "webhook_delivery_replay";
	endpoint_id: string;
	queued: number;
};
