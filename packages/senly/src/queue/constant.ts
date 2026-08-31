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
};

// ─── Webhook retry schedule ───────────────────────────────────────────
// Custom curve: aggressive early for transient failures,
// plateaus at 18h for sustained outages. ~72 hours total window.
//
// Attempt 1: immediate         →  0h 0m
// Attempt 2: 5 minutes         →  0h 5m
// Attempt 3: 30 minutes        →  0h 35m
// Attempt 4: 2 hours           →  2h 35m
// Attempt 5: 5 hours           →  7h 35m
// Attempt 6: 10 hours          → 17h 35m
// Attempt 7: 18 hours          → 35h 35m
// Attempt 8: 18 hours          → 53h 35m
// Attempt 9: 18 hours          → 71h 35m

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

/**
 * Get the retry delay for a given attempt number.
 * Adds jitter (±25% by default) to prevent thundering herd
 * when an endpoint recovers and queued deliveries retry simultaneously.
 *
 * @param attempt - Zero-based attempt index (0 = first retry after initial failure)
 * @param jitter - Jitter factor (0.25 = ±25% of base delay)
 * @returns Delay in milliseconds
 */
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
		// Custom retry curve: BullMQ resolves the "custom" backoff type via the
		// webhook worker's settings.backoffStrategy (getWebhookRetryDelay).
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
};
