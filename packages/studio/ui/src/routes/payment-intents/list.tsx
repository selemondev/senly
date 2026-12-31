import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { CreditCard, RefreshCw, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { paymentIntentStatusSchema } from "../../../../src/lanes/domain/contract";
import type { PaymentIntentSummary } from "../../../../src/lanes/domain/contract";
import {
	EmptyCell,
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import { CreatedBeforeChip } from "../../components/created-before-chip";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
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
import { failureTitle } from "../../components/payment-error";
import {
	FailureReasonCell,
	IntentCallbackCell,
} from "../../components/payment-record-cells";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatListTime,
	PAYMENT_INTENT_STATUS_TONES,
} from "../../lib/domain-format";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useFacetCounts,
	useListTotal,
	usePaymentIntentList,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { REFUND_UNAVAILABLE } from "../refunds/write";
import { useListHotkeys } from "../use-list-hotkeys";
import { PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { RowRefund } from "./row-refund";
import { paymentIntentQueryFromSearch } from "./search";
import type { PaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/");

const STATUS_OPTIONS = paymentIntentStatusSchema.options.map((status) => ({
	value: status,
	label: PAYMENT_INTENT_STATUS_LABELS[status],
	tone: PAYMENT_INTENT_STATUS_TONES[status],
}));

const SourceCell = ({
	intent,
}: {
	intent: PaymentIntentSummary;
}): ReactElement => {
	if (intent.invoiceId !== null) {
		return (
			<LinkedRecordCell
				link={{ to: "/invoices/$id", params: { id: intent.invoiceId } }}
				id={intent.invoiceId}
			/>
		);
	}
	if (intent.subscriptionId !== null) {
		return (
			<LinkedRecordCell
				link={{
					to: "/subscriptions/$id",
					params: { id: intent.subscriptionId },
				}}
				id={intent.subscriptionId}
			/>
		);
	}
	return <span>Direct API call</span>;
};

const INTENT_COLUMNS: ReadonlyArray<DomainColumn<PaymentIntentSummary>> = [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		required: true,
		cell: (intent) => (
			<Link
				to="/payment-intents/$id"
				params={{ id: intent.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<MoneyCell amount={intent.amount} currency={intent.currency} />
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (intent) => (
			<StatusBadge
				tone={PAYMENT_INTENT_STATUS_TONES[intent.status]}
				title={
					intent.status === "FAILED"
						? failureTitle(intent.failureCode, intent.failureMessage)
						: undefined
				}
			>
				{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
			</StatusBadge>
		),
	},
	{
		id: "reconciliation",
		header: "Reconciliation",
		kind: "status",
		priority: 2,
		cell: (intent) =>
			intent.needsReconciliation ? (
				<StatusBadge tone="warning">Needs review</StatusBadge>
			) : (
				<EmptyCell />
			),
	},
	{
		id: "failureReason",
		header: "Failure reason",
		kind: "text",
		priority: 2,
		cell: (intent) => (
			<FailureReasonCell
				providerCode={intent.providerCode}
				message={intent.failureMessage}
				code={intent.failureCode}
			/>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (intent) => (
			<CustomerCell id={intent.customerId} name={intent.customerName} />
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 3,
		cell: (intent) => <TextCell value={intent.phoneNumber} identifier />,
	},
	{
		id: "callback",
		header: "Callback",
		kind: "status",
		priority: 3,
		cell: (intent) => (
			<IntentCallbackCell
				state={intent.callback}
				processing={intent.status === "PROCESSING"}
			/>
		),
	},
	{
		id: "receipt",
		header: "Receipt",
		kind: "id",
		priority: 3,
		cell: (intent) => <IdCell value={intent.receiptNumber} subject="receipt" />,
	},
	{
		id: "source",
		header: "Source",
		kind: "text",
		priority: 3,
		cell: (intent) => <SourceCell intent={intent} />,
	},
	{
		id: "description",
		header: "Description",
		kind: "text",
		priority: 3,
		cell: (intent) => <TextCell value={intent.description} clip />,
	},
	{
		id: "checkoutRequestId",
		header: "Checkout request ID",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (intent) => (
			<IdCell value={intent.checkoutRequestId} subject="checkout request ID" />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (intent) => <TimeCell iso={intent.createdAt} />,
	},
	idColumn((intent) => intent.id),
];

export const PaymentIntentsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => paymentIntentQueryFromSearch(search), [search]);
	const list = usePaymentIntentList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const customerLabel = useCustomerLabel(search.customer);

	const setSearch = (patch: Partial<PaymentIntentsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"payment-intents",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const { handshake } = useConnection();
	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);
	const committed = (search.q ?? "").trim();
	const [refunding, setRefunding] = useState<string | null>(null);
	const [refundOpen, setRefundOpen] = useState(false);
	const stopRefund = useCallback(() => setRefunding(null), []);

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "payment_intents",
		search: { ref: searchInput, label: "Search payment intents" },
		hasRows: list.error === null && rows.length > 0,
	});
	const rowItems = (intent: PaymentIntentSummary): DetailMenuItem[] =>
		intent.status === "SUCCEEDED"
			? [
					{
						id: "refund",
						label: "Refund…",
						disabledReason: handshake.readOnly
							? READ_ONLY_REASON
							: intent.supportsRefunds
								? null
								: REFUND_UNAVAILABLE,
						onSelect: () => {
							setRefunding(intent.id);
							setRefundOpen(true);
						},
					},
				]
			: [];

	const statusCounts = useFacetCounts(client, "payment_intents", "status");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({
			kind: "term",
			label: "ID, customer or provider reference",
			value: committed,
		});
	}
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => PAYMENT_INTENT_STATUS_LABELS[status]),
			),
		});
	}
	if (search.reconciliation === true) {
		filters.push({
			kind: "value",
			label: "reconciliation",
			value: "needed",
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	if (search.created_before !== undefined) {
		filters.push({
			kind: "value",
			label: "created before",
			value: formatListTime(search.created_before),
		});
	}
	const filtered = emptyFilterCopy("payment intents", filters);
	const total = listTotal(
		useListTotal(client, "payment_intents", filtered === null),
		filters.length,
		[{ counts: statusCounts, selected: search.status }],
	);
	const clearFilters = (): void => {
		box.clear();
		setSearch({
			status: undefined,
			customer: undefined,
			reconciliation: undefined,
			created_before: undefined,
			...firstPage,
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Payment intents</h1>
				</div>
			</div>

			<DataTableToolbar
				search={
					<ListSearch
						box={box}
						inputRef={searchInput}
						placeholder="Search ID, customer or reference"
						label="Search payment intents by ID, customer name, email, phone or provider reference"
						identifier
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
								const parsed = paymentIntentStatusSchema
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
						<Button
							variant="outline"
							size="sm"
							aria-pressed={search.reconciliation === true}
							onClick={() =>
								setSearch({
									reconciliation:
										search.reconciliation === true ? undefined : true,
									...firstPage,
								})
							}
						>
							Needs reconciliation
						</Button>
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh payment intents"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={INTENT_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

			{search.customer === undefined &&
			search.created_before === undefined ? null : (
				<div className="domain-chip-group">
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
					{search.created_before === undefined ? null : (
						<CreatedBeforeChip
							iso={search.created_before}
							onClear={() =>
								setSearch({ created_before: undefined, ...firstPage })
							}
						/>
					)}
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
						label="Payment intents"
						columns={INTENT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(intent) => ({
							open: (
								<Link
									to="/payment-intents/$id"
									params={{ id: intent.id }}
									state={{ from: "list" }}
								/>
							),
							table: "payment_intents",
							items: rowItems(intent),
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<CreditCard />}
									title="No payment intents yet"
									body="Payment intents appear here as the app creates them."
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
			{refunding === null ? null : (
				<RowRefund
					key={refunding}
					paymentIntentId={refunding}
					open={refundOpen}
					onOpenChange={setRefundOpen}
					onDone={stopRefund}
				/>
			)}
		</div>
	);
};
