export const DEFAULT_BILLING_TIME_ZONE = "Africa/Nairobi";

export type ZonedParts = {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	millisecond: number;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const formatters = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (zone: string): Intl.DateTimeFormat => {
	let formatter = formatters.get(zone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hourCycle: "h23",
			era: "short",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		formatters.set(zone, formatter);
	}
	return formatter;
};

const wallClockMs = (parts: ZonedParts): number => {
	const date = new Date(0);
	date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
	date.setUTCHours(parts.hour, parts.minute, parts.second, parts.millisecond);
	return date.getTime();
};

export const zonedParts = (instant: Date, zone: string): ZonedParts => {
	const values: Record<string, string> = {};
	for (const part of formatterFor(zone).formatToParts(instant)) {
		values[part.type] = part.value;
	}
	const year = Number(values.year);
	const ms = instant.getTime();
	return {
		year: values.era === "BC" ? 1 - year : year,
		month: Number(values.month),
		day: Number(values.day),
		hour: Number(values.hour),
		minute: Number(values.minute),
		second: Number(values.second),
		millisecond: ((ms % 1000) + 1000) % 1000,
	};
};

const offsetAt = (epochMs: number, zone: string): number =>
	wallClockMs(zonedParts(new Date(epochMs), zone)) - epochMs;

export const fromZonedParts = (parts: ZonedParts, zone: string): Date => {
	const wall = wallClockMs(parts);
	const before = wall - offsetAt(wall - MS_PER_DAY, zone);
	const after = wall - offsetAt(wall + MS_PER_DAY, zone);
	const matches = [before, after].filter(
		(candidate) => candidate + offsetAt(candidate, zone) === wall,
	);
	if (matches.length > 0) return new Date(Math.min(...matches));
	return new Date(before);
};

export const daysInMonth = (year: number, month: number): number => {
	const date = new Date(0);
	date.setUTCFullYear(year, month, 0);
	return date.getUTCDate();
};

export const addZonedMonths = (
	anchor: Date,
	months: number,
	zone: string,
	clockOf: Date = anchor,
): Date => {
	const parts = zonedParts(anchor, zone);
	const clock = clockOf === anchor ? parts : zonedParts(clockOf, zone);
	const total = parts.month - 1 + months;
	const year = parts.year + Math.floor(total / 12);
	const month = (((total % 12) + 12) % 12) + 1;
	return fromZonedParts(
		{
			year,
			month,
			day: Math.min(parts.day, daysInMonth(year, month)),
			hour: clock.hour,
			minute: clock.minute,
			second: clock.second,
			millisecond: clock.millisecond,
		},
		zone,
	);
};

export const addZonedDays = (
	anchor: Date,
	days: number,
	zone: string,
): Date => {
	const parts = zonedParts(anchor, zone);
	const date = new Date(0);
	date.setUTCFullYear(parts.year, parts.month - 1, parts.day + days);
	return fromZonedParts(
		{
			...parts,
			year: date.getUTCFullYear(),
			month: date.getUTCMonth() + 1,
			day: date.getUTCDate(),
		},
		zone,
	);
};

export const canonicalTimeZone = (zone: string): string | null => {
	let resolved: string;
	try {
		resolved = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
		}).resolvedOptions().timeZone;
	} catch {
		return null;
	}
	return /^[+-]/.test(resolved) ? null : resolved;
};

export const resolveBillingTimeZone = (input: {
	customerTimeZone?: string | null | undefined;
	defaultTimeZone?: string | null | undefined;
}): string =>
	input.customerTimeZone ||
	(input.defaultTimeZone && canonicalTimeZone(input.defaultTimeZone)) ||
	DEFAULT_BILLING_TIME_ZONE;
