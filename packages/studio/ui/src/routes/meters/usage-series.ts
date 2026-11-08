import type {
	MeterSummary,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";

export const USAGE_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export type Period = { from: string; to: string };

export const usageWindow = (
	newestEvent: string | null,
	now: Date,
	days: number = USAGE_WINDOW_DAYS,
): Period => {
	const anchor = newestEvent === null ? now.getTime() : Date.parse(newestEvent);
	const end = Date.parse(`${dayOf(anchor)}T00:00:00.000Z`);
	return { from: dayOf(end - (days - 1) * DAY_MS), to: dayOf(end) };
};

export const PERIOD_DAYS_MAX = 366;
export const PERIOD_TOO_LONG = "Choose a period of 366 days or fewer";

export const periodDays = (from: string, to: string): number =>
	Math.round(
		(Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) /
			DAY_MS,
	) + 1;

export const daysBetween = (from: string, to: string): string[] => {
	const days: string[] = [];
	const end = Date.parse(`${to}T00:00:00.000Z`);
	for (let at = Date.parse(`${from}T00:00:00.000Z`); at <= end; at += DAY_MS) {
		days.push(dayOf(at));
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

export const uniqueValue = (
	properties: UsageEventSummary["properties"],
	property: string | null,
): string | null => {
	if (property === null) return null;
	const raw = properties[property];
	if (typeof raw === "string") return raw;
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

export type UsageDay = { day: string; value: number; events: number };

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
