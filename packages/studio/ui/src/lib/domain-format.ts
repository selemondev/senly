/**
 * The domain screens' generic presentation helpers. Money is the one that
 * has to be right: every amount Senly stores is an integer in the currency's
 * minor unit, so rendering the integer — or dividing it by a hard-coded 100 —
 * misstates the number for the currencies that do not have two decimals.
 */

/**
 * The exponent comes from the runtime's own currency data rather than a
 * table we would have to maintain: JPY resolves to 0 fraction digits, BHD to
 * 3, and an unknown code falls back to 2 without throwing.
 */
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

/** `1999, "usd"` -> `$19.99`; `1999, "jpy"` -> `¥1,999`. */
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

/**
 * A list cell's time: `Jan 4, 5:02 PM` within the current year, where rows of
 * one day still order by eye, and `Jan 4, 2025` for anything older.
 */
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

/** A date-only cell (Due, Renews, Expires): `Jan 24`, or `Jan 24, 2025`. */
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

/** The hover text behind every list time: local with its zone, then the instant. */
export const listTimeTitle = (iso: string): string => {
	const at = parseInstant(iso);
	return at === null ? iso : `${FULL.format(at)} · ${at.toISOString()}`;
};

/** `in 3 days`, `2 hours ago`, `tomorrow`: the largest whole unit. */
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

/** A response time: `139 ms`, or `30.0 s` from one second up. */
export const formatDuration = (ms: number | null): string => {
	if (ms === null) return "—";
	return ms < 1_000
		? `${MILLISECONDS.format(ms)} ms`
		: `${SECONDS.format(ms / 1_000)} s`;
};

/** Whether a due date has already passed at `now`. */
export const isPastDue = (dueDate: string | null, now: Date): boolean => {
	if (dueDate === null) return false;
	const at = parseInstant(dueDate);
	return at !== null && at.getTime() < now.getTime();
};

/** ISO string in, local wall-clock out; an unparseable value stays visible. */
export const formatDateTime = (iso: string | null): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? iso : DATE_TIME.format(at);
};

/**
 * `Dec 25, 2025`: what a reader scanning a list of rows needs. The exact
 * instant is not lost — every caller puts the ISO string in a `title`, so the
 * precise value is one hover away instead of occupying a column.
 */
export const formatDate = (iso: string | null): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? iso : DATE.format(at);
};

/**
 * Status vocabulary mapped onto a tone rather than a `@senly/ui` variant: the
 * library's status variants are fills, and a filled badge in every row is
 * louder than a status column should be. Tones are coloured in `domain.css`.
 * Warning marks a state the reader has to act on; a deliberate end
 * (Canceled, Void) stays neutral so red keeps meaning failure.
 */
export type StatusTone = "positive" | "negative" | "warning" | "neutral";

const STATUS_TONES: Record<string, StatusTone> = {
	SUCCEEDED: "positive",
	COMPLETED: "positive",
	COMPLETE: "positive",
	ACTIVE: "positive",
	PAID: "positive",
	TRIALING: "positive",
	FAILED: "negative",
	UNPAID: "negative",
	UNCOLLECTIBLE: "negative",
	REQUIRES_ACTION: "warning",
	PAST_DUE: "warning",
	INCOMPLETE: "warning",
	RETRYING: "warning",
};

export const statusTone = (status: string): StatusTone =>
	STATUS_TONES[status.toUpperCase()] ?? "neutral";

/** `null` and `""` both mean "nothing to show" in a dense table. */
export const orDash = (value: string | null | undefined): string =>
	value === null || value === undefined || value === "" ? "—" : value;

/**
 * A long prefixed id (`pi_<uuid>`) shortened for a dense table cell: the type
 * prefix stays, the uuid collapses to its first and last four so rows are
 * still told apart by the tail. The full id rides the cell's `title`. An id
 * with no `_` prefix, or one too short to shorten, is returned unchanged.
 */
export const shortId = (id: string): string => {
	const underscore = id.indexOf("_");
	const prefix = underscore === -1 ? "" : id.slice(0, underscore + 1);
	const rest = underscore === -1 ? id : id.slice(underscore + 1);
	if (rest.length <= 8) return id;
	return `${prefix}${rest.slice(0, 4)}…${rest.slice(-4)}`;
};
