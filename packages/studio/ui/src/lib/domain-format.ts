import type { RefundStatus } from "@senly/shared";

import type {
	CheckoutSessionStatus,
	DeliveryStatus,
	PaymentIntentStatus,
	SubscriptionStatus,
	TransactionStatus,
} from "../../../src/lanes/domain/contract";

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
		return `${major.toFixed(digits)} ${code}`;
	}
};

export const formatMoneyCompact = (
	minorUnits: number,
	currency: string,
): string => {
	const code = currency.toUpperCase();
	const digits = minorUnitDigits(code);
	const factor = 10 ** digits;
	const whole = minorUnits % factor === 0;
	try {
		return new Intl.NumberFormat("en-US", {
			style: "currency",
			currency: code,
			minimumFractionDigits: whole ? 0 : digits,
			maximumFractionDigits: whole ? 0 : digits,
		}).format(minorUnits / factor);
	} catch {
		return `${(minorUnits / factor).toFixed(whole ? 0 : digits)} ${code}`;
	}
};

export const moneyTitle = (minorUnits: number, currency: string): string =>
	`Stored as ${minorUnits} (${currency.toUpperCase()} minor units)`;

const MIN_ASSET_FRACTION_DIGITS = 2;

const formatAssetUnits = (
	baseUnits: string,
	decimals: number,
): string | null => {
	if (!/^\d+$/.test(baseUnits) || !Number.isInteger(decimals) || decimals < 0) {
		return null;
	}
	const padded = baseUnits.padStart(decimals + 1, "0");
	const cut = padded.length - decimals;
	const whole = padded
		.slice(0, cut)
		.replace(/^0+(?=\d)/, "")
		.replace(/\B(?=(\d{3})+$)/g, ",");
	const fraction = padded
		.slice(cut)
		.replace(/0+$/, "")
		.padEnd(Math.min(MIN_ASSET_FRACTION_DIGITS, decimals), "0");
	return fraction === "" ? whole : `${whole}.${fraction}`;
};

export const formatAssetAmount = (
	baseUnits: string,
	symbol: string | null,
	decimals: number | null,
): string => {
	const units =
		(decimals === null ? null : formatAssetUnits(baseUnits, decimals)) ??
		baseUnits;
	return symbol === null ? units : `${units} ${symbol}`;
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
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

const STREAM_TIME = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});

const STREAM_TIME_YEAR = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});

const NARROW_RELATIVE = new Intl.RelativeTimeFormat("en-US", {
	numeric: "auto",
	style: "narrow",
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

const DAY_MS = 86_400_000;

export const formatRecordTime = (
	iso: string | null,
	now: Date = new Date(),
): string => {
	if (iso === null) return "—";
	const at = parseInstant(iso);
	if (at === null) return iso;
	const delta = at.getTime() - now.getTime();
	if (Math.abs(delta) < DAY_MS) {
		for (const [unit, size] of RELATIVE_UNITS) {
			if (unit === "day" || unit === "month" || unit === "year") continue;
			if (Math.abs(delta) >= size)
				return NARROW_RELATIVE.format(Math.trunc(delta / size), unit);
		}
		return NARROW_RELATIVE.format(0, "second");
	}
	return at.getFullYear() === now.getFullYear()
		? LIST_TIME.format(at)
		: DATE.format(at);
};

export const formatStreamTime = (
	iso: string | null,
	now: Date = new Date(),
): string => {
	if (iso === null) return "—";
	const at = parseInstant(iso);
	if (at === null) return iso;
	return at.getFullYear() === now.getFullYear()
		? STREAM_TIME.format(at)
		: STREAM_TIME_YEAR.format(at);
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

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

export const formatSize = (bytes: number): string => {
	let size = bytes;
	let unit = 0;
	while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
		size /= 1024;
		unit += 1;
	}
	return new Intl.NumberFormat("en-US", {
		style: "unit",
		unit: BYTE_UNITS[unit],
		unitDisplay: "short",
		maximumFractionDigits: unit === 0 ? 0 : 1,
	}).format(size);
};

export const isPastDue = (dueDate: string | null, now: Date): boolean => {
	if (dueDate === null) return false;
	const at = parseInstant(dueDate);
	return at !== null && at.getTime() < now.getTime();
};

export const DEFAULT_BILLING_TIME_ZONE = "Africa/Nairobi";

export const handshakeTimeZone = (handshake: {
	billingTimeZone?: string | undefined;
}): string => handshake.billingTimeZone ?? DEFAULT_BILLING_TIME_ZONE;

const ZONED = new Map<string, Intl.DateTimeFormat>();

const zonedFormat = (
	kind: "date" | "dateTime",
	timeZone: string,
): Intl.DateTimeFormat => {
	const key = `${kind}:${timeZone}`;
	const cached = ZONED.get(key);
	if (cached !== undefined) return cached;
	const format = new Intl.DateTimeFormat(
		"en-US",
		kind === "date"
			? { month: "short", day: "numeric", year: "numeric", timeZone }
			: {
					month: "short",
					day: "numeric",
					year: "numeric",
					hour: "numeric",
					minute: "2-digit",
					timeZone,
					timeZoneName: "short",
				},
	);
	ZONED.set(key, format);
	return format;
};

export const formatDateTime = (
	iso: string | null,
	timeZone?: string,
): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	return (
		timeZone === undefined ? DATE_TIME : zonedFormat("dateTime", timeZone)
	).format(at);
};

export const formatDate = (iso: string | null, timeZone?: string): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	return (timeZone === undefined ? DATE : zonedFormat("date", timeZone)).format(
		at,
	);
};

export type StatusTone =
	| "positive"
	| "info"
	| "negative"
	| "warning"
	| "neutral";

export const PAYMENT_INTENT_STATUS_TONES: Readonly<
	Record<PaymentIntentStatus, StatusTone>
> = {
	REQUIRES_CONFIRMATION: "warning",
	PROCESSING: "info",
	REQUIRES_ACTION: "warning",
	SUCCEEDED: "positive",
	FAILED: "negative",
	CANCELED: "neutral",
};

export const TRANSACTION_STATUS_TONES: Readonly<
	Record<TransactionStatus, StatusTone>
> = {
	PENDING: "info",
	COMPLETED: "positive",
	FAILED: "negative",
	REVERSED: "neutral",
};

export const DELIVERY_STATUS_TONES: Readonly<
	Record<DeliveryStatus, StatusTone>
> = {
	PENDING: "info",
	PROCESSING: "info",
	SUCCEEDED: "positive",
	FAILED: "negative",
	RETRYING: "warning",
};

export const SUBSCRIPTION_STATUS_TONES: Readonly<
	Record<SubscriptionStatus, StatusTone>
> = {
	INCOMPLETE: "warning",
	INCOMPLETE_EXPIRED: "neutral",
	TRIALING: "info",
	ACTIVE: "positive",
	PAST_DUE: "warning",
	CANCELED: "neutral",
	UNPAID: "negative",
	PAUSED: "warning",
};

export const CHECKOUT_SESSION_STATUS_TONES: Readonly<
	Record<CheckoutSessionStatus, StatusTone>
> = {
	OPEN: "info",
	COMPLETE: "positive",
	EXPIRED: "neutral",
};

export const REFUND_STATUS_TONES: Readonly<Record<RefundStatus, StatusTone>> = {
	PENDING: "info",
	PROCESSING: "info",
	SUCCEEDED: "positive",
	FAILED: "negative",
	CANCELED: "neutral",
};

export const toneOf = <TStatus extends string>(
	tones: Readonly<Record<TStatus, StatusTone>>,
	status: string,
): StatusTone =>
	Object.hasOwn(tones, status)
		? // SAFETY: Object.hasOwn proved `status` is a key of `tones`.
			tones[status as TStatus]
		: "neutral";

export const orDash = (value: string | null | undefined): string =>
	value === null || value === undefined || value === "" ? "—" : value;

export const shortId = (id: string): string => {
	const underscore = id.indexOf("_");
	const prefix = underscore === -1 ? "" : id.slice(0, underscore + 1);
	const rest = underscore === -1 ? id : id.slice(underscore + 1);
	if (rest.length <= 8) return id;
	return `${prefix}${rest.slice(0, 4)}…${rest.slice(-4)}`;
};
