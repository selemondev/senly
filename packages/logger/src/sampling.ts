import type { WideEvent } from "evlog";

import type { LogLevel } from "./fields.js";

/** Head-sampling rates and tail-retention rules. Rates are percentages. */
export interface SamplingConfig {
	rates?: Partial<Record<LogLevel, number>>;
	keep?: {
		level?: LogLevel;
		outcome?: string;
		statusCode?: number;
		durationMs?: number;
		domain?: string;
		provider?: string;
	}[];
}

const percentage = (value: number | undefined): number =>
	Math.max(0, Math.min(100, value ?? 100));

/** Returns true when an event bypasses sampling or passes its level rate. */
export const shouldKeepLog = (
	event: WideEvent,
	sampling?: SamplingConfig,
): boolean => {
	if (!sampling) return true;

	const level = event.level as LogLevel;
	const outcome = event.outcome;
	const request = event.request as
		| { statusCode?: number; durationMs?: number }
		| undefined;
	const provider = event.provider as { provider?: string } | undefined;

	if (level === "error") return true;
	if (outcome === "failed") return true;
	if (request?.statusCode && request.statusCode >= 400) return true;

	if (
		sampling.keep?.some((rule) => {
			if (rule.level && rule.level !== level) return false;
			if (rule.outcome && rule.outcome !== outcome) return false;
			if (rule.domain && rule.domain !== event.domain) return false;
			if (rule.provider && rule.provider !== provider?.provider) return false;
			if (
				rule.statusCode !== undefined &&
				(request?.statusCode === undefined ||
					request.statusCode < rule.statusCode)
			) {
				return false;
			}
			if (
				rule.durationMs !== undefined &&
				(request?.durationMs === undefined ||
					request.durationMs < rule.durationMs)
			) {
				return false;
			}
			return true;
		})
	) {
		return true;
	}

	return Math.random() * 100 < percentage(sampling.rates?.[level]);
};
