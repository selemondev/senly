import { Button } from "@senly/ui/button";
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
import { ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { EventNameFilter } from "../../components/meter-picker";
import { cursorPager, firstPage, showingLabel } from "../../lib/cursor-pager";
import { formatDate } from "../../lib/domain-format";
import { useMeterList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { MeterStatusBadge } from "./detail";
import { meterQueryFromSearch, PAGE_SIZES } from "./search";
import type { MetersSearch } from "./search";
import { UsageHead } from "./usage-tabs";
import { MeterCreateSheet } from "./write";
import { aggregationLabel } from "./write-form";

const route = getRouteApi("/meters/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const HEADERS = [
	"Name",
	"Slug",
	"Event name",
	"Aggregation",
	"Property",
	"Status",
	"Created",
] as const;

/** The status filter's three states; a Select needs non-empty values. */
const ALL = "__all";
const ACTIVE = "active";
const INACTIVE = "inactive";

/** The trigger names both the field and the choice, as a toolbar filter with no label must. */
const FILTER_LABELS = {
	[ALL]: "All meters",
	[ACTIVE]: "Active meters",
	[INACTIVE]: "Inactive meters",
};

export const MetersListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => meterQueryFromSearch(search), [search]);
	const list = useMeterList(client, query);

	const setSearch = (patch: Partial<MetersSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const clearFilters = (): void => {
		setSearch({ active: undefined, event_name: undefined, ...firstPage });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	// No search box, so no `/` key.
	const rowsRef = useListHotkeys({
		resource: "meters",
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create meter", run: () => setCreating(true) },
	});
	const filterValue =
		search.active === undefined ? ALL : search.active ? ACTIVE : INACTIVE;
	const filtered =
		search.active !== undefined || search.event_name !== undefined;
	const state =
		search.active === undefined ? null : search.active ? "active" : "inactive";
	// Full sentences per case rather than fragments glued together.
	const emptyTitle =
		search.event_name !== undefined
			? state === null
				? `No meters count ${search.event_name}`
				: `No ${state} meters count ${search.event_name}`
			: state === null
				? "No meters yet"
				: `No ${state} meters`;
	const emptyBody = filtered
		? "Clear the filters to see every meter."
		: "Meters appear here once your app, the API or Studio creates one.";

	const openMeter = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/meters/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<UsageHead view="meters" />

				<div className="domain-list__tools">
					<Select
						items={FILTER_LABELS}
						value={filterValue}
						onValueChange={(next: string | null) => {
							setSearch({
								active:
									next === ACTIVE
										? true
										: next === INACTIVE
											? false
											: undefined,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter meters by status"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{FILTER_LABELS[ALL]}</SelectItem>
							<SelectItem value={ACTIVE}>{FILTER_LABELS[ACTIVE]}</SelectItem>
							<SelectItem value={INACTIVE}>
								{FILTER_LABELS[INACTIVE]}
							</SelectItem>
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<EventNameFilter
							value={search.event_name}
							onValueChange={(event_name) =>
								setSearch({ event_name, ...firstPage })
							}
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
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, never hidden, with the reason where a screen reader
						// finds it.
						aria-label={
							handshake.readOnly
								? "New meter — unavailable, this connector is read-only"
								: "New meter"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						New meter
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
									rows.map((meter) => (
										<TableRow
											key={meter.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the meter for the pointer; the name
											// is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openMeter(meter.id);
											}}
										>
											<TableCell className="domain-rows__name">
												<Link
													to="/meters/$id"
													params={{ id: meter.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
													title={`Open ${meter.id}`}
												>
													<span className="domain-cell__clip">
														{meter.name}
													</span>
												</Link>
											</TableCell>
											<TableCell>
												<span translate="no">{meter.slug}</span>
											</TableCell>
											<TableCell>
												<span translate="no">{meter.eventName}</span>
											</TableCell>
											<TableCell>
												{aggregationLabel(meter.aggregation)}
											</TableCell>
											{meter.aggregationProperty === null ? (
												<TableCell className="domain-cell--muted">—</TableCell>
											) : (
												<TableCell>
													<span translate="no">
														{meter.aggregationProperty}
													</span>
												</TableCell>
											)}
											<TableCell>
												<MeterStatusBadge active={meter.active} />
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={meter.createdAt}
											>
												{formatDate(meter.createdAt)}
											</TableCell>
										</TableRow>
									))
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
									aria-label="Meters per page"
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

			<MeterCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
