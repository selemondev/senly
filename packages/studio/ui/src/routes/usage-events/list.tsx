import { Button } from "@senly/ui/react/button";
import { DateTimePicker } from "@senly/ui/react/date-time-picker";
import { getRouteApi } from "@tanstack/react-router";
import { Gauge, Plus, RefreshCw } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { ReactElement } from "react";

import type {
	UsageEventRow,
	UsageEventStatus,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { CellValueView } from "../../components/cell-value";
import { EmptyCell, IdCell, LinkedRecordCell } from "../../components/cells";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import {
	orderParam,
	SORT_ORDER_DEFAULT,
} from "../../components/data-table/search-fields";
import { SortMenu } from "../../components/data-table/sort-menu";
import type { SortState } from "../../components/data-table/sort-menu";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { ALL_METERS, EventNameFilter } from "../../components/meter-picker";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatListDate, handshakeTimeZone } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useCustomer,
	useListTotal,
	useMeterList,
	useUsageEventList,
} from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import "../../components/cell-value.css";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import { meteredValue, uniqueValue } from "../meters/usage-series";
import { UsageHead } from "../meters/usage-tabs";
import { useListHotkeys } from "../use-list-hotkeys";
import { dateDraftVerdict, usageEventQueryFromSearch } from "./search";
import type { DateBounds, DateDraft, UsageEventsSearch } from "./search";
import { UsageEventRecordSheet } from "./write";

const route = getRouteApi("/usage-events");

const COUNT = new Intl.NumberFormat();

const LIVE_POLL_MS = 3_000;

export type MeteredSplit = { value: number | null; rest: string };

export const splitMetered = (
	properties: Record<string, string | number>,
	property: string | null,
): MeteredSplit => ({
	value: meteredValue(properties, property),
	rest: Object.entries(properties)
		.filter(([key]) => key !== property)
		.map(([key, value]) => `${key}=${String(value)}`)
		.join(", "),
});

type MeteredBy = ReadonlyMap<
	string,
	{ property: string | null; unique: boolean }
>;

const meteredText = (
	properties: UsageEventRow["properties"],
	metered: { property: string | null; unique: boolean } | undefined,
): string | null => {
	if (metered === undefined) return null;
	if (metered.property === null) return COUNT.format(1);
	if (metered.unique) return uniqueValue(properties, metered.property);
	const value = meteredValue(properties, metered.property);
	return value === null ? null : COUNT.format(value);
};

const STATUS_NOTES: Record<
	UsageEventStatus,
	{ label: string; tone: StatusTone; note: string }
> = {
	accepted: {
		label: "Accepted",
		tone: "positive",
		note: "A meter accepts this event and counts it",
	},
	canceled: {
		label: "Canceled",
		tone: "neutral",
		note: "The event was canceled and no meter counts it",
	},
	no_meter: {
		label: "No matching meter",
		tone: "negative",
		note: "No meter matches this event name and these properties",
	},
	unknown_customer: {
		label: "Unknown customer",
		tone: "warning",
		note: "The customer on this event no longer exists",
	},
};

const usageColumns = (
	meteredBy: MeteredBy,
): ReadonlyArray<DomainColumn<UsageEventRow>> => [
	{
		id: "timestamp",
		header: "Timestamp",
		kind: "datetime",
		priority: 1,
		required: true,
		cell: (event) => <StreamTimeCell iso={event.timestamp} />,
	},
	{
		id: "eventName",
		header: "Event name",
		kind: "id",
		priority: 2,
		cell: (event) => <IdCell value={event.eventName} subject="event name" />,
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (event) => (
			<StatusBadge
				tone={STATUS_NOTES[event.status].tone}
				title={STATUS_NOTES[event.status].note}
			>
				{STATUS_NOTES[event.status].label}
			</StatusBadge>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		title: (event) => event.customerName ?? event.externalCustomerId,
		cell: (event) =>
			event.customerId === null ? (
				<LinkedRecordCell
					link={{ to: "/customers" }}
					id={event.externalCustomerId}
					deleted
				/>
			) : (
				<CustomerCell id={event.customerId} name={event.customerName} />
			),
	},
	{
		id: "meter",
		header: "Meter",
		kind: "text",
		priority: 2,
		title: (event) => event.meters.map((meter) => meter.name).join(", "),
		cell: (event) => {
			const [first] = event.meters;
			if (first === undefined) return <EmptyCell />;
			return (
				<>
					<LinkedRecordCell
						link={{ to: "/meters/$id", params: { id: first.id } }}
						id={first.id}
						label={first.name}
					/>
					{event.meters.length > 1 ? (
						<span className="domain-note">{` +${event.meters.length - 1}`}</span>
					) : null}
				</>
			);
		},
	},
	{
		id: "metered",
		header: "Metered value",
		kind: "count",
		priority: 1,
		title: (event) => {
			const metered = meteredBy.get(event.eventName);
			return metered === undefined
				? undefined
				: metered.property === null
					? "Counted once"
					: metered.property;
		},
		cell: (event) => {
			const value = meteredText(
				event.properties,
				meteredBy.get(event.eventName),
			);
			return value === null ? <EmptyCell /> : value;
		},
	},
	{
		id: "properties",
		header: "Properties",
		kind: "text",
		priority: 3,
		title: (event) =>
			splitMetered(
				event.properties,
				meteredBy.get(event.eventName)?.property ?? null,
			).rest || undefined,
		cell: (event) => {
			const property = meteredBy.get(event.eventName)?.property ?? null;
			const rest = Object.fromEntries(
				Object.entries(event.properties).filter(([key]) => key !== property),
			);
			return Object.keys(rest).length === 0 ? (
				<EmptyCell />
			) : (
				<CellValueView value={rest} dataType={null} />
			);
		},
	},
	{
		id: "idempotencyKey",
		header: "Event ID",
		kind: "id",
		priority: 3,
		cell: (event) => <IdCell value={event.idempotencyKey} subject="event ID" />,
	},
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (event) => <StreamTimeCell iso={event.createdAt} />,
	},
	{
		id: "externalCustomerId",
		header: "Customer external ID",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (event) => (
			<IdCell value={event.externalCustomerId} subject="customer external ID" />
		),
	},
	{ ...idColumn((event) => event.id), hiddenByDefault: true },
];

const draftOf = (bounds: DateBounds): DateDraft => ({
	from: bounds.from ?? "",
	to: bounds.to ?? "",
});

type DateDraftState = {
	draft: DateDraft;
	toError: string | undefined;
	edit: (side: keyof DateDraft, day: string) => void;
};

const useDateDraft = (
	url: DateBounds,
	send: (bounds: DateBounds) => void,
): DateDraftState => {
	const [draft, setDraft] = useState(() => draftOf(url));
	const [seen, setSeen] = useState(url);
	const [expected, setExpected] = useState(url);
	if (seen.from !== url.from || seen.to !== url.to) {
		setSeen(url);
		if (expected.from !== url.from || expected.to !== url.to) {
			setExpected(url);
			setDraft(draftOf(url));
		}
	}
	const edit = (side: keyof DateDraft, day: string): void => {
		const next = { ...draft, [side]: day };
		setDraft(next);
		const verdict = dateDraftVerdict(next, url);
		if (verdict.send === null) return;
		setExpected(verdict.send);
		send(verdict.send);
	};
	return { draft, toError: dateDraftVerdict(draft, url).toError, edit };
};

export const DateFilter = ({
	label,
	text,
	min,
	max,
	errorId,
	onText,
}: {
	label: string;
	text: string;
	min?: string;
	max?: string;
	errorId?: string;
	onText: (text: string) => void;
}): ReactElement => (
	<DateTimePicker
		mode="date"
		className="usage-date-filter"
		value={text}
		min={min}
		max={max}
		clearable
		placeholder={`${label} date`}
		aria-label={text ? `${label} date, ${boundLabel(text)}` : `${label} date`}
		invalid={errorId !== undefined}
		aria-describedby={errorId}
		onValueChange={onText}
	/>
);

const boundLabel = (day: string): string => formatListDate(`${day}T00:00:00`);

export const UsageEventsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [recording, setRecording] = useState(false);
	const customerLabel = useCustomerLabel(search.customer);

	const defaultZone = handshakeTimeZone(handshake);
	const owner = useCustomer(
		client,
		search.customer ?? "",
		search.customer !== undefined,
	);
	const timeZone =
		search.customer === undefined || owner.error !== null
			? defaultZone
			: owner.data === undefined
				? null
				: (owner.data.customer.timeZone ?? defaultZone);
	const query = useMemo(
		() => usageEventQueryFromSearch(search, timeZone ?? defaultZone),
		[search, timeZone, defaultZone],
	);
	const list = useUsageEventList(
		client,
		query,
		timeZone !== null || (search.from === undefined && search.to === undefined),
	);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const [live, setLive] = useState(false);
	const onFirstPage =
		search.starting_after === undefined && search.ending_before === undefined;
	const refetch = list.refetch;
	useEffect(() => {
		if (!live || !onFirstPage) return;
		const timer = window.setInterval(() => {
			void refetch();
		}, LIVE_POLL_MS);
		return () => window.clearInterval(timer);
	}, [live, onFirstPage, refetch]);
	const meters = useMeterList(client, ALL_METERS).data?.data;
	const columns = useMemo(
		() =>
			usageColumns(
				new Map(
					(meters ?? []).map((meter) => [
						meter.eventName,
						{
							property:
								meter.aggregation === "COUNT"
									? null
									: meter.aggregationProperty,
							unique: meter.aggregation === "UNIQUE_COUNT",
						},
					]),
				),
			),
		[meters],
	);

	const setSearch = (patch: Partial<UsageEventsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"usage-events",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const toErrorId = useId();
	const dates = useDateDraft({ from: search.from, to: search.to }, (bounds) =>
		setSearch({ ...bounds, ...firstPage }),
	);

	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const clearFilters = (): void => {
		setSearch({
			customer: undefined,
			event_name: undefined,
			from: undefined,
			to: undefined,
			...firstPage,
		});
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "usage_events",
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Record usage", run: () => setRecording(true) },
	});
	const filters: ListFilter[] = [];
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	if (search.event_name !== undefined) {
		filters.push({
			kind: "term",
			label: "event name",
			value: search.event_name,
		});
	}
	if (search.from !== undefined) {
		filters.push({
			kind: "value",
			label: "from",
			value: boundLabel(search.from),
		});
	}
	if (search.to !== undefined) {
		filters.push({ kind: "value", label: "to", value: boundLabel(search.to) });
	}
	const filteredEmpty = emptyFilterCopy("usage events", filters);
	const total = useListTotal(client, "usage_events", filteredEmpty === null);

	return (
		<div className="domain-list">
			<div className="usage-events__head">
				<UsageHead view="events" />
				<LiveControl
					compact
					variant="default"
					live={live && onFirstPage}
					state="open"
					subject="usage events"
					onToggle={() => {
						if (!onFirstPage) {
							setSearch(firstPage);
							setLive(true);
							return;
						}
						setLive((on) => !on);
					}}
				/>
				<Button
					disabled={handshake.readOnly}
					focusableWhenDisabled
					aria-label={
						handshake.readOnly
							? disabledActionLabel("Record usage", READ_ONLY_REASON)
							: "Record usage"
					}
					onClick={() => setRecording(true)}
				>
					<Plus aria-hidden="true" data-icon="inline-start" />
					Record usage
				</Button>
			</div>

			<DataTableToolbar
				filters={
					<div className="usage-events__filters">
						<CustomerSelect
							name="customer"
							label="Filter by customer"
							placeholder="Filter by customer"
							className="invoice-customer-filter"
							value={search.customer ?? null}
							invalid={false}
							disabled={false}
							onValueChange={(customer) =>
								setSearch({ customer: customer ?? undefined, ...firstPage })
							}
						/>
						<EventNameFilter
							value={search.event_name}
							onValueChange={(event_name) =>
								setSearch({ event_name, ...firstPage })
							}
						/>
						<DateFilter
							label="From"
							text={dates.draft.from}
							max={dates.draft.to || undefined}
							onText={(text) => dates.edit("from", text)}
						/>
						<DateFilter
							label="To"
							text={dates.draft.to}
							min={dates.draft.from || undefined}
							errorId={dates.toError === undefined ? undefined : toErrorId}
							onText={(text) => dates.edit("to", text)}
						/>
					</div>
				}
				filtered={filteredEmpty !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh usage events"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={columns}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>
			{(dates.draft.from === "" && dates.draft.to === "") ||
			timeZone === null ? null : (
				<p className="meter-usage__caption">
					Dates in <span translate="no">{timeZone}</span>
				</p>
			)}
			{dates.toError === undefined ? null : (
				<p id={toErrorId} className="usage-date-error">
					{dates.toError}
				</p>
			)}

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filteredEmpty === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Usage events"
						columns={columns}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={() => ({ table: "usage_events" })}
						empty={
							filteredEmpty === null ? (
								<DomainEmpty
									icon={<Gauge />}
									title="No usage events yet"
									body="Recorded events list here, newest first, with their customer and properties."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setRecording(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												Record usage
											</Button>
										)
									}
								/>
							) : (
								<DomainEmpty
									title={filteredEmpty.title}
									body={filteredEmpty.body}
									action={
										<Button variant="outline" size="sm" onClick={clearFilters}>
											{filteredEmpty.action}
										</Button>
									}
								/>
							)
						}
					/>

					<DomainPager
						pager={pager}
						limit={search.limit}
						total={filteredEmpty === null ? total : undefined}
						pending={list.isPending}
						onPage={setSearch}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}

			<UsageEventRecordSheet open={recording} onOpenChange={setRecording} />
		</div>
	);
};
