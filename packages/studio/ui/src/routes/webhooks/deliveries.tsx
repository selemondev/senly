import { Button } from "@senly/ui/react/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { useDebouncer, useThrottler } from "@tanstack/react-pacer";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Webhook } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	DOMAIN_LIST_LIMIT_MAX,
	deliveryStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { DeliverySummary } from "../../../../src/lanes/domain/contract";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { FacetFilter } from "../../components/data-table/facet-filter";
import {
	orderParam,
	SORT_ORDER_DEFAULT,
} from "../../components/data-table/search-fields";
import { SortMenu } from "../../components/data-table/sort-menu";
import type { SortState } from "../../components/data-table/sort-menu";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { deliveryColumns } from "../../components/delivery-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager, listTotal } from "../../components/domain-pager";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DELIVERY_STATUS_TONES } from "../../lib/domain-format";
import { DELIVERY_STATUS_LABELS } from "../../lib/domain-labels";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useDeliveryList,
	useEventTail,
	useFacetCounts,
	useListTotal,
	useWebhookEndpointList,
} from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import { useListHotkeys } from "../use-list-hotkeys";
import { canRetryDelivery } from "../webhook-deliveries/retry";
import { DeliveryResponse, ResendDeliveryDialog } from "./delivery-actions";
import { deliveriesQueryFromSearch, hostOf } from "./search";
import type { WebhooksSearch } from "./search";

const route = getRouteApi("/webhooks/");

const TAIL_REFRESH_MS = 800;
const ALL_EVENTS = {} as const;
const ALL = "all";

const COLUMNS: ReadonlyArray<DomainColumn<DeliverySummary>> = deliveryColumns(
	"all",
).map((column) =>
	column.id === "created" ? { ...column, sortable: true } : column,
);

const STATUS_OPTIONS = deliveryStatusSchema.options.map((status) => ({
	value: status,
	label: DELIVERY_STATUS_LABELS[status],
	tone: DELIVERY_STATUS_TONES[status],
}));

export const WebhookDeliveries = ({
	head,
}: {
	head: ReactNode;
}): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [resending, setResending] = useState<DeliverySummary | null>(null);
	const statusCounts = useFacetCounts(client, "webhook_deliveries", "status");
	const setSearch = (patch: Partial<WebhooksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"webhook-deliveries",
		search.columns,
		(columns) => setSearch({ columns }),
	);
	const minute = Math.floor(Date.now() / 60_000);
	const query = useMemo(
		() => deliveriesQueryFromSearch(search, new Date(minute * 60_000)),
		[search, minute],
	);
	const list = useDeliveryList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const endpoints = useWebhookEndpointList(client, {
		limit: DOMAIN_LIST_LIMIT_MAX,
	});

	const newest =
		search.starting_after === undefined && search.ending_before === undefined;
	const [paused, setPaused] = useState(false);
	const live = newest && !paused;
	const tail = useEventTail(ALL_EVENTS, live);
	const latestFrame = tail.events[tail.events.length - 1];
	const refetch = (): void => {
		void list.refetch();
	};
	const whileBusy = useThrottler(refetch, { wait: TAIL_REFRESH_MS });
	const onceSettled = useDebouncer(refetch, { wait: TAIL_REFRESH_MS });
	useEffect(() => {
		if (!live) {
			whileBusy.cancel();
			onceSettled.cancel();
			return;
		}
		if (latestFrame === undefined) return;
		whileBusy.maybeExecute();
		onceSettled.maybeExecute();
	}, [latestFrame, live, whileBusy, onceSettled]);

	const endpointHost = (id: string): string => {
		const endpoint = endpoints.data?.data.find((row) => row.id === id);
		return endpoint === undefined ? id : hostOf(endpoint.url);
	};
	const filters: ListFilter[] = [
		...(search.status === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "status",
						value: facetValueText(
							search.status.map((status) => DELIVERY_STATUS_LABELS[status]),
						),
					},
				]),
		...(search.endpoint === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "endpoint",
						value: endpointHost(search.endpoint),
					},
				]),
		...(search.window === undefined
			? []
			: [{ kind: "value" as const, label: "time", value: "last 24 hours" }]),
	];
	const filtered = emptyFilterCopy("deliveries", filters);
	const total = listTotal(
		useListTotal(client, "webhook_deliveries", filtered === null),
		filters.length,
		[{ counts: statusCounts, selected: search.status }],
	);
	const clearFilters = (): void =>
		setSearch({
			status: undefined,
			endpoint: undefined,
			window: undefined,
			...firstPage,
		});
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
	const toggleExpanded = (row: DeliverySummary): void => {
		setExpanded((current) => {
			const next = new Set(current);
			if (!next.delete(row.id)) next.add(row.id);
			return next;
		});
	};
	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "deliveries",
		hasRows: list.error === null && rows.length > 0,
	});

	return (
		<>
			<div className="domain-list__head">
				{head}
				<div className="domain-list__primary">
					<LiveControl
						variant="default"
						live={live}
						state={tail.state}
						subject="deliveries"
						onToggle={() => {
							if (!newest) {
								setPaused(false);
								setSearch({ ...firstPage });
								return;
							}
							setPaused((on) => !on);
						}}
					/>
				</div>
			</div>

			<DataTableToolbar
				filters={
					<>
						<FacetFilter
							title="Status"
							options={STATUS_OPTIONS}
							counts={statusCounts}
							selected={search.status ?? []}
							onChange={(values) => {
								const parsed = deliveryStatusSchema.array().safeParse(values);
								setSearch({
									status:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<Select
							value={search.endpoint ?? ALL}
							onValueChange={(value) =>
								setSearch({
									endpoint: value === null || value === ALL ? undefined : value,
									...firstPage,
								})
							}
						>
							<SelectTrigger
								className="domain-filter"
								aria-label="Filter by endpoint"
							>
								<SelectValue>
									{search.endpoint === undefined
										? "All endpoints"
										: endpointHost(search.endpoint)}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>All endpoints</SelectItem>
								{(endpoints.data?.data ?? []).map((endpoint) => (
									<SelectItem key={endpoint.id} value={endpoint.id}>
										{hostOf(endpoint.url)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select
							value={search.window ?? "any"}
							onValueChange={(value) =>
								setSearch({
									window: value === "24h" ? "24h" : undefined,
									...firstPage,
								})
							}
						>
							<SelectTrigger
								className="domain-filter"
								aria-label="Filter by time"
							>
								<SelectValue>
									{search.window === "24h" ? "Last 24 hours" : "Any time"}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="any">Any time</SelectItem>
								<SelectItem value="24h">Last 24 hours</SelectItem>
							</SelectContent>
						</Select>
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh webhook deliveries"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>
			{list.error !== null ? (
				<DomainErrorPanel error={list.error} onRetry={refetch}>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Deliveries"
						columns={COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(delivery) => ({
							open: (
								<Link
									to="/webhook-deliveries/$id"
									params={{ id: delivery.id }}
								/>
							),
							table: "webhook_deliveries",
							items: canRetryDelivery(delivery.status)
								? [
										{
											id: "resend",
											label: "Resend",
											disabledReason: handshake.readOnly
												? READ_ONLY_REASON
												: null,
											onSelect: () => setResending(delivery),
										},
									]
								: [],
						})}
						expandedRow={{
							isExpanded: (row) => expanded.has(row.id),
							onToggle: toggleExpanded,
							toggleLabel: (row) =>
								`${expanded.has(row.id) ? "Hide" : "Show"} response of delivery ${row.id}`,
							render: (row) => <DeliveryResponse id={row.id} />,
						}}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Webhook />}
									title="No deliveries yet"
									body="Deliveries appear here when the app sends events to an endpoint."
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
			<ResendDeliveryDialog
				delivery={resending}
				onClose={() => setResending(null)}
			/>
		</>
	);
};
