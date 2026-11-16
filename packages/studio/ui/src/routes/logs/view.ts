import * as z from "zod";

import type { StatusTone } from "../../lib/domain-format";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export const logsSearchSchema = z.object({
	level: z.enum(LOG_LEVELS).optional().catch(undefined),
	domain: z.string().trim().min(1).optional().catch(undefined),
	outcome: z.string().trim().min(1).optional().catch(undefined),
	live: z
		.union([
			z.boolean(),
			z.enum(["true", "false"]).transform((flag) => flag === "true"),
		])
		.catch(true),
});

export type LogsSearch = z.infer<typeof logsSearchSchema>;

export const initialLogsSearch: LogsSearch = { live: true };

export type LogRow = {
	time: string | null;
	level: string;
	domain: string | null;
	action: string | null;
	outcome: string | null;
	message: string | null;
	source: string | null;
	method: string | null;
	route: string | null;
	statusCode: number | null;
	durationMs: number | null;
	requestId: string | null;
	rest: Record<string, unknown>;
};

const SUMMARY_KEYS: Record<string, true> = {
	timestamp: true,
	level: true,
	domain: true,
	action: true,
	outcome: true,
	message: true,
};

const asText = (value: unknown): string | null =>
	typeof value === "string" && value !== "" ? value : null;

const asNumber = (value: unknown): number | null =>
	typeof value === "number" && Number.isFinite(value) ? value : null;

const asRecord = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const SOURCE_LABELS: Record<string, string> = {
	provider: "Provider",
	queue: "Job",
};

const sourceOf = (
	domain: string | null,
	route: string | null,
): string | null => {
	if (route !== null) return "API";
	if (domain === null) return null;
	return SOURCE_LABELS[domain] ?? domain;
};

export const logRowFrom = (record: Record<string, unknown>): LogRow => {
	const rest: Record<string, unknown> = {};
	for (const key of Object.keys(record)) {
		if (SUMMARY_KEYS[key] !== true) rest[key] = record[key];
	}
	const request = asRecord(record.request);
	const domain = asText(record.domain);
	const route = asText(request.route);
	return {
		time: asText(record.timestamp),
		level: asText(record.level) ?? "info",
		domain,
		action: asText(record.action),
		outcome: asText(record.outcome),
		message: asText(record.message),
		source: sourceOf(domain, route),
		method: asText(request.method),
		route,
		statusCode: asNumber(request.statusCode),
		durationMs: asNumber(request.durationMs),
		requestId: asText(request.requestId),
		rest,
	};
};

const LEVEL_TONES: Record<string, StatusTone> = {
	fatal: "negative",
	error: "negative",
	warn: "warning",
	info: "info",
};

export const levelTone = (level: string): StatusTone =>
	LEVEL_TONES[level.toLowerCase()] ?? "neutral";

export const activeFilters = (
	search: Pick<LogsSearch, "level" | "domain" | "outcome">,
): string | null => {
	const parts: string[] = [];
	if (search.level !== undefined) parts.push(`level ${search.level}`);
	if (search.domain !== undefined) parts.push(`domain “${search.domain}”`);
	if (search.outcome !== undefined) parts.push(`outcome “${search.outcome}”`);
	return parts.length === 0 ? null : parts.join(", ");
};
