import { Badge } from "@senly/ui/badge";
import { Link } from "@tanstack/react-router";

import type {
	CreditNoteSummary,
	CustomerDetail,
	CustomerInvoice,
	CustomerSubscription,
	InvoiceCollectionMethod,
	PayoutSummary,
} from "../../../../src/lanes/domain/contract";
import {
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import type { DomainColumn } from "../../components/domain-columns";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { formatMoney, shortId } from "../../lib/domain-format";
import {
	CREDIT_NOTE_STATUS_LABELS,
	CREDIT_NOTE_STATUS_TONES,
} from "../credit-notes/format";
import { InvoiceStatusBadge } from "../invoices/detail";
import { invoiceDueDate, invoiceNumberLabel } from "../invoices/format";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { PAYOUT_STATUS_LABELS, PAYOUT_STATUS_TONES } from "../payouts/format";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { periodEnd } from "../subscriptions/format";

const muted = <span className="domain-cell--muted">—</span>;

export const PAYMENT_METHOD_COLUMNS: ReadonlyArray<
	DomainColumn<CustomerDetail["paymentMethods"][number]>
> = [
	{
		id: "phone",
		header: "Phone",
		kind: "id",
		priority: 1,
		title: (row) =>
			row.isDefault ? `${row.phoneNumber} · Default` : row.phoneNumber,
		cell: (row) => (
			<span className="domain-cell__label">
				<Link
					to="/payment-methods/$id"
					params={{ id: row.id }}
					className="domain-row-link"
				>
					<span className="domain-row-link__id" translate="no">
						{row.phoneNumber}
					</span>
				</Link>
				{row.isDefault ? <Badge variant="outline">Default</Badge> : null}
			</span>
		),
	},
	{
		id: "lastUsed",
		header: "Last used",
		kind: "datetime",
		priority: 2,
		cell: (row) =>
			row.lastUsedAt === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<TimeCell iso={row.lastUsedAt} />
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

export const SUBSCRIPTION_COLUMNS: ReadonlyArray<
	DomainColumn<CustomerSubscription>
> = [
	{
		id: "id",
		header: "Subscription",
		kind: "id",
		priority: 1,
		cell: (row) => (
			<Link
				to="/subscriptions/$id"
				params={{ id: row.id }}
				className="domain-row-link"
				title={row.id}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(row.id)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => <SubscriptionStatusBadge status={row.status} />,
	},
	{
		id: "periodEnd",
		header: "Period end",
		kind: "date",
		priority: 2,
		cell: (row) => {
			const end = periodEnd(row);
			return end === null ? (
				muted
			) : (
				<TimeCell iso={end.at} format="date" prefix={end.prefix} />
			);
		},
	},
	{
		id: "collection",
		header: "Collection",
		kind: "text",
		priority: 3,
		cell: (row) =>
			Object.hasOwn(COLLECTION_METHOD_LABELS, row.collectionMethod)
				? COLLECTION_METHOD_LABELS[
						row.collectionMethod as InvoiceCollectionMethod
					]
				: row.collectionMethod,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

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
