import type { EventsEnum } from "@senly/shared";
import * as z from "zod";

import { billingEventDataSchemas } from "./event-data/billing";
import { catalogEventDataSchemas } from "./event-data/catalog";
import { paymentsEventDataSchemas } from "./event-data/payments";

export const eventDataSchemaByType = {
	...paymentsEventDataSchemas,
	...catalogEventDataSchemas,
	...billingEventDataSchemas,
} satisfies Record<EventsEnum, z.ZodType>;

export type EventDataMap = {
	[K in EventsEnum]: z.output<(typeof eventDataSchemaByType)[K]>;
};

export const eventDataResponseSchema = z.object(eventDataSchemaByType);
