import { canTransitionWebhookDelivery } from "@senly/machines";

import type { DeliverySummary } from "../../../../src/lanes/domain/contract";

export const RETRY_WARNING =
	"This sends the event to the same endpoint again. Automatic retries still run. Use the event's idempotency key to prevent duplicate processing.";

export const canRetryDelivery = (status: DeliverySummary["status"]): boolean =>
	canTransitionWebhookDelivery(
		// SAFETY: deliveryStatusSchema lists exactly the WebHookStatus values.
		status as Parameters<typeof canTransitionWebhookDelivery>[0],
		{ type: "REPLAY" },
	);
