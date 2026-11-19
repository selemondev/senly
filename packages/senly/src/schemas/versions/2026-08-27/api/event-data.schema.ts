import type { EventsEnum } from "@senly/shared";
import * as z from "zod";

import type { EventDataMap } from "@/core/db/adapters/internal/adapter-event-types";

import { billingEventDataSchemas } from "./event-data/billing";
import { catalogEventDataSchemas } from "./event-data/catalog";
import { paymentsEventDataSchemas } from "./event-data/payments";

export const eventDataSchemaByType: {
	[K in EventsEnum]: z.ZodType<EventDataMap[K]>;
} = {
	...paymentsEventDataSchemas,
	...catalogEventDataSchemas,
	...billingEventDataSchemas,
};

export const eventDataResponseSchema = z.object(eventDataSchemaByType);
