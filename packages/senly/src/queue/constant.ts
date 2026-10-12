import type {
	QueueMechanicOpts,
	WorkerMechanicOpts,
} from "../types/queues.interface";

export const QUEUES = [
	{ key: "webhook", id: "QUEUE_WEBHOOK_DELIVERY" },
	{ key: "payment", id: "QUEUE_PAYMENT" },
	{ key: "invoice", id: "QUEUE_INVOICE" },
	{ key: "subscription", id: "QUEUE_SUBSCRIPTION" },
	{ key: "email", id: "QUEUE_EMAIL" },
] as const;

export const QUEUE_IDS = {
	QUEUE_WEBHOOK_DELIVERY: "webhook-delivery",
	QUEUE_PAYMENT: "payment-process",
	QUEUE_INVOICE: "invoice-process",
	QUEUE_SUBSCRIPTION: "subscription-process",
	QUEUE_EMAIL: "email-delivery",
	// Created only with `testClocks: true`, so it is not in QUEUES.
	QUEUE_TEST_CLOCK: "test-clock-advance",
} as const;

export const DEFAULT_QUEUE_JOB_RETENTION = {
	ttl: {
		completed: 24 * 60 * 60,
		failed: 7 * 24 * 60 * 60,
	},
	max: {
		completed: 10_000,
		failed: 50_000,
	},
};

export const DEFAULT_WORKER_OPTIONS: Record<string, WorkerMechanicOpts> = {
	webhook: {
		concurrency: 10,
		limiter: { max: 200, duration: 1000 },
	},
	payment: {
		concurrency: 5,
		limiter: { max: 50, duration: 1000 },
	},
	invoice: {
		concurrency: 5,
		limiter: { max: 30, duration: 1000 },
	},
	subscription: {
		concurrency: 5,
		limiter: { max: 20, duration: 1000 },
	},
	email: {
		concurrency: 10,
		limiter: { max: 100, duration: 1000 },
	},
	// Own queue, so an advance never holds a subscription slot while it drains subscription jobs.
	testClock: {
		concurrency: 10,
		limiter: { max: 50, duration: 1000 },
	},
};

// Aggressive early for transient failures, plateauing at 18h for outages: about 72h in total.

export const WEBHOOK_RETRY_SCHEDULE_SECONDS = [
	0,
	5 * 60,
	30 * 60,
	2 * 60 * 60,
	5 * 60 * 60,
	10 * 60 * 60,
	18 * 60 * 60,
	18 * 60 * 60,
	18 * 60 * 60,
] as const;

export const MAX_WEBHOOK_ATTEMPTS = WEBHOOK_RETRY_SCHEDULE_SECONDS.length;

/** Adds ±25% jitter by default so deliveries do not all retry at once when an endpoint recovers. */
export const getWebhookRetryDelay = (
	attempt: number,
	jitter = 0.25,
): number => {
	const index = Math.min(attempt, WEBHOOK_RETRY_SCHEDULE_SECONDS.length - 1);
	const baseDelayMs = WEBHOOK_RETRY_SCHEDULE_SECONDS[index]! * 1000;

	if (baseDelayMs === 0) return 0;

	const variance = baseDelayMs * jitter;
	const offset = (Math.random() * 2 - 1) * variance;
	return Math.max(0, Math.round(baseDelayMs + offset));
};

export const DEFAULT_QUEUE_JOB_OPTIONS: Record<string, QueueMechanicOpts> = {
	webhook: {
		attempts: MAX_WEBHOOK_ATTEMPTS,
		// BullMQ resolves "custom" through the webhook worker's settings.backoffStrategy.
		backoffType: "custom",
		backoffDelay: 0,
		jitter: 0,
	},
	payment: {
		attempts: 3,
		backoffDelay: 10_000,
		jitter: 0.5,
	},
	invoice: {
		attempts: 3,
		backoffDelay: 60_000,
		jitter: 0.5,
	},
	subscription: {
		attempts: 3,
		backoffDelay: 60_000,
		jitter: 0.5,
	},
	email: {
		attempts: 4,
		backoffDelay: 30_000,
		jitter: 0.5,
	},
	// A failed advance is recorded on the clock as FAILED and resumed by advancing again.
	testClock: {
		attempts: 1,
		backoffDelay: 0,
		jitter: 0,
	},
};
