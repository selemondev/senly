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
import { useMemo, useState } from "react";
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
import { dateFilterDay, usageEventQueryFromSearch } from "./search";
import type { UsageEventsSearch } from "./search";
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

/**
 * A whole-day bound, labelled in its addon: a date box has no placeholder.
 * The box holds what is typed; the URL, which updates a render later, only
 * gets a finished day, so its echo never lands on a half-typed year.
 */
const DateFilter = ({
	label,
	value,
	onChange,
}: {
	label: string;
	value: string | undefined;
	onChange: (day: string | undefined) => void;
}): ReactElement => {
	const [text, setText] = useState(value ?? "");
	const [seen, setSeen] = useState(value);
	const [sent, setSent] = useState(value);
	// Clear filters, Back and Forward change the URL under the box; the echo
	// of this box's own write does not, so later typing survives it.
	if (seen !== value) {
		setSeen(value);
		if (value !== sent) {
			setSent(value);
			setText(value ?? "");
		}
	}
	return (
		<InputGroup className="usage-date-filter">
			<InputGroupInput
				type="date"
				value={text}
				aria-label={`${label} date`}
				onChange={(event: ChangeEvent<HTMLInputElement>) => {
					const next = event.target.value;
					setText(next);
					const day = dateFilterDay(next);
					if (day === null || day === sent) return;
					setSent(day);
					onChange(day);
				}}
			/>
			<InputGroupAddon>
				<InputGroupText>{label}</InputGroupText>
			</InputGroupAddon>
		</InputGroup>
	);
};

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
						value={search.from}
						onChange={(from) => setSearch({ from, ...firstPage })}
					/>
					<DateFilter
						label="To"
						value={search.to}
						onChange={(to) => setSearch({ to, ...firstPage })}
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
