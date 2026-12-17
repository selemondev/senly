import type { EventsEnum } from "@senly/shared";

import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import type { EventDataMap } from "@/core/schemas/versions/2026-11-26/api/event-data.schema";

export type { EventDataMap };

type CoreEventType = EventsEnum;

export type EventType = CoreEventType | (string & {});

export type EventDataFor<T extends EventType> = T extends CoreEventType
	? EventDataMap[T]
	: UnknownRecord;

export type CreateEventInput<T extends EventType = EventType> = {
	type: T;
	data: EventDataFor<T>;
	object_type?: string;
	object_id?: string;
	api_version: string;
	idempotency_key?: string;
	request_id?: string;
	delivery_count?: number;
	successful_deliveries?: number;
	failed_deliveries?: number;
};

export type CoreEventInput = {
	[K in CoreEventType]: CreateEventInput<K>;
}[CoreEventType];

export type EventResponse<T extends EventType = EventType> = {
	id: string;
	object: "event";
	type: T;
	data: EventDataFor<T>;
	object_type: string | null;
	object_id: string | null;
	sequence: number | null;
	api_version: string;
	idempotency_key: string;
	delivery_count: number;
	last_delivered_at: number | null;
	last_delivery_status: string | null;
	successful_deliveries: number;
	failed_deliveries: number;
	request_id: string | null;
	created_at: number;
	redacted_at: number | null;
};
