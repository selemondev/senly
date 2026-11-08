import {
	AuditAction,
	AuditActor,
	EventsEnum,
	WebhookEndpointDisabledReason,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { logWebhookEndpointDisabled } from "@/core/queue/workers/webhook-delivery-log";
import type { WebhookEndpointResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export type WebhookAutoDisableOptions =
	| { afterHours?: number; minFailures?: number }
	| false;

export type WebhookAutoDisableRule = {
	afterHours: number;
	minFailures: number;
};

const DEFAULT_AUTO_DISABLE_AFTER_HOURS = 120;
const DEFAULT_AUTO_DISABLE_MIN_FAILURES = 10;
const HOUR_MS = 60 * 60_000;

export const resolveWebhookAutoDisable = (
	options: WebhookAutoDisableOptions | undefined,
): WebhookAutoDisableRule | null => {
	if (options === false) return null;
	const afterHours = options?.afterHours ?? DEFAULT_AUTO_DISABLE_AFTER_HOURS;
	const minFailures = options?.minFailures ?? DEFAULT_AUTO_DISABLE_MIN_FAILURES;
	if (!Number.isFinite(afterHours) || afterHours <= 0)
		throw new Error(
			`webhooks.autoDisable.afterHours must be a positive number of hours, got ${afterHours}`,
		);
	if (!Number.isInteger(minFailures) || minFailures <= 0)
		throw new Error(
			`webhooks.autoDisable.minFailures must be a positive integer, got ${minFailures}`,
		);
	return { afterHours, minFailures };
};

export const isWebhookEndpointDueForDisable = (
	rule: WebhookAutoDisableRule | null,
	failure: { consecutive_failures: number; failing_since: Date },
	now: Date,
): boolean =>
	rule !== null &&
	failure.consecutive_failures >= rule.minFailures &&
	now.getTime() - failure.failing_since.getTime() >= rule.afterHours * HOUR_MS;

const disabledDescription = (
	reason: WebhookEndpointDisabledReason,
	failingSince: Date | null,
): string => {
	switch (reason) {
		case WebhookEndpointDisabledReason.GONE:
			return "the endpoint returned 410 Gone";
		case WebhookEndpointDisabledReason.FAILING:
			return failingSince
				? `every delivery failed since ${failingSince.toISOString().slice(0, 16).replace("T", " ")} UTC`
				: "every recent delivery failed";
		case WebhookEndpointDisabledReason.MANUAL:
			return "set inactive through the API";
	}
};

export const disableWebhookEndpoint = async (
	context: PaymentContext,
	endpointId: string,
	reason: WebhookEndpointDisabledReason,
	details: {
		failingSince: Date | null;
		lastStatusCode: number | null;
		requestId: string;
	},
): Promise<WebhookEndpointResponse | null> => {
	const id = stripPrefix(endpointId);
	const at = realClock.now();
	const description = disabledDescription(reason, details.failingSince);

	const { result, event } = await atomicStateChange(
		context.adapter,
		context.internalAdapter,
		{
			execute: async () => {
				const endpoint =
					await context.internalAdapter.disableWebhookEndpointIfActive(
						id,
						reason,
						at,
					);
				if (endpoint) {
					await context.internalAdapter.failQueuedWebhookDeliveries(
						id,
						`Endpoint disabled: ${description}`,
					);
				}
				return endpoint;
			},
			event: (endpoint) =>
				endpoint
					? {
							type: EventsEnum.WEBHOOK_ENDPOINT_DISABLED,
							data: {
								webhook_endpoint: endpoint,
								reason,
								failing_since: details.failingSince
									? Math.floor(details.failingSince.getTime() / 1000)
									: null,
								last_status_code: details.lastStatusCode,
							},
							object_type: "webhook_endpoint",
							object_id: id,
							api_version: context.version,
							request_id: details.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.WEBHOOK_ENDPOINT_DISABLED,
								`${id}:${at.getTime()}`,
							),
						}
					: null,
			afterEvent: async ({ result, event }) => {
				await context.internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "webhook_endpoint",
					object_id: id,
					changes: { after: result ?? undefined },
					api_version: event.api_version,
					metadata: { request_id: details.requestId },
				});
			},
		},
	);

	if (!result) return null;

	logWebhookEndpointDisabled({
		endpointId: addPrefix("webhook_endpoints", id),
		reason,
		description,
		failingSince: details.failingSince,
		lastStatusCode: details.lastStatusCode,
		requestId: details.requestId,
	});

	await runPostCommitEffects(
		{ context },
		{ event, scope: "webhook_endpoint.disable" },
	);

	return result;
};
