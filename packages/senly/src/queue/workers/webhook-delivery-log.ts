import { createWorkerLog } from "@senly/logger";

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
export const isWebhookDeliveryFailureLogged = (error: unknown): boolean =>
	typeof error === "object" && error !== null && loggedFailures.has(error);

/** Logs one failed webhook delivery attempt: a warning while retries remain, an error once delivery stops. */
export const logWebhookDeliveryFailure = (failure: WebhookDeliveryFailure) => {
	const { error } = failure;
	if (typeof error === "object" && error !== null) loggedFailures.add(error);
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
