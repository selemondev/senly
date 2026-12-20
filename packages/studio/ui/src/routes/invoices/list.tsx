import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { FileText, Plus, RefreshCw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { InvoiceListRow } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import {
	EmptyCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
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
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	PAYMENT_INTENT_STATUS_TONES,
	type StatusTone,
} from "../../lib/domain-format";
import { sentenceCase } from "../../lib/domain-labels";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useFacetCounts,
	useInvoiceList,
	useListTotal,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { PAYMENT_INTENT_STATUS_LABELS } from "../payment-intents/format";
import { useListHotkeys } from "../use-list-hotkeys";
import { invoiceActionsFor } from "./actions";
import { INVOICE_STATUSES, InvoiceStatusBadge } from "./detail";
import { invoiceDueDate, invoiceNumberLabel, showsAmountDue } from "./format";
import {
	invoiceFacetSchema,
	invoiceQueryFromSearch,
	NUMBER_TERM_MAX,
} from "./search";
import type { InvoiceFacet, InvoicesSearch } from "./search";
import { InvoiceCreateSheet, InvoiceFinalActionDialog } from "./write";
import type { FinalAction } from "./write";

const route = getRouteApi("/invoices/");

const COUNT = new Intl.NumberFormat();

const INVOICE_FACETS = {
	DRAFT: INVOICE_STATUSES.DRAFT,
	OPEN: INVOICE_STATUSES.OPEN,
	PAST_DUE: { label: "Past due", tone: "warning" },
	PAID: INVOICE_STATUSES.PAID,
	VOID: INVOICE_STATUSES.VOID,
	UNCOLLECTIBLE: INVOICE_STATUSES.UNCOLLECTIBLE,
} as const satisfies Record<InvoiceFacet, { label: string; tone: StatusTone }>;

const STATUS_OPTIONS = Object.entries(INVOICE_FACETS).map(([value, badge]) => ({
	value,
	...badge,
}));

const ROW_ACTION_LABELS: Record<FinalAction, string> = {
	finalize: "Finalize invoice…",
	void: "Void invoice…",
	mark_uncollectible: "Mark uncollectible…",
};

type RowDialog = {
	invoice: InvoiceListRow;
	action: FinalAction;
	open: boolean;
};

const INVOICE_COLUMNS: ReadonlyArray<DomainColumn<InvoiceListRow>> = [
	{
		id: "number",
		header: "Number",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		required: true,
		title: (invoice) => invoiceNumberLabel(invoice),
		cell: (invoice) => (
			<Link
				to="/invoices/$id"
				params={{ id: invoice.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{invoiceNumberLabel(invoice)}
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
		id: "total",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (invoice) => (
			<MoneyCell amount={invoice.total} currency={invoice.currency} />
		),
	},
	{
		id: "amountDue",
		header: "Amount due",
		kind: "money",
		priority: 2,
		cell: (invoice) =>
			showsAmountDue(invoice.status) ? (
				<MoneyCell amount={invoice.amountDue} currency={invoice.currency} />
			) : (
				<EmptyCell />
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
		id: "subscription",
		header: "Subscription",
		kind: "id",
		priority: 3,
		cell: (invoice) => (
			<LinkedRecordCell
				link={{
					to: "/subscriptions/$id",
					params: { id: invoice.subscriptionId ?? "" },
				}}
				id={invoice.subscriptionId}
			/>
		),
	},
	{
		id: "billingReason",
		header: "Billing reason",
		kind: "text",
		priority: 3,
		cell: (invoice) => (
			<TextCell
				value={
					invoice.billingReason === null
						? null
						: sentenceCase(invoice.billingReason)
				}
			/>
		),
	},
	{
		id: "attempts",
		header: "Payment attempts",
		kind: "count",
		priority: 2,
		cell: (invoice) => COUNT.format(invoice.attemptCount),
	},
	{
		id: "nextReminder",
		header: "Next email reminder",
		kind: "datetime",
		priority: 3,
		cell: (invoice) =>
			invoice.nextReminderAt === null ? (
				<EmptyCell />
			) : (
				<TimeCell iso={invoice.nextReminderAt} />
			),
	},
	{
		id: "paymentIntent",
		header: "Payment",
		kind: "status",
		priority: 2,
		cell: (invoice) =>
			invoice.paymentIntent === null ? (
				<EmptyCell />
			) : (
				<StatusBadge
					tone={PAYMENT_INTENT_STATUS_TONES[invoice.paymentIntent.status]}
				>
					{PAYMENT_INTENT_STATUS_LABELS[invoice.paymentIntent.status]}
				</StatusBadge>
			),
	},
	{
		id: "paymentIntentId",
		header: "Payment intent",
		kind: "id",
		priority: 3,
		cell: (invoice) =>
			invoice.paymentIntent === null ? (
				<EmptyCell />
			) : (
				<LinkedRecordCell
					link={{
						to: "/payment-intents/$id",
						params: { id: invoice.paymentIntent.id },
					}}
					id={invoice.paymentIntent.id}
				/>
			),
	},
	{
		id: "accountNumber",
		header: "Account number",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		title: () => "Payment reference shown to the payer",
		cell: (invoice) => <TextCell value={invoice.accountNumber} identifier />,
	},
	{
		id: "due",
		header: "Due",
		kind: "date",
		priority: 2,
		cell: (invoice) => <TimeCell iso={invoiceDueDate(invoice)} format="date" />,
	},
	{
		id: "paid",
		header: "Paid at",
		kind: "date",
		priority: 3,
		cell: (invoice) => <TimeCell iso={invoice.paidAt} format="date" />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (invoice) => (
			<TimeCell iso={invoice.createdAt} testClock={invoice.testClock} />
		),
	},
	idColumn((invoice) => invoice.id),
];

export const InvoicesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => invoiceQueryFromSearch(search), [search]);
	const list = useInvoiceList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<InvoicesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("invoices", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const box = useSearchTerm(search.number, (term) =>
		setSearch({ number: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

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
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const [dialog, setDialog] = useState<RowDialog | null>(null);
	const rowItems = (invoice: InvoiceListRow): DetailMenuItem[] =>
		invoiceActionsFor(invoice.status, invoice.draftLineCount).flatMap(
			({ action, disabledReason }) =>
				action === "edit" || action === "add_line"
					? []
					: [
							{
								id: action,
								label: ROW_ACTION_LABELS[action],
								destructive: action !== "finalize",
								disabledReason: readOnly ?? disabledReason,
								onSelect: () => setDialog({ invoice, action, open: true }),
							},
						],
		);

	const statusCounts = useFacetCounts(client, "invoices", "status");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => INVOICE_FACETS[status].label),
			),
		});
	}
	if (committed !== "") {
		filters.push({ kind: "term", label: "number", value: committed });
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("invoices", filters);
	const total = listTotal(
		useListTotal(client, "invoices", filtered === null),
		filters.length,
		[{ counts: statusCounts, selected: search.status }],
	);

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
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create invoice", READ_ONLY_REASON)
								: "Create invoice"
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						Create invoice
					</Button>
				</div>
			</div>

			<DataTableToolbar
				search={
					<ListSearch
						box={box}
						inputRef={searchInput}
						placeholder="Invoice number"
						label="Search invoices by exact number, e.g. INV-1001"
						identifier
						maxLength={NUMBER_TERM_MAX}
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
								const parsed = invoiceFacetSchema.array().safeParse(values);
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
							aria-label="Refresh invoices"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={INVOICE_COLUMNS}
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
						label="Invoices"
						columns={INVOICE_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(invoice) => ({
							open: (
								<Link
									to="/invoices/$id"
									params={{ id: invoice.id }}
									state={{ from: "list" }}
								/>
							),
							table: "invoices",
							items: rowItems(invoice),
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<FileText />}
									title="No invoices yet"
									body="Invoices appear here as soon as the API, a subscription or Studio creates one."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												Create invoice
											</Button>
										)
									}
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
			<InvoiceCreateSheet open={creating} onOpenChange={setCreating} />
			{dialog === null ? null : (
				<InvoiceFinalActionDialog
					invoice={dialog.invoice}
					action={dialog.action}
					landing={rowsRef}
					open={dialog.open}
					onOpenChange={(open) =>
						setDialog((current) => current && { ...current, open })
					}
				/>
			)}
		</div>
	);
};
