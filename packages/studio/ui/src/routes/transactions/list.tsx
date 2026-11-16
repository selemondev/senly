import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, X } from "lucide-react";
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
import { ColumnsMenu } from "../../components/columns-menu";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { FailureReasonCell } from "../../components/payment-record-cells";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { TRANSACTION_STATUS_TONES, formatMoney } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
	TRANSACTION_STATUS_LABELS,
	TRANSACTION_TYPE_LABELS,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useTransactionList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { TRANSACTION_CHANNEL_LABELS } from "./channel";
import { transactionQueryFromSearch } from "./search";
import type { TransactionsSearch } from "./search";

const route = getRouteApi("/transactions/");

const ALL = "__all";

const TYPE_ITEMS: Record<string, string> = {
	[ALL]: "All types",
	...TRANSACTION_TYPE_LABELS,
};

const STATUS_ITEMS: Record<string, string> = {
	[ALL]: ALL_STATUSES_LABEL,
	...TRANSACTION_STATUS_LABELS,
};

export const signedAmount = (
	transaction: Pick<TransactionSummary, "type" | "amount" | "currency">,
): string => {
	const money = formatMoney(transaction.amount, transaction.currency);
	return transaction.type === "REFUND" ? `−${money}` : money;
};

const TRANSACTION_COLUMNS: ReadonlyArray<DomainColumn<TransactionSummary>> = [
	idColumn((txn) => txn.id),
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
				<MoneyCell
					amount={txn.amount}
					currency={txn.currency}
					outgoing={txn.type === "REFUND"}
				/>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (txn) => (
			<StatusCell>
				<StatusBadge tone={TRANSACTION_STATUS_TONES[txn.status]}>
					{TRANSACTION_STATUS_LABELS[txn.status]}
				</StatusBadge>
			</StatusCell>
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
		header: "M-PESA receipt",
		kind: "id",
		priority: 3,
		cell: (txn) => (
			<IdCell value={txn.receiptNumber} subject="M-PESA receipt" />
		),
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
		cell: (txn) => (
			<LinkedRecordCell
				link={{ to: "/callbacks/$id", params: { id: txn.callbackId ?? "" } }}
				id={txn.callbackId}
			/>
		),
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
		cell: (txn) => <TimeCell iso={txn.createdAt} />,
	},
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

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "transactions",
		hasRows: list.error === null && rows.length > 0,
	});

	const filters: ListFilter[] = [];
	if (search.type !== undefined) {
		filters.push({
			kind: "value",
			label: "type",
			value: TRANSACTION_TYPE_LABELS[search.type],
		});
	}
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: TRANSACTION_STATUS_LABELS[search.status],
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("transactions", filters);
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

				<div className="domain-list__tools">
					<Select
						items={TYPE_ITEMS}
						value={search.type ?? ALL}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								type:
									value === ALL
										? undefined
										: transactionTypeSchema.parse(value),
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by type"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{TYPE_ITEMS[ALL]}</SelectItem>
							{transactionTypeSchema.options.map((type) => (
								<SelectItem key={type} value={type}>
									{TRANSACTION_TYPE_LABELS[type]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<Select
							items={STATUS_ITEMS}
							value={search.status ?? ALL}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									status:
										value === ALL
											? undefined
											: transactionStatusSchema.parse(value),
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
								<SelectItem value={ALL}>{ALL_STATUSES_LABEL}</SelectItem>
								{transactionStatusSchema.options.map((status) => (
									<SelectItem key={status} value={status}>
										{TRANSACTION_STATUS_LABELS[status]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh transactions"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={TRANSACTION_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				</div>
			</div>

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
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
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
						noun="Transactions"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
