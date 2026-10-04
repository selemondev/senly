"use client";

import { cn } from "@senly/ui";
import { Button } from "@senly/ui/button";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { useId } from "react";
import type { MouseEvent, ReactNode } from "react";

export type InvoiceStatus = "draft" | "open" | "paid" | "overdue" | "void";

export type InvoiceSummary = {
	id: string;
	number: string;
	date: string;
	dueDate?: string;
	amount: ReactNode;
	status: InvoiceStatus;
};

const defaultStatusLabels: Record<InvoiceStatus, string> = {
	draft: "Draft",
	open: "Open",
	paid: "Paid",
	overdue: "Overdue",
	void: "Void",
};

type InvoiceStatusBadgeProps = {
	status: InvoiceStatus;
	labels?: Partial<Record<InvoiceStatus, string>>;
};

function InvoiceStatusBadge({ status, labels }: InvoiceStatusBadgeProps) {
	return (
		<span className="senly-invoices__status" data-status={status}>
			{labels?.[status] ?? defaultStatusLabels[status]}
		</span>
	);
}

export type InvoiceListLabels = {
	caption: string;
	number: string;
	date: string;
	dueDate: string;
	amount: string;
	status: string;
	/** Accessible name for each row's open control; `{number}` is replaced with the invoice number. */
	view: string;
};

const defaultListLabels: InvoiceListLabels = {
	caption: "Invoices",
	number: "Invoice",
	date: "Date",
	dueDate: "Due",
	amount: "Amount",
	status: "Status",
	view: "View invoice {number}",
};

export type InvoiceListProps = {
	invoices: InvoiceSummary[];
	onSelect?: (id: string) => void;
	emptyLabel?: ReactNode;
	labels?: Partial<InvoiceListLabels>;
	statusLabels?: Partial<Record<InvoiceStatus, string>>;
	className?: string;
};

export function InvoiceList({
	invoices,
	onSelect,
	emptyLabel = "No invoices yet",
	labels,
	statusLabels,
	className,
}: InvoiceListProps) {
	const copy = { ...defaultListLabels, ...labels };
	const showDue = invoices.some((invoice) => invoice.dueDate !== undefined);

	if (invoices.length === 0) {
		return (
			<div className={cn("senly-invoices senly-invoices--empty", className)}>
				<p className="senly-invoices__empty">{emptyLabel}</p>
			</div>
		);
	}

	return (
		<div
			className={cn("senly-invoices", className)}
			data-interactive={onSelect ? "" : undefined}
		>
			<Table aria-label={copy.caption}>
				<TableHeader>
					<TableRow>
						<TableHead scope="col">{copy.number}</TableHead>
						<TableHead scope="col">{copy.date}</TableHead>
						{showDue ? <TableHead scope="col">{copy.dueDate}</TableHead> : null}
						<TableHead scope="col" className="senly-invoices__amount-head">
							{copy.amount}
						</TableHead>
						<TableHead scope="col">{copy.status}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{invoices.map((invoice) => {
						const select = onSelect ? () => onSelect(invoice.id) : undefined;
						return (
							<TableRow
								key={invoice.id}
								className="senly-invoices__row"
								onClick={
									select
										? (event: MouseEvent<HTMLTableRowElement>) => {
												// The number button already handled its own click.
												if (
													!(event.target instanceof Element) ||
													event.target.closest("button") === null
												) {
													select();
												}
											}
										: undefined
								}
							>
								<TableCell className="senly-invoices__number">
									{select ? (
										<button
											type="button"
											className="senly-invoices__open"
											aria-label={copy.view.replace("{number}", invoice.number)}
											onClick={select}
										>
											{invoice.number}
										</button>
									) : (
										invoice.number
									)}
								</TableCell>
								<TableCell className="senly-invoices__date">
									{invoice.date}
								</TableCell>
								{showDue ? (
									<TableCell className="senly-invoices__date">
										{invoice.dueDate}
									</TableCell>
								) : null}
								<TableCell className="senly-invoices__amount">
									{invoice.amount}
								</TableCell>
								<TableCell>
									<InvoiceStatusBadge
										status={invoice.status}
										labels={statusLabels}
									/>
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}

export type InvoiceLine = {
	label: string;
	quantity?: number;
	amount: ReactNode;
};

export type InvoiceDocument = {
	number: string;
	status: InvoiceStatus;
	issuedOn: string;
	dueOn?: string;
	billedTo: { name: string; email?: string };
	lines: InvoiceLine[];
	subtotal?: ReactNode;
	discount?: { label: string; amount: ReactNode };
	total: ReactNode;
	amountDue: ReactNode;
};

export type InvoiceDetailLabels = {
	title: string;
	issued: string;
	due: string;
	billedTo: string;
	description: string;
	quantity: string;
	amount: string;
	subtotal: string;
	total: string;
	amountDue: string;
	download: string;
};

const defaultDetailLabels: InvoiceDetailLabels = {
	title: "Invoice",
	issued: "Issued",
	due: "Due",
	billedTo: "Billed to",
	description: "Description",
	quantity: "Qty",
	amount: "Amount",
	subtotal: "Subtotal",
	total: "Total",
	amountDue: "Amount due",
	download: "Download PDF",
};

export type InvoiceDetailProps = {
	invoice: InvoiceDocument;
	merchant: { name: string; logo?: ReactNode };
	onPay?: () => void;
	onDownload?: () => void;
	payLabel?: ReactNode;
	labels?: Partial<InvoiceDetailLabels>;
	statusLabels?: Partial<Record<InvoiceStatus, string>>;
	className?: string;
};

export function InvoiceDetail({
	invoice,
	merchant,
	onPay,
	onDownload,
	payLabel = "Pay invoice",
	labels,
	statusLabels,
	className,
}: InvoiceDetailProps) {
	const copy = { ...defaultDetailLabels, ...labels };
	const payable =
		onPay !== undefined &&
		(invoice.status === "open" || invoice.status === "overdue");
	const showQuantity = invoice.lines.some(
		(line) => line.quantity !== undefined,
	);
	const headingId = useId();

	return (
		<article
			className={cn("senly-invoice", className)}
			aria-labelledby={headingId}
		>
			<header className="senly-invoice__header">
				<div className="senly-invoice__merchant">
					{merchant.logo ? (
						<span className="senly-invoice__logo">{merchant.logo}</span>
					) : null}
					<span className="senly-invoice__merchant-name">{merchant.name}</span>
				</div>
				<div className="senly-invoice__heading">
					<h2 id={headingId} className="senly-invoice__title">
						{copy.title}{" "}
						<span className="senly-invoice__number">{invoice.number}</span>
					</h2>
					<InvoiceStatusBadge status={invoice.status} labels={statusLabels} />
				</div>
			</header>

			<dl className="senly-invoice__meta">
				<div className="senly-invoice__meta-item">
					<dt>{copy.issued}</dt>
					<dd>{invoice.issuedOn}</dd>
				</div>
				{invoice.dueOn ? (
					<div className="senly-invoice__meta-item">
						<dt>{copy.due}</dt>
						<dd>{invoice.dueOn}</dd>
					</div>
				) : null}
				<div className="senly-invoice__meta-item">
					<dt>{copy.billedTo}</dt>
					<dd>
						<span className="senly-invoice__party">
							{invoice.billedTo.name}
						</span>
						{invoice.billedTo.email ? (
							<span className="senly-invoice__email">
								{invoice.billedTo.email}
							</span>
						) : null}
					</dd>
				</div>
			</dl>

			<table className="senly-invoice__lines">
				<thead>
					<tr>
						<th scope="col">{copy.description}</th>
						{showQuantity ? (
							<th scope="col" className="senly-invoice__numeric">
								{copy.quantity}
							</th>
						) : null}
						<th scope="col" className="senly-invoice__numeric">
							{copy.amount}
						</th>
					</tr>
				</thead>
				<tbody>
					{invoice.lines.map((line, index) => (
						<tr key={`${line.label}-${index}`}>
							<td>{line.label}</td>
							{showQuantity ? (
								<td className="senly-invoice__numeric">{line.quantity}</td>
							) : null}
							<td className="senly-invoice__numeric">{line.amount}</td>
						</tr>
					))}
				</tbody>
			</table>

			<dl className="senly-invoice__totals">
				{invoice.subtotal !== undefined ? (
					<div className="senly-invoice__total-row">
						<dt>{copy.subtotal}</dt>
						<dd>{invoice.subtotal}</dd>
					</div>
				) : null}
				{invoice.discount ? (
					<div className="senly-invoice__total-row">
						<dt>{invoice.discount.label}</dt>
						<dd>{invoice.discount.amount}</dd>
					</div>
				) : null}
				<div className="senly-invoice__total-row">
					<dt>{copy.total}</dt>
					<dd>{invoice.total}</dd>
				</div>
				<div className="senly-invoice__total-row senly-invoice__total-row--due">
					<dt>{copy.amountDue}</dt>
					<dd>{invoice.amountDue}</dd>
				</div>
			</dl>

			{payable || onDownload ? (
				<footer className="senly-invoice__footer">
					{onDownload ? (
						<Button variant="outline" onClick={onDownload}>
							{copy.download}
						</Button>
					) : null}
					{payable ? <Button onClick={onPay}>{payLabel}</Button> : null}
				</footer>
			) : null}
		</article>
	);
}
