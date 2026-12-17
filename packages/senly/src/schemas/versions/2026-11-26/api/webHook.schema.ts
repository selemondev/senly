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
	url: HttpsUrlSchema.describe(
		"The HTTPS URL that will receive webhook POST requests",
	),
	description: z
		.string()
		.optional()
		.describe("Optional description of this webhook endpoint"),
	enabled_events: z
		.array(EventTypeSchema.describe("Event type to subscribe to"))
		.min(1)
		.describe(
			"List of event types this endpoint should receive. At least one is required.",
		),
	event_shape: WebhookEventShapeSchema.default(
		WebhookEventShape.SNAPSHOT,
	).describe(
		"How event payloads are delivered. Use thin to receive event metadata and fetch the latest resource state from the API.",
	),
	api_version: z
		.string()
		.describe(
			"A version Senly ships, e.g. '2026-11-26'; any other value is refused with INVALID_API_VERSION. Stored on the endpoint and returned in its api_version. Deliveries carry the api_version of the event itself, so this value does not change what the receiver gets.",
		),
	metadata: MetadataSchema.optional().describe("Arbitrary key-value pairs"),
	secret: z
		.string()
		.optional()
		.describe(
			"Send a whsec_ value to import the endpoint's signing secret. Omitted or 'generate', Senly creates one.",
		),
});

export const webhookEndpointRetrieveRequestSchema =
	WebhookEndpointIdRequestSchema;

export const webhookEndpointUpdateRequestSchema = z
	.object({
		url: HttpsUrlSchema.optional().describe(
			"Updated HTTPS URL for webhook delivery",
		),
		description: z
			.string()
			.nullable()
			.optional()
			.describe("Updated description. Set to null to clear."),
		enabled_events: z
			.array(EventTypeSchema)
			.min(1)
			.optional()
			.describe("Updated list of event types. Replaces all existing events."),
		event_shape: WebhookEventShapeSchema.optional().describe(
			"Choose snapshot to receive full event data or thin to receive event metadata and fetch the latest resource state.",
		),
		is_active: z
			.boolean()
			.optional()
			.describe(
				"false disables the endpoint without deleting it and fails its pending and retrying deliveries; true enables it and clears disabled_reason, disabled_at, failing_since and throttled_until",
			),
		api_version: z
			.string()
			.optional()
			.describe(
				"A version Senly ships, e.g. '2026-11-26'; any other value is refused with INVALID_API_VERSION. Stored on the endpoint only: deliveries carry the api_version of the event itself, so this value does not change what the receiver gets.",
			),
		metadata: MetadataSchema.optional().describe(
			"Updated metadata. Replaces the entire metadata object.",
		),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const webhookEndpointDeleteRequestSchema =
	WebhookEndpointIdRequestSchema;

export const webhookEndpointListRequestSchema = z
	.object({
		is_active: queryBooleanSchema
			.optional()
			.describe("Filter by active status"),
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
	secret: z.string(),
	previous_secret_expires_at: TimestampSchema.nullable(),
});

export const webhookEndpointRotateSecretRequestSchema = z.strictObject({
	expires_in_hours: z
		.number()
		.int()
		.min(0)
		.max(168)
		.default(24)
		.describe(
			"Hours during which deliveries also carry a signature from the previous secret",
		),
	secret: z
		.string()
		.optional()
		.describe(
			"A whsec_ secret to import: whsec_ followed by base64 of 24 to 64 bytes.",
		),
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
