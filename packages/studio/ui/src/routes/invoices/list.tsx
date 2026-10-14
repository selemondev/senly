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
import { Plus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { invoiceStatusSchema } from "../../../../src/lanes/domain/contract";
import type {
	InvoiceStatus,
	InvoiceSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useInvoiceList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { INVOICE_STATUSES, InvoiceStatusBadge } from "./detail";
import { showsAmountDue } from "./format";
import { invoiceQueryFromSearch, NUMBER_TERM_MAX } from "./search";
import type { InvoicesSearch } from "./search";
import { InvoiceCreateSheet } from "./write";

const route = getRouteApi("/invoices/");

const STATUS_ITEMS: Record<"all" | InvoiceStatus, string> = {
	all: ALL_STATUSES_LABEL,
	DRAFT: INVOICE_STATUSES.DRAFT.label,
	OPEN: INVOICE_STATUSES.OPEN.label,
	PAID: INVOICE_STATUSES.PAID.label,
	VOID: INVOICE_STATUSES.VOID.label,
	UNCOLLECTIBLE: INVOICE_STATUSES.UNCOLLECTIBLE.label,
};

const INVOICE_COLUMNS: ReadonlyArray<DomainColumn<InvoiceSummary>> = [
	idColumn((invoice) => invoice.id),
	{
		id: "number",
		header: "Number",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		title: (invoice) => invoice.number,
		cell: (invoice) => (
			<Link
				to="/invoices/$id"
				params={{ id: invoice.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{invoice.number}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (invoice) => (
			<InvoiceStatusBadge status={invoice.status} dueDate={invoice.dueDate} />
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (invoice) => (
			<CustomerCell id={invoice.customerId} name={invoice.customerName} />
		),
	},
	{
		id: "due",
		header: "Due",
		kind: "date",
		priority: 2,
		cell: (invoice) =>
			invoice.dueDate === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<TimeCell iso={invoice.dueDate} format="date" />
			),
	},
	{
		id: "paid",
		header: "Paid",
		kind: "date",
		priority: 3,
		cell: (invoice) =>
			invoice.paidAt === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<TimeCell iso={invoice.paidAt} format="date" />
			),
	},
	{
		id: "total",
		header: "Amount",
		kind: "money",
		priority: 2,
		cell: (invoice) => formatMoney(invoice.total, invoice.currency),
	},
	{
		id: "amountDue",
		header: "Amount due",
		kind: "money",
		priority: 3,
		cell: (invoice) =>
			showsAmountDue(invoice.status) ? (
				formatMoney(invoice.amountDue, invoice.currency)
			) : (
				<span className="domain-cell__empty">—</span>
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (invoice) => <TimeCell iso={invoice.createdAt} />,
	},
];

export const InvoicesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => invoiceQueryFromSearch(search), [search]);
	const list = useInvoiceList(client, query);

	const setSearch = (patch: Partial<InvoicesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Untrimmed, so typing a space survives; a new number resets the cursor to page one.
	const box = useSearchTerm(search.number, (term) =>
		setSearch({ number: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The box runs ahead of the fetch, so the empty state names the number the lane answered.
	const committed = search.number.trim();
	const customerLabel = useCustomerLabel(search.customer);

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "invoices",
		search: { ref: searchInput, label: "Search invoices" },
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create invoice", run: () => setCreating(true) },
	});

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: INVOICE_STATUSES[search.status].label,
		});
	}
	if (committed !== "") {
		filters.push({ kind: "term", label: "number", value: committed });
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("invoices", filters);

	const clearFilters = (): void => {
		box.clear();
		setSearch({ status: undefined, customer: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Invoices</h1>
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create invoice", READ_ONLY_REASON)
								: "Create invoice"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Create invoice
					</Button>
				</div>

				<div className="domain-list__tools">
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Exact number, e.g. INV-1001"
							aria-label="Search invoices by exact number, e.g. INV-1001"
							autoComplete="off"
							spellCheck={false}
							translate="no"
							maxLength={NUMBER_TERM_MAX}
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
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? "all"}
						onValueChange={(next: unknown) => {
							const parsed = invoiceStatusSchema.safeParse(next);
							setSearch({
								status: parsed.success ? parsed.data : undefined,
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
							<SelectItem value="all">{ALL_STATUSES_LABEL}</SelectItem>
							{invoiceStatusSchema.options.map((option) => (
								<SelectItem key={option} value={option}>
									{INVOICE_STATUSES[option].label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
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
								size="icon"
								aria-label="Clear customer filter"
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X size={14} aria-hidden="true" />
							</Button>
						)}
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
						label="Invoices"
						columns={INVOICE_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No invoices yet"
									body="Invoices appear here as soon as the API, a subscription or Studio creates one."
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
						noun="Invoices"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
			<InvoiceCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
