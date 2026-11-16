import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, X } from "lucide-react";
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
} from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
import { CustomerCell } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useReceiptList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	RECEIPT_MATCH_LABELS,
	RECEIPT_MATCH_REASON_LABELS,
	RECEIPT_MATCH_TONES,
	receiptQueryFromSearch,
} from "./search";
import type { ReceiptsSearch } from "./search";

import "./receipts.css";

const route = getRouteApi("/receipts/");

const ALL = "__all";

const MATCH_ITEMS: Record<string, string> = {
	[ALL]: ALL_STATUSES_LABEL,
	...RECEIPT_MATCH_LABELS,
};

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
	<span className="domain-note" title="M-Pesa hid part of this phone number">
		Masked
	</span>
);

const PayerCell = ({ receipt }: { receipt: ReceiptSummary }): ReactElement => {
	const masked = receipt.payerPhoneMasked ? <MaskedNote /> : null;
	const hasPhone = receipt.payerPhone !== "";
	if (receipt.payerName === null && !hasPhone) return <EmptyCell />;
	return (
		<span className="receipt-payer">
			{receipt.payerName === null ? null : (
				<span className="domain-cell__clip">{receipt.payerName}</span>
			)}
			{hasPhone ? (
				<span className="domain-cell__clip" translate="no">
					{receipt.payerPhone}
				</span>
			) : null}
			{masked}
		</span>
	);
};

const RECEIPT_COLUMNS: ReadonlyArray<DomainColumn<ReceiptSummary>> = [
	idColumn((receipt) => receipt.id),
	{
		id: "receiptNumber",
		header: "M-PESA receipt",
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
		cell: (receipt) => (
			<StatusCell
				note={
					receipt.matchReason === null
						? undefined
						: RECEIPT_MATCH_REASON_LABELS[receipt.matchReason]
				}
			>
				<ReceiptMatchBadge match={receipt.match} />
			</StatusCell>
		),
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
			`BillRefNumber, as typed by the payer: ${receipt.accountReference}`,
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
		cell: (receipt) => (
			<LinkedRecordCell
				link={{
					to: "/callbacks/$id",
					params: { id: receipt.callbackId ?? "" },
				}}
				id={receipt.callbackId}
			/>
		),
	},
	{
		id: "shortcode",
		header: "Shortcode",
		kind: "id",
		priority: 3,
		cell: (receipt) => <IdCell value={receipt.paybill} subject="shortcode" />,
	},
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 3,
		cell: (receipt) => <TimeCell iso={receipt.receivedAt} />,
	},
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

	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({ kind: "term", label: SEARCH_LABEL, value: committed });
	}
	if (search.match !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: RECEIPT_MATCH_LABELS[search.match],
		});
	}
	const filtered = emptyFilterCopy("receipts", filters);
	const clearFilters = (): void => {
		box.clear();
		setSearch({ match: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Receipts</h1>
				</div>

				<div className="domain-list__tools">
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
					<div className="domain-list__group">
						<Select
							items={MATCH_ITEMS}
							value={search.match ?? ALL}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									match:
										value === ALL ? undefined : receiptMatchSchema.parse(value),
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
								{receiptMatchSchema.options.map((match) => (
									<SelectItem key={match} value={match}>
										{RECEIPT_MATCH_LABELS[match]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							variant={search.match === "unmatched" ? "secondary" : "outline"}
							aria-pressed={search.match === "unmatched"}
							onClick={() =>
								setSearch({
									match: search.match === "unmatched" ? undefined : "unmatched",
									...firstPage,
								})
							}
						>
							Unmatched
						</Button>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh receipts"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={RECEIPT_COLUMNS}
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
						label="Receipts"
						columns={RECEIPT_COLUMNS}
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No receipts yet"
									body="Paybill payments appear here when M-Pesa confirms them."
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
						noun="Receipts"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
