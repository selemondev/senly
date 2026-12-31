import type {
	InternalQueues,
	QueueMechanicOpts,
	WorkerMechanicOpts,
} from "../types/queues.interface";

export const QUEUES = [
	{ key: "webhook", id: "QUEUE_WEBHOOK_DELIVERY" },
	{ key: "payment", id: "QUEUE_PAYMENT" },
	{ key: "invoice", id: "QUEUE_INVOICE" },
	{ key: "subscription", id: "QUEUE_SUBSCRIPTION" },
	{ key: "callbackIntake", id: "QUEUE_CALLBACK_INTAKE" },
] as const;

export const QUEUE_IDS = {
	QUEUE_WEBHOOK_DELIVERY: "webhook-delivery",
	QUEUE_PAYMENT: "payment-process",
	QUEUE_INVOICE: "invoice-process",
	QUEUE_SUBSCRIPTION: "subscription-process",
	QUEUE_EMAIL: "email-delivery",
	QUEUE_SMS: "sms-delivery",
	QUEUE_TEST_CLOCK: "test-clock-advance",
	QUEUE_CALLBACK_INTAKE: "callback-intake",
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

export const DEFAULT_WORKER_OPTIONS: Record<
	keyof InternalQueues,
	WorkerMechanicOpts
> = {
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
	sms: {
		concurrency: 10,
		limiter: { max: 100, duration: 1000 },
	},
	testClock: {
		concurrency: 10,
		limiter: { max: 50, duration: 1000 },
	},
	callbackIntake: {
		concurrency: 5,
		limiter: { max: 200, duration: 1000 },
	},
};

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

export const WEBHOOK_THROTTLE_STATUS_CODES: ReadonlySet<number> = new Set([
	429, 502, 503, 504,
]);

export const DEFAULT_WEBHOOK_THROTTLE_MS = 60_000;

export const UNRESOLVABLE_NETWORK_DELAY_MS = 60_000;

export const ATTEMPT_SEND_BREAKER_WAIT_CAP_MS = 10 * 60_000;

export const PAYOUT_OR_REFUND_SEND_BREAKER_WAIT_CAP_MS = 60 * 60_000;

export const WEBHOOK_THROTTLE_JOB_AGE_CAP_MS = 96 * 60 * 60_000;

export const DEFAULT_QUEUE_JOB_OPTIONS: Record<
	keyof InternalQueues,
	QueueMechanicOpts
> = {
	webhook: {
		attempts: MAX_WEBHOOK_ATTEMPTS,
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
	sms: {
		attempts: 4,
		backoffDelay: 30_000,
		jitter: 0.5,
	},
	testClock: {
		attempts: 1,
		backoffDelay: 0,
		jitter: 0,
	},
	callbackIntake: {
		attempts: 5,
		backoffDelay: 10_000,
		jitter: 0.5,
	},
};
