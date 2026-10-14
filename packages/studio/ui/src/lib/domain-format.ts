/** Reads the exponent from Intl (JPY 0, BHD 3) instead of a hand-kept table; an unknown code falls back to 2. */
const minorUnitDigits = (currency: string): number => {
	try {
		const options = new Intl.NumberFormat("en-US", {
			style: "currency",
			currency,
		}).resolvedOptions();
		return options.maximumFractionDigits ?? 2;
	} catch {
		return 2;
	}
};

/** Amounts are minor units, so `1999, "jpy"` is `¥1,999`, not `¥19.99`. */
export const formatMoney = (minorUnits: number, currency: string): string => {
	const code = currency.toUpperCase();
	const digits = minorUnitDigits(code);
	const major = minorUnits / 10 ** digits;
	try {
		return new Intl.NumberFormat("en-US", {
			style: "currency",
			currency: code,
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		}).format(major);
	} catch {
		// An unknown code still deserves the scaled amount, not the raw integer.
		return `${major.toFixed(digits)} ${code}`;
	}
};

const DATE_TIME = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeStyle: "short",
});

const DATE = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
});

const LIST_TIME = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
});

const LIST_DAY = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
});

const FULL = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeStyle: "long",
});

const RELATIVE = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

/** Largest unit first; a month is 30 days and a year 365, as a reader rounds. */
const RELATIVE_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
	["year", 31_536_000_000],
	["month", 2_592_000_000],
	["day", 86_400_000],
	["hour", 3_600_000],
	["minute", 60_000],
	["second", 1_000],
];

const MILLISECONDS = new Intl.NumberFormat("en-US", {
	maximumFractionDigits: 0,
});
const SECONDS = new Intl.NumberFormat("en-US", {
	minimumFractionDigits: 1,
	maximumFractionDigits: 1,
});

const parseInstant = (iso: string): Date | null => {
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? null : at;
};

/** Shows the time within the current year so same-day rows still order by eye. */
export const formatListTime = (
	iso: string | null,
	now: Date = new Date(),
): string => {
	if (iso === null) return "—";
	const at = parseInstant(iso);
	if (at === null) return iso;
	return at.getFullYear() === now.getFullYear()
		? LIST_TIME.format(at)
		: DATE.format(at);
};

export const formatListDate = (
	iso: string | null,
	now: Date = new Date(),
): string => {
	if (iso === null) return "—";
	const at = parseInstant(iso);
	if (at === null) return iso;
	return at.getFullYear() === now.getFullYear()
		? LIST_DAY.format(at)
		: DATE.format(at);
};

export const listTimeTitle = (iso: string): string => {
	const at = parseInstant(iso);
	return at === null ? iso : `${FULL.format(at)} · ${at.toISOString()}`;
};

export const formatRelativeTime = (
	iso: string,
	now: Date = new Date(),
): string => {
	const at = parseInstant(iso);
	if (at === null) return iso;
	const delta = at.getTime() - now.getTime();
	for (const [unit, size] of RELATIVE_UNITS) {
		if (Math.abs(delta) >= size)
			return RELATIVE.format(Math.trunc(delta / size), unit);
	}
	return RELATIVE.format(0, "second");
};

export const formatDuration = (ms: number | null): string => {
	if (ms === null) return "—";
	return ms < 1_000
		? `${MILLISECONDS.format(ms)} ms`
		: `${SECONDS.format(ms / 1_000)} s`;
};

export const isPastDue = (dueDate: string | null, now: Date): boolean => {
	if (dueDate === null) return false;
	const at = parseInstant(dueDate);
	return at !== null && at.getTime() < now.getTime();
};

export const formatDateTime = (iso: string | null): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? iso : DATE_TIME.format(at);
};

export const formatDate = (iso: string | null): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? iso : DATE.format(at);
};

/**
 * Tones rather than `@senly/ui` variants, because a filled badge in every row is too loud.
 * Follows the convention Stripe and GitHub use: green done, blue in progress, amber needs
 * attention, red failed or destructive, grey inactive or deliberately ended.
 */
export type StatusTone =
	| "positive"
	| "info"
	| "negative"
	| "warning"
	| "neutral";

/** Job states stay out: a job's "active" means running now (blue), not a live subscription (green). */
const STATUS_TONES: Record<string, StatusTone> = {
	SUCCEEDED: "positive",
	COMPLETED: "positive",
	COMPLETE: "positive",
	PAID: "positive",
	ACTIVE: "positive",
	VALID: "positive",
	DELIVERED: "positive",
	READY: "positive",

	TRIALING: "info",
	PROCESSING: "info",
	PENDING: "info",
	OPEN: "info",
	SCHEDULED: "info",
	ADVANCING: "info",

	REQUIRES_CONFIRMATION: "warning",
	REQUIRES_PAYMENT_METHOD: "warning",
	REQUIRES_ACTION: "warning",
	PAST_DUE: "warning",
	INCOMPLETE: "warning",
	RETRYING: "warning",
	PAUSED: "warning",

	FAILED: "negative",
	UNPAID: "negative",
	UNCOLLECTIBLE: "negative",

	DRAFT: "neutral",
	VOID: "neutral",
	CANCELED: "neutral",
	EXPIRED: "neutral",
	INCOMPLETE_EXPIRED: "neutral",
	REVERSED: "neutral",
	INACTIVE: "neutral",
	ARCHIVED: "neutral",
	USED_UP: "neutral",
};

/** Case-insensitive, so `"Active"`, `"active"` and `"ACTIVE"` read the same. */
export const statusTone = (status: string): StatusTone =>
	STATUS_TONES[status.toUpperCase()] ?? "neutral";

export const orDash = (value: string | null | undefined): string =>
	value === null || value === undefined || value === "" ? "—" : value;

/** Keeps the type prefix and the first and last four characters, so rows still differ by the tail. */
export const shortId = (id: string): string => {
	const underscore = id.indexOf("_");
	const prefix = underscore === -1 ? "" : id.slice(0, underscore + 1);
	const rest = underscore === -1 ? id : id.slice(underscore + 1);
	if (rest.length <= 8) return id;
	return `${prefix}${rest.slice(0, 4)}…${rest.slice(-4)}`;
};
