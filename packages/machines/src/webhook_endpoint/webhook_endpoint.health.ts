import type { WebhookEndpointDisabledReason } from "@senly/shared";

export type WebhookEndpointDisabledReasonValue =
	`${WebhookEndpointDisabledReason}`;

export interface WebhookEndpointHealthFields {
	deleted: boolean;
	isActive: boolean;
	disabledReason: WebhookEndpointDisabledReasonValue | null;
	failingSince: Date | null;
	throttledUntil: Date | null;
}

/** Whether an endpoint receives deliveries now, and why not. */
export type WebhookEndpointHealth =
	| { status: "healthy" }
	| { status: "failing"; since: Date }
	| { status: "throttled"; until: Date }
	| { status: "disabled"; reason: WebhookEndpointDisabledReasonValue | null }
	| { status: "deleted" };

/** Classifies an endpoint as deleted, disabled, throttled at `now`, failing or healthy, in that order. */
export const webhookEndpointHealth = (
	endpoint: WebhookEndpointHealthFields,
	now: Date,
): WebhookEndpointHealth => {
	if (endpoint.deleted) return { status: "deleted" };
	if (!endpoint.isActive)
		return { status: "disabled", reason: endpoint.disabledReason };
	if (
		endpoint.throttledUntil !== null &&
		endpoint.throttledUntil.getTime() > now.getTime()
	)
		return { status: "throttled", until: endpoint.throttledUntil };
	if (endpoint.failingSince !== null)
		return { status: "failing", since: endpoint.failingSince };
	return { status: "healthy" };
};
