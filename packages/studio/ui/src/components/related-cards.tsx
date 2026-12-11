import { Badge } from "@senly/ui/react/badge";
import { Card } from "@senly/ui/react/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/react/table";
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
import {
	formatMoney,
	PAYMENT_INTENT_STATUS_TONES,
	shortId,
	toneOf,
	TRANSACTION_STATUS_TONES,
} from "../lib/domain-format";
import { TRANSACTION_STATUS_LABELS } from "../lib/domain-labels";
import { paymentIntentStatusLabel } from "../routes/payment-intents/format";
import { DeliveryStatusBadge } from "./delivery-columns";
import type { DomainColumn } from "./domain-columns";
import { cellClassName, headerClassName } from "./domain-columns";
import { failureTitle } from "./payment-error";
import { withIdColumn, withSortKeys } from "./related-columns";
import { StatusBadge } from "./status-badge";
import { StreamTimeCell, TimeCell } from "./time-cell";

const COUNT = new Intl.NumberFormat("en-US");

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
	let lastVisibleBelow56 = -1;
	let lastVisibleBelow40 = -1;
	for (let index = 0; index < columns.length; index += 1) {
		const priority = columns[index]?.priority;
		if (priority !== 3 && priority !== 4) {
			lastVisibleBelow56 = index;
			if (priority !== 2) lastVisibleBelow40 = index;
		}
	}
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
					{columns.map((column, index) => (
						<TableHead
							key={column.id}
							className={headerClassName(column.kind)}
							data-priority={column.priority}
							data-last-below-56={index === lastVisibleBelow56 ? "" : undefined}
							data-last-below-40={index === lastVisibleBelow40 ? "" : undefined}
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
						{columns.map((column, index) => (
							<TableCell
								key={column.id}
								className={cellClassName(column)}
								data-priority={column.priority}
								data-last-below-56={
									index === lastVisibleBelow56 ? "" : undefined
								}
								data-last-below-40={
									index === lastVisibleBelow40 ? "" : undefined
								}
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
	id?: string | undefined;
	title: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	empty: string;
	limit?: number | undefined;
	total?: number | null | undefined;
	viewAll?: ReactElement | undefined;
	actions?: ReactNode;
	summary?: ReactNode;
	footer?: ReactNode;
	busy?: boolean;
	stickyLastColumn?: boolean;
};

export const RelatedCard = <T extends { id: string }>({
	id,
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
		<Card id={id} className="domain-card" aria-busy={busy}>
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

export type RelatedPaymentIntent = Pick<
	PaymentIntentSummary,
	"id" | "amount" | "currency" | "createdAt"
> & {
	status: string;
	failureCode?: string | null | undefined;
	failureMessage?: string | null | undefined;
};

export const PAYMENT_INTENT_COLUMNS: ReadonlyArray<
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
				tone={toneOf(PAYMENT_INTENT_STATUS_TONES, intent.status)}
				title={failureTitle(
					intent.failureCode ?? null,
					intent.failureMessage ?? null,
				)}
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

export type RelatedTransaction = Pick<
	TransactionSummary,
	"id" | "type" | "status" | "amount" | "currency" | "createdAt"
>;

export const TRANSACTION_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedTransaction>
> = [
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
			<StatusBadge tone={TRANSACTION_STATUS_TONES[txn.status]}>
				{TRANSACTION_STATUS_LABELS[txn.status]}
			</StatusBadge>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (txn) => formatMoney(txn.amount, txn.currency),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (txn) => <TimeCell iso={txn.createdAt} />,
	},
];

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

export const TIMELINE_COLUMNS: ReadonlyArray<DomainColumn<EventSummary>> = [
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
				COUNT.format(event.failedDeliveries)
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

export const TimelineCard = ({
	events,
	record,
	limit = DETAIL_RELATED_LIMIT,
	viewAll,
}: {
	events: ReadonlyArray<EventSummary>;
	record: string;
	limit?: number | undefined;
	viewAll?: ReactElement | undefined;
}): ReactElement => (
	<RelatedCard
		title="Timeline"
		columns={TIMELINE_COLUMNS}
		rows={events}
		limit={limit}
		viewAll={viewAll}
		empty={`No events reference this ${record} yet.`}
	/>
);

export const PAYMENT_INTENT_TABLE_COLUMNS = withIdColumn(
	withSortKeys(PAYMENT_INTENT_COLUMNS, {
		status: "status",
		amount: "amount",
		created: "created",
	}),
	(intent) => intent.id,
);

export const TRANSACTION_TABLE_COLUMNS = withIdColumn(
	withSortKeys(TRANSACTION_COLUMNS, {
		status: "status",
		amount: "amount",
		created: "created",
	}),
	(transaction) => transaction.id,
);

export const EVENT_TABLE_COLUMNS = withIdColumn(
	withSortKeys(
		TIMELINE_COLUMNS.map((column) => {
			if (column.id === "type") return { ...column, required: true };
			if (column.id === "created") {
				return {
					...column,
					cell: (event: EventSummary) => (
						<StreamTimeCell iso={event.createdAt} />
					),
				};
			}
			return column;
		}),
		{ type: "type", created: "created" },
	),
	(event) => event.id,
);
