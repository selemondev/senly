import { getEnvVar } from "@senly/std-env";

import type {
	PayerTransferWindow,
	ProviderNetwork,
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

export type StablecoinWindowConfig = {
	reservationMs: number;
	watchGraceMs: number;
};

const STK_PROMPT_EXPIRES_AFTER_MS = 5 * 60_000;
const STK_PROMPT_WATCH_AFTER_MS = 24 * 60 * 60_000;

export const STABLECOIN_RESERVATION_DEFAULT_SECONDS = 900;
export const STABLECOIN_RESERVATION_MIN_SECONDS = 300;
export const STABLECOIN_RESERVATION_MAX_SECONDS = 3600;
export const STABLECOIN_WATCH_GRACE_DEFAULT_SECONDS = 3600;
export const STABLECOIN_WATCH_GRACE_MIN_SECONDS = 600;
export const STABLECOIN_WATCH_GRACE_MAX_SECONDS = 86_400;
export const CROWDED_RESERVATION_MS = 300_000;
export const CROWDED_WATCH_GRACE_MS = 600_000;
export const MATCH_KEY_QUARANTINE_BUFFER_MS = 120_000;

const parseClampedSeconds = (
	raw: string | undefined,
	fallback: number,
	min: number,
	max: number,
): number => {
	if (raw === undefined) return fallback;
	const trimmed = raw.trim();
	if (trimmed === "" || !/^-?\d+(?:\.\d+)?$/.test(trimmed)) return fallback;
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.max(min, Math.min(max, Math.trunc(parsed)));
};

export const stablecoinWindowConfig = (
	env?: Readonly<Record<string, string | undefined>>,
): StablecoinWindowConfig => ({
	reservationMs:
		parseClampedSeconds(
			env
				? env.SENLY_STABLECOIN_RESERVATION_SECONDS
				: getEnvVar("SENLY_STABLECOIN_RESERVATION_SECONDS"),
			STABLECOIN_RESERVATION_DEFAULT_SECONDS,
			STABLECOIN_RESERVATION_MIN_SECONDS,
			STABLECOIN_RESERVATION_MAX_SECONDS,
		) * 1000,
	watchGraceMs:
		parseClampedSeconds(
			env
				? env.SENLY_STABLECOIN_WATCH_GRACE_SECONDS
				: getEnvVar("SENLY_STABLECOIN_WATCH_GRACE_SECONDS"),
			STABLECOIN_WATCH_GRACE_DEFAULT_SECONDS,
			STABLECOIN_WATCH_GRACE_MIN_SECONDS,
			STABLECOIN_WATCH_GRACE_MAX_SECONDS,
		) * 1000,
});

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
	configured?: Partial<StablecoinWindowConfig>,
): AttemptWindowMs => {
	const expiresAfterMs = crowded
		? Math.max(CROWDED_RESERVATION_MS, window.minExpiresAfterMs)
		: Math.max(
				configured?.reservationMs ?? window.expiresAfterMs,
				window.minExpiresAfterMs,
			);
	const graceMs = crowded
		? Math.max(CROWDED_WATCH_GRACE_MS, window.minWatchGraceMs)
		: Math.max(
				configured?.watchGraceMs ?? window.watchGraceMs,
				window.minWatchGraceMs,
			);
	return { expiresAfterMs, watchAfterMs: expiresAfterMs + graceMs };
};

export const matchKeyQuarantineMs = (network: ProviderNetwork): number => {
	const finalityBoundMs =
		network.flow === "PAYER_TRANSFER"
			? (network.window.finalityBoundMs ??
				network.expectedWaitSeconds.max * 1000)
			: 0;
	return MATCH_KEY_QUARANTINE_BUFFER_MS + Math.max(0, finalityBoundMs);
};

export const attemptWindowAt = (
	createdAt: Date,
	window: AttemptWindowMs,
): AttemptWindow => ({
	expires_at: new Date(createdAt.getTime() + window.expiresAfterMs),
	watch_until: new Date(createdAt.getTime() + window.watchAfterMs),
});
