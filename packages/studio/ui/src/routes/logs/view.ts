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

const jsonValueSchema = z.json();
export type LogJsonValue = z.infer<typeof jsonValueSchema>;
export type LogFields = Record<string, LogJsonValue>;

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
	rest: LogFields;
};

const SUMMARY_KEYS: ReadonlySet<string> = new Set([
	"timestamp",
	"level",
	"domain",
	"action",
	"outcome",
	"message",
]);

const nonEmptyTextSchema = z.string().min(1);
const nullableTextSchema = nonEmptyTextSchema.nullable().catch(null);
const nullableNumberSchema = z.number().finite().nullable().catch(null);
const looseObjectSchema = z.looseObject({});

const logSummarySchema = z.object({
	timestamp: nullableTextSchema,
	level: nonEmptyTextSchema.catch("info"),
	domain: nullableTextSchema,
	action: nullableTextSchema,
	outcome: nullableTextSchema,
	message: nullableTextSchema,
	request: z
		.object({
			method: nullableTextSchema,
			route: nullableTextSchema,
			statusCode: nullableNumberSchema,
			durationMs: nullableNumberSchema,
			requestId: nullableTextSchema,
		})
		.optional()
		.catch(undefined),
});

const SOURCE_LABELS = new Map<string, string>([
	["provider", "Provider"],
	["queue", "Job"],
]);

const sourceOf = (
	domain: string | null,
	route: string | null,
): string | null => {
	if (route !== null) return "API";
	if (domain === null) return null;
	return SOURCE_LABELS.get(domain) ?? domain;
};

export const logRowFrom = (record: unknown): LogRow => {
	const raw = looseObjectSchema.safeParse(record);
	const rest: LogFields = {};
	if (raw.success) {
		for (const [key, value] of Object.entries(raw.data)) {
			if (!SUMMARY_KEYS.has(key)) {
				const parsedValue = jsonValueSchema.safeParse(value);
				if (parsedValue.success) rest[key] = parsedValue.data;
			}
		}
	}
	const parsed = logSummarySchema.safeParse(raw.success ? raw.data : {});
	const summary = parsed.success
		? parsed.data
		: {
				timestamp: null,
				level: "info",
				domain: null,
				action: null,
				outcome: null,
				message: null,
				request: undefined,
			};
	const route = summary.request?.route ?? null;
	return {
		time: summary.timestamp,
		level: summary.level,
		domain: summary.domain,
		action: summary.action,
		outcome: summary.outcome,
		message: summary.message,
		source: sourceOf(summary.domain, route),
		method: summary.request?.method ?? null,
		route,
		statusCode: summary.request?.statusCode ?? null,
		durationMs: summary.request?.durationMs ?? null,
		requestId: summary.request?.requestId ?? null,
		rest,
	};
};

const LEVEL_TONES = new Map<string, StatusTone>([
	["fatal", "negative"],
	["error", "negative"],
	["warn", "warning"],
	["info", "info"],
]);

export const levelTone = (level: string): StatusTone =>
	LEVEL_TONES.get(level.toLowerCase()) ?? "neutral";

export const activeFilters = (
	search: Pick<LogsSearch, "level" | "domain" | "outcome">,
): string | null => {
	const parts: string[] = [];
	if (search.level !== undefined) parts.push(`level ${search.level}`);
	if (search.domain !== undefined) parts.push(`domain “${search.domain}”`);
	if (search.outcome !== undefined) parts.push(`outcome “${search.outcome}”`);
	return parts.length === 0 ? null : parts.join(", ");
};
