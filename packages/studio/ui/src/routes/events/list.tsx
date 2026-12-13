import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, X, Zap } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { EventListRow } from "../../../../src/lanes/domain/contract";
import { EmptyCell, LinkedRecordCell } from "../../components/cells";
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
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { shortId } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	studioQueryKeys,
	useEventList,
	useEventTail,
	useListTotal,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import { useListHotkeys } from "../use-list-hotkeys";
import { EventPayload } from "./expanded";
import { eventQueryFromSearch, objectRoute } from "./search";
import type { EventsSearch } from "./search";

const route = getRouteApi("/events/");

const COUNT = new Intl.NumberFormat();

const EventObjectCell = ({ event }: { event: EventListRow }): ReactElement => {
	if (event.objectId === null) return <EmptyCell />;
	const ref = objectRoute(event.objectType, event.objectId);
	const text = `${event.objectType ?? "object"} ${event.objectLabel ?? shortId(event.objectId)}`;
	if (ref === null) {
		return (
			<span className="domain-cell__clip" title={event.objectId} translate="no">
				{text}
			</span>
		);
	}
	return (
		<Link
			to={ref.to}
			params={{ id: ref.id }}
			className="domain-row-link"
			title={ref.id}
			translate="no"
		>
			<span className="domain-cell__clip">{text}</span>
		</Link>
	);
};

const DeliveriesCell = ({ event }: { event: EventListRow }): ReactElement => {
	if (event.deliveryCount === 0) {
		return <span className="domain-cell--muted">No endpoints</span>;
	}
	const tone: StatusTone =
		event.failedDeliveries > 0
			? "negative"
			: event.successfulDeliveries === event.deliveryCount
				? "positive"
				: "info";
	return (
		<StatusBadge
			tone={tone}
			title={
				event.failedDeliveries > 0
					? `${event.failedDeliveries} failed`
					: undefined
			}
		>
			{`${event.successfulDeliveries}/${event.deliveryCount} delivered`}
		</StatusBadge>
	);
};

const CausedByCell = ({ event }: { event: EventListRow }): ReactElement => {
	const { causedBy } = event;
	if (causedBy.kind === "api") {
		const text = [causedBy.method, causedBy.route]
			.filter((part) => part !== null)
			.join(" ");
		return text === "" ? (
			<span>API request</span>
		) : (
			<span
				className="domain-cell__clip"
				title={causedBy.requestId ?? text}
				translate="no"
			>
				{text}
			</span>
		);
	}
	return (
		<span className="domain-cell--muted">
			{causedBy.kind === "test_clock" ? "Test clock advance" : "System"}
		</span>
	);
};

const EVENT_COLUMNS: ReadonlyArray<DomainColumn<EventListRow>> = [
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		sortable: true,
		cell: (event) => <StreamTimeCell iso={event.createdAt} />,
	},
	{
		id: "type",
		header: "Event type",
		kind: "id",
		priority: 1,
		required: true,
		title: (event) => event.type,
		cell: (event) => (
			<Link
				to="/events/$id"
				params={{ id: event.id }}
				state={{ from: "list" }}
				className="domain-rows__link domain-cell__lead domain-cell__clip"
				translate="no"
			>
				{event.type}
			</Link>
		),
	},
	{
		id: "object",
		header: "Object",
		kind: "text",
		priority: 2,
		cell: (event) => <EventObjectCell event={event} />,
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (event) => (
			<LinkedRecordCell
				link={{ to: "/customers/$id", params: { id: event.customerId ?? "" } }}
				id={event.customerId}
				label={event.customerName}
			/>
		),
	},
	{
		id: "deliveries",
		header: "Deliveries",
		kind: "status",
		priority: 1,
		cell: (event) => <DeliveriesCell event={event} />,
	},
	{
		id: "causedBy",
		header: "Caused by",
		kind: "text",
		priority: 3,
		cell: (event) => <CausedByCell event={event} />,
	},
	idColumn((event) => event.id),
];

export const EventsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const queryClient = useQueryClient();
	const [live, setLive] = useState(false);

	const query = useMemo(() => eventQueryFromSearch(search), [search]);
	const list = useEventList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const streamType = (search.type ?? "").trim();
	const streamQuery = useMemo(
		() => ({ type: streamType === "" ? undefined : streamType }),
		[streamType],
	);
	const tail = useEventTail(streamQuery, live);

	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
	const toggleExpanded = (row: EventListRow): void => {
		setExpanded((current) => {
			const next = new Set(current);
			if (!next.delete(row.id)) next.add(row.id);
			return next;
		});
	};
	const setSearch = (patch: Partial<EventsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("events", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const box = useSearchTerm(search.type ?? "", (term) =>
		setSearch({ type: term === "" ? undefined : term, ...firstPage }),
	);
	const typeInput = useRef<HTMLInputElement>(null);

	const committed = (search.type ?? "").trim();

	const objectFilterLabel =
		search.objectType !== undefined && search.objectId !== undefined
			? `${search.objectType} ${search.objectId}`
			: search.objectType !== undefined
				? `any ${search.objectType}`
				: (search.objectId ?? null);
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (committed !== "")
		filters.push({ kind: "term", label: "type", value: committed });
	if (objectFilterLabel !== null)
		filters.push({ kind: "value", label: "object", value: objectFilterLabel });
	const filtered = emptyFilterCopy("events", filters);
	const total = useListTotal(client, "events", filtered === null);

	const clearObjectFilter = (): void => {
		setSearch({
			objectType: undefined,
			objectId: undefined,
			...firstPage,
		});
	};

	const clearFilters = (): void => {
		box.clear();
		clearObjectFilter();
	};

	const closeNewEvents = (): void => {
		tail.clear();
		typeInput.current?.focus();
	};

	const refreshList = (): void => {
		void queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.events(client.id, query),
		});
		closeNewEvents();
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const newEventsText =
		tail.events.length === 0
			? null
			: tail.events.length === 1
				? "1 new event"
				: `${COUNT.format(tail.events.length)} new events`;
	const rowsRef = useListHotkeys({
		resource: "events",
		search: { ref: typeInput, label: "Filter events by type" },
		hasRows: list.error === null && rows.length > 0,
	});

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Events</h1>
				</div>
				<div className="domain-list__primary">
					<LiveControl
						variant="default"
						live={live}
						state={tail.state}
						subject="events"
						onToggle={() => setLive((on) => !on)}
					/>
				</div>
			</div>

			<DataTableToolbar
				search={
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={typeInput}
							value={box.term}
							placeholder="Filter by event type"
							aria-label="Filter events by type"
							autoComplete="off"
							spellCheck={false}
							onChange={(event) => box.change(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") box.submit();
							}}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{box.term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear type filter"
									onClick={() => {
										box.clear();
										typeInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
				}
				filters={null}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh events"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={EVENT_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

			{objectFilterLabel === null ? null : (
				<div className="domain-chip-group domain-chip-group--filter">
					<Badge
						variant="outline"
						className="domain-chip"
						title={`Filtered to ${objectFilterLabel}`}
					>
						<span className="domain-chip__value" translate="no">
							{objectFilterLabel}
						</span>
					</Badge>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="Clear object filter"
						onClick={clearObjectFilter}
					>
						<X aria-hidden="true" />
					</Button>
				</div>
			)}

			<p className="studio-visually-hidden" role="status">
				{newEventsText}
			</p>
			{newEventsText === null ? null : (
				<div className="domain-live-banner">
					<span>{newEventsText}</span>
					<Button variant="outline" size="sm" onClick={refreshList}>
						Show new events
					</Button>
					<Button variant="ghost" size="sm" onClick={closeNewEvents}>
						Dismiss new events
					</Button>
				</div>
			)}

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Events"
						columns={EVENT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(event) => ({
							open: (
								<Link
									to="/events/$id"
									params={{ id: event.id }}
									state={{ from: "list" }}
								/>
							),
							table: "events",
						})}
						expandedRow={{
							isExpanded: (row) => expanded.has(row.id),
							onToggle: toggleExpanded,
							toggleLabel: (row) =>
								`${expanded.has(row.id) ? "Hide" : "Show"} payload of ${row.type}`,
							render: (row) => <EventPayload id={row.id} />,
						}}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Zap />}
									title="No events yet"
									body="Events appear here as the app emits them."
								/>
							) : (
								<DomainEmpty
									title={filtered.title}
									body={filtered.body}
									action={
										<Button variant="outline" size="sm" onClick={clearFilters}>
											{filtered.action}
										</Button>
									}
								/>
							)
						}
					/>
					<DomainPager
						pager={pager}
						limit={search.limit}
						total={filtered === null ? total : undefined}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
