const MAX_RETRY_AFTER_MS = 86_400_000;

export class RetryUsageAlert extends Error {
	readonly retryAfterMs: number | undefined;

	constructor(retryAfterMs?: number) {
		super("The channel rejected the usage alert. Retry delivery.");
		this.retryAfterMs =
			retryAfterMs !== undefined &&
			Number.isSafeInteger(retryAfterMs) &&
			retryAfterMs > 0
				? Math.min(retryAfterMs, MAX_RETRY_AFTER_MS)
				: undefined;
	}
}

export const retryUsageAlert = (retryAfterMs?: number): Error =>
	new RetryUsageAlert(retryAfterMs);

export async function resolveUsageAlertRecipient<T>(
	signal: AbortSignal,
	lookup: () => T | Promise<T>,
): Promise<T> {
	signal.throwIfAborted();
	try {
		const recipient = await lookup();
		signal.throwIfAborted();
		return recipient;
	} catch (error) {
		signal.throwIfAborted();
		throw error instanceof RetryUsageAlert ? error : retryUsageAlert();
	}
}
