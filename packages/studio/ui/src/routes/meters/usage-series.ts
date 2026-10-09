import type {
	MeterSummary,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";

export const USAGE_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** A run of whole UTC days, `YYYY-MM-DD`, both ends included. */
export type Period = { from: string; to: string };

/**
 * The UTC days that end on the newest event's day, or today when the meter has none, so a meter
 * that stopped reporting still opens on the usage it has.
 */
export const usageWindow = (
	newestEvent: string | null,
	now: Date,
	days: number = USAGE_WINDOW_DAYS,
): Period => {
	const anchor = newestEvent === null ? now.getTime() : Date.parse(newestEvent);
	const end = Date.parse(`${dayOf(anchor)}T00:00:00.000Z`);
	return { from: dayOf(end - (days - 1) * DAY_MS), to: dayOf(end) };
};

/** A year of bars is as much as the chart draws. */
export const PERIOD_DAYS_MAX = 366;
export const PERIOD_TOO_LONG = "Choose a period of 366 days or fewer";

/** Days from `from` to `to`, both included; 0 or less when `to` comes first. */
export const periodDays = (from: string, to: string): number =>
	Math.round(
		(Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) /
			DAY_MS,
	) + 1;

/** Every UTC day from `from` to `to`, both included. */
export const daysBetween = (from: string, to: string): string[] => {
	const days: string[] = [];
	const end = Date.parse(`${to}T00:00:00.000Z`);
	for (let at = Date.parse(`${from}T00:00:00.000Z`); at <= end; at += DAY_MS) {
		days.push(dayOf(at));
	}
	return days;
};

/** The metered property's value when it reads as a finite number, else null. */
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

type Meter = Pick<MeterSummary, "aggregation" | "aggregationProperty">;

/**
 * One customer's figure over some events, the way the meter bills it: COUNT counts events, SUM
 * adds the property, MAX keeps the largest value, the LAST aggregations keep the newest.
 */
const customerFigure = (
	events: readonly UsageEventSummary[],
	meter: Meter,
): number => {
	if (meter.aggregation === "COUNT") return events.length;
	let figure: number | null = null;
	let newest = Number.NEGATIVE_INFINITY;
	for (const event of events) {
		const value = meteredValue(event.properties, meter.aggregationProperty);
		if (value === null) continue;
		if (meter.aggregation === "SUM") figure = (figure ?? 0) + value;
		else if (meter.aggregation === "MAX") {
			figure = figure === null ? value : Math.max(figure, value);
		} else {
			const at = Date.parse(event.timestamp);
			if (at >= newest) {
				newest = at;
				figure = value;
			}
		}
	}
	return figure ?? 0;
};

/** Customers' figures added together; each customer is billed on their own. */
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

export type UsageDay = { day: string; value: number; events: number };

/** One bar per UTC day in the window, empty days included, each day's figure as `usageFigure` reads it. */
export const dailyUsage = (
	events: readonly UsageEventSummary[],
	meter: Meter,
	from: string,
	to: string,
): UsageDay[] => {
	const byDay = new Map<string, UsageEventSummary[]>();
	for (const event of events) {
		const day = dayOf(Date.parse(event.timestamp));
		const own = byDay.get(day);
		if (own === undefined) byDay.set(day, [event]);
		else own.push(event);
	}
	return daysBetween(from, to).map((day) => {
		const own = byDay.get(day) ?? [];
		return { day, value: usageFigure(own, meter), events: own.length };
	});
};

/** What the window's figure is called: "Events", "Total tokens", "Peak gb", "Latest terminals". */
export const figureLabel = (meter: Meter): string => {
	const property = meter.aggregationProperty;
	if (meter.aggregation === "COUNT" || property === null) return "Events";
	if (meter.aggregation === "SUM") return `Total ${property}`;
	if (meter.aggregation === "MAX") return `Peak ${property}`;
	return `Latest ${property}`;
};

/** The day with the largest figure; the later day wins a tie. Null when every day is zero. */
export const busiestDay = (days: readonly UsageDay[]): UsageDay | null =>
	days.reduce<UsageDay | null>(
		(best, day) =>
			day.value > 0 && (best === null || day.value >= best.value) ? day : best,
		null,
	);

export const distinctCustomers = (
	events: readonly UsageEventSummary[],
): number => new Set(events.map((event) => event.externalCustomerId)).size;
