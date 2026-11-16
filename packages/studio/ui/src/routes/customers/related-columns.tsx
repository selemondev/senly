import { Link } from "@tanstack/react-router";

import type {
	CreditNoteSummary,
	CustomerInvoice,
	PayoutSummary,
} from "../../../../src/lanes/domain/contract";
import {
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import type { DomainColumn } from "../../components/domain-columns";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { formatMoney } from "../../lib/domain-format";
import {
	CREDIT_NOTE_STATUS_LABELS,
	CREDIT_NOTE_STATUS_TONES,
} from "../credit-notes/format";
import { InvoiceStatusBadge } from "../invoices/detail";
import { invoiceDueDate, invoiceNumberLabel } from "../invoices/format";
import { PAYOUT_STATUS_LABELS, PAYOUT_STATUS_TONES } from "../payouts/format";

const muted = <span className="domain-cell--muted">—</span>;

export const INVOICE_COLUMNS: ReadonlyArray<DomainColumn<CustomerInvoice>> = [
	{
		id: "number",
		header: "Number",
		kind: "id",
		priority: 1,
		cell: (row) => (
			<Link
				to="/invoices/$id"
				params={{ id: row.id }}
				className="domain-row-link"
				title={row.id}
			>
				<span className="domain-row-link__id" translate="no">
					{invoiceNumberLabel(row)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => (
			<InvoiceStatusBadge status={row.status} dueDate={row.dueDate} />
		),
	},
	{
		id: "total",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (row) => formatMoney(row.total, row.currency),
	},
	{
		id: "due",
		header: "Due",
		kind: "date",
		priority: 2,
		cell: (row) => {
			const due = invoiceDueDate(row);
			return due === null ? (
				muted
			) : (
				<TimeCell iso={due} format="date" prefix="Due" />
			);
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

export const CREDIT_NOTE_COLUMNS: ReadonlyArray<
	DomainColumn<CreditNoteSummary>
> = [
	{
		id: "number",
		header: "Number",
		kind: "id",
		priority: 1,
		cell: (note) => (
			<Link
				to="/credit-notes/$id"
				params={{ id: note.id }}
				className="domain-row-link"
				title={note.id}
			>
				<span className="domain-row-link__id" translate="no">
					{note.number}
				</span>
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
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (note) => <TimeCell iso={note.createdAt} />,
	},
];

export const PAYOUT_COLUMNS: ReadonlyArray<DomainColumn<PayoutSummary>> = [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (payout) => (
			<Link
				to="/payouts/$id"
				params={{ id: payout.id }}
				className="domain-row-link"
				title={payout.id}
			>
				<MoneyCell amount={payout.amount} currency={payout.currency} outgoing />
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (payout) => (
			<StatusBadge tone={PAYOUT_STATUS_TONES[payout.status]}>
				{PAYOUT_STATUS_LABELS[payout.status]}
			</StatusBadge>
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 2,
		cell: (payout) => <TextCell value={payout.phoneNumber} identifier />,
	},
	{
		id: "receipt",
		header: "M-PESA receipt",
		kind: "id",
		priority: 3,
		cell: (payout) => (
			<IdCell value={payout.providerReference} subject="M-PESA receipt" />
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (payout) => <TimeCell iso={payout.createdAt} />,
	},
];

export const INVOICE_TABLE_COLUMNS = withIdColumn(
	withSortKeys(INVOICE_COLUMNS, {
		number: "number",
		status: "status",
		total: "total",
		due: "dueDate",
		created: "created",
	}),
	(invoice) => invoice.id,
);

export const CREDIT_NOTE_TABLE_COLUMNS = withIdColumn(
	withSortKeys(CREDIT_NOTE_COLUMNS, {
		status: "status",
		amount: "amount",
		created: "created",
	}),
	(note) => note.id,
);

export const PAYOUT_TABLE_COLUMNS = withIdColumn(
	withSortKeys(PAYOUT_COLUMNS, {
		status: "status",
		amount: "amount",
		created: "created",
	}),
	(payout) => payout.id,
);
