import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@senly/ui/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Plus, RefreshCw, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import type { UsageEventSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { useCustomerLabel } from "../../components/customer-cell";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { ALL_METERS, EventNameFilter } from "../../components/meter-picker";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatListDate, orDash, shortId } from "../../lib/domain-format";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useMeterList, useUsageEventList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { meteredValue } from "../meters/usage-series";
import { UsageHead } from "../meters/usage-tabs";
import { useListHotkeys } from "../use-list-hotkeys";
import { dateDraftVerdict, usageEventQueryFromSearch } from "./search";
import type {
	DateBounds,
	DateBoxText,
	DateDraft,
	UsageEventsSearch,
} from "./search";
import { UsageEventRecordSheet } from "./write";

const route = getRouteApi("/usage-events");

const COUNT = new Intl.NumberFormat();

/** The property a meter counts, lifted out of the rest; `property` is null when no meter counts one. */
export const splitMetered = (
	properties: Record<string, string | number>,
	property: string | null,
): { value: number | null; rest: string } => ({
	value: meteredValue(properties, property),
	rest: Object.entries(properties)
		.filter(([key]) => key !== property)
		.map(([key, value]) => `${key}=${String(value)}`)
		.join(", "),
});

/**
 * Each event name's counted property, read from its meter: null for a COUNT meter, which counts the
 * event itself, and absent for a name no meter tracks.
 */
type MeteredBy = ReadonlyMap<string, string | null>;

const usageColumns = (
	meteredBy: MeteredBy,
): ReadonlyArray<DomainColumn<UsageEventSummary>> => [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		title: (event) =>
			[event.customerName, event.externalCustomerId]
				.filter((part) => part !== null)
				.join(" · "),
		cell: (event) => (
			<>
				{event.customerId === null ? (
					<span translate="no">{event.externalCustomerId}</span>
				) : (
					<Link
						to="/customers/$id"
						params={{ id: event.customerId }}
						className="domain-rows__link"
					>
						{event.customerName ?? shortId(event.customerId)}
					</Link>
				)}
				{event.customerId === null ? null : (
					<span className="domain-note domain-cell--mono" translate="no">
						{event.externalCustomerId}
					</span>
				)}
			</>
		),
	},
	{
		id: "eventName",
		header: "Event name",
		kind: "id",
		priority: 2,
		cell: (event) => <span translate="no">{event.eventName}</span>,
	},
	{
		id: "metered",
		header: "Metered value",
		kind: "count",
		priority: 1,
		title: (event) => {
			const property = meteredBy.get(event.eventName);
			return property === undefined
				? undefined
				: property === null
					? "Counted once"
					: property;
		},
		cell: (event) => {
			const property = meteredBy.get(event.eventName);
			const value =
				property === null
					? 1
					: meteredValue(event.properties, property ?? null);
			return value === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				COUNT.format(value)
			);
		},
	},
	{
		id: "properties",
		header: "Properties",
		kind: "text",
		priority: 3,
		title: (event) =>
			splitMetered(event.properties, meteredBy.get(event.eventName) ?? null)
				.rest || undefined,
		cell: (event) => (
			<span className="domain-cell__clip" translate="no">
				{orDash(
					splitMetered(event.properties, meteredBy.get(event.eventName) ?? null)
						.rest,
				)}
			</span>
		),
	},
	{
		id: "timestamp",
		header: "Timestamp",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.timestamp} />,
	},
	{
		id: "id",
		header: "ID",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		title: (event) => event.id,
		cell: (event) => <span translate="no">{shortId(event.id)}</span>,
	},
];

/** A usage event has no page of its own, so this link is the row's one `domain-rows__link`. */
export const UsageEventCustomer = ({
	event,
}: {
	event: UsageEventSummary;
}): ReactElement =>
	event.customerId === null ? (
		<span className="domain-cell--muted">—</span>
	) : (
		<Link
			to="/customers/$id"
			params={{ id: event.customerId }}
			className="domain-rows__link"
			title={event.customerName ?? event.customerId}
		>
			{event.customerName === null ? (
				<span translate="no">{shortId(event.customerId)}</span>
			) : (
				<span className="domain-cell__clip">{event.customerName}</span>
			)}
		</Link>
	);

const draftOf = (bounds: DateBounds): DateDraft => ({
	from: bounds.from ?? "",
	to: bounds.to ?? "",
});

/**
 * The URL gets only a finished, ordered pair, so its echo never lands on a half-typed year.
 * The boxes take the URL's pair when it changes from elsewhere: Clear filters, Back, a pasted link.
 */
const useDateDraft = (
	url: DateBounds,
	send: (bounds: DateBounds) => void,
): {
	draft: DateDraft;
	toError: string | undefined;
	edit: (side: keyof DateDraft, text: DateBoxText) => void;
} => {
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
	const edit = (side: keyof DateDraft, text: DateBoxText): void => {
		const next = { ...draft, [side]: text };
		setDraft(next);
		const verdict = dateDraftVerdict(next, url);
		if (verdict.send === null) return;
		setExpected(verdict.send);
		send(verdict.send);
	};
	return { draft, toError: dateDraftVerdict(draft, url).toError, edit };
};

/** A date box has no placeholder, so the label sits in the addon; errors sit under the toolbar so the row never shifts. */
export const DateFilter = ({
	label,
	text,
	errorId,
	onText,
}: {
	label: string;
	text: DateBoxText;
	errorId?: string;
	onText: (text: DateBoxText) => void;
}): ReactElement => (
	<InputGroup className="usage-date-filter">
		<InputGroupInput
			type="date"
			// A partly filled box already reads as ""; writing "" to it again is a
			// no-op, so the reader's partial entry survives.
			value={text ?? ""}
			aria-label={`${label} date`}
			aria-invalid={errorId === undefined ? undefined : true}
			aria-describedby={errorId}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onText(
					event.target.value === "" && event.target.validity.badInput
						? null
						: event.target.value,
				)
			}
		/>
		<InputGroupAddon>
			<InputGroupText>{label}</InputGroupText>
		</InputGroupAddon>
	</InputGroup>
);

/** Read as local midnight, not UTC, so a zone west of UTC does not print the day before. */
const boundLabel = (day: string): string => formatListDate(`${day}T00:00:00`);

export const UsageEventsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [recording, setRecording] = useState(false);
	const customerLabel = useCustomerLabel(search.customer);

	const query = useMemo(() => usageEventQueryFromSearch(search), [search]);
	const list = useUsageEventList(client, query);
	// The same cache entry the event name filter reads.
	const meters = useMeterList(client, ALL_METERS).data?.data;
	const columns = useMemo(
		() =>
			usageColumns(
				new Map(
					(meters ?? []).map((meter) => [
						meter.eventName,
						meter.aggregation === "COUNT" ? null : meter.aggregationProperty,
					]),
				),
			),
		[meters],
	);

	const setSearch = (patch: Partial<UsageEventsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const toErrorId = useId();
	const dates = useDateDraft({ from: search.from, to: search.to }, (bounds) =>
		setSearch({ ...bounds, ...firstPage }),
	);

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
	// No search box, so no `/` key.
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

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<UsageHead view="events" />
				</div>

				<div className="domain-list__tools">
					<div className="domain-list__group">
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
						{search.customer === undefined ? null : (
							<Button
								variant="ghost"
								size="icon"
								aria-label="Clear customer filter"
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X size={14} aria-hidden="true" />
							</Button>
						)}
					</div>
					<EventNameFilter
						value={search.event_name}
						onValueChange={(event_name) =>
							setSearch({ event_name, ...firstPage })
						}
					/>
					<DateFilter
						label="From"
						text={dates.draft.from}
						onText={(text) => dates.edit("from", text)}
					/>
					<div className="domain-list__group">
						<DateFilter
							label="To"
							text={dates.draft.to}
							errorId={dates.toError === undefined ? undefined : toErrorId}
							onText={(text) => dates.edit("to", text)}
						/>
						<Button
							variant="ghost"
							size="icon"
							className="domain-list__refresh"
							aria-label="Refresh"
							data-busy={list.isFetching}
							onClick={() => {
								void list.refetch();
							}}
						>
							<RefreshCw size={14} aria-hidden="true" />
						</Button>
					</div>
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Record usage", READ_ONLY_REASON)
								: "Record usage"
						}
						onClick={() => setRecording(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Record usage
					</Button>
				</div>
			</div>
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
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filteredEmpty === null ? (
								<DomainEmpty
									title="No usage events yet"
									body="Recorded events list here, newest first, with their customer and properties."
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
						noun="Usage events"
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
