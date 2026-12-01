import type { EventsEnum } from "@senly/shared";
import * as z from "zod";

import type { EventDataMap } from "./event-data.schema";

export const WEBHOOK_CAPPED_LISTS = {
	invoice: "lines",
	credit_note: "lines",
	subscription: "items",
	checkout_session: "line_items",
	payment_link: "line_items",
	agent_quote: "line_items",
	agent_order: "line_items",
} as const;

type WebhookCappedLists = typeof WEBHOOK_CAPPED_LISTS;

type WithCappedList<O, L extends string> = O extends {
	[P in L]: readonly unknown[];
}
	? O & { [P in `has_more_${L}`]: boolean }
	: O;

export type CapWebhookLists<D> = {
	[K in keyof D]: K extends keyof WebhookCappedLists
		? WithCappedList<D[K], WebhookCappedLists[K]>
		: D[K];
};

export type WebhookEventType = `${EventsEnum}`;

type WebhookEventDataByType = {
	[K in EventsEnum as `${K}`]: CapWebhookLists<EventDataMap[K]>;
};

export type WebhookEventData<T extends WebhookEventType> =
	WebhookEventDataByType[T];

export type SenlyThinWebhookEventEnvelope<Type extends string> = {
	id: string;
	object: "event";
	type: Type;
	object_type: string | null;
	object_id: string | null;
	sequence: number | null;
	api_version: string;
	request_id: string | null;
	timestamp: string;
	created_at: number;
};

export type SenlyWebhookEventEnvelope<
	Type extends string,
	Data,
> = SenlyThinWebhookEventEnvelope<Type> & { data: Data };

export type SenlyWebhookEvent<T extends WebhookEventType = WebhookEventType> =
	T extends WebhookEventType
		? SenlyWebhookEventEnvelope<T, WebhookEventData<T>>
		: never;

export type SenlyThinWebhookEvent<
	T extends WebhookEventType = WebhookEventType,
> = T extends WebhookEventType
	? SenlyThinWebhookEventEnvelope<T> & { data?: WebhookEventData<T> }
	: never;

const isCappedObject = (key: string): key is keyof WebhookCappedLists =>
	Object.hasOwn(WEBHOOK_CAPPED_LISTS, key);

export const webhookCappedListOf = (
	key: string,
	field: z.core.$ZodType,
): WebhookCappedLists[keyof WebhookCappedLists] | null => {
	if (!isCappedObject(key) || !(field instanceof z.ZodObject)) return null;
	const list = WEBHOOK_CAPPED_LISTS[key];
	return field.shape[list] instanceof z.ZodArray ? list : null;
};

export const webhookEventDataSchemaFor = (dataSchema: z.ZodType): z.ZodType => {
	if (!(dataSchema instanceof z.ZodObject)) return dataSchema;
	const capped: Record<string, z.ZodType> = {};
	for (const [key, field] of Object.entries(dataSchema.shape)) {
		const list = webhookCappedListOf(key, field);
		if (list && field instanceof z.ZodObject) {
			capped[key] = field.safeExtend({ [`has_more_${list}`]: z.boolean() });
		}
	}
	return Object.keys(capped).length > 0
		? dataSchema.safeExtend(capped)
		: dataSchema;
};

const webhookEnvelopeFields = {
	id: z.string(),
	object: z.literal("event"),
	object_type: z.string().nullable(),
	object_id: z.string().nullable(),
	sequence: z.number().int().nullable(),
	api_version: z.string(),
	request_id: z.string().nullable(),
	timestamp: z.iso.datetime(),
	created_at: z.number().int(),
};

export const webhookEventSchemaFor = <const Type extends string>(
	type: Type,
	dataSchema: z.ZodType,
	options: { thin?: boolean } = {},
) => {
	const envelope = z.object({
		...webhookEnvelopeFields,
		type: z.literal(type),
	});
	return options.thin
		? envelope
		: envelope.extend({ data: webhookEventDataSchemaFor(dataSchema) });
};
