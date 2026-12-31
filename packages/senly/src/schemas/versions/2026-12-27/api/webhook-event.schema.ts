import { type EventsEnum } from "@senly/shared";

import {
	type CapWebhookLists,
	type WebhookEventType,
	type SenlyThinWebhookEventEnvelope,
	type SenlyWebhookEventEnvelope,
} from "../../2026-11-26/api/webhook-event.schema";
import { type EventDataMap } from "./event-data.schema";

type WebhookEventDataByType = {
	[K in EventsEnum as `${K}`]: CapWebhookLists<EventDataMap[K]>;
};

export type WebhookEventData<T extends WebhookEventType> =
	WebhookEventDataByType[T];

export type SenlyWebhookEvent<T extends WebhookEventType = WebhookEventType> =
	T extends WebhookEventType
		? SenlyWebhookEventEnvelope<T, WebhookEventData<T>>
		: never;

export type SenlyThinWebhookEvent<
	T extends WebhookEventType = WebhookEventType,
> = T extends WebhookEventType
	? SenlyThinWebhookEventEnvelope<T> & { data?: WebhookEventData<T> }
	: never;
