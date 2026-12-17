import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Gauge, Plus, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import type {
	MeterRow,
	MeterSummary,
} from "../../../../src/lanes/domain/contract";
import { CountCell, IdCell } from "../../components/cells";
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
import { EventNameFilter } from "../../components/meter-picker";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useListTotal, useMeterList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { ActiveFacet } from "../active-facet";

import "../domain.css";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { initialUsageEventsSearch } from "../usage-events/search";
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

const METER_COLUMNS: ReadonlyArray<DomainColumn<MeterRow>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		required: true,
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
		id: "slug",
		header: "Slug",
		kind: "id",
		priority: 3,
		cell: (meter) => <IdCell value={meter.slug} subject="slug" />,
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (meter) => <MeterStatusBadge active={meter.active} />,
	},
	{
		id: "eventName",
		header: "Event name",
		kind: "id",
		priority: 2,
		title: (meter) => meter.eventName,
		cell: (meter) => (
			<Link
				to="/usage-events"
				search={{ ...initialUsageEventsSearch, event_name: meter.eventName }}
				className="domain-row-link"
				title={`Usage events named ${meter.eventName}`}
			>
				<span className="domain-row-link__id" translate="no">
					{meter.eventName}
				</span>
			</Link>
		),
	},
	{
		id: "aggregation",
		header: "Aggregation",
		kind: "text",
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
		id: "prices",
		header: "Prices",
		kind: "count",
		priority: 2,
		title: (meter) =>
			meter.priceCount === 0
				? "No price uses this meter, so it bills nothing"
				: undefined,
		cell: (meter) =>
			meter.priceCount === 0 ? (
				<CountCell value={0} />
			) : (
				<Link
					to="/meters/$id"
					params={{ id: meter.id }}
					className="domain-row-link"
				>
					{meter.priceCount}
				</Link>
			),
	},
	{
		id: "events24h",
		header: "Events (24h)",
		kind: "count",
		priority: 2,
		cell: (meter) => <CountCell value={meter.events24h} />,
	},
	{
		id: "lastEvent",
		header: "Last event",
		kind: "datetime",
		priority: 3,
		cell: (meter) => <TimeCell iso={meter.lastEventAt} />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (meter) => <TimeCell iso={meter.createdAt} />,
	},
	idColumn((meter) => meter.id),
];
export const MetersListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => meterQueryFromSearch(search), [search]);
	const list = useMeterList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<MetersSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("meters", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const clearFilters = (): void => {
		setSearch({ active: undefined, event_name: undefined, ...firstPage });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "meters",
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create meter", run: () => setCreating(true) },
	});
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (search.active !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: search.active ? "Active" : "Inactive",
		});
	}
	if (search.event_name !== undefined) {
		filters.push({
			kind: "term",
			label: "event name",
			value: search.event_name,
		});
	}
	const filteredEmpty = emptyFilterCopy("meters", filters);
	const filtered = filteredEmpty !== null;
	const total = useListTotal(client, "meters", !filtered);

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
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create meter", READ_ONLY_REASON)
								: "Create meter"
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						Create meter
					</Button>
				</div>
			</div>

			<DataTableToolbar
				filters={
					<>
						<ActiveFacet
							value={search.active}
							inactiveLabel="Inactive"
							onChange={(active) => setSearch({ active, ...firstPage })}
						/>
						<EventNameFilter
							value={search.event_name}
							onValueChange={(event_name) =>
								setSearch({ event_name, ...firstPage })
							}
						/>
					</>
				}
				filtered={filtered}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh meters"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={METER_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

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
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(meter) => ({
							open: (
								<Link
									to="/meters/$id"
									params={{ id: meter.id }}
									state={{ from: "list" }}
								/>
							),
							table: "meters",
						})}
						empty={
							filteredEmpty === null ? (
								<DomainEmpty
									icon={<Gauge />}
									title="No meters yet"
									body="Create a meter to count usage events by name, like api.call."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												Create meter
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
						total={total}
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
