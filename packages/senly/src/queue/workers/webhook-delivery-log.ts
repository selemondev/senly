import { createLogContext, createWorkerLog } from "@senly/logger";

const MAX_REASON_LENGTH = 200;

const loggedFailures = new WeakSet<object>();

export interface WebhookDeliveryFailure {
	endpointId: string;
	deliveryId: string;
	eventType: string;
	attempt: number;
	maxAttempts: number;
	statusCode: number | null;
	error: unknown;
	final: boolean;
}

/** True when `logWebhookDeliveryFailure` already logged this thrown error. */
// STRUCTURAL: checks WeakSet membership for arbitrary caught error values.
export const isWebhookDeliveryFailureLogged = (error: unknown): boolean =>
	error instanceof Object && loggedFailures.has(error);

/** Logs one failed webhook delivery attempt: a warning while retries remain, an error once delivery stops. */
export const logWebhookDeliveryFailure = (failure: WebhookDeliveryFailure) => {
	const { error } = failure;
	if (error instanceof Object) loggedFailures.add(error);
	const reason = (error instanceof Error ? error.message : String(error)).slice(
		0,
		MAX_REASON_LENGTH,
	);
	const log = createWorkerLog({
		queue: {
			queueName: "webhook",
			attempt: failure.attempt,
			workerName: "webhook-worker",
		},
		action: failure.final
			? "webhook.delivery_failed"
			: "webhook.delivery_attempt_failed",
		outcome: failure.final ? "failed" : "retried",
		event: { type: failure.eventType },
		details: {
			endpointId: failure.endpointId,
			deliveryId: failure.deliveryId,
			attempt: failure.attempt,
			maxAttempts: failure.maxAttempts,
			statusCode: failure.statusCode,
			reason,
		},
	});
	const summary = `Webhook delivery ${failure.deliveryId} to ${failure.endpointId} failed`;
	const attempts = `attempt ${failure.attempt} of ${failure.maxAttempts}`;

	if (failure.final) {
		log.error(
			`${summary} after ${attempts}: ${reason}. Senly stops retrying it.`,
		);
	} else {
		log.warn(`${summary} on ${attempts}: ${reason}. Senly retries it.`);
	}
};

export interface WebhookSecretUnreadable {
	endpointId: string;
	deliveryId: string;
	attempt: number;
	error: unknown;
}

export const logWebhookSecretUnreadable = (
	failure: WebhookSecretUnreadable,
) => {
	const { error } = failure;
	if (error instanceof Object) loggedFailures.add(error);
	createWorkerLog({
		queue: {
			queueName: "webhook",
			attempt: failure.attempt,
			workerName: "webhook-worker",
		},
		action: "webhook.secret_unreadable",
		outcome: "failed",
		details: {
			endpointId: failure.endpointId,
			deliveryId: failure.deliveryId,
			attempt: failure.attempt,
		},
	}).error(
		`Webhook delivery ${failure.deliveryId} to ${failure.endpointId} not sent: the endpoint signing secret does not open with the current instance secret. Senly retries it.`,
	);
};

export const logWebhookPreviousSecretUnreadable = (
	unreadable: Omit<WebhookSecretUnreadable, "error">,
) => {
	createWorkerLog({
		queue: {
			queueName: "webhook",
			attempt: unreadable.attempt,
			workerName: "webhook-worker",
		},
		action: "webhook.secret_unreadable",
		outcome: "degraded",
		details: {
			endpointId: unreadable.endpointId,
			deliveryId: unreadable.deliveryId,
			attempt: unreadable.attempt,
		},
	}).warn(
		`Webhook delivery ${unreadable.deliveryId} to ${unreadable.endpointId} signed with the current secret only: the previous signing secret does not open with the current instance secret.`,
	);
};

export interface WebhookEndpointDisabled {
	endpointId: string;
	reason: string;
	description: string;
	failingSince: Date | null;
	lastStatusCode: number | null;
	requestId: string;
}

export const logWebhookEndpointDisabled = (
	disabled: WebhookEndpointDisabled,
) => {
	createLogContext({
		domain: "webhook",
		action: "webhook.endpoint_disabled",
		outcome: "failed",
		request: { requestId: disabled.requestId },
		details: {
			endpointId: disabled.endpointId,
			reason: disabled.reason,
			failingSince: disabled.failingSince?.toISOString() ?? null,
			lastStatusCode: disabled.lastStatusCode,
		},
	}).error(
		`Webhook endpoint ${disabled.endpointId} disabled: ${disabled.description}. Senly stops delivering to it.`,
	);
};
