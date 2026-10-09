import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { skipToken, useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type {
	MeterSummary,
	UsageEventListQueryInput,
	UsageEventSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import type { DomainClient } from "../../lib/domain-client";
import { useMeterUsage } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { DateFilter } from "../usage-events/list";
import { initialUsageEventsSearch } from "../usage-events/search";
import {
	isCalendarDay,
	usagePeriodQuery,
	utcDayEnd,
	utcDayStart,
} from "./search";
import {
	busiestDay,
	dailyUsage,
	distinctCustomers,
	figureLabel,
	PERIOD_DAYS_MAX,
	PERIOD_TOO_LONG,
	periodDays,
	usageFigure,
	usageWindow,
} from "./usage-series";
import type { Period } from "./usage-series";

/** A date box reports a year being typed as `0002`, `0020`, `0202`; only a four-digit year is finished. */
const finishedDay = (text: string): boolean =>
	isCalendarDay(text) && !text.startsWith("0");

const UsageChart = lazy(() => import("./usage-chart"));

const COUNT = new Intl.NumberFormat();
const DAY_LABEL = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	timeZone: "UTC",
});
const DAY_LABEL_YEAR = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});
const dayLabel = (day: string, year = false): string =>
	(year ? DAY_LABEL_YEAR : DAY_LABEL).format(new Date(`${day}T00:00:00.000Z`));

/** 20 pages of 100: a busy meter's month charts in one read, and a runaway one stops. */
export const SERIES_EVENTS_MAX = 20 * DOMAIN_LIST_LIMIT_MAX;

export type SeriesQuery = {
	eventName: string;
	customer: string | null;
	from: string;
	to: string;
};

type Series = { events: UsageEventSummary[]; complete: boolean };

/** Every event in the window, newest first, read page by page from the usage events list. */
export const useUsageSeries = (
	client: DomainClient,
	query: SeriesQuery | null,
): UseQueryResult<Series, Error> =>
	useQuery({
		// Under the usage-events key, so recording an event refreshes the chart with the list.
		queryKey: ["domain", client.id, "usage-events", "series", query],
		queryFn:
			query === null
				? skipToken
				: async ({ signal }) => {
						const events: UsageEventSummary[] = [];
						let startingAfter: string | undefined;
						while (events.length < SERIES_EVENTS_MAX) {
							const pageQuery: UsageEventListQueryInput = {
								limit: DOMAIN_LIST_LIMIT_MAX,
								eventName: query.eventName,
								from: utcDayStart(query.from),
								to: utcDayEnd(query.to),
							};
							if (query.customer !== null) pageQuery.customer = query.customer;
							if (startingAfter !== undefined) {
								pageQuery.startingAfter = startingAfter;
							}
							const page = await client.listUsageEvents(pageQuery, signal);
							events.push(...page.data);
							const last = page.data.at(-1);
							if (!page.hasMore || last === undefined) {
								return { events, complete: true };
							}
							startingAfter = last.id;
						}
						return { events, complete: false };
					},
		staleTime: 5_000,
		retry: false,
	});

const Stat = ({
	label,
	value,
	series = false,
}: {
	label: string;
	value: ReactNode;
	/** The figure the bars chart, keyed to them with the series swatch. */
	series?: boolean;
}): ReactElement => (
	<div className="meter-usage__stat">
		<dt className="meter-usage__stat-label">
			{series ? (
				<span className="meter-usage__swatch" aria-hidden="true" />
			) : null}
			{label}
		</dt>
		<dd className="meter-usage__stat-value">
			{value === undefined ? (
				<Skeleton className="domain-line meter-usage__stat-skeleton" />
			) : (
				value
			)}
		</dd>
	</div>
);

const count = (value: number | undefined): string | undefined =>
	value === undefined ? undefined : COUNT.format(value);

const eventsLink = (total: number, complete: boolean): string =>
	!complete
		? "View all events"
		: total === 1
			? "View 1 event"
			: `View ${COUNT.format(total)} events`;

/** What the panel's filters pick out, for the page's Recent events and record sheet. */
export type UsageScope = {
	meterId: string;
	customer: { id: string; label: string | null } | null;
	/** Whether the reader moved the dates off the window around the newest event. */
	datesEdited: boolean;
	/** The chart's read; null while the dates are invalid. */
	query: SeriesQuery | null;
	/** The period as words, like "between Oct 1 and Oct 9, 2026". */
	between: string;
};

export type MeterUsagePanelProps = {
	meter: MeterSummary;
	/** The meter's newest event time; the window ends on its day. */
	newestEvent: string | null;
	/** The meter stores a filter, which this chart does not apply. */
	filtered: boolean;
	/** Opens the record sheet for this meter; null when recording is unavailable. */
	onRecord: (() => void) | null;
	/** Hears every change to the customer or dates. */
	onScope: (scope: UsageScope) => void;
};

/**
 * Usage per UTC day for the meter's event name, all customers or one. With one customer picked,
 * the SDK's own measured, credited and billable figures for the period sit above the chart.
 */
export const MeterUsagePanel = ({
	meter,
	newestEvent,
	filtered,
	onRecord,
	onScope,
}: MeterUsagePanelProps): ReactElement => {
	const client = useDomainClient();
	const errorId = useId();
	const [picked, setPicked] = useState<{
		id: string;
		label: string | null;
	} | null>(null);
	// The box's text as the combobox last reported it; null until it changes after a pick.
	const [boxText, setBoxText] = useState<string | null>(null);
	// Figures under a box that names someone else would be read as theirs.
	const customer =
		picked !== null && (boxText === null || boxText === picked.label)
			? picked.id
			: null;
	const fallback = useMemo(
		() => usageWindow(newestEvent, new Date()),
		[newestEvent],
	);
	// Null follows the newest event, so a recorded event moves the window with it.
	const [edited, setEdited] = useState<Period | null>(null);
	// What the date boxes show; a box mid-edit keeps the chart on the last whole day it held.
	const [draft, setDraft] = useState<Period | null>(null);
	const period = edited ?? fallback;
	const verdict = usagePeriodQuery(customer, period.from, period.to);
	const periodError =
		verdict.state === "invalid"
			? (verdict.to ?? verdict.from)
			: periodDays(period.from, period.to) > PERIOD_DAYS_MAX
				? PERIOD_TOO_LONG
				: undefined;
	const query = useMemo<SeriesQuery | null>(
		() =>
			periodError === undefined
				? {
						eventName: meter.eventName,
						customer,
						from: period.from,
						to: period.to,
					}
				: null,
		[periodError, meter.eventName, customer, period.from, period.to],
	);
	const series = useUsageSeries(client, query);
	const billed = useMeterUsage(
		client,
		meter.id,
		verdict.state === "ready" && periodError === undefined
			? verdict.query
			: null,
	);

	const label = figureLabel(meter);
	const neverUsed = newestEvent === null && customer === null;
	const events = series.data?.events;
	const days = useMemo(
		() =>
			events === undefined
				? undefined
				: dailyUsage(events, meter, period.from, period.to),
		[events, meter, period.from, period.to],
	);
	const busiest = days === undefined ? undefined : busiestDay(days);
	const charted =
		periodError === undefined &&
		series.error === null &&
		days !== undefined &&
		events !== undefined &&
		events.length > 0;
	const sameYear = period.from.slice(0, 4) === period.to.slice(0, 4);
	const range = `${dayLabel(period.from, !sameYear)} – ${dayLabel(period.to, true)}`;
	const between = `between ${dayLabel(period.from, !sameYear)} and ${dayLabel(period.to, true)}`;
	const customerLabel = customer === null ? null : (picked?.label ?? null);
	const datesEdited = edited !== null;
	useEffect(() => {
		onScope({
			meterId: meter.id,
			customer:
				customer === null ? null : { id: customer, label: customerLabel },
			datesEdited,
			query,
			between,
		});
	}, [onScope, meter.id, customer, customerLabel, datesEdited, query, between]);
	const boxes = draft ?? period;
	const setDay = (side: keyof Period, text: string | null): void => {
		const box = text ?? "";
		setDraft({ ...boxes, [side]: box });
		if (finishedDay(box)) setEdited({ ...period, [side]: box });
	};
	const clearCustomer = (): void => {
		setPicked(null);
		setBoxText(null);
	};
	const clearFilters = (): void => {
		clearCustomer();
		setEdited(null);
		setDraft(null);
	};

	const stats =
		customer === null ? (
			<>
				<Stat
					series={charted}
					label={label}
					value={count(
						events === undefined ? undefined : usageFigure(events, meter),
					)}
				/>
				{meter.aggregation === "COUNT" ? null : (
					<Stat label="Events" value={count(events?.length)} />
				)}
				<Stat
					label="Customers"
					value={count(
						events === undefined ? undefined : distinctCustomers(events),
					)}
				/>
				<Stat
					label="Busiest day"
					value={
						busiest === undefined
							? undefined
							: busiest === null
								? "—"
								: `${dayLabel(busiest.day)} · ${COUNT.format(busiest.value)}`
					}
				/>
			</>
		) : (
			<>
				<Stat
					series={charted}
					label="Measured"
					value={count(billed.data?.measured)}
				/>
				<Stat label="Credited" value={count(billed.data?.credited)} />
				<Stat label="Billable" value={count(billed.data?.billable)} />
				<Stat label="Events" value={count(events?.length)} />
			</>
		);

	const body =
		periodError !== undefined ? (
			<p className="meter-usage__empty">
				Fix the dates above to chart this meter's usage.
			</p>
		) : series.error !== null ? (
			<DomainErrorPanel
				error={series.error}
				headingLevel={2}
				showBack={false}
				onRetry={() => void series.refetch()}
			/>
		) : days === undefined ? (
			<Skeleton className="meter-usage__placeholder" />
		) : events !== undefined && events.length === 0 ? (
			<div className="meter-usage__empty">
				{neverUsed ? (
					<>
						<p className="meter-usage__empty-title">
							No <code translate="no">{meter.eventName}</code> events yet
						</p>
						{onRecord === null ? null : (
							<Button variant="outline" size="sm" onClick={onRecord}>
								<Plus size={13} aria-hidden="true" data-icon="inline-start" />
								Record usage
							</Button>
						)}
					</>
				) : (
					<>
						<p className="meter-usage__empty-title">
							No <code translate="no">{meter.eventName}</code> events{" "}
							{customer === null
								? between
								: `for ${picked?.label ?? "this customer"} ${between}`}
						</p>
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					</>
				)}
			</div>
		) : (
			<Suspense fallback={<Skeleton className="meter-usage__placeholder" />}>
				<div
					role="group"
					aria-label={`${label} per day, ${range}`}
					className="meter-usage__plot"
				>
					<UsageChart days={days} label={label} />
				</div>
			</Suspense>
		);

	return (
		<Card className="domain-card meter-usage" aria-busy={series.isFetching}>
			<div className="meter-usage__head">
				<div className="meter-usage__heading">
					<h2 className="domain-card__title">Usage</h2>
					<p className="meter-usage__caption">
						{label} per day, {range} (UTC)
					</p>
				</div>
				<div className="meter-usage__filters">
					<div className="domain-list__group meter-usage__customer">
						<CustomerSelect
							name="usage-customer"
							label="Filter by customer"
							placeholder="Filter by customer"
							className="meter-usage__customer-box"
							value={picked?.id ?? null}
							invalid={false}
							disabled={false}
							onValueChange={(id, name) => {
								setPicked(id === null ? null : { id, label: name });
								setBoxText(null);
							}}
							onInputValueChange={setBoxText}
						/>
						{picked === null ? null : (
							<Button
								variant="ghost"
								size="icon"
								aria-label="Clear customer filter"
								onClick={clearCustomer}
							>
								<X size={14} aria-hidden="true" />
							</Button>
						)}
					</div>
					<div className="meter-usage__period">
						<DateFilter
							label="From"
							text={boxes.from}
							onText={(text) => setDay("from", text)}
						/>
						<DateFilter
							label="To"
							text={boxes.to}
							errorId={periodError === undefined ? undefined : errorId}
							onText={(text) => setDay("to", text)}
						/>
					</div>
				</div>
			</div>
			{periodError === undefined ? null : (
				<p id={errorId} className="usage-date-error">
					{periodError}
				</p>
			)}
			{filtered ? (
				<p className="domain-related__summary">
					The chart counts every <code translate="no">{meter.eventName}</code>{" "}
					event, including ones this meter's filter leaves out of billing.
				</p>
			) : null}
			{/* A meter with no usage at all shows its empty state alone, not a row of zeros above it. */}
			{periodError === undefined && !(neverUsed && events?.length === 0) ? (
				<dl className="meter-usage__stats" aria-busy={series.isPending}>
					{stats}
				</dl>
			) : null}
			{body}
			{events === undefined || events.length === 0 ? null : (
				<p className="domain-related__cap">
					{series.data?.complete === false
						? `Charting the newest ${COUNT.format(SERIES_EVENTS_MAX)} events in this period · `
						: null}
					<Link
						to="/usage-events"
						search={{
							...initialUsageEventsSearch,
							event_name: meter.eventName,
							customer: customer ?? undefined,
							from: period.from,
							to: period.to,
						}}
						className="domain-field__link"
					>
						{eventsLink(events.length, series.data?.complete !== false)}
					</Link>
				</p>
			)}
		</Card>
	);
};
