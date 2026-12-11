import type { VerifiedWebhook } from "./index";

export interface WebhookReceiptStore {
	get<T>(key: string): Promise<T | null>;
	setIfAbsent?<T>(key: string, value: T, ttlMs: number): Promise<boolean>;
	delIfValue?<T>(key: string, value: T): Promise<boolean>;
}

export interface WebhookProcessingOptions {
	store: WebhookReceiptStore;
	scope: string;
	retentionMs?: number;
	leaseMs?: number;
}

/** Call after verification. A busy delivery needs a retry, not a successful acknowledgement. */
export async function processWebhookOnce<T>(
	webhook: VerifiedWebhook<T>,
	options: WebhookProcessingOptions,
	handle: (event: T) => Promise<void>,
): Promise<"processed" | "duplicate" | "busy"> {
	const {
		store,
		scope,
		retentionMs = 30 * 86_400_000,
		leaseMs = 60_000,
	} = options;
	if (!store.setIfAbsent || !store.delIfValue)
		throw new Error(
			"The webhook store needs atomic setIfAbsent and delIfValue",
		);
	if (
		!scope.trim() ||
		!webhook.id ||
		![leaseMs, retentionMs].every((ms) => Number.isSafeInteger(ms) && ms > 0)
	)
		throw new Error(
			"Specify a webhook scope, delivery ID and positive integer durations",
		);
	const key = "webhook:receipt:" + JSON.stringify([scope, webhook.id]);
	const lock = key + ":processing";
	const token = crypto.randomUUID();
	if (!(await store.setIfAbsent(lock, token, leaseMs))) return "busy";
	try {
		if ((await store.get(key)) !== null) return "duplicate";
		await handle(webhook.event);
		await store.setIfAbsent(key, true, retentionMs);
		return "processed";
	} finally {
		await store.delIfValue(lock, token);
	}
}
