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
import { formatMoney, shortId } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useReceiptList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	RECEIPT_MATCH_LABELS,
	RECEIPT_MATCH_TONES,
	receiptQueryFromSearch,
} from "./search";
import type { ReceiptsSearch } from "./search";

import "./receipts.css";

const route = getRouteApi("/receipts/");

/** A filter's "no filter" option — a Select needs a non-empty value. */
const ALL = "__all";

const MATCH_ITEMS: Record<string, string> = {
	[ALL]: ALL_STATUSES_LABEL,
	...RECEIPT_MATCH_LABELS,
};

const SEARCH_LABEL = "receipt number, account, phone or name";

/** Short enough for the shared 288px search box; the aria-label names every field in full. */
const SEARCH_PLACEHOLDER = "Receipt, account, phone or name";

const empty = <span className="domain-cell__empty">—</span>;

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
	if (receipt.payerName !== null) {
		return (
			<span className="receipt-payer">
				<span className="domain-cell__clip">{receipt.payerName}</span>
				{masked}
			</span>
		);
	}
	if (receipt.payerPhone === "") return empty;
	return (
		<span className="receipt-payer">
			<span className="domain-cell__clip" translate="no">
				{receipt.payerPhone}
			</span>
			{masked}
		</span>
	);
};

const RECEIPT_COLUMNS: ReadonlyArray<DomainColumn<ReceiptSummary>> = [
	idColumn((receipt) => receipt.id),
	{
		id: "receiptNumber",
		header: "Receipt number",
		kind: "id",
		priority: 1,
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
			<StatusCell>
				<ReceiptMatchBadge match={receipt.match} />
			</StatusCell>
		),
	},
	{
		id: "payer",
		header: "Payer",
		kind: "text",
		priority: 2,
		title: (receipt) =>
			[receipt.payerName, receipt.payerPhone]
				.filter((part) => part !== null && part !== "")
				.join(", ") || undefined,
		cell: (receipt) => <PayerCell receipt={receipt} />,
	},
	{
		id: "accountNumber",
		header: "Account number",
		kind: "id",
		priority: 3,
		title: (receipt) => receipt.accountReference,
		cell: (receipt) =>
			receipt.accountReference === "" ? (
				empty
			) : (
				<span className="domain-cell__clip" translate="no">
					{receipt.accountReference}
				</span>
			),
	},
	{
		id: "invoice",
		header: "Invoice",
		kind: "text",
		priority: 3,
		title: (receipt) => receipt.invoiceId ?? undefined,
		cell: (receipt) =>
			receipt.invoiceId === null ? (
				empty
			) : (
				<Link
					to="/invoices/$id"
					params={{ id: receipt.invoiceId }}
					className="domain-row-link"
				>
					<span className="domain-row-link__id" translate="no">
						{receipt.invoiceNumber ?? shortId(receipt.invoiceId)}
					</span>
				</Link>
			),
	},
	{
		id: "paybill",
		header: "Paybill",
		kind: "id",
		priority: 3,
		cell: (receipt) => <span translate="no">{receipt.paybill}</span>,
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		cell: (receipt) => formatMoney(receipt.amount, receipt.currency),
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

	const setSearch = (patch: Partial<ReceiptsSearch>): void => {
		// `replace` so paging does not fill history the back button must walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Untrimmed, so typing a space between words survives; a new term resets the cursor to page one.
	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The box runs ahead of the fetch, so the empty state names the term the lane answered.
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
										// The button leaves with the term, so focus returns to the box.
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
							variant="ghost"
							size="icon"
							className="domain-list__refresh"
							aria-label="Refresh"
							data-busy={list.isFetching}
							onClick={() => {
								void list.refetch();
							}}
						>
							<RefreshCw size={14} aria-hidden="true" />
						</Button>
					</div>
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
