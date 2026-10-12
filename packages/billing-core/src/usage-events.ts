import { fill, plural } from "./template";

export type UsageEventMeter = {
	id: string;
	name: string;
	unit?: string;
};

export type UsageEventSourceKind = "api" | "dashboard" | "webhook" | "system";

export type UsageEvent = {
	id: string;
	meter: string;
	quantity: number;
	/** Overrides the meter's unit for this event. */
	unit?: string;
	timestamp: string;
	time?: string;
	source: string;
	sourceKind?: UsageEventSourceKind;
};

export type UsageEventsLabels = {
	title: string;
	meter: string;
	source: string;
	eventId: string;
	time: string;
	quantity: string;
	filter: string;
	all: string;
	search: string;
	today: string;
	yesterday: string;
	justNow: string;
	empty: string;
	emptyDescription: string;
	/** Meter filter and search both set; `{meter}` and `{query}` are replaced. */
	noMatches: string;
	/** Only the meter filter is set; `{meter}` is replaced. */
	noMatchesMeter: string;
	/** Only the search is set; `{query}` is replaced. */
	noMatchesSearch: string;
	clearFilters: string;
	loadMore: string;
	loading: string;
	/** `{count}` is replaced with the number of events shown. */
	countOne: string;
	/** `{count}` is replaced with the number of events shown. */
	countOther: string;
};

export const defaultUsageEventsLabels: UsageEventsLabels = {
	title: "Usage events",
	meter: "Meter",
	source: "Source",
	eventId: "Event",
	time: "Time",
	quantity: "Quantity",
	filter: "Filter by meter",
	all: "All",
	search: "Search events",
	today: "Today",
	yesterday: "Yesterday",
	justNow: "Just now",
	empty: "No usage events yet",
	emptyDescription:
		"Each metered request, message or upload appears here as it is recorded.",
	noMatches: "No events for {meter} match “{query}”",
	noMatchesMeter: "No events for {meter}",
	noMatchesSearch: "No events match “{query}”",
	clearFilters: "Clear filters",
	loadMore: "Load more",
	loading: "Loading more events…",
	countOne: "{count} event shown",
	countOther: "{count} events shown",
};

/** More options than this switch the segmented filter to a select. */
export const USAGE_EVENTS_MAX_SEGMENTS = 4;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export type UsageEventFormatters = {
	dayKey: Intl.DateTimeFormat;
	day: Intl.DateTimeFormat;
	clock: Intl.DateTimeFormat;
	dateTime: Intl.DateTimeFormat;
	full: Intl.DateTimeFormat;
	relative: Intl.RelativeTimeFormat;
	plural: Intl.PluralRules;
	number: Intl.NumberFormat;
};

export function createUsageEventFormatters(
	locales: string | undefined,
	timeZone: string | undefined,
	format: Intl.NumberFormatOptions | undefined,
): UsageEventFormatters {
	return {
		// en-CA formats dates as YYYY-MM-DD, which makes a sortable day key in any zone.
		dayKey: new Intl.DateTimeFormat("en-CA", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		}),
		day: new Intl.DateTimeFormat(locales, {
			timeZone,
			weekday: "short",
			month: "short",
			day: "numeric",
		}),
		clock: new Intl.DateTimeFormat(locales, {
			timeZone,
			hour: "numeric",
			minute: "2-digit",
		}),
		dateTime: new Intl.DateTimeFormat(locales, {
			timeZone,
			month: "short",
			day: "numeric",
			hour: "numeric",
			minute: "2-digit",
		}),
		full: new Intl.DateTimeFormat(locales, {
			timeZone,
			dateStyle: "medium",
			timeStyle: "medium",
		}),
		relative: new Intl.RelativeTimeFormat(locales, {
			numeric: "auto",
			style: "short",
		}),
		plural: new Intl.PluralRules(locales),
		number: new Intl.NumberFormat(locales, format),
	};
}

/** The YYYY-MM-DD key of the calendar day before `key`, independent of time zone and DST. */
export function previousDayKey(key: string): string {
	return new Date(Date.parse(`${key}T00:00:00Z`) - 24 * HOUR)
		.toISOString()
		.slice(0, 10);
}

export type UsageEventsFilter = {
	meter: string | null;
	query: string;
	searchable: boolean;
};

export type UsageEventsFilterResult = {
	visible: UsageEvent[];
	/** Whether a meter filter or search narrows the list. */
	filtered: boolean;
};

/** Search matches the meter name, source or event id, case-insensitively. */
export function filterUsageEvents(
	events: readonly UsageEvent[],
	filter: UsageEventsFilter,
	meterName: (id: string) => string,
): UsageEventsFilterResult {
	const { meter } = filter;
	const needle = filter.searchable ? filter.query.trim().toLowerCase() : "";
	const visible = events.filter((event) => {
		if (meter !== null && event.meter !== meter) return false;
		if (needle === "") return true;
		return [meterName(event.meter), event.source, event.id].some((value) =>
			value.toLowerCase().includes(needle),
		);
	});
	return { visible, filtered: meter !== null || needle !== "" };
}

/** Names the active filters, so the empty state says what to clear. */
export function usageEventsNoMatchesLabel(
	filter: UsageEventsFilter,
	meterName: (id: string) => string,
	labels: Pick<
		UsageEventsLabels,
		"noMatches" | "noMatchesMeter" | "noMatchesSearch"
	>,
): string {
	const query = filter.searchable ? filter.query.trim() : "";
	if (filter.meter === null) return fill(labels.noMatchesSearch, { query });
	const meter = meterName(filter.meter);
	return query === ""
		? fill(labels.noMatchesMeter, { meter })
		: fill(labels.noMatches, { meter, query });
}

export type UsageEventDayGroup = {
	key: string;
	label: string;
	events: UsageEvent[];
};

/** Groups consecutive events by calendar day, or into one "all" group when `groupByDay` is off. */
export function groupUsageEventsByDay(
	events: readonly UsageEvent[],
	reference: Date,
	groupByDay: boolean,
	formatters: Pick<UsageEventFormatters, "dayKey" | "day">,
	labels: Pick<UsageEventsLabels, "today" | "yesterday">,
): UsageEventDayGroup[] {
	const todayKey = formatters.dayKey.format(reference);
	const yesterdayKey = previousDayKey(todayKey);
	const groups: UsageEventDayGroup[] = [];
	for (const event of events) {
		const date = new Date(event.timestamp);
		const key = groupByDay ? formatters.dayKey.format(date) : "all";
		const last = groups.at(-1);
		if (last && last.key === key) {
			last.events.push(event);
			continue;
		}
		const label =
			key === todayKey
				? labels.today
				: key === yesterdayKey
					? labels.yesterday
					: formatters.day.format(date);
		groups.push({ key, label, events: [event] });
	}
	return groups;
}

/** Under a minute reads "just now", under an hour reads relative minutes, older events show the clock. */
export function usageEventTimeLabel(
	event: UsageEvent,
	reference: Date,
	groupByDay: boolean,
	formatters: Pick<UsageEventFormatters, "relative" | "clock" | "dateTime">,
	labels: Pick<UsageEventsLabels, "justNow">,
): string {
	if (event.time !== undefined) return event.time;
	const date = new Date(event.timestamp);
	const elapsed = reference.getTime() - date.getTime();
	if (elapsed >= 0 && elapsed < MINUTE) return labels.justNow;
	if (elapsed >= 0 && elapsed < HOUR) {
		return formatters.relative.format(-Math.floor(elapsed / MINUTE), "minute");
	}
	return groupByDay
		? formatters.clock.format(date)
		: formatters.dateTime.format(date);
}

export function usageEventQuantityLabel(
	event: UsageEvent,
	meter: UsageEventMeter | undefined,
	number: Intl.NumberFormat,
): string {
	const unit = event.unit ?? meter?.unit;
	const quantity = number.format(event.quantity);
	return unit ? `${quantity} ${unit}` : quantity;
}

export function usageEventsCountLabel(
	count: number,
	formatters: Pick<UsageEventFormatters, "plural" | "number">,
	labels: Pick<UsageEventsLabels, "countOne" | "countOther">,
): string {
	return fill(
		plural(formatters.plural, count, labels.countOne, labels.countOther),
		{ count: formatters.number.format(count) },
	);
}

export type UsageEventFilterOption = { id: string | null; label: string };

export function usageEventFilterOptions(
	meters: readonly UsageEventMeter[],
	allLabel: string,
): UsageEventFilterOption[] {
	return [
		{ id: null, label: allLabel },
		...meters.map((item) => ({ id: item.id, label: item.name })),
	];
}
