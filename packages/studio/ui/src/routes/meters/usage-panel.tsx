import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Skeleton } from "@senly/ui/react/skeleton";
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
import { handshakeTimeZone } from "../../lib/domain-format";
import { useCustomer, useMeterUsage } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { DateFilter } from "../usage-events/list";
import { initialUsageEventsSearch } from "../usage-events/search";

import "./meters.css";
import { dayEndIso, dayStartIso, usagePeriodQuery } from "./search";
import {
	busiestDay,
	dailyUsage,
	dayLabel,
	distinctCustomers,
	figureLabel,
	PERIOD_DAYS_MAX,
	PERIOD_TOO_LONG,
	periodDays,
	usageFigure,
	usageWindow,
} from "./usage-series";
import type { Period } from "./usage-series";

const UsageChart = lazy(() => import("./usage-chart"));

const COUNT = new Intl.NumberFormat();

export const SERIES_EVENTS_MAX = 20 * DOMAIN_LIST_LIMIT_MAX;

export type SeriesQuery = {
	eventName: string;
	customer: string | null;
	from: string;
	to: string;
	timeZone: string;
};

type Series = { events: UsageEventSummary[]; complete: boolean };

export const useUsageSeries = (
	client: DomainClient,
	query: SeriesQuery | null,
): UseQueryResult<Series, Error> =>
	useQuery({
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
								from: dayStartIso(query.from, query.timeZone),
								to: dayEndIso(query.to, query.timeZone),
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
	context,
	series = false,
}: {
	label: string;
	value: ReactNode;
	context?: ReactNode;
	series?: boolean;
}): ReactElement => (
	<div className="meter-stat">
		<span className="meter-stat__label">{label}</span>
		<p className="meter-stat__value">
			{value === undefined ? (
				<Skeleton className="meter-stat__value-skeleton" />
			) : series ? (
				<span className="meter-usage__series">
					<span className="meter-usage__swatch" aria-hidden="true" />
					{value}
				</span>
			) : (
				value
			)}
		</p>
		{context === undefined ? null : (
			<p className="meter-stat__context">{context}</p>
		)}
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

export type UsageScope = {
	meterId: string;
	customer: { id: string; label: string | null } | null;
	datesEdited: boolean;
	query: SeriesQuery | null;
	between: string;
};

export type MeterUsagePanelProps = {
	meter: MeterSummary;
	newestEvent: string | null;
	onRecord: (() => void) | null;
	onScope: (scope: UsageScope) => void;
};

export const MeterUsagePanel = ({
	meter,
	newestEvent,
	onRecord,
	onScope,
}: MeterUsagePanelProps): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const defaultZone = handshakeTimeZone(handshake);
	const errorId = useId();
	const [picked, setPicked] = useState<{
		id: string;
		label: string | null;
	} | null>(null);
	const [boxText, setBoxText] = useState<string | null>(null);
	const customer =
		picked !== null && (boxText === null || boxText === picked.label)
			? picked.id
			: null;
	const owner = useCustomer(client, customer ?? "", customer !== null);
	const ownerZone =
		customer === null
			? defaultZone
			: owner.data === undefined
				? null
				: (owner.data.customer.timeZone ?? defaultZone);
	const timeZone = ownerZone ?? defaultZone;
	const fallback = useMemo(
		() => usageWindow(newestEvent, new Date(), timeZone),
		[newestEvent, timeZone],
	);
	const [edited, setEdited] = useState<Period | null>(null);
	const [draft, setDraft] = useState<Period | null>(null);
	const period = edited ?? fallback;
	const verdict = usagePeriodQuery(customer, period.from, period.to, timeZone);
	const periodError =
		verdict.state === "invalid"
			? (verdict.to ?? verdict.from)
			: periodDays(period.from, period.to) > PERIOD_DAYS_MAX
				? PERIOD_TOO_LONG
				: undefined;
	const query = useMemo<SeriesQuery | null>(
		() =>
			periodError === undefined && ownerZone !== null
				? {
						eventName: meter.eventName,
						customer,
						from: period.from,
						to: period.to,
						timeZone: ownerZone,
					}
				: null,
		[periodError, ownerZone, meter.eventName, customer, period.from, period.to],
	);
	const series = useUsageSeries(client, query);
	const billed = useMeterUsage(
		client,
		meter.id,
		verdict.state === "ready" && periodError === undefined && ownerZone !== null
			? verdict.query
			: null,
	);

	const label = figureLabel(meter);
	const neverUsed = newestEvent === null && customer === null;
	const events = series.data?.events;
	const days = useMemo(
		() =>
			events === undefined || query === null
				? undefined
				: dailyUsage(events, meter, query.from, query.to, query.timeZone),
		[events, meter, query],
	);
	const busiest = days === undefined ? undefined : busiestDay(days);
	const charted =
		periodError === undefined &&
		series.error === null &&
		days !== undefined &&
		events !== undefined &&
		events.length > 0;
	const sameYear = period.from.slice(0, 4) === period.to.slice(0, 4);
	const fromLabel = dayLabel(
		period.from,
		sameYear ? "short" : "year",
		timeZone,
	);
	const toLabel = dayLabel(period.to, "year", timeZone);
	const range = `${fromLabel} – ${toLabel}`;
	const between = `between ${fromLabel} and ${toLabel}`;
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
	const setDay = (side: keyof Period, day: string): void => {
		setDraft({ ...boxes, [side]: day });
		if (day !== "") setEdited({ ...period, [side]: day });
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

	const dayCount = periodDays(period.from, period.to);
	const stats =
		customer === null ? (
			<>
				<Stat
					series={charted}
					label={label}
					value={count(
						events === undefined ? undefined : usageFigure(events, meter),
					)}
					context={
						dayCount > 0 ? `${COUNT.format(dayCount)}-day total` : undefined
					}
				/>
				{meter.aggregation === "COUNT" ? null : (
					<Stat
						label="Events"
						value={count(events?.length)}
						context={
							events === undefined || events.length === 0 ? (
								"in selected range"
							) : (
								<Link
									to="/usage-events"
									search={{
										...initialUsageEventsSearch,
										event_name: meter.eventName,
										from: period.from,
										to: period.to,
									}}
									className="meter-stat__link"
								>
									{eventsLink(events.length, series.data?.complete !== false)}
								</Link>
							)
						}
					/>
				)}
				<Stat
					label="Customers"
					value={count(
						events === undefined ? undefined : distinctCustomers(events),
					)}
					context="active in period"
				/>
				<Stat
					label="Busiest day"
					value={
						busiest === undefined
							? undefined
							: busiest === null
								? "—"
								: COUNT.format(busiest.value)
					}
					context={
						busiest === undefined || busiest === null
							? "peak daily volume"
							: dayLabel(busiest.day, "short", timeZone)
					}
				/>
			</>
		) : (
			<>
				<Stat
					series={charted}
					label="Measured"
					value={count(billed.data?.measured)}
					context="raw meter total"
				/>
				<Stat
					label="Credited"
					value={count(billed.data?.credited)}
					context="covered by credits"
				/>
				<Stat
					label="Billable"
					value={count(billed.data?.billable)}
					context="invoiced quantity"
				/>
				<Stat
					label="Events"
					value={count(events?.length)}
					context={
						events === undefined || events.length === 0 ? (
							"in selected range"
						) : (
							<Link
								to="/usage-events"
								search={{
									...initialUsageEventsSearch,
									event_name: meter.eventName,
									customer,
									from: period.from,
									to: period.to,
								}}
								className="meter-stat__link"
							>
								{eventsLink(events.length, series.data?.complete !== false)}
							</Link>
						)
					}
				/>
			</>
		);

	const body =
		periodError !== undefined ? (
			<p className="meter-usage__empty">Invalid dates.</p>
		) : owner.error !== null && customer !== null ? (
			<DomainErrorPanel
				error={owner.error}
				headingLevel={2}
				showBack={false}
				onRetry={() => void owner.refetch()}
			/>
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
								<Plus aria-hidden="true" data-icon="inline-start" />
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
					<UsageChart days={days} label={label} timeZone={timeZone} />
				</div>
			</Suspense>
		);

	const statColumns =
		customer === null && meter.aggregation === "COUNT" ? 3 : 4;

	return (
		<div className="meter-usage-stack">
			{periodError === undefined && !(neverUsed && events?.length === 0) ? (
				<Card className="meter-stats-card" aria-busy={series.isPending}>
					<div className="meter-stats" data-columns={statColumns}>
						{stats}
					</div>
				</Card>
			) : null}
			<Card
				className="domain-card meter-usage"
				aria-busy={series.isFetching || owner.isFetching}
			>
				<div className="meter-usage__head">
					<div className="meter-usage__heading">
						<h2 className="domain-card__title">Usage</h2>
						<p className="meter-usage__caption">
							{label} per day, {range} ({timeZone})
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
									size="icon-xs"
									aria-label="Clear customer filter"
									onClick={clearCustomer}
								>
									<X aria-hidden="true" />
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
				{body}
				{events === undefined ||
				events.length === 0 ||
				series.data?.complete !== false ? null : (
					<p className="domain-related__cap">
						{`Charting the newest ${COUNT.format(SERIES_EVENTS_MAX)} events in this period`}
					</p>
				)}
			</Card>
		</div>
	);
};
