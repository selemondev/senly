const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;

const COMPACT = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const SPACED = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/;
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const nairobiToEpochMs = (parts: RegExpMatchArray): number => {
	const [, year, month, day, hours, minutes, seconds] = parts.map(Number);
	return (
		Date.UTC(
			year ?? 0,
			(month ?? 1) - 1,
			day ?? 1,
			hours ?? 0,
			minutes ?? 0,
			seconds ?? 0,
		) - NAIROBI_OFFSET_MS
	);
};

export const parseDarajaTimestamp = (value: string): number => {
	const parts = value.trim().match(COMPACT);
	if (parts === null) throw new Error(`Invalid Daraja timestamp: ${value}`);
	return Math.floor(nairobiToEpochMs(parts) / 1000);
};

export const formatDarajaTimestamp = (epochMs: number): string => {
	const nairobi = new Date(epochMs + NAIROBI_OFFSET_MS);
	const pad = (value: number) => String(value).padStart(2, "0");
	return (
		`${nairobi.getUTCFullYear()}${pad(nairobi.getUTCMonth() + 1)}${pad(nairobi.getUTCDate())}` +
		`${pad(nairobi.getUTCHours())}${pad(nairobi.getUTCMinutes())}${pad(nairobi.getUTCSeconds())}`
	);
};

export const formatDarajaPullWindowDate = (epochMs: number): string => {
	const nairobi = new Date(epochMs + NAIROBI_OFFSET_MS);
	const pad = (value: number) => String(value).padStart(2, "0");
	return (
		`${nairobi.getUTCFullYear()}-${pad(nairobi.getUTCMonth() + 1)}-${pad(nairobi.getUTCDate())} ` +
		`${pad(nairobi.getUTCHours())}:${pad(nairobi.getUTCMinutes())}:${pad(nairobi.getUTCSeconds())}`
	);
};

export const parseDarajaDateTime = (value: string): number | null => {
	const trimmed = value.trim();
	if (HAS_ZONE.test(trimmed)) {
		const parsed = Date.parse(trimmed);
		return Number.isNaN(parsed) ? null : parsed;
	}
	const parts = trimmed.match(SPACED) ?? trimmed.match(COMPACT);
	return parts === null ? null : nairobiToEpochMs(parts);
};

const DOTTED = /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/;

export const parseDarajaDottedDateTime = (value: string): number | null => {
	const parts = value.trim().match(DOTTED);
	if (parts === null) return null;
	const [, day, month, year, hours, minutes, seconds] = parts;
	const compact = `${year}${month}${day}${hours}${minutes}${seconds}`.match(
		COMPACT,
	);
	return compact === null ? null : nairobiToEpochMs(compact);
};
