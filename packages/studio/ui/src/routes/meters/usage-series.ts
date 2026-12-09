import * as z from "zod";

import type {
	MeterSummary,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";

export const USAGE_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const calendarDay = (ms: number): string =>
	new Date(ms).toISOString().slice(0, 10);

const calendarMs = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);

const WALL_CLOCKS = new Map<string, Intl.DateTimeFormat>();

const wallClock = (ms: number, timeZone: string): number => {
	let format = WALL_CLOCKS.get(timeZone);
	if (format === undefined) {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
		});
		WALL_CLOCKS.set(timeZone, format);
	}
	const parts = format.formatToParts(ms);
	const part = (type: Intl.DateTimeFormatPartTypes): number =>
		Number(parts.find((entry) => entry.type === type)?.value ?? 0);
	return Date.UTC(
		part("year"),
		part("month") - 1,
		part("day"),
		part("hour"),
		part("minute"),
		part("second"),
	);
};

export const dayIn = (ms: number, timeZone: string): string =>
	calendarDay(wallClock(ms, timeZone));

export const nextDay = (day: string): string =>
	calendarDay(calendarMs(day) + DAY_MS);

export const zonedDayStart = (day: string, timeZone: string): number => {
	const midnight = calendarMs(day);
	const guess = midnight - (wallClock(midnight, timeZone) - midnight);
	const start = midnight - (wallClock(guess, timeZone) - guess);
	return dayIn(start, timeZone) < day ? start + HOUR_MS : start;
};

export const zonedDayEnd = (day: string, timeZone: string): number =>
	zonedDayStart(nextDay(day), timeZone) - 1;

export type DayStyle = "short" | "year" | "long";

const DAY_STYLES: Record<DayStyle, Intl.DateTimeFormatOptions> = {
	short: { month: "short", day: "numeric" },
	year: { month: "short", day: "numeric", year: "numeric" },
	long: { weekday: "short", month: "short", day: "numeric", year: "numeric" },
};

const DAY_LABELS = new Map<string, Intl.DateTimeFormat>();

export const dayLabel = (
	day: string,
	style: DayStyle,
	timeZone: string,
): string => {
	const key = `${style}:${timeZone}`;
	let format = DAY_LABELS.get(key);
	if (format === undefined) {
		format = new Intl.DateTimeFormat(undefined, {
			...DAY_STYLES[style],
			timeZone,
		});
		DAY_LABELS.set(key, format);
	}
	return format.format(zonedDayStart(day, timeZone));
};

export type Period = { from: string; to: string };

export const usageWindow = (
	newestEvent: string | null,
	now: Date,
	timeZone: string,
	days: number = USAGE_WINDOW_DAYS,
): Period => {
	const anchor = newestEvent === null ? now.getTime() : Date.parse(newestEvent);
	const end = calendarMs(dayIn(anchor, timeZone));
	return { from: calendarDay(end - (days - 1) * DAY_MS), to: calendarDay(end) };
};

export const PERIOD_DAYS_MAX = 366;
export const PERIOD_TOO_LONG = "Choose a period of 366 days or fewer";

export const periodDays = (from: string, to: string): number =>
	Math.round((calendarMs(to) - calendarMs(from)) / DAY_MS) + 1;

export const daysBetween = (from: string, to: string): string[] => {
	const days: string[] = [];
	const end = calendarMs(to);
	for (let at = calendarMs(from); at <= end; at += DAY_MS) {
		days.push(calendarDay(at));
	}
	return days;
};

export const meteredValue = (
	properties: UsageEventSummary["properties"],
	property: string | null,
): number | null => {
	if (property === null) return null;
	const raw = properties[property];
	if (raw === undefined || raw === "") return null;
	const value = Number(raw);
	return Number.isFinite(value) ? value : null;
};

const stringPropertySchema = z.string();

export const uniqueValue = (
	properties: UsageEventSummary["properties"],
	property: string | null,
): string | null => {
	if (property === null) return null;
	const raw = properties[property];
	const text = stringPropertySchema.safeParse(raw);
	if (text.success) return text.data;
	return Number.isSafeInteger(raw) ? String(raw) : null;
};

type Meter = Pick<MeterSummary, "aggregation" | "aggregationProperty">;

const customerFigure = (
	events: readonly UsageEventSummary[],
	meter: Meter,
): number => {
	if (meter.aggregation === "COUNT") return events.length;
	if (meter.aggregation === "UNIQUE_COUNT") {
		const distinct = new Set<string>();
		for (const event of events) {
			const value = uniqueValue(event.properties, meter.aggregationProperty);
			if (value !== null) distinct.add(value);
		}
		return distinct.size;
	}
	let figure: number | null = null;
	let newest = Number.NEGATIVE_INFINITY;
	let sum = 0;
	let count = 0;
	for (const event of events) {
		const value = meteredValue(event.properties, meter.aggregationProperty);
		if (value === null) continue;
		if (meter.aggregation === "SUM") figure = (figure ?? 0) + value;
		else if (meter.aggregation === "MAX") {
			figure = figure === null ? value : Math.max(figure, value);
		} else if (meter.aggregation === "MIN") {
			figure = figure === null ? value : Math.min(figure, value);
		} else if (meter.aggregation === "AVG") {
			sum += value;
			count += 1;
		} else {
			const at = Date.parse(event.timestamp);
			if (at >= newest) {
				newest = at;
				figure = value;
			}
		}
	}
	if (meter.aggregation === "AVG") {
		return count === 0 ? 0 : Math.round(sum / count);
	}
	return figure ?? 0;
};

export const usageFigure = (
	events: readonly UsageEventSummary[],
	meter: Meter,
): number => {
	const byCustomer = new Map<string, UsageEventSummary[]>();
	for (const event of events) {
		const own = byCustomer.get(event.externalCustomerId);
		if (own === undefined) byCustomer.set(event.externalCustomerId, [event]);
		else own.push(event);
	}
	let total = 0;
	for (const own of byCustomer.values()) total += customerFigure(own, meter);
	return total;
};

export type CustomerUsage = {
	id: string;
	customerId: string | null;
	customerName: string | null;
	events: number;
	figure: number;
	lastAt: string;
};

export const usageByCustomer = (
	events: readonly UsageEventSummary[],
	meter: Meter,
): CustomerUsage[] => {
	const byCustomer = new Map<string, UsageEventSummary[]>();
	for (const event of events) {
		const own = byCustomer.get(event.externalCustomerId);
		if (own === undefined) byCustomer.set(event.externalCustomerId, [event]);
		else own.push(event);
	}
	return [...byCustomer]
		.map(([id, own]) => {
			const [first] = own;
			return {
				id,
				customerId: first?.customerId ?? null,
				customerName: first?.customerName ?? null,
				events: own.length,
				figure: customerFigure(own, meter),
				lastAt: own.reduce(
					(newest, event) =>
						event.timestamp > newest ? event.timestamp : newest,
					"",
				),
			};
		})
		.sort(
			(a, b) =>
				b.figure - a.figure || b.events - a.events || a.id.localeCompare(b.id),
		);
};

export type UsageDay = { day: string; value: number; events: number };

export const dailyUsage = (
	events: readonly UsageEventSummary[],
	meter: Meter,
	from: string,
	to: string,
	timeZone: string,
): UsageDay[] => {
	const byDay = new Map<string, UsageEventSummary[]>();
	for (const event of events) {
		const day = dayIn(Date.parse(event.timestamp), timeZone);
		const own = byDay.get(day);
		if (own === undefined) byDay.set(day, [event]);
		else own.push(event);
	}
	return daysBetween(from, to).map((day) => {
		const own = byDay.get(day) ?? [];
		return { day, value: usageFigure(own, meter), events: own.length };
	});
};

export const figureLabel = (meter: Meter): string => {
	const property = meter.aggregationProperty;
	if (meter.aggregation === "COUNT" || property === null) return "Events";
	if (meter.aggregation === "SUM") return `Total ${property}`;
	if (meter.aggregation === "MAX") return `Peak ${property}`;
	if (meter.aggregation === "UNIQUE_COUNT") return `Unique ${property}`;
	if (meter.aggregation === "MIN") return `Lowest ${property}`;
	if (meter.aggregation === "AVG") return `Average ${property}`;
	return `Latest ${property}`;
};

export const busiestDay = (days: readonly UsageDay[]): UsageDay | null =>
	days.reduce<UsageDay | null>(
		(best, day) =>
			day.value > 0 && (best === null || day.value >= best.value) ? day : best,
		null,
	);

export const distinctCustomers = (
	events: readonly UsageEventSummary[],
): number => new Set(events.map((event) => event.externalCustomerId)).size;
