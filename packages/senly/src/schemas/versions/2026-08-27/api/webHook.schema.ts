import {
	WebhookEndpointDisabledReason,
	WebhookEventShape,
} from "@senly/shared";
import { findWebhookUrlProblem } from "@senly/webhooks";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const EventTypeSchema = z.string().min(1);
const MetadataSchema = metadataSchema;
const WebhookEventShapeSchema = z.enum(WebhookEventShape);
const WebhookEndpointIdSchema = publicIdSchema("we");
const HttpsUrlSchema = z
	.url({ abort: true, error: "URL is not a valid URL." })
	.superRefine((url, ctx) => {
		const problem = findWebhookUrlProblem(url);
		if (problem) ctx.addIssue({ code: "custom", message: problem });
	});
const TimestampSchema = z.number().int();
const WebhookEndpointIdRequestSchema = z.object({
	id: WebhookEndpointIdSchema,
});

export const webhookEndpointCreateRequestSchema = z.object({
	url: HttpsUrlSchema,
	description: z.string().optional(),
	enabled_events: z.array(EventTypeSchema).min(1),
	event_shape: WebhookEventShapeSchema.default(WebhookEventShape.SNAPSHOT),
	api_version: z.string(),
	metadata: MetadataSchema.optional(),
});

export const webhookEndpointRetrieveRequestSchema =
	WebhookEndpointIdRequestSchema;

export const webhookEndpointUpdateRequestSchema = z
	.object({
		url: HttpsUrlSchema.optional(),
		description: z.string().nullable().optional(),
		enabled_events: z.array(EventTypeSchema).min(1).optional(),
		event_shape: WebhookEventShapeSchema.optional(),
		is_active: z.boolean().optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const webhookEndpointDeleteRequestSchema =
	WebhookEndpointIdRequestSchema;

export const webhookEndpointListRequestSchema = z
	.object({
		is_active: z.boolean().optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: WebhookEndpointIdSchema.optional(),
		ending_before: WebhookEndpointIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const webhookEndpointResponseSchema = z.object({
	id: WebhookEndpointIdSchema,
	object: z.literal("webhook_endpoint"),
	url: z.string(),
	description: z.string().nullable(),
	enabled_events: z.array(EventTypeSchema),
	is_active: z.boolean(),
	event_shape: WebhookEventShapeSchema,
	api_version: z.string(),
	metadata: MetadataSchema.default({}),
	disabled_reason: z.enum(WebhookEndpointDisabledReason).nullable(),
	disabled_at: TimestampSchema.nullable(),
	failing_since: TimestampSchema.nullable(),
	throttled_until: TimestampSchema.nullable(),
	deleted: z.boolean(),
	deleted_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const webhookEndpointListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(webhookEndpointResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const webhookEndpointDeleteResponseSchema = z.object({
	id: WebhookEndpointIdSchema,
	object: z.literal("webhook_endpoint"),
	deleted: z.literal(true),
});

export type WebhookEndpointCreateRequest = z.infer<
	typeof webhookEndpointCreateRequestSchema
>;
export type WebhookEndpointRetrieveRequest = z.infer<
	typeof webhookEndpointRetrieveRequestSchema
>;
export type WebhookEndpointUpdateRequest = z.infer<
	typeof webhookEndpointUpdateRequestSchema
>;
export type WebhookEndpointDeleteRequest = z.infer<
	typeof webhookEndpointDeleteRequestSchema
>;
export type WebhookEndpointListRequest = z.infer<
	typeof webhookEndpointListRequestSchema
>;
export type WebhookEndpointResponse = z.infer<
	typeof webhookEndpointResponseSchema
>;
export type WebhookEndpointListResponse = z.infer<
	typeof webhookEndpointListResponseSchema
>;
export type WebhookEndpointDeleteResponse = z.infer<
	typeof webhookEndpointDeleteResponseSchema
>;
