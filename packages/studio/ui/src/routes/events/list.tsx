import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { EventSummary } from "../../../../src/lanes/domain/contract";
import { DeliveryStatusBadge } from "../../components/delivery-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { shortId } from "../../lib/domain-format";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { studioQueryKeys, useEventList, useEventTail } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import { useListHotkeys } from "../use-list-hotkeys";
import { eventQueryFromSearch, objectRoute } from "./search";
import type { EventsSearch } from "./search";

const route = getRouteApi("/events/");

const COUNT = new Intl.NumberFormat();

/**
 * An event's object, shortened for a dense row: a link to its page where
 * `objectRoute` names one, otherwise the bare id, muted, with its type in the
 * title.
 */
const ObjectLink = ({
	objectType,
	objectId,
}: {
	objectType: string | null;
	objectId: string | null;
}): ReactElement => {
	const ref = objectRoute(objectType, objectId);
	if (ref !== null) {
		return (
			<Link
				to={ref.to}
				params={{ id: ref.id }}
				className="domain-row-link"
				title={ref.objectType}
				translate="no"
			>
				{shortId(ref.id)}
			</Link>
		);
	}
	if (objectId === null) return <span className="domain-cell--muted">—</span>;
	return (
		<span
			className="domain-cell--muted"
			title={objectType ?? undefined}
			translate="no"
		>
			{shortId(objectId)}
		</span>
	);
};

const EVENT_COLUMNS: ReadonlyArray<DomainColumn<EventSummary>> = [
	{
		id: "type",
		header: "Event type",
		kind: "id",
		priority: 1,
		cell: (event) => (
			<Link
				to="/events/$id"
				params={{ id: event.id }}
				state={{ from: "list" }}
				className="domain-rows__link domain-cell__lead"
				translate="no"
			>
				{event.type}
			</Link>
		),
	},
	{
		id: "object",
		header: "Object",
		kind: "id",
		priority: 2,
		cell: (event) => (
			<ObjectLink objectType={event.objectType} objectId={event.objectId} />
		),
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 1,
		cell: (event) =>
			event.lastDeliveryStatus === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<DeliveryStatusBadge status={event.lastDeliveryStatus} />
			),
	},
	{
		id: "failed",
		header: "Failed attempts",
		kind: "count",
		priority: 2,
		cell: (event) =>
			event.failedDeliveries > 0 ? (
				<StatusBadge tone="negative">
					{COUNT.format(event.failedDeliveries)}
				</StatusBadge>
			) : (
				<span className="domain-cell--muted">0</span>
			),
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
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.createdAt} />,
	},
];

export const EventsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const queryClient = useQueryClient();
	const [live, setLive] = useState(false);

	const query = useMemo(() => eventQueryFromSearch(search), [search]);
	const list = useEventList(client, query);

	// Only the type filter crosses to the stream: the runtime bus approximates
	// the object ref from the frame's payload rather than the durable id shapes
	// the list filters by, so an object filter would drop live rows the list
	// would keep. An empty box is no filter, not an empty-string one.
	const streamType = (search.type ?? "").trim();
	const streamQuery = useMemo(
		() => ({ type: streamType === "" ? undefined : streamType }),
		[streamType],
	);
	const tail = useEventTail(streamQuery, live);

	const setSearch = (patch: Partial<EventsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A new type re-cuts the pages, so the cursor no longer describes
	// anything: the settled type lands on the first page.
	const box = useSearchTerm(search.type ?? "", (term) =>
		setSearch({ type: term === "" ? undefined : term, ...firstPage }),
	);
	const typeInput = useRef<HTMLInputElement>(null);

	const committed = (search.type ?? "").trim();

	// The object filter names the ref itself, type then id, so a narrow chip
	// cuts the id's tail rather than prose.
	const objectFilterLabel =
		search.objectType !== undefined && search.objectId !== undefined
			? `${search.objectType} ${search.objectId}`
			: search.objectType !== undefined
				? `any ${search.objectType}`
				: (search.objectId ?? null);
	const filters: ListFilter[] = [];
	if (committed !== "")
		filters.push({ kind: "term", label: "type", value: committed });
	if (objectFilterLabel !== null)
		filters.push({ kind: "value", label: "object", value: objectFilterLabel });
	const filtered = emptyFilterCopy("events", filters);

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

	// The live banner is a nudge that the list is stale, not a feed to read
	// into it: refreshing drops the cached pages so the next read carries the
	// new rows, and consumes the nudge that prompted it.
	const refreshList = (): void => {
		void queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.events(client.id, query),
		});
		tail.clear();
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

				<div className="domain-list__tools">
					<div className="domain-list__group">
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
											// The button leaves with the term; the reader keeps typing.
											typeInput.current?.focus();
										}}
									>
										<X aria-hidden="true" />
									</InputGroupButton>
								</InputGroupAddon>
							)}
						</InputGroup>
					</div>
					<LiveControl
						live={live}
						state={tail.state}
						subject="events"
						onToggle={() => setLive((on) => !on)}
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
						<X size={13} aria-hidden="true" />
					</Button>
				</div>
			)}

			{/*
			 * Always mounted, so a screen reader is already listening when the
			 * first new event arrives; a region inserted with its text is often
			 * not announced.
			 */}
			<p className="studio-visually-hidden" role="status">
				{newEventsText}
			</p>
			{newEventsText === null ? null : (
				<div className="domain-live-banner">
					<span>{newEventsText}</span>
					<Button variant="outline" size="sm" onClick={refreshList}>
						Show new events
					</Button>
					<Button variant="ghost" size="sm" onClick={tail.clear}>
						Clear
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
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No events yet"
									body="Events appear here as your app emits them."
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
						noun="Events"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
