/**
 * Refactor notes:
 * - Reduced import volume by switching shared dependencies used only as types to `import type`.
 */

import { createLogContext } from "@senly/logger";
import type { EventsEnum } from "@senly/shared";
import { stripPrefix } from "@/core/db/utils";
import { enqueueWebhookDelivery } from "@/core/queue/queues/jobs";
import type { EventResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

export const enqueueWebhookDeliveriesForEvent = async (
	event: Pick<EventResponse, "id">,
	context: PaymentContext,
) => {
	const deliveries = await context.internalAdapter.findWebhookDeliveriesByEvent(
		stripPrefix(event.id),
	);

	for (const delivery of deliveries) {
		try {
			await enqueueWebhookDelivery(context.internalQueues as InternalQueues, {
				delivery_id: delivery.id,
				endpoint_id: stripPrefix(delivery.endpoint_id),
				event_id: stripPrefix(delivery.event_id),
				url: delivery.url,
				event_type: delivery.payload.type as EventsEnum,
				payload: delivery.payload,
				api_version:
					(delivery.payload.api_version as string | undefined) ??
					context.version,
				trigger: delivery.trigger,
			});
		} catch (error) {
			const log = createLogContext({
				domain: "webhook",
				action: "delivery.enqueue",
				request: {
					requestId: (context as { requestId?: string }).requestId ?? null,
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
