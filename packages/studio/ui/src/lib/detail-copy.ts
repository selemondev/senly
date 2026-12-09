import * as z from "zod";

const COUNT = new Intl.NumberFormat("en-US");

export const READ_ONLY_REASON = "Studio is read-only";

const JSON_COLLAPSED_LINES = 12;

export const jsonCollapses = (lines: number): boolean =>
	lines > JSON_COLLAPSED_LINES + 4;

export const disabledActionLabel = (name: string, reason: string): string =>
	`${name} — unavailable, ${reason}`;

export const reasonSentence = (reason: string): string => {
	const trimmed = reason.trim();
	if (trimmed === "") return trimmed;
	const capital = `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
	return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

export const orderMenuItems = <T extends { destructive?: boolean | undefined }>(
	items: ReadonlyArray<T>,
): T[] => [
	...items.filter((item) => item.destructive !== true),
	...items.filter((item) => item.destructive === true),
];

export type RelatedCount = {
	shown: number;
	limit?: number | undefined;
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

export const relatedCountLabel = (count: RelatedCount): string => {
	if (hasTotal(count)) return COUNT.format(count.total);
	const shown = COUNT.format(count.shown);
	return isCapped(count) ? `${shown}+` : shown;
};

export const relatedCapNote = (count: RelatedCount): string | null => {
	if (!isCapped(count)) return null;
	const shown = COUNT.format(count.shown);
	return hasTotal(count)
		? `Showing newest ${shown} of ${COUNT.format(count.total)}`
		: `Showing newest ${shown}`;
};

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

export const physicalId = (id: string): string => {
	const underscore = id.indexOf("_");
	return underscore === -1 ? id : id.slice(underscore + 1);
};

const looseObjectSchema = z.looseObject({});

const isEmptyJson = (value: unknown): boolean => {
	if (value === null || value === undefined) return true;
	if (Array.isArray(value)) return value.length === 0;
	const parsed = looseObjectSchema.safeParse(value);
	return parsed.success && Object.keys(parsed.data).length === 0;
};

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

export const jsonText = (value: unknown): string | null => {
	const asString = z.string().safeParse(value);
	if (asString.success) {
		const text = asString.data;
		const trimmed = text.trim();
		if (trimmed === "") return null;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (
				Array.isArray(parsed) ||
				looseObjectSchema.safeParse(parsed).success
			) {
				if (isEmptyJson(parsed)) return trimmed;
				return JSON.stringify(parsed) === minifyJson(trimmed)
					? JSON.stringify(parsed, null, 2)
					: text;
			}
		} catch {}
		return text;
	}
	return isEmptyJson(value) ? null : JSON.stringify(value, null, 2);
};

export const jsonLineCount = (text: string): number => text.split("\n").length;
