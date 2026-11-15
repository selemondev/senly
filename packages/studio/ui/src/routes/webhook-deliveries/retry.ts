import { canTransitionWebhookDelivery } from "@senly/machines";

import type { DeliverySummary } from "../../../../src/lanes/domain/contract";

export const RETRY_WARNING =
	"Retry re-queues this delivery to the same endpoint. It does not cancel any pending automatic retry — the endpoint may receive this event more than once, and consumers are expected to deduplicate on the event's idempotency key.";

export const canRetryDelivery = (status: DeliverySummary["status"]): boolean =>
	canTransitionWebhookDelivery(
		// SAFETY: deliveryStatusSchema lists exactly the WebHookStatus values.
		status as Parameters<typeof canTransitionWebhookDelivery>[0],
		{ type: "REPLAY" },
	);
