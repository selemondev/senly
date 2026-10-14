/**
 * Daraja writes every timestamp as Nairobi wall-clock time without a zone (`20260103121700`), whatever
 * server sends or receives it, so these helpers pin the zone instead of trusting the host's.
 * Kenya has no daylight saving time, so East Africa Time is a fixed UTC+3.
 */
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

/** `YYYYMMDDHHmmss` in Nairobi time to unix seconds. Throws on any other shape. */
export const parseDarajaTimestamp = (value: string): number => {
	const parts = value.trim().match(COMPACT);
	if (parts === null) throw new Error(`Invalid Daraja timestamp: ${value}`);
	return Math.floor(nairobiToEpochMs(parts) / 1000);
};

/** Epoch milliseconds to Daraja's `YYYYMMDDHHmmss` in Nairobi time. */
export const formatDarajaTimestamp = (epochMs: number): string => {
	const nairobi = new Date(epochMs + NAIROBI_OFFSET_MS);
	const pad = (value: number) => String(value).padStart(2, "0");
	return (
		`${nairobi.getUTCFullYear()}${pad(nairobi.getUTCMonth() + 1)}${pad(nairobi.getUTCDate())}` +
		`${pad(nairobi.getUTCHours())}${pad(nairobi.getUTCMinutes())}${pad(nairobi.getUTCSeconds())}`
	);
};

/**
 * A Pull Transactions `trxDate` to epoch milliseconds: a value with its own zone keeps it, and a zoneless
 * `YYYY-MM-DD HH:mm:ss` or `YYYYMMDDHHmmss` is Nairobi time. `null` when it is not a date.
 */
export const parseDarajaDateTime = (value: string): number | null => {
	const trimmed = value.trim();
	if (HAS_ZONE.test(trimmed)) {
		const parsed = Date.parse(trimmed);
		return Number.isNaN(parsed) ? null : parsed;
	}
	const parts = trimmed.match(SPACED) ?? trimmed.match(COMPACT);
	return parts === null ? null : nairobiToEpochMs(parts);
};
