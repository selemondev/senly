import * as z from "zod";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

/** `live` is in the URL so a paused tail survives a reload; every field heals with `.catch`. */
export const logsSearchSchema = z.object({
	/** Matched exactly, not as a floor; an unknown value heals to no filter. */
	level: z.enum(LOG_LEVELS).optional().catch(undefined),
	/** The logger's `domain` facet, matched server-side over replay and live. */
	domain: z.string().trim().min(1).optional().catch(undefined),
	/** The logger's `outcome` facet, matched server-side over replay and live. */
	outcome: z.string().trim().min(1).optional().catch(undefined),
	/** The string arm parses the URL's `?live=false`; the boolean arm takes an already-parsed value. */
	live: z
		.union([
			z.boolean(),
			z.enum(["true", "false"]).transform((flag) => flag === "true"),
		])
		.catch(true),
});

export type LogsSearch = z.infer<typeof logsSearchSchema>;

export const initialLogsSearch: LogsSearch = { live: true };

/** `rest` keeps every record key no column shows, for the row's expandable JSON. */
export type LogRow = {
	time: string | null;
	level: string;
	domain: string | null;
	action: string | null;
	outcome: string | null;
	message: string | null;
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

/** Records come off the wire, so a field of the wrong type reads as absent instead of breaking the tail. */
export const logRowFrom = (record: Record<string, unknown>): LogRow => {
	const rest: Record<string, unknown> = {};
	for (const key of Object.keys(record)) {
		if (SUMMARY_KEYS[key] !== true) rest[key] = record[key];
	}
	return {
		time: asText(record.timestamp),
		level: asText(record.level) ?? "info",
		domain: asText(record.domain),
		action: asText(record.action),
		outcome: asText(record.outcome),
		message: asText(record.message),
		rest,
	};
};

export const levelTone = (
	level: string,
): "warn" | "destructive" | "secondary" =>
	level === "warn" ? "warn" : level === "error" ? "destructive" : "secondary";

/** The lane matches `level` exactly, so it reads as one level, not a floor. */
export const activeFilters = (
	search: Pick<LogsSearch, "level" | "domain" | "outcome">,
): string | null => {
	const parts: string[] = [];
	if (search.level !== undefined) parts.push(`level ${search.level}`);
	if (search.domain !== undefined) parts.push(`domain “${search.domain}”`);
	if (search.outcome !== undefined) parts.push(`outcome “${search.outcome}”`);
	return parts.length === 0 ? null : parts.join(", ");
};
