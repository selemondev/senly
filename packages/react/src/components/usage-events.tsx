"use client";

import {
	createUsageEventFormatters,
	defaultUsageEventsLabels,
	filterUsageEvents,
	groupUsageEventsByDay,
	type UsageEvent,
	type UsageEventMeter,
	type UsageEventSourceKind,
	type UsageEventsLabels,
	USAGE_EVENTS_MAX_SEGMENTS,
	usageEventFilterOptions,
	usageEventQuantityLabel,
	usageEventsCountLabel,
	usageEventsNoMatchesLabel,
	usageEventTimeLabel,
} from "@senly/billing-core";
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

export type {
	UsageEvent,
	UsageEventMeter,
	UsageEventSourceKind,
	UsageEventsLabels,
};

export type UsageEventsProps = {
	events: UsageEvent[];
	meters: UsageEventMeter[];
	/** Meter id to show, or `null` for every meter. Controlled. */
	meterFilter?: string | null;
	defaultMeterFilter?: string | null;
	onMeterFilterChange?: (meter: string | null) => void;
	searchable?: boolean;
	search?: string;
	defaultSearch?: string;
	onSearchChange?: (query: string) => void;
	hasMore?: boolean;
	onLoadMore?: () => void;
	loading?: boolean;
	groupByDay?: boolean;
	showEventIds?: boolean;
	/** Reference time for relative labels and day groups. Pass it when rendering on the server. */
	now?: Date | string;
	/** IANA zone for day groups and formatted times, e.g. "Africa/Nairobi". Defaults to the runtime zone. */
	timeZone?: string;
	locales?: string;
	format?: AnimatedNumberFormat;
	description?: ReactNode;
	labels?: Partial<UsageEventsLabels>;
	className?: string;
};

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
	const copy = { ...defaultUsageEventsLabels, ...labels };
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
	const formatters = useMemo(
		() => createUsageEventFormatters(locales, timeZone, format),
		[locales, timeZone, format],
	);
	const meterById = new Map(meters.map((item) => [item.id, item]));
	const meterName = (id: string) => meterById.get(id)?.name ?? id;

	const { visible, filtered } = filterUsageEvents(
		events,
		{ meter, query, searchable },
		meterName,
	);

	const reference = now === undefined ? new Date() : new Date(now);
	const groups = groupUsageEventsByDay(
		visible,
		reference,
		groupByDay,
		formatters,
		copy,
	);

	const filterOptions = usageEventFilterOptions(meters, copy.all);
	const filterIndex = Math.max(
		0,
		filterOptions.findIndex((option) => option.id === meter),
	);
	const segmented = filterOptions.length <= USAGE_EVENTS_MAX_SEGMENTS;
	const filterStyle: CSSProperties & Record<`--${string}`, number> = {
		"--senly-usage-events-segments": filterOptions.length,
		"--senly-usage-events-segment": filterIndex,
	};

	const status = loading
		? copy.loading
		: usageEventsCountLabel(visible.length, formatters, copy);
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
					<p className="senly-usage-events__empty-title">
						{usageEventsNoMatchesLabel(
							{ meter, query, searchable },
							meterName,
							copy,
						)}
					</p>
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
								return (
									<tr key={event.id} className="senly-usage-events__row">
										<td
											className="senly-usage-events__meter"
											title={meterName(event.meter)}
										>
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
												{usageEventTimeLabel(
													event,
													reference,
													groupByDay,
													formatters,
													copy,
												)}
											</time>
										</td>
										<td className="senly-usage-events__quantity">
											{usageEventQuantityLabel(
												event,
												meterById.get(event.meter),
												formatters.number,
											)}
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
