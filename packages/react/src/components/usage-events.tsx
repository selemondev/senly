"use client";

import { cn } from "@senly/ui";
import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useId, useMemo, useRef } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";
import { useControllable } from "./internal/controllable";
import { fill, plural } from "./internal/template";

export type UsageEventMeter = {
	id: string;
	name: string;
	/** Unit shown after each event's quantity, e.g. "calls". */
	unit?: string;
};

export type UsageEventSourceKind = "api" | "dashboard" | "webhook" | "system";

export type UsageEvent = {
	/** Stable key, shown in monospace when `showEventIds` is on. */
	id: string;
	/** Id of an entry in `meters`. */
	meter: string;
	quantity: number;
	/** Overrides the meter's unit for this event. */
	unit?: string;
	/** ISO 8601 timestamp; drives day groups and the formatted time. */
	timestamp: string;
	/** Preformatted time, e.g. "2 min ago"; replaces the formatted time. */
	time?: string;
	/** Where the event came from, e.g. an API key name, "Dashboard" or "Webhook". */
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
	/** Placeholder and accessible name of the search field. */
	search: string;
	today: string;
	yesterday: string;
	justNow: string;
	empty: string;
	emptyDescription: string;
	noMatches: string;
	clearFilters: string;
	loadMore: string;
	loading: string;
	/** `{count}` is replaced with the number of events shown. */
	countOne: string;
	/** `{count}` is replaced with the number of events shown. */
	countOther: string;
};

const defaultLabels: UsageEventsLabels = {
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
	noMatches: "No events match the current filters",
	clearFilters: "Clear filters",
	loadMore: "Load more",
	loading: "Loading more events…",
	countOne: "{count} event shown",
	countOther: "{count} events shown",
};

export type UsageEventsProps = {
	events: UsageEvent[];
	meters: UsageEventMeter[];
	/** Meter id to show, or `null` for every meter. Controlled. */
	meterFilter?: string | null;
	defaultMeterFilter?: string | null;
	onMeterFilterChange?: (meter: string | null) => void;
	/** Shows a search field that matches meter names, sources and event ids. */
	searchable?: boolean;
	search?: string;
	defaultSearch?: string;
	onSearchChange?: (query: string) => void;
	/** Shows the "Load more" button while true. */
	hasMore?: boolean;
	onLoadMore?: () => void;
	/** The next page is loading; the button keeps its place and announces the request. */
	loading?: boolean;
	/** Groups rows under Today, Yesterday and dated headings. */
	groupByDay?: boolean;
	showEventIds?: boolean;
	/** Reference time for relative labels and day groups. Pass it when rendering on the server. */
	now?: Date | string;
	/** IANA zone for day groups and formatted times, e.g. "Africa/Nairobi". Defaults to the runtime zone. */
	timeZone?: string;
	locales?: string;
	/** Number format for quantities. */
	format?: AnimatedNumberFormat;
	description?: ReactNode;
	labels?: Partial<UsageEventsLabels>;
	className?: string;
};

/** More options than this switch the segmented filter to a select. */
const MAX_SEGMENTS = 4;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type DayGroup = { key: string; label: string; events: UsageEvent[] };

/** The YYYY-MM-DD key of the calendar day before `key`, independent of time zone and DST. */
function previousDayKey(key: string): string {
	return new Date(Date.parse(`${key}T00:00:00Z`) - 24 * HOUR)
		.toISOString()
		.slice(0, 10);
}

function useFormatters(
	locales: string | undefined,
	timeZone: string | undefined,
	format: AnimatedNumberFormat | undefined,
) {
	return useMemo(
		() => ({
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
		}),
		[locales, timeZone, format],
	);
}

export function UsageEvents({
	events,
	meters,
	meterFilter,
	defaultMeterFilter = null,
	onMeterFilterChange,
	searchable = false,
	search,
	defaultSearch = "",
	onSearchChange,
	hasMore = false,
	onLoadMore,
	loading = false,
	groupByDay = true,
	showEventIds = true,
	now,
	timeZone,
	locales,
	format,
	description,
	labels,
	className,
}: UsageEventsProps) {
	const copy = { ...defaultLabels, ...labels };
	const headingId = useId();
	const headingRef = useRef<HTMLHeadingElement>(null);
	const loadMoreFocused = useRef(false);
	const filterLabelId = useId();
	const [meter, setMeter] = useControllable(
		meterFilter,
		defaultMeterFilter,
		onMeterFilterChange,
	);
	const [query, setQuery] = useControllable(
		search,
		defaultSearch,
		onSearchChange,
	);
	const formatters = useFormatters(locales, timeZone, format);
	const meterById = new Map(meters.map((item) => [item.id, item]));
	const meterName = (id: string) => meterById.get(id)?.name ?? id;

	const needle = searchable ? query.trim().toLowerCase() : "";
	const visible = events.filter((event) => {
		if (meter !== null && event.meter !== meter) return false;
		if (needle === "") return true;
		return [meterName(event.meter), event.source, event.id].some((value) =>
			value.toLowerCase().includes(needle),
		);
	});
	const filtered = meter !== null || needle !== "";

	const reference = now === undefined ? new Date() : new Date(now);
	const todayKey = formatters.dayKey.format(reference);
	const yesterdayKey = previousDayKey(todayKey);

	const groups: DayGroup[] = [];
	for (const event of visible) {
		const date = new Date(event.timestamp);
		const key = groupByDay ? formatters.dayKey.format(date) : "all";
		const last = groups.at(-1);
		if (last && last.key === key) {
			last.events.push(event);
			continue;
		}
		const label =
			key === todayKey
				? copy.today
				: key === yesterdayKey
					? copy.yesterday
					: formatters.day.format(date);
		groups.push({ key, label, events: [event] });
	}

	const timeLabel = (event: UsageEvent) => {
		if (event.time !== undefined) return event.time;
		const date = new Date(event.timestamp);
		const elapsed = reference.getTime() - date.getTime();
		if (elapsed >= 0 && elapsed < MINUTE) return copy.justNow;
		if (elapsed >= 0 && elapsed < HOUR) {
			return formatters.relative.format(
				-Math.floor(elapsed / MINUTE),
				"minute",
			);
		}
		return groupByDay
			? formatters.clock.format(date)
			: formatters.dateTime.format(date);
	};

	const filterOptions = [
		{ id: null, label: copy.all },
		...meters.map((item) => ({ id: item.id, label: item.name })),
	];
	const filterIndex = Math.max(
		0,
		filterOptions.findIndex((option) => option.id === meter),
	);
	const segmented = filterOptions.length <= MAX_SEGMENTS;
	const filterStyle: CSSProperties & Record<`--${string}`, number> = {
		"--senly-usage-events-segments": filterOptions.length,
		"--senly-usage-events-segment": filterIndex,
	};

	const status = loading
		? copy.loading
		: fill(
				plural(
					formatters.plural,
					visible.length,
					copy.countOne,
					copy.countOther,
				),
				{ count: formatters.number.format(visible.length) },
			);
	const showFooter = onLoadMore !== undefined && (hasMore || loading);

	// The button unmounts once the last page lands; keep keyboard focus in the list instead of on <body>.
	useEffect(() => {
		if (showFooter || !loadMoreFocused.current) return;
		loadMoreFocused.current = false;
		if (document.activeElement === document.body) headingRef.current?.focus();
	}, [showFooter]);
	const columns = showEventIds ? 5 : 4;

	const clearFilters = () => {
		setMeter(null);
		setQuery("");
	};

	return (
		<section
			aria-labelledby={headingId}
			className={cn("senly-usage-events", className)}
		>
			<header className="senly-usage-events__header">
				<div className="senly-usage-events__heading">
					<div className="senly-usage-events__title-row">
						<h2
							ref={headingRef}
							id={headingId}
							tabIndex={-1}
							className="senly-usage-events__title"
						>
							{copy.title}
						</h2>
						<span className="senly-usage-events__count" aria-hidden="true">
							<AnimatedNumber value={visible.length} locales={locales} />
						</span>
					</div>
					{description ? (
						<p className="senly-usage-events__description">{description}</p>
					) : null}
				</div>
				{events.length > 0 || filtered ? (
					<div className="senly-usage-events__toolbar">
						{searchable ? (
							<div className="senly-usage-events__search">
								<Input
									type="search"
									placeholder={copy.search}
									aria-label={copy.search}
									spellCheck={false}
									value={query}
									onChange={(event) => setQuery(event.target.value)}
								/>
							</div>
						) : null}
						{meters.length > 1 && segmented ? (
							<div
								role="group"
								aria-label={copy.filter}
								className="senly-usage-events__filter"
								style={filterStyle}
							>
								<span
									aria-hidden="true"
									className="senly-usage-events__filter-thumb"
								/>
								{filterOptions.map((option) => (
									<button
										key={option.id ?? "all"}
										type="button"
										className="senly-usage-events__filter-item"
										aria-pressed={option.id === meter}
										title={option.label}
										onClick={() => setMeter(option.id)}
									>
										{option.label}
									</button>
								))}
							</div>
						) : null}
						{meters.length > 1 && !segmented ? (
							<>
								<span
									id={filterLabelId}
									className="senly-usage-events__sr-only"
								>
									{copy.filter}
								</span>
								<Select
									value={meter ?? ""}
									onValueChange={(next) => setMeter(next ? next : null)}
								>
									<SelectTrigger
										aria-labelledby={filterLabelId}
										className="senly-usage-events__select"
									>
										<SelectValue>
											{(value: string) =>
												value === "" ? copy.all : meterName(value)
											}
										</SelectValue>
									</SelectTrigger>
									<SelectContent>
										{filterOptions.map((option) => (
											<SelectItem
												key={option.id ?? "all"}
												value={option.id ?? ""}
											>
												{option.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</>
						) : null}
					</div>
				) : null}
			</header>

			{visible.length === 0 && filtered ? (
				<div className="senly-usage-events__empty">
					<p className="senly-usage-events__empty-title">{copy.noMatches}</p>
					<Button variant="outline" size="sm" onClick={clearFilters}>
						{copy.clearFilters}
					</Button>
				</div>
			) : events.length === 0 ? (
				<div className="senly-usage-events__empty">
					<p className="senly-usage-events__empty-title">{copy.empty}</p>
					<p className="senly-usage-events__empty-body">
						{copy.emptyDescription}
					</p>
				</div>
			) : (
				<table
					className="senly-usage-events__table"
					aria-labelledby={headingId}
					aria-busy={loading || undefined}
					data-ids={showEventIds ? "" : undefined}
				>
					<thead className="senly-usage-events__head">
						<tr>
							<th scope="col">{copy.meter}</th>
							<th scope="col">{copy.source}</th>
							{showEventIds ? <th scope="col">{copy.eventId}</th> : null}
							<th scope="col">{copy.time}</th>
							<th scope="col" className="senly-usage-events__quantity">
								{copy.quantity}
							</th>
						</tr>
					</thead>
					{groups.map((group) => (
						<tbody key={group.key}>
							{groupByDay ? (
								<tr className="senly-usage-events__day">
									<th scope="rowgroup" colSpan={columns}>
										{group.label}
									</th>
								</tr>
							) : null}
							{group.events.map((event) => {
								const date = new Date(event.timestamp);
								const unit = event.unit ?? meterById.get(event.meter)?.unit;
								const quantity = formatters.number.format(event.quantity);
								return (
									<tr key={event.id} className="senly-usage-events__row">
										<td className="senly-usage-events__meter">
											{meterName(event.meter)}
										</td>
										<td className="senly-usage-events__source">
											<span className="senly-usage-events__source-inner">
												{event.sourceKind ? (
													<SourceIcon kind={event.sourceKind} />
												) : null}
												<span
													className="senly-usage-events__truncate"
													title={event.source}
												>
													{event.source}
												</span>
											</span>
										</td>
										{showEventIds ? (
											<td className="senly-usage-events__id">
												<span
													className="senly-usage-events__truncate"
													title={event.id}
													translate="no"
												>
													{event.id}
												</span>
											</td>
										) : null}
										<td className="senly-usage-events__time">
											<time
												dateTime={event.timestamp}
												title={formatters.full.format(date)}
											>
												{timeLabel(event)}
											</time>
										</td>
										<td className="senly-usage-events__quantity">
											{unit ? `${quantity} ${unit}` : quantity}
										</td>
									</tr>
								);
							})}
						</tbody>
					))}
				</table>
			)}

			{showFooter ? (
				<footer className="senly-usage-events__footer">
					<Button
						variant="outline"
						size="sm"
						disabled={loading}
						focusableWhenDisabled
						onClick={onLoadMore}
						onFocus={() => {
							loadMoreFocused.current = true;
						}}
						onBlur={(event) => {
							if (event.relatedTarget !== null) loadMoreFocused.current = false;
						}}
					>
						{loading ? (
							<span
								className="senly-usage-events__spinner"
								aria-hidden="true"
							/>
						) : null}
						{copy.loadMore}
					</Button>
				</footer>
			) : null}

			<p role="status" className="senly-usage-events__sr-only">
				{status}
			</p>
		</section>
	);
}

function SourceIcon({ kind }: { kind: UsageEventSourceKind }) {
	return (
		<svg
			className="senly-usage-events__source-icon"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{kind === "api" ? (
				<>
					<circle cx="5.5" cy="10.5" r="2.5" />
					<path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5M12 4l1 1" />
				</>
			) : kind === "dashboard" ? (
				<>
					<rect x="2" y="3" width="12" height="8.5" rx="1.5" />
					<path d="M5.5 13.5h5M8 11.5v2" />
				</>
			) : kind === "webhook" ? (
				<>
					<path d="M6.2 4.6a2.4 2.4 0 1 1 3.7 2l1.6 2.9" />
					<path d="M4.1 8.4 2.6 11a2.4 2.4 0 1 0 4.2 2.2h3.3" />
					<path d="M12.6 13.2a2.4 2.4 0 1 0-1.1-4.5" />
				</>
			) : (
				<>
					<circle cx="8" cy="8" r="2" />
					<path d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1 1M11.2 11.2l1 1M3.8 12.2l1-1M11.2 4.8l1-1" />
				</>
			)}
		</svg>
	);
}
