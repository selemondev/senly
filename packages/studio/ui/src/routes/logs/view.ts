import * as z from "zod";

/**
 * The System → Logs screen keeps its filters in the URL, so a shared link
 * reproduces the exact view and a reload does not reset it. Three of them are
 * the logger's own facets (level, domain, outcome) and cross to the stream
 * verbatim; `live` is the tail's own on/off switch and lives here so a paused
 * tail survives a reload. Every field self-heals with `.catch(...)`: a
 * hand-edited URL degrades to the default view rather than an error boundary.
 */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export const logsSearchSchema = z.object({
	/** Minimum severity to show; an unknown value self-heals to no filter. */
	level: z.enum(LOG_LEVELS).optional().catch(undefined),
	/** The logger's `domain` facet, matched server-side over replay and live. */
	domain: z.string().trim().min(1).optional().catch(undefined),
	/** The logger's `outcome` facet, matched server-side over replay and live. */
	outcome: z.string().trim().min(1).optional().catch(undefined),
	/**
	 * The tail runs on load; a shared "paused" link carries `live=false`. The
	 * string arm is the URL's (`?live=false`), the boolean arm a caller passing
	 * the parsed value straight back in.
	 */
	live: z
		.union([
			z.boolean(),
			z.enum(["true", "false"]).transform((flag) => flag === "true"),
		])
		.catch(true),
});

export type LogsSearch = z.infer<typeof logsSearchSchema>;

/** The view a logs link starts from: every level, no facet, tail running. */
export const initialLogsSearch: LogsSearch = { live: true };

/**
 * The shape a tail row renders: the five columns the summary shows, plus the
 * rest of the record — everything the logger attached that no column names —
 * kept whole for the row's expandable JSON.
 */
export type LogRow = {
	time: string | null;
	level: string;
	domain: string | null;
	action: string | null;
	outcome: string | null;
	message: string | null;
	rest: Record<string, unknown>;
};

/** The record keys the summary reads; everything else falls to `rest`. */
const SUMMARY_KEYS: Record<string, true> = {
	timestamp: true,
	level: true,
	domain: true,
	action: true,
	outcome: true,
	message: true,
};

/** A string field, or `null` when it is absent or the wrong shape. */
const asText = (value: unknown): string | null =>
	typeof value === "string" && value !== "" ? value : null;

/**
 * Split one log record into the summary columns and the rest. The record is a
 * live frame off the wire, so every read is defensive: a field of the wrong
 * type reads as absent rather than throwing the whole tail into an error. The
 * columns' own keys are dropped from `rest` so the expanded JSON shows only
 * what the row did not already say.
 */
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

/** The level badge's tone: warnings amber, errors red, the rest neutral. */
export const levelTone = (
	level: string,
): "warn" | "destructive" | "secondary" =>
	level === "warn" ? "warn" : level === "error" ? "destructive" : "secondary";

/**
 * The active facet filters as the empty state names them, or `null` when
 * the tail is unfiltered. `level` is a minimum severity, so it reads as a
 * floor — except `error`, which has nothing above it.
 */
export const activeFilters = (
	search: Pick<LogsSearch, "level" | "domain" | "outcome">,
): string | null => {
	const parts: string[] = [];
	if (search.level !== undefined) {
		parts.push(
			search.level === "error"
				? "level error"
				: `level ${search.level} and above`,
		);
	}
	if (search.domain !== undefined) parts.push(`domain “${search.domain}”`);
	if (search.outcome !== undefined) parts.push(`outcome “${search.outcome}”`);
	return parts.length === 0 ? null : parts.join(", ");
};
