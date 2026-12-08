import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Receipt, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import { receiptMatchSchema } from "../../../../src/lanes/domain/contract";
import type {
	ReceiptMatch,
	ReceiptSummary,
} from "../../../../src/lanes/domain/contract";
import {
	EmptyCell,
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import { CustomerCell } from "../../components/customer-cell";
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
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { receiptReviewReasonLabel } from "../../lib/domain-labels";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useListTotal, useReceiptList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { receiptAssetAmount } from "./format";
import {
	RECEIPT_MATCH_LABELS,
	RECEIPT_MATCH_REASON_LABELS,
	RECEIPT_MATCH_TONES,
	receiptQueryFromSearch,
} from "./search";
import type { ReceiptsSearch } from "./search";

import "./receipts.css";

const route = getRouteApi("/receipts/");

const MATCH_OPTIONS = receiptMatchSchema.options.map((match) => ({
	value: match,
	label: RECEIPT_MATCH_LABELS[match],
}));

const SEARCH_LABEL = "receipt number, account, phone or name";

const SEARCH_PLACEHOLDER = "Receipt, account, phone or name";

export const ReceiptMatchBadge = ({
	match,
}: {
	match: ReceiptMatch;
}): ReactElement => (
	<StatusBadge tone={RECEIPT_MATCH_TONES[match]}>
		{RECEIPT_MATCH_LABELS[match]}
	</StatusBadge>
);

const MaskedNote = (): ReactElement => (
	<span
		className="domain-note"
		title="The provider masked part of this identifier"
	>
		Masked
	</span>
);

const PayerCell = ({ receipt }: { receipt: ReceiptSummary }): ReactElement => {
	const masked = receipt.payerPhoneMasked ? <MaskedNote /> : null;
	const identifier =
		receipt.payerIdentifier ?? receipt.payer?.display ?? receipt.payerPhone;
	const hasIdentifier = identifier !== "";
	if (receipt.payerName === null && !hasIdentifier) return <EmptyCell />;
	return (
		<span className="receipt-payer">
			{receipt.payerName === null ? null : (
				<span className="domain-cell__clip">{receipt.payerName}</span>
			)}
			{hasIdentifier ? (
				<span className="domain-cell__clip" translate="no" title={identifier}>
					{identifier}
				</span>
			) : null}
			{masked}
		</span>
	);
};

const SCREENING_TONES = {
	clear: "positive",
	flagged: "warning",
	blocked: "negative",
	unknown: "neutral",
} as const;

export const RECEIPT_COLUMNS: ReadonlyArray<DomainColumn<ReceiptSummary>> = [
	{
		id: "receiptNumber",
		header: "Receipt",
		kind: "id",
		priority: 1,
		required: true,
		title: (receipt) => receipt.receiptNumber,
		cell: (receipt) => (
			<Link
				to="/receipts/$id"
				params={{ id: receipt.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{receipt.receiptNumber}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (receipt) => <ReceiptMatchBadge match={receipt.match} />,
	},
	{
		id: "matchReason",
		header: "Reason",
		kind: "text",
		priority: 2,
		cell: (receipt) => (
			<TextCell
				value={
					receipt.reviewReason !== null
						? receiptReviewReasonLabel(receipt.reviewReason)
						: receipt.matchReason === null
							? null
							: RECEIPT_MATCH_REASON_LABELS[receipt.matchReason]
				}
				clip
			/>
		),
	},
	{
		id: "network",
		header: "Network",
		kind: "text",
		priority: 1,
		cell: (receipt) => {
			const label = receipt.networkName ?? receipt.network;
			return label === null ? <EmptyCell /> : <span>{label}</span>;
		},
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		cell: (receipt) => (
			<MoneyCell amount={receipt.amount} currency={receipt.currency} />
		),
	},
	{
		id: "assetAmount",
		header: "Asset amount",
		kind: "money",
		priority: 2,
		cell: (receipt) => {
			const amount = receiptAssetAmount(receipt);
			return amount === null ? (
				<EmptyCell />
			) : (
				<span translate="no">{amount}</span>
			);
		},
	},
	{
		id: "reviewReason",
		header: "Review reason",
		kind: "text",
		priority: 3,
		cell: (receipt) =>
			receipt.reviewReason === null ? (
				<EmptyCell />
			) : (
				<span>{receiptReviewReasonLabel(receipt.reviewReason)}</span>
			),
	},
	{
		id: "screening",
		header: "Screening",
		kind: "status",
		priority: 3,
		cell: (receipt) =>
			receipt.screening === null ? (
				<EmptyCell />
			) : (
				<StatusBadge
					tone={SCREENING_TONES[receipt.screening.status] ?? "neutral"}
				>
					{receiptReviewReasonLabel(receipt.screening.status)}
				</StatusBadge>
			),
	},
	{
		id: "unapplied",
		header: "Unapplied",
		kind: "money",
		priority: 3,
		cell: (receipt) => (
			<MoneyCell amount={receipt.unappliedAmount} currency={receipt.currency} />
		),
	},
	{
		id: "payer",
		header: "Payer",
		kind: "text",
		priority: 2,
		cell: (receipt) => <PayerCell receipt={receipt} />,
	},
	{
		id: "accountNumber",
		header: "Account number",
		kind: "id",
		priority: 3,
		title: (receipt) =>
			`Account reference entered by the payer: ${receipt.accountReference}`,
		cell: (receipt) => (
			<IdCell value={receipt.accountReference} subject="account number" />
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (receipt) => (
			<CustomerCell id={receipt.customerId} name={receipt.customerName} />
		),
	},
	{
		id: "invoice",
		header: "Invoice",
		kind: "text",
		priority: 3,
		cell: (receipt) =>
			receipt.invoiceId === null ? (
				<EmptyCell />
			) : (
				<LinkedRecordCell
					link={{ to: "/invoices/$id", params: { id: receipt.invoiceId } }}
					id={receipt.invoiceId}
					label={receipt.invoiceNumber ?? undefined}
				/>
			),
	},
	{
		id: "callback",
		header: "Callback",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (receipt) => <IdCell value={receipt.callbackId} subject="Callback" />,
	},
	{
		id: "paymentLine",
		header: "Payment line",
		kind: "id",
		priority: 3,
		cell: (receipt) => (
			<IdCell
				value={receipt.paymentLine?.text ?? receipt.paybill}
				subject="payment line"
			/>
		),
	},
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (receipt) => <TimeCell iso={receipt.receivedAt} />,
	},
	idColumn((receipt) => receipt.id),
];

export const ReceiptsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => receiptQueryFromSearch(search), [search]);
	const list = useReceiptList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<ReceiptsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("receipts", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	const committed = (search.q ?? "").trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "receipts",
		search: { ref: searchInput, label: "Search receipts" },
		hasRows: list.error === null && rows.length > 0,
	});

	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};
	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({ kind: "term", label: SEARCH_LABEL, value: committed });
	}
	if (search.match !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.match.map((match) => RECEIPT_MATCH_LABELS[match]),
			),
		});
	}
	if (search.review_reason !== undefined) {
		filters.push({
			kind: "value",
			label: "review reason",
			value: receiptReviewReasonLabel(search.review_reason),
		});
	}
	const filtered = emptyFilterCopy("receipts", filters);
	const total = useListTotal(client, "receipts", filtered === null);
	const clearFilters = (): void => {
		box.clear();
		setSearch({ match: undefined, review_reason: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Receipts</h1>
				</div>
			</div>

			<DataTableToolbar
				search={
					<InputGroup className="domain-search receipt-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder={SEARCH_PLACEHOLDER}
							aria-label={`Search receipts by ${SEARCH_LABEL}`}
							aria-keyshortcuts="/"
							autoComplete="off"
							spellCheck={false}
							onChange={(event) => box.change(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") box.submit();
							}}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{box.term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										box.clear();
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
				}
				filters={
					<>
						<FacetFilter
							title="Status"
							options={MATCH_OPTIONS}
							selected={search.match ?? []}
							onChange={(values) => {
								const parsed = receiptMatchSchema.array().safeParse(values);
								setSearch({
									match:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<Button
							variant={
								search.review_reason === "low_value" ? "secondary" : "outline"
							}
							size="sm"
							aria-pressed={search.review_reason === "low_value"}
							onClick={() =>
								setSearch({
									review_reason:
										search.review_reason === "low_value"
											? undefined
											: "low_value",
									...firstPage,
								})
							}
						>
							Low value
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
							aria-label="Refresh receipts"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={RECEIPT_COLUMNS}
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
						label="Receipts"
						columns={RECEIPT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(receipt) => ({
							open: (
								<Link
									to="/receipts/$id"
									params={{ id: receipt.id }}
									state={{ from: "list" }}
								/>
							),
							table: "receipts",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Receipt />}
									title="No receipts yet"
									body="Incoming payments appear here when a provider confirms them."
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
