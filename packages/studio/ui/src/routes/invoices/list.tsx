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
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
	ChevronLeft,
	ChevronRight,
	Plus,
	RefreshCw,
	Search,
	X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { invoiceStatusSchema } from "../../../../src/lanes/domain/contract";
import type { InvoiceStatus } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { cursorPager, firstPage, showingLabel } from "../../lib/cursor-pager";
import { formatDate, formatMoney, shortId } from "../../lib/domain-format";
import { useInvoiceList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { INVOICE_STATUSES, InvoiceStatusBadge } from "./detail";
import { invoiceQueryFromSearch, NUMBER_TERM_MAX, PAGE_SIZES } from "./search";
import type { InvoicesSearch } from "./search";
import { InvoiceCreateSheet } from "./write";

const route = getRouteApi("/invoices/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const HEADERS = [
	{ label: "Number", amount: false },
	{ label: "Customer", amount: false },
	{ label: "Status", amount: false },
	{ label: "Total", amount: true },
	{ label: "Amount due", amount: true },
	{ label: "Due date", amount: false },
	{ label: "Created", amount: false },
] as const;

/** "all" sends no filter; every other key is a status the lane filters on. */
const STATUS_ITEMS: Record<"all" | InvoiceStatus, string> = {
	all: "All statuses",
	DRAFT: INVOICE_STATUSES.DRAFT.label,
	OPEN: INVOICE_STATUSES.OPEN.label,
	PAID: INVOICE_STATUSES.PAID.label,
	VOID: INVOICE_STATUSES.VOID.label,
	UNCOLLECTIBLE: INVOICE_STATUSES.UNCOLLECTIBLE.label,
};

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

	// As on the discounts list: the URL takes the settled number untrimmed,
	// and a new number lands on the first page.
	const box = useSearchTerm(search.number, (term) =>
		setSearch({ number: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The number the rows on screen were fetched with; the box runs ahead of
	// it while the reader types, and the empty state names what the lane
	// answered.
	const committed = search.number.trim();

	const clearFilters = (): void => {
		box.clear();
		setSearch({ status: undefined, customer: undefined });
	};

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
	const filtered =
		search.status !== undefined ||
		search.customer !== undefined ||
		committed !== "";
	const status =
		search.status === undefined
			? null
			: INVOICE_STATUSES[search.status].label.toLowerCase();
	// Full sentences per case rather than fragments glued together.
	const emptyTitle =
		committed !== ""
			? `No invoice has the number "${committed}"`
			: search.customer !== undefined
				? status === null
					? "This customer has no invoices"
					: `This customer has no ${status} invoices`
				: status === null
					? "No invoices yet"
					: `No ${status} invoices`;
	const emptyBody =
		committed !== ""
			? "The search matches a whole invoice number, like INV-1001."
			: filtered
				? "Clear the filters to see every invoice."
				: "Invoices appear here as soon as your app, a subscription or Studio creates them.";

	const openInvoice = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/invoices/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Invoices</h1>

				<div className="domain-list__tools">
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
							aria-label="Filter by status"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All statuses</SelectItem>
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
					</div>
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search by number"
							aria-label="Search invoices by number"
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
										// The button leaves with the term; the reader keeps typing.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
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
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, never hidden, with the reason where a screen reader
						// finds it.
						aria-label={
							handshake.readOnly
								? "Create invoice — unavailable, this connector is read-only"
								: "Create invoice"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Create invoice
					</Button>
				</div>
			</div>

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filtered ? (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					) : null}
				</DomainErrorPanel>
			) : (
				<>
					<div
						ref={rowsRef}
						className="domain-rows"
						data-busy={list.isFetching}
						aria-busy={list.isFetching}
					>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead
											key={header.label}
											className={
												header.amount ? "domain-cell--amount" : undefined
											}
										>
											{header.label}
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											{HEADERS.map((header) => (
												<TableCell key={header.label}>
													<Skeleton className="domain-line domain-line--external" />
												</TableCell>
											))}
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length}>
											<div className="domain-empty">
												<p className="domain-empty__title">{emptyTitle}</p>
												<p className="domain-empty__body">{emptyBody}</p>
												{filtered ? (
													<Button
														variant="outline"
														size="sm"
														onClick={clearFilters}
													>
														Clear filters
													</Button>
												) : null}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((invoice) => (
										<TableRow
											key={invoice.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the invoice for the pointer; the
											// number is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openInvoice(invoice.id);
											}}
										>
											<TableCell className="domain-rows__name">
												<Link
													to="/invoices/$id"
													params={{ id: invoice.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
													title={invoice.id}
												>
													<span className="domain-row-link__id" translate="no">
														{invoice.number}
													</span>
												</Link>
											</TableCell>
											<TableCell className="domain-rows__email">
												<Link
													to="/customers/$id"
													params={{ id: invoice.customerId }}
													className="domain-row-link"
													title={invoice.customerName ?? invoice.customerId}
												>
													{invoice.customerName === null ? (
														<span translate="no">
															{shortId(invoice.customerId)}
														</span>
													) : (
														<span className="domain-cell__clip">
															{invoice.customerName}
														</span>
													)}
												</Link>
											</TableCell>
											<TableCell>
												<InvoiceStatusBadge status={invoice.status} />
											</TableCell>
											<TableCell className="domain-cell--amount">
												{formatMoney(invoice.total, invoice.currency)}
											</TableCell>
											<TableCell className="domain-cell--amount">
												{formatMoney(invoice.amountDue, invoice.currency)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={invoice.dueDate ?? undefined}
											>
												{formatDate(invoice.dueDate)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={invoice.createdAt}
											>
												{formatDate(invoice.createdAt)}
											</TableCell>
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">{showingLabel(pager)}</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: unknown) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										...firstPage,
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Invoices per page"
								>
									<SelectValue>
										{(selected: unknown) => `${String(selected)} per page`}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{PAGE_SIZES.map((size) => (
										<SelectItem key={size} value={String(size)}>
											{size} per page
										</SelectItem>
									))}
								</SelectContent>
							</Select>

							<Button
								variant="outline"
								size="icon"
								aria-label="Previous page"
								disabled={pager.previous === null}
								focusableWhenDisabled
								onClick={() => {
									if (pager.previous !== null) setSearch(pager.previous);
								}}
							>
								<ChevronLeft size={14} aria-hidden="true" />
							</Button>
							<Button
								variant="outline"
								size="icon"
								aria-label="Next page"
								disabled={pager.next === null}
								focusableWhenDisabled
								onClick={() => {
									if (pager.next !== null) setSearch(pager.next);
								}}
							>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>
					</div>
				</>
			)}
			<InvoiceCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
