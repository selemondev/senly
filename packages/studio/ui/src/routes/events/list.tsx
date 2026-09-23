import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, Search, X } from "lucide-react";
import { debounce, defaultRateLimit, parseAsString, useQueryState } from "nuqs";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { formatDate, shortId } from "../../lib/domain-format";
import { studioQueryKeys, useEventList, useEventTail } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import {
	eventQueryFromSearch,
	PAGE_SIZES,
	paymentIntentIdOfObjectRef,
} from "./search";
import type { EventsSearch } from "./search";

const route = getRouteApi("/events/");

const SKELETON_ROWS = 8;
const COUNT = new Intl.NumberFormat();

/**
 * The columns are the event's own fields in the order a reader scans them:
 * which event, what kind, what it happened to, how its webhook attempts
 * landed, and when. The counters count attempts, not delivery rows: one
 * delivery retried five times is five attempts.
 */
const HEADERS = ["Event", "Type", "Object", "Attempts", "Created"];

/** The object ref a runtime frame carries, read defensively from its payload. */
const objectRefOf = (
	data: unknown,
): { objectType: string | null; objectId: string | null } => {
	const api = (
		data as { apiEvent?: { objectType?: unknown; objectId?: unknown } } | null
	)?.apiEvent;
	return {
		objectType: typeof api?.objectType === "string" ? api.objectType : null,
		objectId: typeof api?.objectId === "string" ? api.objectId : null,
	};
};

/** A runtime frame's epoch-ms stamp as a wall-clock time. */
const frameTime = (timestamp: number): string =>
	new Date(timestamp).toLocaleTimeString();

/**
 * The object cell's body: the type, then the id shortened for a dense row
 * (whole in the title). A payment intent's id is its public `pi_…` handle and
 * a real link to its page; every other object stays plain text.
 */
const ObjectRef = ({
	objectType,
	objectId,
}: {
	objectType: string | null;
	objectId: string | null;
}): ReactElement => {
	if (objectType === null || objectId === null) return <>—</>;
	const intentId = paymentIntentIdOfObjectRef(objectType, objectId);
	if (intentId === null) {
		return (
			<span className="events-object" title={`${objectType} ${objectId}`}>
				{objectType}{" "}
				<span className="events-object__id" translate="no">
					{shortId(objectId)}
				</span>
			</span>
		);
	}
	return (
		<Link
			to="/payment-intents/$id"
			params={{ id: intentId }}
			className="domain-row-link"
			title={intentId}
			aria-label={`Open payment intent ${intentId}`}
		>
			<span className="domain-row-link__id" translate="no">
				{shortId(intentId)}
			</span>
		</Link>
	);
};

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

	// nuqs owns the type box: the state updates on every keystroke while the
	// URL write — and the request behind it — waits for a pause. Clearing is a
	// decision, not typing, so it skips the debounce. See `customers/list.tsx`
	// for the full rationale.
	const [term, setTerm] = useQueryState(
		"type",
		parseAsString.withDefault("").withOptions({
			history: "replace",
			limitUrlUpdates: debounce(250),
			clearOnDefault: true,
		}),
	);
	const typeInput = useRef<HTMLInputElement>(null);

	const committed = (search.type ?? "").trim();
	const hasObjectFilter =
		search.objectType !== undefined || search.objectId !== undefined;
	const hasFilters = committed !== "" || hasObjectFilter;

	// The filter chip and the empty state both name what is being filtered —
	// the object ref itself, type then id, so a narrow chip cuts the id's tail
	// rather than prose; each empty title is its own full sentence rather than
	// stitched fragments.
	const objectFilterLabel =
		search.objectType !== undefined && search.objectId !== undefined
			? `${search.objectType} ${search.objectId}`
			: search.objectType !== undefined
				? `any ${search.objectType}`
				: (search.objectId ?? null);
	const emptyTitle =
		committed !== "" && objectFilterLabel !== null
			? `No ${committed} events for ${objectFilterLabel}`
			: committed !== ""
				? `No ${committed} events`
				: objectFilterLabel !== null
					? `No events for ${objectFilterLabel}`
					: "No events yet";

	const setSearch = (patch: Partial<EventsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A new filter re-cuts the pages, so the cursor and its trail no longer
	// describe anything — reset the pager alongside the term.
	const resetPager = (): void => {
		if (
			search.starting_after === undefined &&
			search.ending_before === undefined &&
			search.trail.length === 0
		) {
			return;
		}
		setSearch({
			starting_after: undefined,
			ending_before: undefined,
			trail: [],
		});
	};

	const changeType = (value: string): void => {
		resetPager();
		void setTerm(value);
	};

	const clearType = (): void => {
		resetPager();
		void setTerm("", { limitUrlUpdates: defaultRateLimit });
	};

	const clearObjectFilter = (): void => {
		setSearch({
			objectType: undefined,
			objectId: undefined,
			starting_after: undefined,
			ending_before: undefined,
			trail: [],
		});
	};

	const clearFilters = (): void => {
		clearObjectFilter();
		void setTerm("", { limitUrlUpdates: defaultRateLimit });
	};

	// The live strip is a nudge that the list is stale, not a feed to read
	// into it: refreshing drops the cached pages so the next read carries the
	// new rows, and consumes the nudge that prompted it.
	const refreshList = (): void => {
		void queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.events(client.id, query),
		});
		tail.clear();
	};

	const rows = list.data?.data ?? [];
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;
	const last = rows[rows.length - 1];

	const page = search.trail.length + (canNewer ? 1 : 0);
	const from = page * search.limit + 1;
	const to = page * search.limit + rows.length;

	const openEvent = (id: string): void => {
		// `state.from` marks this as a list view's navigation, so the detail's
		// back control can return through history — restoring the exact
		// filters and page the reader left — instead of the newest default
		// page a fresh link produces.
		void navigate({
			to: "/events/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Events</h1>

				<div className="domain-list__tools">
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={typeInput}
							value={term}
							placeholder="Filter by event type"
							aria-label="Filter events by type"
							autoComplete="off"
							spellCheck={false}
							onChange={(event) => changeType(event.target.value)}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear type filter"
									onClick={() => {
										clearType();
										// The button leaves with the term; the reader keeps typing.
										typeInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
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

			<Card className="domain-card">
				<div className="events-live__bar">
					<LiveControl
						live={live}
						state={tail.state}
						subject="events"
						onToggle={() => setLive((on) => !on)}
					/>
					{tail.events.length === 0 ? null : (
						<div className="events-live__actions">
							<Button variant="outline" size="sm" onClick={refreshList}>
								Show new events
							</Button>
							<Button variant="ghost" size="sm" onClick={tail.clear}>
								Clear
							</Button>
						</div>
					)}
				</div>
				{tail.events.length === 0 ? (
					<p className="domain-panel__empty">
						{live
							? "Watching for new events as they happen."
							: "Watch live events to see new ones arrive without refreshing."}
					</p>
				) : (
					<ul className="events-live__feed">
						{[...tail.events].reverse().map((frame) => {
							const { objectType, objectId } = objectRefOf(frame.data);
							return (
								<li key={frame.id} className="events-live__frame">
									<span>{frame.type}</span>
									<span aria-hidden="true">·</span>
									<span className="domain-cell--muted">
										<ObjectRef objectType={objectType} objectId={objectId} />
									</span>
									<span aria-hidden="true">·</span>
									<span className="domain-detail__stamp">
										{frameTime(frame.timestamp)}
									</span>
								</li>
							);
						})}
					</ul>
				)}
			</Card>

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{!hasFilters ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<div className="domain-rows" data-busy={list.isFetching}>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead
											key={header}
											className={
												header === "Attempts"
													? "domain-cell--amount"
													: undefined
											}
										>
											{header}
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											{HEADERS.map((header) => (
												<TableCell key={header}>
													<Skeleton className="domain-line" />
												</TableCell>
											))}
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length}>
											<div className="domain-empty">
												<p className="domain-empty__title">{emptyTitle}</p>
												<p className="domain-empty__body">
													{hasFilters
														? "Matching events appear here as your app emits them."
														: "Events appear here as your app emits them."}
												</p>
												{!hasFilters ? null : (
													<Button
														variant="outline"
														size="sm"
														onClick={clearFilters}
													>
														Clear filters
													</Button>
												)}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((event) => (
										<TableRow
											key={event.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the event for the pointer; the id
											// is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link. A
											// click on a link inside the row belongs to that link.
											onClick={(clickEvent) => {
												if (
													clickEvent.target instanceof Element &&
													clickEvent.target.closest("a") !== null
												)
													return;
												openEvent(event.id);
											}}
										>
											<TableCell
												className="domain-rows__id"
												title={event.id}
												translate="no"
											>
												<Link
													to="/events/$id"
													params={{ id: event.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
													aria-label={`Open event ${event.id}`}
												>
													{shortId(event.id)}
												</Link>
											</TableCell>
											<TableCell className="domain-cell--muted events-rows__type">
												{event.type}
											</TableCell>
											<TableCell className="domain-cell--muted events-rows__object">
												<ObjectRef
													objectType={event.objectType}
													objectId={event.objectId}
												/>
											</TableCell>
											<TableCell
												className="domain-cell--amount events-rows__deliveries"
												title={`Attempts: ${event.successfulDeliveries} succeeded, ${event.failedDeliveries} failed`}
											>
												<span>{event.successfulDeliveries}</span>
												{" / "}
												{event.failedDeliveries > 0 ? (
													<Badge
														variant="secondary"
														className="domain-status"
														data-tone="negative"
													>
														{event.failedDeliveries}
													</Badge>
												) : (
													<span>{event.failedDeliveries}</span>
												)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={event.createdAt}
											>
												{formatDate(event.createdAt)}
											</TableCell>
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">
							{rows.length === 0
								? null
								: `Showing ${COUNT.format(from)}–${COUNT.format(to)}`}
						</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: unknown) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										starting_after: undefined,
										ending_before: undefined,
										trail: [],
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Events per page"
								>
									<SelectValue>
										{(selected: unknown) => `${String(selected)} per page`}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{PAGE_SIZES.map((size) => (
										<SelectItem key={size} value={String(size)}>
											{size} per page
										</SelectItem>
									))}
								</SelectContent>
							</Select>

							<Button
								variant="outline"
								size="icon"
								aria-label="Previous page"
								disabled={!canNewer}
								focusableWhenDisabled
								onClick={() =>
									setSearch({
										ending_before: search.trail[search.trail.length - 1],
										trail: search.trail.slice(0, -1),
										starting_after: undefined,
									})
								}
							>
								<ChevronLeft size={14} aria-hidden="true" />
							</Button>
							<Button
								variant="outline"
								size="icon"
								aria-label="Next page"
								disabled={!canOlder || last === undefined}
								focusableWhenDisabled
								onClick={() =>
									setSearch({
										ending_before: last?.id,
										trail:
											search.ending_before === undefined
												? []
												: [...search.trail, search.ending_before],
										starting_after: undefined,
									})
								}
							>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>
					</div>
				</>
			)}
		</div>
	);
};
