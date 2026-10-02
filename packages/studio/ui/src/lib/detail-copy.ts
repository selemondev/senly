/** Copy and formatting decisions every detail page shares, kept pure so the wording and cap arithmetic are tested once. */

const COUNT = new Intl.NumberFormat("en-US");

/** Read after "— unavailable, " in a disabled write's accessible name. */
export const READ_ONLY_REASON = "this connector is read-only";

/** A JSON block longer than this many lines starts collapsed. */
export const JSON_COLLAPSED_LINES = 12;

/** "Edit customer — unavailable, this connector is read-only". */
export const disabledActionLabel = (name: string, reason: string): string =>
	`${name} — unavailable, ${reason}`;

/** A reason clause as a sentence a tooltip can show on its own. */
export const reasonSentence = (reason: string): string => {
	const trimmed = reason.trim();
	if (trimmed === "") return trimmed;
	const capital = `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
	return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

/** Destructive items last, behind the separator; each group keeps its order. */
export const orderMenuItems = <T extends { destructive?: boolean | undefined }>(
	items: ReadonlyArray<T>,
): T[] => [
	...items.filter((item) => item.destructive !== true),
	...items.filter((item) => item.destructive === true),
];

export type RelatedCount = {
	shown: number;
	/** The cap the lane applied; absent for an uncapped list. */
	limit?: number | undefined;
	/** The whole count, when the lane knows it. */
	total?: number | null | undefined;
};

const hasTotal = (
	count: RelatedCount,
): count is RelatedCount & { total: number } =>
	count.total !== null && count.total !== undefined;

const isCapped = (count: RelatedCount): boolean =>
	hasTotal(count)
		? count.total > count.shown
		: count.limit !== undefined && count.shown >= count.limit;

/** The card's count badge: the total when known, "10+" when the cap hid it. */
export const relatedCountLabel = (count: RelatedCount): string => {
	if (hasTotal(count)) return COUNT.format(count.total);
	const shown = COUNT.format(count.shown);
	return isCapped(count) ? `${shown}+` : shown;
};

/** The note under a capped list; null when every row is on screen. */
export const relatedCapNote = (count: RelatedCount): string | null => {
	if (!isCapped(count)) return null;
	const shown = COUNT.format(count.shown);
	return hasTotal(count)
		? `Showing newest ${shown} of ${COUNT.format(count.total)}`
		: `Showing newest ${shown}`;
};

/** Most specific first, so a row of truncated tabs stays tellable apart. */
export const detailDocumentTitle = ({
	label,
	section,
	notFound = false,
}: {
	label: string;
	section: string;
	notFound?: boolean;
}): string =>
	[notFound ? "Not found" : label, section, "Senly Studio"].join(" · ");

/** The uuid a public id wraps: what `events.object_id` stores. */
export const physicalId = (id: string): string => {
	const underscore = id.indexOf("_");
	return underscore === -1 ? id : id.slice(underscore + 1);
};

const isEmptyJson = (value: unknown): boolean => {
	if (value === null || value === undefined) return true;
	if (Array.isArray(value)) return value.length === 0;
	return typeof value === "object" && Object.keys(value).length === 0;
};

/** JSON text with the whitespace between tokens removed; spaces inside strings stay. */
const minifyJson = (text: string): string => {
	let out = "";
	let inString = false;
	let escaped = false;
	for (const char of text) {
		if (inString) {
			out += char;
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') inString = false;
		} else if (char === '"') {
			inString = true;
			out += char;
		} else if (!/\s/.test(char)) {
			out += char;
		}
	}
	return out;
};

/**
 * A JSON block's text, or null when there is nothing to show. A string that
 * parses as an object or array is pretty-printed only when that reproduces
 * it exactly, because a response body must read as the bytes the endpoint
 * sent and re-serialising rounds big integers and drops repeated keys.
 */
export const jsonText = (value: unknown): string | null => {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed === "") return null;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed === "object" && parsed !== null) {
				if (isEmptyJson(parsed)) return trimmed;
				return JSON.stringify(parsed) === minifyJson(trimmed)
					? JSON.stringify(parsed, null, 2)
					: value;
			}
		} catch {
			// Not JSON: shown verbatim below.
		}
		return value;
	}
	return isEmptyJson(value) ? null : JSON.stringify(value, null, 2);
};

export const jsonLineCount = (text: string): number => text.split("\n").length;
