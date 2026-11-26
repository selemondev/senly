import { EventsEnum, WebHookTrigger, WebhookEventShape } from "@senly/shared";
import { uuidv7 } from "uuidv7";

import { realClock } from "@/core/context/clock";
import { runWithTransaction } from "@/core/context/transaction";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import type { EventResponse } from "@/core/db/adapters/internal/adapter-event-types";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import { allocateEventSequence } from "@/core/db/adapters/internal/event-sequence";
import {
	eventResponse,
	webhookDeliveryResponse,
	webhookEventPayload,
} from "@/core/db/adapters/internal/responses/delivery";
import { stripPrefix } from "@/core/db/utils";
import type { InternalAdapter } from "@/core/types/context";

type NullMethodKeys = "createWebhookTestDelivery";

export const createNullMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, NullMethodKeys> => {
	const { adapter, create } = ctx;

	return {
		createWebhookTestDelivery: async (endpoint, input) => {
			const objectId = stripPrefix(endpoint.id);
			const event = await runWithTransaction(adapter, async () => {
				const sequence = await allocateEventSequence(
					ctx,
					"webhook_endpoint",
					objectId,
				);
				return create("events", {
					type: EventsEnum.WEBHOOK_ENDPOINT_TEST,
					data: { webhook_endpoint: endpoint },
					object_type: "webhook_endpoint",
					object_id: objectId,
					sequence,
					api_version: input.api_version,
					idempotency_key: uuidv7(),
					request_id: input.request_id,
					delivery_count: 0,
					successful_deliveries: 0,
					failed_deliveries: 0,
					created_at: realClock.now(),
				});
			});
			const response = eventResponse(event) as EventResponse<
				typeof EventsEnum.WEBHOOK_ENDPOINT_TEST
			>;
			const delivery = await create("webhook_deliveries", {
				endpoint_id: stripPrefix(endpoint.id),
				event_id: event.id,
				url: endpoint.url,
				payload: webhookEventPayload(
					response,
					endpoint.event_shape ?? WebhookEventShape.SNAPSHOT,
				),
				trigger: WebHookTrigger.MANUAL,
				...createTimestampPair(),
			});
			return webhookDeliveryResponse(delivery);
		},
	};
};
