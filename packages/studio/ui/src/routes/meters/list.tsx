import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Plus, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import type { MeterSummary } from "../../../../src/lanes/domain/contract";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { EventNameFilter } from "../../components/meter-picker";
import { StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useMeterList } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { MeterStatusBadge } from "./detail";
import { meterQueryFromSearch } from "./search";
import type { MetersSearch } from "./search";
import { UsageHead } from "./usage-tabs";
import { MeterCreateSheet } from "./write";
import { aggregationLabel } from "./write-form";

const route = getRouteApi("/meters/");

export const meterAggregation = (
	meter: Pick<MeterSummary, "aggregation" | "aggregationProperty">,
): { label: string; property: string | null } =>
	meter.aggregationProperty === null || meter.aggregation === "COUNT"
		? { label: aggregationLabel(meter.aggregation), property: null }
		: {
				label: `${aggregationLabel(meter.aggregation)} of`,
				property: meter.aggregationProperty,
			};

const METER_COLUMNS: ReadonlyArray<DomainColumn<MeterSummary>> = [
	idColumn((meter) => meter.id),
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		title: (meter) => meter.name,
		cell: (meter) => (
			<Link
				to="/meters/$id"
				params={{ id: meter.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{meter.name}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (meter) => (
			<StatusCell>
				<MeterStatusBadge active={meter.active} />
			</StatusCell>
		),
	},
	{
		id: "eventName",
		header: "Event name",
		kind: "id",
		priority: 2,
		cell: (meter) => <span translate="no">{meter.eventName}</span>,
	},
	{
		id: "aggregation",
		header: "Aggregation",
		kind: "text",
		// P3 so ID, Name, Status, Event name and Created fit a 1024 window.
		priority: 3,
		title: (meter) => {
			const { label, property } = meterAggregation(meter);
			return property === null ? label : `${label} ${property}`;
		},
		cell: (meter) => {
			const { label, property } = meterAggregation(meter);
			return (
				<span className="domain-cell__clip domain-cell__clip--medium">
					{property === null ? (
						label
					) : (
						<>
							{label}{" "}
							<span className="domain-row-link__id" translate="no">
								{property}
							</span>
						</>
					)}
				</span>
			);
		},
	},
	{
		id: "slug",
		header: "Slug",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		cell: (meter) => <span translate="no">{meter.slug}</span>,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (meter) => <TimeCell iso={meter.createdAt} />,
	},
];

/** The status filter's three states; a Select needs non-empty values. */
const ALL = "__all";
const ACTIVE = "active";
const INACTIVE = "inactive";

const FILTER_LABELS = {
	[ALL]: ALL_STATUSES_LABEL,
	[ACTIVE]: "Active",
	[INACTIVE]: "Inactive",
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
	const filters: ListFilter[] = [
		...(filterValue === ALL
			? []
			: [
					{
						kind: "value" as const,
						label: "status",
						value: FILTER_LABELS[filterValue],
					},
				]),
		...(search.event_name === undefined
			? []
			: [
					{
						kind: "term" as const,
						label: "event name",
						value: search.event_name,
					},
				]),
	];
	const filteredEmpty = emptyFilterCopy("meters", filters);
	const filtered = filteredEmpty !== null;

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<UsageHead view="meters" />
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create meter", READ_ONLY_REASON)
								: "Create meter"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Create meter
					</Button>
				</div>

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
							aria-label={STATUS_FILTER_LABEL}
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
					<DomainListTable
						label="Meters"
						columns={METER_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filteredEmpty === null ? (
								<DomainEmpty
									title="No meters yet"
									body="Create a meter to count usage events by name, like api.call."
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
						noun="Meters"
						pending={list.isPending}
						onPage={setSearch}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}

			<MeterCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
