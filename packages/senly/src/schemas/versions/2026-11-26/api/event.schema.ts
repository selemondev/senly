import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const IntegerSchema = z.number().int();
const EventIdSchema = publicIdSchema("evt");

// SAFETY: EventsEnum is a non-empty string enum.
export const EventTypeValues = Object.values(EventsEnum) as [EventsEnum];
export const EventTypeSchema = z.string().min(1);

export const EventRetrieveRequestSchema = z.object({
	id: EventIdSchema,
});

export const EventListRequestSchema = z
	.object({
		type: EventTypeSchema.optional().describe(
			"Filter by event type (e.g. payment_intent.succeeded, subscription.created)",
		),
		object_type: z
			.string()
			.optional()
			.describe(
				"Filter by the type of object the event relates to (e.g. payment_intent, invoice)",
			),
		object_id: z
			.string()
			.optional()
			.describe("Filter by the ID of the object the event relates to"),
		limit: z.coerce.number().int().positive().max(100).default(10).optional(),
		starting_after: z.string().optional(),
		ending_before: z.string().optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const EventResponseSchema = z.object({
	id: EventIdSchema.describe("The unique identifier of the event."),
	object: z.literal("event").describe("The object type."),
	type: EventTypeSchema.describe(
		"The event type (for example payment_intent.succeeded).",
	),
	data: z
		.record(z.string(), z.any())
		.nullable()
		.describe(
			"Object containing the data associated with the event. The structure depends on the event type.",
		),
	object_type: z
		.string()
		.nullable()
		.describe(
			"The type of object the event relates to (for example payment_intent or subscription).",
		),
	object_id: z
		.string()
		.nullable()
		.describe("The ID of the object the event relates to."),
	sequence: IntegerSchema.nullable().describe(
		"Per-object monotonic sequence number for ordering events about the same object, or null for unsequenced events.",
	),
	api_version: z
		.string()
		.describe("The API version used to render the event data."),
	idempotency_key: z
		.string()
		.describe("Unique key ensuring this event is not duplicated."),
	delivery_count: IntegerSchema.describe(
		"Total number of delivery attempts to webhook endpoints.",
	),
	last_delivered_at: IntegerSchema.nullable().describe(
		"Unix timestamp of the last delivery attempt.",
	),
	last_delivery_status: z
		.string()
		.nullable()
		.describe("Status of the last delivery attempt."),
	successful_deliveries: IntegerSchema.describe(
		"Number of successful deliveries.",
	),
	failed_deliveries: IntegerSchema.describe("Number of failed deliveries."),
	request_id: z
		.string()
		.nullable()
		.describe("The request ID of the API call that triggered this event."),
	created_at: IntegerSchema.describe("Unix timestamp."),
	redacted_at: IntegerSchema.nullable().describe(
		"Unix timestamp of the event data removal; null while the data is retained.",
	),
});

export const EventListResponseSchema = z.object({
	object: z.literal("list").describe("The list object type."),
	data: z.array(EventResponseSchema).describe("The events on this page."),
	has_more: z
		.boolean()
		.describe("Whether there are more results available after this page."),
	url: z.string().describe("The canonical URL for this list resource."),
});

export type EventType = z.infer<typeof EventTypeSchema>;
export type EventRetrieveRequest = z.infer<typeof EventRetrieveRequestSchema>;
export type EventListRequest = z.infer<typeof EventListRequestSchema>;
export type EventResponse = z.infer<typeof EventResponseSchema>;
export type EventListResponse = z.infer<typeof EventListResponseSchema>;
