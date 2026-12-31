import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { subscriptionStatusSchema } from "../../../../src/lanes/domain/contract";
import type { SubscriptionListRow } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { EmptyCell, LinkedRecordCell, TextCell } from "../../components/cells";
import { useCustomerLabel } from "../../components/customer-cell";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { FacetFilter } from "../../components/data-table/facet-filter";
import { ListSearch } from "../../components/data-table/list-search";
import {
	orderParam,
	SORT_ORDER_DEFAULT,
} from "../../components/data-table/search-fields";
import { SortMenu } from "../../components/data-table/sort-menu";
import type { SortState } from "../../components/data-table/sort-menu";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import type { DetailMenuItem } from "../../components/detail-actions";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager, listTotal } from "../../components/domain-pager";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { shortId, SUBSCRIPTION_STATUS_TONES } from "../../lib/domain-format";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useFacetCounts,
	useListTotal,
	useSubscriptionList,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { INVOICE_STATUSES } from "../invoices/detail";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { useListHotkeys } from "../use-list-hotkeys";
import { cancelsAtPeriodEnd, subscriptionActionsFor } from "./actions";
import type { SubscriptionAction } from "./actions";
import { SubscriptionStatusBadge } from "./detail";
import {
	formatPlanAmount,
	nextBill,
	planAmountTitle,
	SUBSCRIPTION_STATUS_LABELS,
} from "./format";
import { subscriptionQueryFromSearch } from "./search";
import type { SubscriptionsSearch } from "./search";
import { thresholdCurrency } from "./threshold-form";
import {
	SubscriptionCancelDialog,
	SubscriptionKeepDialog,
	SubscriptionPauseDialog,
	SubscriptionResumeDialog,
} from "./write";

type RowDialog = {
	row: SubscriptionListRow;
	action: SubscriptionAction;
	open: boolean;
};

const ROW_ACTION_LABELS: Partial<Record<SubscriptionAction, string>> = {
	keep: "Keep subscription",
	pause: "Pause subscription",
	resume: "Resume subscription",
	cancel: "Cancel subscription…",
	cancel_now: "Cancel now…",
};

const route = getRouteApi("/subscriptions/");

const STATUS_OPTIONS = subscriptionStatusSchema.options.map((status) => ({
	value: status,
	label: SUBSCRIPTION_STATUS_LABELS[status],
	tone: SUBSCRIPTION_STATUS_TONES[status],
}));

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
		sortable: true,
		cell: (row) => <TimeCell iso={row.createdAt} testClock={row.testClock} />,
	},
	idColumn((row) => row.id),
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
	const shownColumns = useListColumns(
		"subscriptions",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const { handshake } = useConnection();
	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);
	const committed = (search.q ?? "").trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "subscriptions",
		search: { ref: searchInput, label: "Search subscriptions" },
		hasRows: list.error === null && rows.length > 0,
	});
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const [dialog, setDialog] = useState<RowDialog | null>(null);
	const rowItems = (row: SubscriptionListRow): DetailMenuItem[] =>
		subscriptionActionsFor(
			row.status,
			row.cancelAtPeriodEnd,
			thresholdCurrency(row.plan?.currency),
		).flatMap((offer) => {
			const label = ROW_ACTION_LABELS[offer.action];
			return label === undefined
				? []
				: [
						{
							id: offer.action,
							label,
							destructive:
								offer.action === "cancel" || offer.action === "cancel_now",
							disabledReason: readOnly ?? offer.disabledReason,
							onSelect: () =>
								setDialog({ row, action: offer.action, open: true }),
						},
					];
		});
	const customerLabel = useCustomerLabel(search.customer);
	const statusCounts = useFacetCounts(client, "subscriptions", "status");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({
			kind: "term",
			label: "ID, customer name, email or phone",
			value: committed,
		});
	}
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => SUBSCRIPTION_STATUS_LABELS[status]),
			),
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("subscriptions", filters);
	const total = listTotal(
		useListTotal(client, "subscriptions", filtered === null),
		filters.length,
		[{ counts: statusCounts, selected: search.status }],
	);
	const clearFilters = (): void => {
		box.clear();
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};
	const dialogProps =
		dialog === null
			? null
			: {
					subscription: dialog.row,
					landing: rowsRef,
					open: dialog.open,
					onOpenChange: (open: boolean) =>
						setDialog((current) => current && { ...current, open }),
				};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Subscriptions</h1>
				</div>
			</div>

			<DataTableToolbar
				search={
					<ListSearch
						box={box}
						inputRef={searchInput}
						placeholder="Search ID, customer name, email or phone"
						label="Search subscriptions by ID, customer name, email or phone"
					/>
				}
				filters={
					<>
						<FacetFilter
							title="Status"
							options={STATUS_OPTIONS}
							counts={statusCounts}
							selected={search.status ?? []}
							onChange={(values) => {
								const parsed = subscriptionStatusSchema
									.array()
									.safeParse(values);
								setSearch({
									status:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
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
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh subscriptions"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={SUBSCRIPTION_COLUMNS}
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
						label="Subscriptions"
						columns={SUBSCRIPTION_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(row) => ({
							open: (
								<Link
									to="/subscriptions/$id"
									params={{ id: row.id }}
									state={{ from: "list" }}
								/>
							),
							table: "subscriptions",
							items: rowItems(row),
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<RefreshCw />}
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
						total={total}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
			{dialog === null || dialogProps === null ? null : dialog.action ===
					"cancel" || dialog.action === "cancel_now" ? (
				<SubscriptionCancelDialog
					{...dialogProps}
					immediateOnly={dialog.action === "cancel_now"}
				/>
			) : dialog.action === "keep" ? (
				<SubscriptionKeepDialog {...dialogProps} />
			) : dialog.action === "pause" ? (
				<SubscriptionPauseDialog {...dialogProps} />
			) : dialog.action === "resume" ? (
				<SubscriptionResumeDialog {...dialogProps} />
			) : null}
		</div>
	);
};
