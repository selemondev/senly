import { Button } from "@senly/ui/react/button";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/react/tabs";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Webhook } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement, ReactNode } from "react";

import type { WebhookEndpointListRow } from "../../../../src/lanes/domain/contract";
import { CountCell, EmptyCell, IdCell, TextCell } from "../../components/cells";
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
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useListTotal, useWebhookEndpointList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { WebhookDeliveries } from "./deliveries";
import { EndpointStatusBadge } from "./endpoint";
import {
	LastResponseCell,
	SigningSecretCell,
	useSendTestEventItem,
} from "./endpoint-cells";
import { endpointUrlHint } from "./hints";
import {
	hostOf,
	listeningLabel,
	webhookEndpointQueryFromSearch,
} from "./search";
import type { WebhooksSearch } from "./search";

import "./webhooks.css";

const route = getRouteApi("/webhooks/");

const ENDPOINT_COLUMNS: ReadonlyArray<DomainColumn<WebhookEndpointListRow>> = [
	{
		id: "endpoint",
		header: "Endpoint",
		kind: "text",
		priority: 1,
		required: true,
		title: (endpoint) => endpoint.url,
		cell: (endpoint) => {
			const hint = endpointUrlHint(endpoint);
			return (
				<>
					<Link
						to="/webhooks/$id"
						params={{ id: endpoint.id }}
						state={{ from: "list" }}
						className="domain-rows__link domain-cell__clip webhook-endpoint-url"
						translate="no"
					>
						{hostOf(endpoint.url)}
					</Link>
					{hint === null ? null : (
						<span className="domain-note" title={hint}>
							{hint.split(",")[0]}
						</span>
					)}
				</>
			);
		},
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (endpoint) => <EndpointStatusBadge endpoint={endpoint} form="list" />,
	},
	{
		id: "lastResponse",
		header: "Response",
		kind: "status",
		priority: 1,
		cell: (endpoint) => <LastResponseCell endpoint={endpoint} />,
	},
	{
		id: "lastDelivery",
		header: "Last delivery",
		kind: "datetime",
		priority: 2,
		cell: (endpoint) => <TimeCell iso={endpoint.lastDelivery?.at ?? null} />,
	},
	{
		id: "failed24h",
		header: "Failed (24h)",
		kind: "count",
		priority: 2,
		title: (endpoint) =>
			`${endpoint.failedDeliveries24h} failed of ${endpoint.totalDeliveries24h} deliveries in the last 24 hours`,
		cell: (endpoint) =>
			endpoint.totalDeliveries24h === 0 ? (
				<EmptyCell />
			) : (
				`${endpoint.failedDeliveries24h} / ${endpoint.totalDeliveries24h}`
			),
	},
	{
		id: "pendingRetries",
		header: "Pending retries",
		kind: "count",
		priority: 3,
		cell: (endpoint) => <CountCell value={endpoint.pendingRetries} />,
	},
	{
		id: "listening",
		header: "Listening to",
		kind: "count",
		priority: 3,
		cell: (endpoint) => listeningLabel(endpoint.enabledEventCount),
	},
	{
		id: "description",
		header: "Description",
		kind: "text",
		priority: 4,
		cell: (endpoint) => <TextCell value={endpoint.description} clip />,
	},
	{
		id: "signingSecret",
		header: "Signing secret",
		kind: "status",
		priority: 3,
		cell: (endpoint) => <SigningSecretCell endpoint={endpoint} />,
	},
	{
		id: "apiVersion",
		header: "API version",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (endpoint) => (
			<IdCell value={endpoint.apiVersion} subject="API version" />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (endpoint) => <TimeCell iso={endpoint.createdAt} />,
	},
	idColumn((endpoint: WebhookEndpointListRow) => endpoint.id),
];

const ACTIVE = "active";
const INACTIVE = "inactive";

const ACTIVE_OPTIONS = [
	{ value: ACTIVE, label: "Active", tone: "positive" },
	{ value: INACTIVE, label: "Inactive", tone: "neutral" },
] as const;

const EndpointsView = ({ head }: { head: ReactNode }): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const query = useMemo(() => webhookEndpointQueryFromSearch(search), [search]);
	const list = useWebhookEndpointList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const setSearch = (patch: Partial<WebhooksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"webhook-endpoints",
		search.columns,
		(columns) => setSearch({ columns }),
	);
	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "webhooks",
		hasRows: list.error === null && rows.length > 0,
	});

	const sendTestItem = useSendTestEventItem();
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] =
		search.active === undefined
			? []
			: [
					{
						kind: "value",
						label: "status",
						value: search.active ? "Active" : "Inactive",
					},
				];
	const filtered = emptyFilterCopy("webhook endpoints", filters);
	const total = useListTotal(client, "webhook_endpoints", filtered === null);
	const clearFilters = (): void =>
		setSearch({ active: undefined, ...firstPage });

	return (
		<>
			<div className="domain-list__head">{head}</div>

			<DataTableToolbar
				filters={
					<FacetFilter
						title="Status"
						options={ACTIVE_OPTIONS}
						selected={
							search.active === undefined
								? []
								: [search.active ? ACTIVE : INACTIVE]
						}
						onChange={(values) =>
							setSearch({
								active: values.length === 1 ? values[0] === ACTIVE : undefined,
								...firstPage,
							})
						}
					/>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh webhook endpoints"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={ENDPOINT_COLUMNS}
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
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Webhook endpoints"
						columns={ENDPOINT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(endpoint) => ({
							open: (
								<Link
									to="/webhooks/$id"
									params={{ id: endpoint.id }}
									state={{ from: "list" }}
								/>
							),
							table: "webhook_endpoints",
							items: [sendTestItem(endpoint)],
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Webhook />}
									title="No webhook endpoints yet"
									body="Endpoints appear here once the app registers them."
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
		</>
	);
};

const TABS = [
	{ view: "endpoints", label: "Endpoints" },
	{ view: "deliveries", label: "Deliveries" },
] as const;

export const WebhooksListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();

	const head = (
		<div className="domain-list__heading">
			<h1 className="domain-list__title">Webhooks</h1>
			<Tabs
				value={search.view}
				onValueChange={(view: WebhooksSearch["view"]) => {
					void navigate({
						search: (prev) => ({
							...prev,
							view,
							columns: undefined,
							...firstPage,
						}),
						replace: true,
					});
				}}
			>
				<TabsList aria-label="Webhooks views">
					{TABS.map((tab) => (
						<TabsTrigger key={tab.view} value={tab.view}>
							{tab.label}
						</TabsTrigger>
					))}
				</TabsList>
			</Tabs>
		</div>
	);

	return (
		<div className="domain-list">
			{search.view === "deliveries" ? (
				<WebhookDeliveries head={head} />
			) : (
				<EndpointsView head={head} />
			)}
		</div>
	);
};
