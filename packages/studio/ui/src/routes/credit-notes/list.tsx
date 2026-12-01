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
	creditNoteOutcomeSchema,
	creditNoteStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { CreditNoteListRow } from "../../../../src/lanes/domain/contract";
import { EmptyCell, LinkedRecordCell, MoneyCell } from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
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
import { REFUND_STATUS_TONES, shortId, toneOf } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	sentenceCase,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useCreditNoteList, useListTotal } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	CREDIT_NOTE_OUTCOME_LABELS,
	CREDIT_NOTE_REASON_LABELS,
	CREDIT_NOTE_STATUS_LABELS,
	CREDIT_NOTE_STATUS_TONES,
} from "./format";
import { creditNoteQueryFromSearch } from "./search";
import type { CreditNotesSearch } from "./search";

const route = getRouteApi("/credit-notes/");

const ALL = "__all";

const OUTCOME_ITEMS: Record<string, string> = {
	[ALL]: "All settlements",
	...CREDIT_NOTE_OUTCOME_LABELS,
};

const STATUS_ITEMS: Record<string, string> = {
	[ALL]: ALL_STATUSES_LABEL,
	...CREDIT_NOTE_STATUS_LABELS,
};

const CREDIT_NOTE_COLUMNS: ReadonlyArray<DomainColumn<CreditNoteListRow>> = [
	idColumn((note) => note.id),
	{
		id: "number",
		header: "Number",
		kind: "text",
		priority: 1,
		required: true,
		cell: (note) => (
			<Link
				to="/credit-notes/$id"
				params={{ id: note.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{note.number}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (note) => (
			<StatusBadge tone={CREDIT_NOTE_STATUS_TONES[note.status]}>
				{CREDIT_NOTE_STATUS_LABELS[note.status]}
			</StatusBadge>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (note) => (
			<MoneyCell
				amount={note.amount}
				currency={note.currency}
				outgoing={note.outcome === "REFUND"}
			/>
		),
	},
	{
		id: "outcome",
		header: "Settled as",
		kind: "text",
		priority: 2,
		cell: (note) => CREDIT_NOTE_OUTCOME_LABELS[note.outcome],
	},
	{
		id: "refund",
		header: "Refund",
		kind: "status",
		priority: 2,
		cell: (note) =>
			note.refund === null ? (
				<EmptyCell />
			) : (
				<StatusBadge tone={toneOf(REFUND_STATUS_TONES, note.refund.status)}>
					{sentenceCase(note.refund.status)}
				</StatusBadge>
			),
	},
	{
		id: "refundId",
		header: "Refund payout",
		kind: "id",
		priority: 3,
		cell: (note) =>
			note.refund === null ? (
				<EmptyCell />
			) : (
				<LinkedRecordCell
					link={{
						to: "/payment-intents/$id",
						params: { id: note.refund.paymentIntentId },
					}}
					id={note.refund.id}
				/>
			),
	},
	{
		id: "reason",
		header: "Reason",
		kind: "text",
		priority: 3,
		cell: (note) => CREDIT_NOTE_REASON_LABELS[note.reason],
	},
	{
		id: "invoice",
		header: "Invoice",
		kind: "id",
		priority: 2,
		cell: (note) => (
			<LinkedRecordCell
				link={{ to: "/invoices/$id", params: { id: note.invoiceId } }}
				id={note.invoiceId}
				label={note.invoiceNumber}
			/>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (note) => (
			<CustomerCell id={note.customerId} name={note.customerName} />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (note) => <TimeCell iso={note.createdAt} />,
	},
];

export const CreditNotesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => creditNoteQueryFromSearch(search), [search]);
	const list = useCreditNoteList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const customerLabel = useCustomerLabel(search.customer);

	const setSearch = (patch: Partial<CreditNotesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "credit_notes",
		hasRows: list.error === null && rows.length > 0,
	});

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: CREDIT_NOTE_STATUS_LABELS[search.status],
		});
	}
	if (search.outcome !== undefined) {
		filters.push({
			kind: "value",
			label: "settled as",
			value: CREDIT_NOTE_OUTCOME_LABELS[search.outcome],
		});
	}
	if (search.invoice !== undefined) {
		filters.push({
			kind: "value",
			label: "invoice",
			value: shortId(search.invoice),
		});
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("credit notes", filters);
	const total = useListTotal(client, "credit_notes", filtered === null);
	const clearFilters = (): void =>
		setSearch({
			status: undefined,
			outcome: undefined,
			invoice: undefined,
			customer: undefined,
			...firstPage,
		});

	const chips: Array<{
		label: "invoice" | "customer";
		value: string;
		title: string;
		clear: Partial<CreditNotesSearch>;
	}> = [];
	if (search.invoice !== undefined) {
		chips.push({
			label: "invoice",
			value: shortId(search.invoice),
			title: search.invoice,
			clear: { invoice: undefined },
		});
	}
	if (search.customer !== undefined && customerLabel !== null) {
		chips.push({
			label: "customer",
			value: customerLabel,
			title: search.customer,
			clear: { customer: undefined },
		});
	}

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Credit notes</h1>
				</div>

				<div className="domain-list__tools">
					<Select
						items={OUTCOME_ITEMS}
						value={search.outcome ?? ALL}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								outcome:
									value === ALL
										? undefined
										: creditNoteOutcomeSchema.parse(value),
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by settled as"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{OUTCOME_ITEMS[ALL]}</SelectItem>
							{creditNoteOutcomeSchema.options.map((outcome) => (
								<SelectItem key={outcome} value={outcome}>
									{CREDIT_NOTE_OUTCOME_LABELS[outcome]}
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
											: creditNoteStatusSchema.parse(value),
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
								{creditNoteStatusSchema.options.map((status) => (
									<SelectItem key={status} value={status}>
										{CREDIT_NOTE_STATUS_LABELS[status]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh credit notes"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={CREDIT_NOTE_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				</div>
			</div>

			{chips.map((chip) => (
				<div
					key={chip.label}
					className="domain-chip-group domain-chip-group--filter"
				>
					<Badge variant="outline" className="domain-chip" title={chip.title}>
						<span className="domain-chip__value domain-chip__value--name">
							{chip.label} <span translate="no">{chip.value}</span>
						</span>
					</Badge>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={`Clear ${chip.label} filter`}
						onClick={() => setSearch({ ...chip.clear, ...firstPage })}
					>
						<X aria-hidden="true" />
					</Button>
				</div>
			))}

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
						label="Credit notes"
						columns={CREDIT_NOTE_COLUMNS}
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No credit notes yet"
									body="Credit notes appear here once an open or paid invoice is credited."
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
						noun="Credit notes"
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
