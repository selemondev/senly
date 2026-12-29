const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;

const COMPACT = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const SPACED = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/;
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const nairobiToEpochMs = (parts: RegExpMatchArray): number => {
	const [, year, month, day, hours, minutes, seconds] = parts.map(Number);
	const at =
		Date.UTC(
			year ?? 0,
			(month ?? 1) - 1,
			day ?? 1,
			hours ?? 0,
			minutes ?? 0,
			seconds ?? 0,
		) - NAIROBI_OFFSET_MS;
	return formatTimestamp(at) === parts.slice(1).join("") ? at : Number.NaN;
};

export const parseTimestampSeconds = (value: string): number => {
	const parts = value.trim().match(COMPACT);
	const at = parts && nairobiToEpochMs(parts);
	if (at === null || !Number.isFinite(at))
		throw new Error("Invalid Daraja timestamp.");
	return Math.floor(at / 1000);
};

export const formatTimestamp = (epochMs: number): string => {
	const nairobiTime = new Date(epochMs + NAIROBI_OFFSET_MS);
	const twoDigits = (value: number) => String(value).padStart(2, "0");
	return (
		`${nairobiTime.getUTCFullYear()}${twoDigits(nairobiTime.getUTCMonth() + 1)}${twoDigits(nairobiTime.getUTCDate())}` +
		`${twoDigits(nairobiTime.getUTCHours())}${twoDigits(nairobiTime.getUTCMinutes())}${twoDigits(nairobiTime.getUTCSeconds())}`
	);
};

export const formatPullWindowDate = (epochMs: number): string => {
	const nairobiTime = new Date(epochMs + NAIROBI_OFFSET_MS);
	const twoDigits = (value: number) => String(value).padStart(2, "0");
	return (
		`${nairobiTime.getUTCFullYear()}-${twoDigits(nairobiTime.getUTCMonth() + 1)}-${twoDigits(nairobiTime.getUTCDate())} ` +
		`${twoDigits(nairobiTime.getUTCHours())}:${twoDigits(nairobiTime.getUTCMinutes())}:${twoDigits(nairobiTime.getUTCSeconds())}`
	);
};

export const parseDateTime = (value: string): number | null => {
	const trimmed = value.trim();
	if (HAS_ZONE.test(trimmed)) {
		const local = trimmed.replace(HAS_ZONE, "").match(SPACED);
		if (!local || !Number.isFinite(nairobiToEpochMs(local))) return null;
		const parsed = Date.parse(trimmed);
		return Number.isNaN(parsed) ? null : parsed;
	}
	const parts = trimmed.match(SPACED) ?? trimmed.match(COMPACT);
	const at = parts && nairobiToEpochMs(parts);
	return Number.isFinite(at) ? at : null;
};

const DOTTED = /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/;

export const parseDottedDateTime = (value: string): number | null => {
	const parts = value.trim().match(DOTTED);
	if (parts === null) return null;
	const [, day, month, year, hours, minutes, seconds] = parts;
	const compact = `${year}${month}${day}${hours}${minutes}${seconds}`.match(
		COMPACT,
	);
	const at = compact && nairobiToEpochMs(compact);
	return Number.isFinite(at) ? at : null;
};
