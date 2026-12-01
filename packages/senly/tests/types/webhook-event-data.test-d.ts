import type { EventsEnum } from "@senly/shared";
import { expectTypeOf } from "vitest";

import type { EventDataFor } from "@/core/db/adapters/internal/adapter-event-types";
import type { WebhookEventData } from "@/core/schemas";

expectTypeOf<
	WebhookEventData<EventsEnum.INVOICE_PAID>["invoice"]["has_more_lines"]
>().toEqualTypeOf<boolean>();

expectTypeOf<
	WebhookEventData<EventsEnum.CREDIT_NOTE_CREATED>["credit_note"]["has_more_lines"]
>().toEqualTypeOf<boolean>();

expectTypeOf<
	WebhookEventData<EventsEnum.SUBSCRIPTION_UPDATED>["subscription"]["has_more_items"]
>().toEqualTypeOf<boolean>();

expectTypeOf<
	WebhookEventData<EventsEnum.CHECKOUT_SESSION_COMPLETED>["checkout_session"]["has_more_line_items"]
>().toEqualTypeOf<boolean>();

expectTypeOf<WebhookEventData<EventsEnum.CUSTOMER_CREATED>>().toEqualTypeOf<
	EventDataFor<EventsEnum.CUSTOMER_CREATED>
>();
