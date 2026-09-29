import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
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
import { getRouteApi, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Plus, RefreshCw, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import type { UsageEventSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { EventNameFilter } from "../../components/meter-picker";
import { cursorPager, firstPage, showingLabel } from "../../lib/cursor-pager";
import { formatDateTime, shortId } from "../../lib/domain-format";
import { useUsageEventList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { PAGE_SIZES } from "../meters/search";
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

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const HEADERS = [
	"Event",
	"Customer",
	"External ID",
	"Event name",
	"Properties",
	"Timestamp",
] as const;

/** One value for the cell: the bag as `key=value` pairs in stored order. */
export const formatProperties = (
	properties: Record<string, string | number>,
): string => {
	const pairs = Object.entries(properties).map(
		([key, value]) => `${key}=${value}`,
	);
	return pairs.length === 0 ? "—" : pairs.join(", ");
};

/**
 * The event's customer, linked. A usage event has no page of its own, so in
 * the events list this link is the row's one `domain-rows__link`.
 */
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
 * The two date boxes hold what is typed; the URL, which updates a render
 * later, gets only a finished, ordered pair, so its echo never lands on a
 * half-typed year. The boxes take the URL's pair whenever it changes to one
 * this page did not send: Clear filters, Back, Forward, a pasted link.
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

/**
 * A whole-day bound, labelled in its addon: a date box has no placeholder.
 * Its error sits under the toolbar (`errorId`), so a message never resizes or
 * shifts the controls in the row.
 */
const DateFilter = ({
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

export const UsageEventsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [recording, setRecording] = useState(false);

	const query = useMemo(() => usageEventQueryFromSearch(search), [search]);
	const list = useUsageEventList(client, query);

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
			: { label: "Record usage event", run: () => setRecording(true) },
	});
	const filtered =
		search.customer !== undefined ||
		search.event_name !== undefined ||
		search.from !== undefined ||
		search.to !== undefined;
	const emptyTitle = filtered
		? "No usage events match these filters"
		: "No usage events yet";
	const emptyBody = filtered
		? "Clear the filters to see every usage event."
		: "Usage events appear here as your app reports usage, or when you record one from Studio.";

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<UsageHead view="events" />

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
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, never hidden, with the reason where a screen reader
						// finds it.
						aria-label={
							handshake.readOnly
								? "Record usage event — unavailable, this connector is read-only"
								: "Record usage event"
						}
						onClick={() => setRecording(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Record usage event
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
					{filtered ? (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					) : null}
				</DomainErrorPanel>
			) : (
				<>
					<div
						ref={rowsRef}
						className="domain-rows"
						data-busy={list.isFetching}
						aria-busy={list.isFetching}
					>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead key={header}>{header}</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											{HEADERS.map((header) => (
												<TableCell key={header}>
													<Skeleton className="domain-line domain-line--external" />
												</TableCell>
											))}
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length}>
											<div className="domain-empty">
												<p className="domain-empty__title">{emptyTitle}</p>
												<p className="domain-empty__body">{emptyBody}</p>
												{filtered ? (
													<Button
														variant="outline"
														size="sm"
														onClick={clearFilters}
													>
														Clear filters
													</Button>
												) : null}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((event) => {
										const properties = formatProperties(event.properties);
										return (
											// A usage event has no page, so the row takes no click; J,
											// K and Enter reach the customer link instead.
											<TableRow key={event.id} className="domain-rows__row">
												<TableCell>
													<span
														className="domain-row-link__id"
														translate="no"
														title={event.id}
													>
														{shortId(event.id)}
													</span>
												</TableCell>
												<TableCell>
													<UsageEventCustomer event={event} />
												</TableCell>
												<TableCell>
													<span translate="no">{event.externalCustomerId}</span>
												</TableCell>
												<TableCell>
													<span translate="no">{event.eventName}</span>
												</TableCell>
												<TableCell>
													<span
														className="domain-cell__clip"
														translate="no"
														title={properties}
													>
														{properties}
													</span>
												</TableCell>
												<TableCell
													className="domain-rows__created"
													title={event.timestamp}
												>
													{formatDateTime(event.timestamp)}
												</TableCell>
											</TableRow>
										);
									})
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">{showingLabel(pager)}</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: string | null) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										...firstPage,
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Usage events per page"
								>
									<SelectValue>
										{(selected: string) => `${selected} per page`}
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
								disabled={pager.previous === null}
								focusableWhenDisabled
								onClick={() => {
									if (pager.previous !== null) setSearch(pager.previous);
								}}
							>
								<ChevronLeft size={14} aria-hidden="true" />
							</Button>
							<Button
								variant="outline"
								size="icon"
								aria-label="Next page"
								disabled={pager.next === null}
								focusableWhenDisabled
								onClick={() => {
									if (pager.next !== null) setSearch(pager.next);
								}}
							>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>
					</div>
				</>
			)}

			<UsageEventRecordSheet open={recording} onOpenChange={setRecording} />
		</div>
	);
};
