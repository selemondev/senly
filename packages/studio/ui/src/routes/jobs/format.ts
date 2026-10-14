import { createElement } from "react";

import type { DomainColumn } from "../../components/domain-columns";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const MILLISECONDS = new Intl.NumberFormat("en-US", {
	maximumFractionDigits: 0,
});
const SECONDS = new Intl.NumberFormat("en-US", {
	minimumFractionDigits: 1,
	maximumFractionDigits: 1,
});

/** Job durations run from milliseconds to hours, so the unit grows with the value: `850 ms`, `4.2 s`, `3 m 12 s`, `1 h 4 m`. */
export const formatDurationMs = (ms: number | null): string => {
	if (ms === null || !Number.isFinite(ms)) return "—";
	const value = Math.max(0, ms);
	if (value < SECOND) return `${MILLISECONDS.format(value)} ms`;
	if (value < MINUTE) return `${SECONDS.format(value / SECOND)} s`;
	if (value < HOUR) {
		const minutes = Math.floor(value / MINUTE);
		const seconds = Math.floor((value % MINUTE) / SECOND);
		return seconds === 0 ? `${minutes} m` : `${minutes} m ${seconds} s`;
	}
	const hours = Math.floor(value / HOUR);
	const minutes = Math.floor((value % HOUR) / MINUTE);
	return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} m`;
};

const JOB_ID_MAX = 14;
const JOB_ID_EDGE = 6;
const REPEAT_PREFIX = "repeat:";

/** Job ids are free-form (`repeat:payment-status-poll:1791…`), so a long one keeps 6 characters at each end; a repeat id drops `repeat:` so its scheduler key and run timestamp show. */
export const shortJobId = (id: string): string => {
	if (id.length <= JOB_ID_MAX) return id;
	const body = id.startsWith(REPEAT_PREFIX)
		? id.slice(REPEAT_PREFIX.length)
		: id;
	if (body.length <= JOB_ID_MAX) return body;
	return `${body.slice(0, JOB_ID_EDGE)}…${body.slice(-JOB_ID_EDGE)}`;
};

/** The jobs lists' ID column: `idColumn`'s header, classes and title, with `shortJobId` in the cell. */
export const jobIdColumn = <T>(getId: (row: T) => string): DomainColumn<T> => ({
	id: "id",
	header: "ID",
	kind: "id",
	priority: 1,
	className: "domain-cell--muted domain-cell--id",
	title: getId,
	cell: (row) =>
		createElement("span", { translate: "no" }, shortJobId(getId(row))),
});

const firstLine = (text: string): string =>
	text
		.split(/\r?\n/)
		.map((line) => line.replace(/\s+/g, " ").trim())
		.find((line) => line !== "") ?? "";

// Only real markup counts, so a message like "Expected Array<string>" keeps its angle brackets.
const HTML_START =
	/<(?:!doctype|html|head|body|title|h[1-6]|p|div|pre|center)\b[^>]*>/i;
const HTML_TITLE = /<title[^>]*>([^<]*)<\/title>/i;
const HTML_HIDDEN = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_TAG = /<[^>]*>/;
const ENTITIES: Record<"amp" | "lt" | "gt" | "quot" | "#39" | "nbsp", string> =
	{ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** A failure's first readable line: an HTML error page (`HTTP 502: <html>…`) reads as its prefix plus the page title. */
export const failedReasonSummary = (reason: string): string => {
	const start = reason.search(HTML_START);
	let summary = firstLine(start === -1 ? reason : reason.slice(0, start));
	if (start !== -1) {
		const markup = reason.slice(start).replace(HTML_HIDDEN, " ");
		const heading =
			HTML_TITLE.exec(markup)?.[1] ??
			markup.split(HTML_TAG).find((chunk) => chunk.trim() !== "") ??
			"";
		summary = [summary, firstLine(heading)]
			.filter((part) => part !== "")
			.join(" ");
	}
	return summary === ""
		? reason.trim()
		: summary.replace(
				/&(amp|lt|gt|quot|#39|nbsp);/g,
				(_entity, name: keyof typeof ENTITIES) => ENTITIES[name],
			);
};

const sentenceCase = (raw: string): string => {
	const words = raw
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.split(/[\s_-]+/)
		.filter((word) => word !== "")
		.map((word) => word.toLowerCase());
	const text = words.join(" ");
	return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Senly's queue keys by the suffix its BullMQ name carries (`senly-payment-process`). */
const CORE_QUEUE_SUFFIXES: Record<string, string> = {
	"webhook-delivery": "webhook",
	"payment-process": "payment",
	"invoice-process": "invoice",
	"subscription-process": "subscription",
	"email-delivery": "email",
	"test-clock-advance": "testClock",
};

const PLUGIN_KEY = "plugin:";
const PLUGIN_NAME = "senly-plugin-";

const labelForKey = (key: string): string =>
	key.startsWith(PLUGIN_KEY)
		? `${sentenceCase(key.slice(PLUGIN_KEY.length))} plugin`
		: sentenceCase(key);

/** A reader-facing queue name: `payment` → `Payment`, `plugin:discord` → `Discord plugin`; the BullMQ name is the fallback. */
export const queueLabel = (name: string, key?: string): string => {
	if (key !== undefined && key !== "") return labelForKey(key);
	if (name.startsWith(PLUGIN_NAME)) {
		return labelForKey(`${PLUGIN_KEY}${name.slice(PLUGIN_NAME.length)}`);
	}
	const core = name.startsWith("senly-")
		? CORE_QUEUE_SUFFIXES[name.slice("senly-".length)]
		: undefined;
	return core === undefined ? name : labelForKey(core);
};
