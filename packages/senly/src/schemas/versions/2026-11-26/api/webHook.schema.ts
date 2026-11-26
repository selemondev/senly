import {
	WebhookEndpointDisabledReason,
	WebhookEventShape,
} from "@senly/shared";
import { findWebhookUrlProblem } from "@senly/webhooks";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";
import { queryBooleanSchema } from "@/core/utils/query-boolean";

const EventTypeSchema = z.string().min(1);
const MetadataSchema = metadataSchema;
const WebhookEventShapeSchema = z.enum(WebhookEventShape);
const WebhookEndpointIdSchema = publicIdSchema("we");
const HttpsUrlSchema = z
	.url({ abort: true, error: "URL is not a valid URL." })
	.max(600, "URL must be at most 600 characters.")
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
	secret: z.string().optional(),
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
		api_version: z.string().optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const webhookEndpointDeleteRequestSchema =
	WebhookEndpointIdRequestSchema;

export const webhookEndpointListRequestSchema = z
	.object({
		is_active: queryBooleanSchema.optional(),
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
	shared_secret: z.boolean(),
	previous_secret_expires_at: TimestampSchema.nullable(),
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

export const webhookEndpointCreateResponseSchema =
	webhookEndpointResponseSchema.extend({
		secret: z.string().optional(),
	});

export const webhookEndpointSecretResponseSchema = z.object({
	object: z.literal("webhook_endpoint_secret"),
	endpoint_id: WebhookEndpointIdSchema,
	shared: z.boolean(),
	secret: z.string().nullable(),
	previous_secret_expires_at: TimestampSchema.nullable(),
});

export const webhookEndpointRotateSecretRequestSchema = z
	.object({
		expires_in_hours: z.number().int().min(0).max(168).default(24),
		secret: z.string().optional(),
		shared: z.literal(true).optional(),
	})
	.refine((data) => !(data.secret !== undefined && data.shared !== undefined), {
		message: "secret and shared are mutually exclusive",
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
export type WebhookEndpointCreateResponse = z.infer<
	typeof webhookEndpointCreateResponseSchema
>;
export type WebhookEndpointSecretResponse = z.infer<
	typeof webhookEndpointSecretResponseSchema
>;
export type WebhookEndpointRotateSecretRequest = z.infer<
	typeof webhookEndpointRotateSecretRequestSchema
>;
export type WebhookEndpointListResponse = z.infer<
	typeof webhookEndpointListResponseSchema
>;
export type WebhookEndpointDeleteResponse = z.infer<
	typeof webhookEndpointDeleteResponseSchema
>;
