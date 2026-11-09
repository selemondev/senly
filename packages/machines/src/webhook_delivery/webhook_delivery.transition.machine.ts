import type { WebHookStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { WebhookDeliveryEvent } from "./webhook_delivery.machine";
import { webhookDeliveryMachine } from "./webhook_delivery.machine";

export const webhookDeliveryLifecycle = defineLifecycle<
	WebHookStatus,
	WebhookDeliveryEvent
>({
	machine: webhookDeliveryMachine,
	name: "webhook delivery",
	subject: "a webhook delivery",
});

export const transitionWebhookDelivery = webhookDeliveryLifecycle.transition;

export const canTransitionWebhookDelivery = webhookDeliveryLifecycle.can;
