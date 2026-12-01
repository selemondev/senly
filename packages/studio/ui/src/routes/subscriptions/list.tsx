import { Button } from "@senly/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, X } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import { subscriptionStatusSchema } from "../../../../src/lanes/domain/contract";
import type { SubscriptionListRow } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { EmptyCell, LinkedRecordCell, TextCell } from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
import { useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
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
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useListTotal, useSubscriptionList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { INVOICE_STATUSES } from "../invoices/detail";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { useListHotkeys } from "../use-list-hotkeys";
import { cancelsAtPeriodEnd } from "./actions";
import { SubscriptionStatusBadge } from "./detail";
import {
	formatPlanAmount,
	nextBill,
	planAmountTitle,
	SUBSCRIPTION_STATUS_LABELS,
} from "./format";
import { subscriptionQueryFromSearch } from "./search";
import type { SubscriptionsSearch } from "./search";

const route = getRouteApi("/subscriptions/");

const hasFixedAmount = (plan: SubscriptionListRow["plan"]): boolean =>
	plan !== null &&
	!plan.usageOnly &&
	plan.amount !== null &&
	plan.amount !== undefined;

const planAmountHint = (
	plan: SubscriptionListRow["plan"],
): string | undefined => {
	if (plan === null) return undefined;
	if (plan.usageOnly) return "Usage-based";
	if (!hasFixedAmount(plan)) return "Tiered";
	return planAmountTitle(plan);
};

const SUBSCRIPTION_COLUMNS: ReadonlyArray<DomainColumn<SubscriptionListRow>> = [
	idColumn((row) => row.id),
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		required: true,
		title: (row) => row.customerName ?? row.customerId,
		cell: (row) => (
			<Link
				to="/subscriptions/$id"
				params={{ id: row.id }}
				state={{ from: "list" }}
				className="domain-rows__link domain-cell__clip"
				translate="no"
			>
				{row.customerName ?? shortId(row.customerId)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => <SubscriptionStatusBadge status={row.status} />,
	},
	{
		id: "cancels",
		header: "Cancels",
		kind: "date",
		priority: 3,
		cell: (row) =>
			cancelsAtPeriodEnd(row) && row.currentPeriodEnd !== null ? (
				<TimeCell iso={row.currentPeriodEnd} format="date" />
			) : (
				<EmptyCell />
			),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 2,
		cell: (row) => (
			<TextCell value={row.plan === null ? null : row.plan.productName} clip />
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		title: (row) => planAmountHint(row.plan),
		cell: (row) =>
			hasFixedAmount(row.plan) ? formatPlanAmount(row.plan) : <EmptyCell />,
	},
	{
		id: "collection",
		header: "Collection method",
		kind: "text",
		priority: 3,
		cell: (row) => COLLECTION_METHOD_LABELS[row.collectionMethod],
	},
	{
		id: "currentPeriod",
		header: "Current period",
		kind: "date",
		priority: 3,
		cell: (row) =>
			row.currentPeriodStart === null || row.currentPeriodEnd === null ? (
				<EmptyCell />
			) : (
				<span className="domain-time">
					<TimeCell iso={row.currentPeriodStart} format="date" />
					<span aria-hidden="true">–</span>
					<TimeCell iso={row.currentPeriodEnd} format="date" />
				</span>
			),
	},
	{
		id: "nextBill",
		header: "Next bill",
		kind: "date",
		priority: 2,
		cell: (row) => {
			const next = nextBill(row);
			return next === null ? (
				<EmptyCell />
			) : (
				<TimeCell iso={next.at} format="date" />
			);
		},
	},
	{
		id: "nextAmount",
		header: "Next amount",
		kind: "money",
		priority: 3,
		cell: (row) => nextBill(row)?.amount ?? <EmptyCell />,
	},
	{
		id: "latestInvoice",
		header: "Latest invoice",
		kind: "status",
		priority: 2,
		cell: (row) =>
			row.latestInvoice === null ? (
				<EmptyCell />
			) : (
				<StatusBadge tone={INVOICE_STATUSES[row.latestInvoice.status].tone}>
					{INVOICE_STATUSES[row.latestInvoice.status].label}
				</StatusBadge>
			),
	},
	{
		id: "latestInvoiceNumber",
		header: "Invoice",
		kind: "id",
		priority: 3,
		cell: (row) =>
			row.latestInvoice === null ? (
				<EmptyCell />
			) : (
				<LinkedRecordCell
					link={{
						to: "/invoices/$id",
						params: { id: row.latestInvoice.id },
					}}
					id={row.latestInvoice.id}
					label={row.latestInvoice.number ?? "Draft"}
				/>
			),
	},
	{
		id: "trialEnd",
		header: "Trial ends",
		kind: "date",
		priority: 3,
		hiddenByDefault: true,
		cell: (row) => <TimeCell iso={row.trialEnd} format="date" />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} testClock={row.testClock} />,
	},
];

export const SubscriptionsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => subscriptionQueryFromSearch(search), [search]);
	const list = useSubscriptionList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<SubscriptionsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "subscriptions",
		hasRows: list.error === null && rows.length > 0,
	});
	const customerLabel = useCustomerLabel(search.customer);
	const filters: ListFilter[] = [
		...(search.status === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "status",
						value: SUBSCRIPTION_STATUS_LABELS[search.status],
					},
				]),
		...(customerLabel === null
			? []
			: [{ kind: "value" as const, label: "customer", value: customerLabel }]),
	];
	const filtered = emptyFilterCopy("subscriptions", filters);
	const total = useListTotal(client, "subscriptions", filtered === null);
	const clearFilters = (): void => {
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Subscriptions</h1>
				</div>

				<div className="domain-list__tools">
					<Tabs
						value={search.status ?? "all"}
						onValueChange={(next: unknown) => {
							const parsed = subscriptionStatusSchema.safeParse(next);
							setSearch({
								status: parsed.success ? parsed.data : undefined,
								...firstPage,
							});
						}}
					>
						<TabsList aria-label={STATUS_FILTER_LABEL}>
							<TabsTrigger value="all">{ALL_STATUSES_LABEL}</TabsTrigger>
							{subscriptionStatusSchema.options.map((option) => (
								<TabsTrigger key={option} value={option}>
									{SUBSCRIPTION_STATUS_LABELS[option]}
								</TabsTrigger>
							))}
						</TabsList>
					</Tabs>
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
								size="icon-xs"
								aria-label="Clear customer filter"
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X aria-hidden="true" />
							</Button>
						)}
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh subscriptions"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={SUBSCRIPTION_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				</div>
			</div>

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
						label="Subscriptions"
						columns={SUBSCRIPTION_COLUMNS}
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No subscriptions yet"
									body="Subscriptions appear here as soon as the app or the API creates them."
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
						noun="Subscriptions"
						total={total}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
