import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, TrendingUpDown, X } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import {
	transactionStatusSchema,
	transactionTypeSchema,
} from "../../../../src/lanes/domain/contract";
import type { TransactionSummary } from "../../../../src/lanes/domain/contract";
import {
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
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
import { DomainPager, listTotal } from "../../components/domain-pager";
import { FailureReasonCell } from "../../components/payment-record-cells";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { TRANSACTION_STATUS_TONES } from "../../lib/domain-format";
import {
	TRANSACTION_STATUS_LABELS,
	TRANSACTION_TYPE_LABELS,
} from "../../lib/domain-labels";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useFacetCounts,
	useListTotal,
	useTransactionList,
} from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { TRANSACTION_CHANNEL_LABELS } from "./channel";
import { transactionQueryFromSearch } from "./search";
import type { TransactionsSearch } from "./search";

const route = getRouteApi("/transactions/");

const TYPE_OPTIONS = transactionTypeSchema.options.map((type) => ({
	value: type,
	label: TRANSACTION_TYPE_LABELS[type],
}));

const STATUS_OPTIONS = transactionStatusSchema.options.map((status) => ({
	value: status,
	label: TRANSACTION_STATUS_LABELS[status],
	tone: TRANSACTION_STATUS_TONES[status],
}));

const TRANSACTION_COLUMNS: ReadonlyArray<DomainColumn<TransactionSummary>> = [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		required: true,
		cell: (txn) => (
			<Link
				to="/transactions/$id"
				params={{ id: txn.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<MoneyCell amount={txn.amount} currency={txn.currency} />
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (txn) => (
			<StatusBadge tone={TRANSACTION_STATUS_TONES[txn.status]}>
				{TRANSACTION_STATUS_LABELS[txn.status]}
			</StatusBadge>
		),
	},
	{
		id: "failureReason",
		header: "Failure reason",
		kind: "text",
		priority: 2,
		cell: (txn) => (
			<FailureReasonCell
				providerCode={txn.providerCode}
				message={txn.failureMessage}
				code={txn.failureCode}
			/>
		),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 2,
		cell: (txn) => TRANSACTION_TYPE_LABELS[txn.type],
	},
	{
		id: "channel",
		header: "Channel",
		kind: "text",
		priority: 3,
		cell: (txn) => TRANSACTION_CHANNEL_LABELS[txn.channel],
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (txn) => <CustomerCell id={txn.customerId} name={txn.customerName} />,
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 3,
		cell: (txn) => <TextCell value={txn.phoneNumber} identifier />,
	},
	{
		id: "receipt",
		header: "Receipt",
		kind: "id",
		priority: 3,
		cell: (txn) => <IdCell value={txn.receiptNumber} subject="receipt" />,
	},
	{
		id: "paymentIntent",
		header: "Payment intent",
		kind: "id",
		priority: 3,
		cell: (txn) => (
			<LinkedRecordCell
				link={{
					to: "/payment-intents/$id",
					params: { id: txn.paymentIntentId },
				}}
				id={txn.paymentIntentId}
			/>
		),
	},
	{
		id: "invoice",
		header: "Invoice",
		kind: "text",
		priority: 3,
		cell: (txn) => (
			<LinkedRecordCell
				link={{ to: "/invoices/$id", params: { id: txn.invoiceId ?? "" } }}
				id={txn.invoiceId}
				label={txn.invoiceNumber}
			/>
		),
	},
	{
		id: "callback",
		header: "Callback",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (txn) => <IdCell value={txn.callbackId} subject="Callback" />,
	},
	{
		id: "providerReference",
		header: "Provider reference",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (txn) => (
			<IdCell value={txn.providerReference} subject="provider reference" />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (txn) => <TimeCell iso={txn.createdAt} />,
	},
	idColumn((txn) => txn.id),
];

export const TransactionsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => transactionQueryFromSearch(search), [search]);
	const list = useTransactionList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const customerLabel = useCustomerLabel(search.customer);

	const setSearch = (patch: Partial<TransactionsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"transactions",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "transactions",
		hasRows: list.error === null && rows.length > 0,
	});

	const typeCounts = useFacetCounts(client, "transactions", "type");
	const statusCounts = useFacetCounts(client, "transactions", "status");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (search.type !== undefined) {
		filters.push({
			kind: "value",
			label: "type",
			value: facetValueText(
				search.type.map((type) => TRANSACTION_TYPE_LABELS[type]),
			),
		});
	}
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => TRANSACTION_STATUS_LABELS[status]),
			),
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("transactions", filters);
	const total = listTotal(
		useListTotal(client, "transactions", filtered === null),
		filters.length,
		[
			{ counts: typeCounts, selected: search.type },
			{ counts: statusCounts, selected: search.status },
		],
	);
	const clearFilters = (): void =>
		setSearch({
			type: undefined,
			status: undefined,
			customer: undefined,
			...firstPage,
		});

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Transactions</h1>
				</div>
			</div>

			<DataTableToolbar
				filters={
					<>
						<FacetFilter
							title="Type"
							options={TYPE_OPTIONS}
							counts={typeCounts}
							selected={search.type ?? []}
							onChange={(values) => {
								const parsed = transactionTypeSchema.array().safeParse(values);
								setSearch({
									type:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<FacetFilter
							title="Status"
							options={STATUS_OPTIONS}
							counts={statusCounts}
							selected={search.status ?? []}
							onChange={(values) => {
								const parsed = transactionStatusSchema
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
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh transactions"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={TRANSACTION_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

			{search.customer === undefined ? null : (
				<div className="domain-chip-group domain-chip-group--filter">
					<Badge
						variant="outline"
						className="domain-chip"
						title={search.customer}
					>
						<span className="domain-chip__value domain-chip__value--name">
							customer <span translate="no">{customerLabel}</span>
						</span>
					</Badge>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="Clear customer filter"
						onClick={() => setSearch({ customer: undefined, ...firstPage })}
					>
						<X aria-hidden="true" />
					</Button>
				</div>
			)}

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
						label="Transactions"
						columns={TRANSACTION_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(txn) => ({
							open: (
								<Link
									to="/transactions/$id"
									params={{ id: txn.id }}
									state={{ from: "list" }}
								/>
							),
							table: "transactions",
						})}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<TrendingUpDown />}
									title="No transactions yet"
									body="Transactions appear here as payment intents settle."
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
		</div>
	);
};
