import { createLogContext } from "@senly/logger";

import { stripPrefix } from "@/core/db/utils";
import {
	enqueueWebhookDelivery,
	webhookDeliveryJobData,
} from "@/core/queue/queues/jobs";
import type { EventResponse } from "@/core/schemas";
import type { PaymentRequestContext } from "@/core/types/context";

export const enqueueWebhookDeliveriesForEvent = async (
	event: Pick<EventResponse, "id">,
	context: Pick<
		PaymentRequestContext,
		"internalAdapter" | "internalQueues" | "requestId"
	>,
) => {
	const deliveries = await context.internalAdapter.findWebhookDeliveriesByEvent(
		stripPrefix(event.id),
	);

	for (const delivery of deliveries) {
		try {
			const queues = context.internalQueues;
			if (!queues) {
				throw new Error("Webhook queue is unavailable");
			}
			await enqueueWebhookDelivery(queues, webhookDeliveryJobData(delivery));
		} catch (error) {
			const log = createLogContext({
				domain: "webhook",
				action: "delivery.enqueue",
				request: {
					requestId: context.requestId ?? null,
				},
				event: {
					id: delivery.event_id,
				},
				related: {
					endpoint_id: delivery.endpoint_id,
					delivery_id: delivery.id,
				},
				outcome: "failed",
			});
			log.error(error instanceof Error ? error : String(error), {
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
			});
		}
	}
};
