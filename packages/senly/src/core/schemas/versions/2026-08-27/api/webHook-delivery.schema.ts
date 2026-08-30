/**
 * Refactor notes:
 * - Reused shared ID request and integer/timestamp schemas across webhook-delivery payloads.
 * - Kept the validation contract unchanged.
 */

import { WebHookStatus, WebHookTrigger } from "@senly/shared";
import * as z from "zod";
import { publicIdSchema } from "@/core/utils/public-id";

const WebhookStatusSchema = z.enum(WebHookStatus);
const WebhookTriggerSchema = z.enum(WebHookTrigger);
const WebhookDeliveryIdSchema = publicIdSchema("whd");
const WebhookEndpointIdSchema = publicIdSchema("we");
const EventIdSchema = publicIdSchema("evt");
const IntegerSchema = z.number().int();
const TimestampSchema = IntegerSchema;
const WebhookDeliveryIdRequestSchema = z.object({
	id: WebhookDeliveryIdSchema,
});

export const webhookDeliveryRetrieveRequestSchema =
	WebhookDeliveryIdRequestSchema;

export const webhookDeliveryListRequestSchema = z
	.object({
		endpoint_id: WebhookEndpointIdSchema.optional(),
		event_id: EventIdSchema.optional(),
		status: WebhookStatusSchema.optional(),
		limit: IntegerSchema.positive().max(100).default(10),
		starting_after: WebhookDeliveryIdSchema.optional(),
		ending_before: WebhookDeliveryIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const webhookDeliveryRetryRequestSchema = WebhookDeliveryIdRequestSchema;

export const webhookDeliveryResponseSchema = z.object({
	id: WebhookDeliveryIdSchema,
	object: z.literal("webhook_delivery"),
	endpoint_id: WebhookEndpointIdSchema,
	event_id: EventIdSchema,
	url: z.string(),
	payload: z.record(z.string(), z.unknown()),
	headers: z.record(z.string(), z.string()).nullable(),
	status_code: IntegerSchema.nullable(),
	response_body: z.string().nullable(),
	response_time_ms: IntegerSchema.nullable(),
	error: z.string().nullable(),
	status: WebhookStatusSchema,
	attempts: IntegerSchema,
	next_retry_at: TimestampSchema.nullable(),
	delivered_at: TimestampSchema.nullable(),
	trigger: WebhookTriggerSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const webhookDeliveryListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(webhookDeliveryResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type WebhookDeliveryRetrieveRequest = z.infer<
	typeof webhookDeliveryRetrieveRequestSchema
>;
export type WebhookDeliveryListRequest = z.infer<
	typeof webhookDeliveryListRequestSchema
>;
export type WebhookDeliveryRetryRequest = z.infer<
	typeof webhookDeliveryRetryRequestSchema
>;
export type WebhookDeliveryResponse = z.infer<
	typeof webhookDeliveryResponseSchema
>;
export type WebhookDeliveryListResponse = z.infer<
	typeof webhookDeliveryListResponseSchema
>;
