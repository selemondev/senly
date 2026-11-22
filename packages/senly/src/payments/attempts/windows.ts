import type {
	PayerTransferWindow,
	ProviderTiming,
} from "@/core/payments/contract/network";

export type AttemptWindowMs = {
	expiresAfterMs: number;
	watchAfterMs: number;
};

export type AttemptWindow = {
	expires_at: Date;
	watch_until: Date;
};

const STK_PROMPT_EXPIRES_AFTER_MS = 5 * 60_000;
const STK_PROMPT_WATCH_AFTER_MS = 24 * 60 * 60_000;

export const stkPromptTiming = (): Pick<
	ProviderTiming,
	"promptExpiresAfterMs" | "promptWatchAfterMs"
> => ({
	promptExpiresAfterMs: STK_PROMPT_EXPIRES_AFTER_MS,
	promptWatchAfterMs: STK_PROMPT_WATCH_AFTER_MS,
});

export const promptWindowMs = (
	timing: Pick<ProviderTiming, "promptExpiresAfterMs" | "promptWatchAfterMs">,
): AttemptWindowMs | null => {
	if (timing.promptExpiresAfterMs === null) return null;
	const expiresAfterMs = timing.promptExpiresAfterMs;
	return {
		expiresAfterMs,
		watchAfterMs: Math.max(timing.promptWatchAfterMs ?? 0, expiresAfterMs),
	};
};

export const transferWindowMs = (
	window: PayerTransferWindow,
	crowded: boolean,
): AttemptWindowMs => {
	const expiresAfterMs = crowded
		? window.minExpiresAfterMs
		: Math.max(window.expiresAfterMs, window.minExpiresAfterMs);
	const graceMs = crowded
		? window.minWatchGraceMs
		: Math.max(window.watchGraceMs, window.minWatchGraceMs);
	return { expiresAfterMs, watchAfterMs: expiresAfterMs + graceMs };
};

export const attemptWindowAt = (
	createdAt: Date,
	window: AttemptWindowMs,
): AttemptWindow => ({
	expires_at: new Date(createdAt.getTime() + window.expiresAfterMs),
	watch_until: new Date(createdAt.getTime() + window.watchAfterMs),
});
