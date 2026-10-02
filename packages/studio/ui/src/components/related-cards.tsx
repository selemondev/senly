import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../src/lanes/domain/contract";
import type {
	EventSummary,
	PaymentIntentSummary,
	TransactionSummary,
} from "../../../src/lanes/domain/contract";
import { relatedCapNote, relatedCountLabel } from "../lib/detail-copy";
import { formatMoney, shortId, statusTone } from "../lib/domain-format";
import { TRANSACTION_STATUS_LABELS } from "../lib/domain-labels";
import { paymentIntentStatusLabel } from "../routes/payment-intents/format";
import { signedAmount } from "../routes/transactions/list";
import { DeliveryStatusBadge } from "./delivery-columns";
import type { DomainColumn } from "./domain-columns";
import { cellClassName, headerClassName } from "./domain-columns";
import { StatusBadge } from "./status-badge";
import { TimeCell } from "./time-cell";

const COUNT = new Intl.NumberFormat("en-US");

/**
 * While the table is wider than its card, its scroll container is a named,
 * focusable region. `rows` and `columns` re-check it when a kept-mounted table
 * gets new content (a detail-to-detail navigation), which no resize may signal.
 */
const useScrollRegion = (
	tableRef: RefObject<HTMLTableElement | null>,
	label: string,
	rows: ReadonlyArray<unknown>,
	columns: ReadonlyArray<unknown>,
): void => {
	useEffect(() => {
		const table = tableRef.current;
		const container = table?.parentElement;
		if (
			table === null ||
			table === undefined ||
			container === null ||
			container === undefined
		)
			return;
		const sync = (): void => {
			if (container.scrollWidth > container.clientWidth) {
				container.tabIndex = 0;
				container.setAttribute("role", "region");
				container.setAttribute("aria-label", label);
			} else {
				container.removeAttribute("tabindex");
				container.removeAttribute("role");
				container.removeAttribute("aria-label");
			}
		};
		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(container);
		observer.observe(table);
		return () => observer.disconnect();
	}, [tableRef, label, rows, columns]);
};

/** A table set into a detail card, built from the lists' column model. */
export const RelatedTable = <T extends { id: string }>({
	label,
	columns,
	rows,
	stickyLastColumn = false,
}: {
	label: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	stickyLastColumn?: boolean;
}): ReactElement => {
	const tableRef = useRef<HTMLTableElement>(null);
	useScrollRegion(tableRef, label, rows, columns);
	return (
		<Table
			ref={tableRef}
			className="domain-related-table"
			density="compact"
			stickyLastColumn={stickyLastColumn}
			aria-label={label}
		>
			<TableHeader>
				<TableRow>
					{columns.map((column) => (
						<TableHead
							key={column.id}
							className={headerClassName(column.kind)}
							data-priority={column.priority}
						>
							{column.hideHeader === true ? (
								<span className="studio-visually-hidden">{column.header}</span>
							) : (
								column.header
							)}
						</TableHead>
					))}
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((row) => (
					<TableRow key={row.id}>
						{columns.map((column) => (
							<TableCell
								key={column.id}
								className={cellClassName(column)}
								data-priority={column.priority}
								title={column.title?.(row)}
							>
								{column.cell(row)}
							</TableCell>
						))}
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
};

export type RelatedCardProps<T extends { id: string }> = {
	/** The card's heading and the table's accessible name. */
	title: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	/** A whole sentence: "No invoices for this customer yet." */
	empty: string;
	/** The lane's cap; absent for an uncapped list. */
	limit?: number | undefined;
	/** The whole count when the lane knows it. */
	total?: number | null | undefined;
	/** A `<Link>` to the filtered list, shown beside the cap note. */
	viewAll?: ReactElement | undefined;
	/** Trailing head controls: "Add line", "Create price". */
	actions?: ReactNode;
	/** One muted line under the head. */
	summary?: ReactNode;
	/** Under the table: totals, "Show archived". */
	footer?: ReactNode;
	/** While a new page of rows loads over the previous one. */
	busy?: boolean;
	stickyLastColumn?: boolean;
};

/** A detail page's related records: title, count, table, cap note. */
export const RelatedCard = <T extends { id: string }>({
	title,
	columns,
	rows,
	empty,
	limit,
	total,
	viewAll,
	actions,
	summary,
	footer,
	stickyLastColumn = false,
	busy = false,
}: RelatedCardProps<T>): ReactElement => {
	const count = { shown: rows.length, limit, total };
	const note = relatedCapNote(count);
	return (
		<Card className="domain-card" aria-busy={busy}>
			<div className="domain-related__head">
				<h2 className="domain-card__title">
					{title}
					<Badge variant="secondary">{relatedCountLabel(count)}</Badge>
				</h2>
				{actions === undefined || actions === null ? null : (
					<div className="domain-related__actions">{actions}</div>
				)}
			</div>
			{summary === undefined || summary === null ? null : (
				<p className="domain-related__summary">{summary}</p>
			)}
			{rows.length === 0 ? (
				<p className="domain-related__empty">{empty}</p>
			) : (
				<RelatedTable
					label={title}
					columns={columns}
					rows={rows}
					stickyLastColumn={stickyLastColumn}
				/>
			)}
			{note === null ? null : (
				<p className="domain-related__cap">
					{note}
					{viewAll === undefined ? null : <> · {viewAll}</>}
				</p>
			)}
			{footer}
		</Card>
	);
};

/** What every payment-intent row needs; the customer detail's rows (status as `string`) fit too. */
export type RelatedPaymentIntent = Pick<
	PaymentIntentSummary,
	"id" | "amount" | "currency" | "createdAt"
> & {
	status: string;
	failureMessage?: string | null | undefined;
};

const PAYMENT_INTENT_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedPaymentIntent>
> = [
	{
		id: "id",
		header: "Payment intent",
		kind: "id",
		priority: 1,
		cell: (intent) => (
			<Link
				to="/payment-intents/$id"
				params={{ id: intent.id }}
				className="domain-row-link"
				title={intent.id}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(intent.id)}
				</span>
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
				tone={statusTone(intent.status)}
				title={intent.failureMessage ?? undefined}
			>
				{paymentIntentStatusLabel(intent.status)}
			</StatusBadge>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (intent) => formatMoney(intent.amount, intent.currency),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (intent) => <TimeCell iso={intent.createdAt} />,
	},
];

/**
 * A detail page's payment intents. `record` names the page's record in the
 * empty state; `empty` replaces that sentence where "yet" would promise a
 * payment that cannot come.
 */
export const PaymentIntentsCard = ({
	intents,
	record,
	limit = DETAIL_RELATED_LIMIT,
	viewAll,
	empty,
}: {
	intents: ReadonlyArray<RelatedPaymentIntent>;
	record: string;
	limit?: number | undefined;
	viewAll?: ReactElement | undefined;
	empty?: string | undefined;
}): ReactElement => (
	<RelatedCard
		title="Payment intents"
		columns={PAYMENT_INTENT_COLUMNS}
		rows={intents}
		limit={limit}
		viewAll={viewAll}
		empty={empty ?? `No payment intents for this ${record} yet.`}
	/>
);

/** What every transaction row needs; the customer detail's rows fit too. */
export type RelatedTransaction = Pick<
	TransactionSummary,
	"id" | "type" | "status" | "amount" | "currency" | "createdAt"
>;

const TRANSACTION_COLUMNS: ReadonlyArray<DomainColumn<RelatedTransaction>> = [
	{
		id: "id",
		header: "Transaction",
		kind: "id",
		priority: 1,
		cell: (txn) => (
			<Link
				to="/transactions/$id"
				params={{ id: txn.id }}
				className="domain-row-link"
				title={txn.id}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(txn.id)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (txn) => (
			<StatusBadge tone={statusTone(txn.status)}>
				{TRANSACTION_STATUS_LABELS[txn.status]}
			</StatusBadge>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (txn) => signedAmount(txn),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (txn) => <TimeCell iso={txn.createdAt} />,
	},
];

/** A detail page's transactions; `record` names the page's record in the empty state. */
export const TransactionsCard = ({
	transactions,
	record,
	limit = DETAIL_RELATED_LIMIT,
	viewAll,
}: {
	transactions: ReadonlyArray<RelatedTransaction>;
	record: string;
	limit?: number | undefined;
	viewAll?: ReactElement | undefined;
}): ReactElement => (
	<RelatedCard
		title="Transactions"
		columns={TRANSACTION_COLUMNS}
		rows={transactions}
		limit={limit}
		viewAll={viewAll}
		empty={`No transactions for this ${record} yet.`}
	/>
);

const TIMELINE_COLUMNS: ReadonlyArray<DomainColumn<EventSummary>> = [
	{
		id: "type",
		header: "Event type",
		kind: "id",
		priority: 1,
		cell: (event) => (
			<Link
				to="/events/$id"
				params={{ id: event.id }}
				className="domain-row-link"
				title={event.id}
			>
				<span className="domain-row-link__id" translate="no">
					{event.type}
				</span>
			</Link>
		),
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 2,
		cell: (event) =>
			event.lastDeliveryStatus === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<DeliveryStatusBadge status={event.lastDeliveryStatus} />
			),
	},
	{
		id: "failed",
		header: "Failed attempts",
		kind: "count",
		priority: 3,
		cell: (event) =>
			event.failedDeliveries > 0 ? (
				<StatusBadge tone="negative">
					{COUNT.format(event.failedDeliveries)}
				</StatusBadge>
			) : (
				<span className="domain-cell--muted">0</span>
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.createdAt} />,
	},
];

/** The events that reference a detail page's record, newest first. */
export const TimelineCard = ({
	events,
	record,
	viewAll,
}: {
	events: ReadonlyArray<EventSummary>;
	record: string;
	viewAll?: ReactElement | undefined;
}): ReactElement => (
	<RelatedCard
		title="Timeline"
		columns={TIMELINE_COLUMNS}
		rows={events}
		limit={DETAIL_RELATED_LIMIT}
		viewAll={viewAll}
		empty={`No events reference this ${record} yet.`}
	/>
);
