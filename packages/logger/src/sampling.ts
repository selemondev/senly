import type { WideEvent } from "evlog";

import type { LogLevel } from "./fields.js";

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

const isLogLevel = (value: WideEvent["level"]): value is LogLevel =>
	value === "debug" ||
	value === "info" ||
	value === "warn" ||
	value === "error";

const isObjectValue = (value: unknown): value is object =>
	Object(value) === value && !(value instanceof Function);

const isNumberValue = (value: unknown): value is number =>
	Object.prototype.toString.call(value) === "[object Number]" &&
	Object(value) !== value;

const isStringValue = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]" &&
	Object(value) !== value;

export const shouldKeepLog = (
	event: WideEvent,
	sampling?: SamplingConfig,
): boolean => {
	if (!sampling) return true;

	const level = event.level;
	const outcome = event.outcome;
	const request = isObjectValue(event.request) ? event.request : undefined;
	const statusCode =
		request && "statusCode" in request && isNumberValue(request.statusCode)
			? request.statusCode
			: undefined;
	const durationMs =
		request && "durationMs" in request && isNumberValue(request.durationMs)
			? request.durationMs
			: undefined;
	const providerObj = isObjectValue(event.provider)
		? event.provider
		: undefined;
	const providerName =
		providerObj &&
		"provider" in providerObj &&
		isStringValue(providerObj.provider)
			? providerObj.provider
			: undefined;

	if (level === "error") return true;
	if (outcome === "failed") return true;
	if (statusCode && statusCode >= 400) return true;

	if (
		sampling.keep?.some((rule) => {
			if (rule.level && rule.level !== level) return false;
			if (rule.outcome && rule.outcome !== outcome) return false;
			if (rule.domain && rule.domain !== event.domain) return false;
			if (rule.provider && rule.provider !== providerName) return false;
			if (
				rule.statusCode !== undefined &&
				(statusCode === undefined || statusCode < rule.statusCode)
			) {
				return false;
			}
			if (
				rule.durationMs !== undefined &&
				(durationMs === undefined || durationMs < rule.durationMs)
			) {
				return false;
			}
			return true;
		})
	) {
		return true;
	}

	const rate = isLogLevel(level) ? sampling.rates?.[level] : undefined;
	return Math.random() * 100 < percentage(rate);
};
