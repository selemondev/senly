"use client";

import { cn } from "@senly/ui";
import { Button } from "@senly/ui/button";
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
	dueDate: string;
	amount: string;
	status: string;
	/** Accessible name for each row's open control; `{number}` is replaced with the invoice number. */
	view: string;
};

const defaultListLabels: InvoiceListLabels = {
	caption: "Invoices",
	number: "Invoice",
	dueDate: "Due",
	amount: "Amount",
	status: "Status",
	view: "View invoice {number}",
};

export type InvoiceListProps = {
	invoices: InvoiceSummary[];
	onSelect?: (id: string) => void;
	/** Marks this invoice's row as the one open beside the list. */
	selectedId?: string;
	emptyLabel?: ReactNode;
	labels?: Partial<InvoiceListLabels>;
	statusLabels?: Partial<Record<InvoiceStatus, string>>;
	className?: string;
};

export function InvoiceList({
	invoices,
	onSelect,
	selectedId,
	emptyLabel = "No invoices yet",
	labels,
	statusLabels,
	className,
}: InvoiceListProps) {
	const copy = { ...defaultListLabels, ...labels };
	const headingId = useId();

	return (
		<div
			className={cn("senly-invoices", className)}
			data-interactive={onSelect ? "" : undefined}
		>
			<header className="senly-invoices__header">
				<h2 id={headingId} className="senly-invoices__title">
					{copy.caption}
				</h2>
				<span className="senly-invoices__count">{invoices.length}</span>
			</header>
			{invoices.length === 0 ? (
				<p className="senly-invoices__empty">{emptyLabel}</p>
			) : (
				<div className="senly-invoices__scroll">
					<table className="senly-invoices__table" aria-labelledby={headingId}>
						<thead>
							<tr>
								<th scope="col">{copy.number}</th>
								<th scope="col">{copy.status}</th>
								<th scope="col" className="senly-invoices__amount">
									{copy.amount}
								</th>
							</tr>
						</thead>
						<tbody>
							{invoices.map((invoice) => {
								const select = onSelect
									? () => onSelect(invoice.id)
									: undefined;
								const selected = invoice.id === selectedId;
								return (
									<tr
										key={invoice.id}
										className="senly-invoices__row"
										data-selected={selected ? "" : undefined}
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
										<td className="senly-invoices__invoice">
											{select ? (
												<button
													type="button"
													className="senly-invoices__number senly-invoices__open"
													aria-label={copy.view.replace(
														"{number}",
														invoice.number,
													)}
													aria-current={selected ? "true" : undefined}
													onClick={select}
												>
													{invoice.number}
												</button>
											) : (
												<span className="senly-invoices__number">
													{invoice.number}
												</span>
											)}
											<span className="senly-invoices__dates">
												<span>{invoice.date}</span>
												{invoice.dueDate !== undefined ? (
													<>
														<span
															className="senly-invoices__dates-sep"
															aria-hidden="true"
														>
															{" · "}
														</span>
														<span>
															{copy.dueDate} {invoice.dueDate}
														</span>
													</>
												) : null}
											</span>
										</td>
										<td>
											<InvoiceStatusBadge
												status={invoice.status}
												labels={statusLabels}
											/>
										</td>
										<td className="senly-invoices__amount">{invoice.amount}</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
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
			<div className="senly-invoice__band">
				<header className="senly-invoice__header">
					<div className="senly-invoice__merchant">
						{merchant.logo ? (
							<span className="senly-invoice__logo">{merchant.logo}</span>
						) : null}
						<span className="senly-invoice__merchant-name">
							{merchant.name}
						</span>
					</div>
					<div className="senly-invoice__heading">
						<h2 id={headingId} className="senly-invoice__title">
							{copy.title}{" "}
							<span className="senly-invoice__number">{invoice.number}</span>
						</h2>
						<InvoiceStatusBadge status={invoice.status} labels={statusLabels} />
					</div>
				</header>
				<div className="senly-invoice__summary">
					<p className="senly-invoice__summary-label">{copy.amountDue}</p>
					<p className="senly-invoice__summary-amount">{invoice.amountDue}</p>
					{invoice.dueOn ? (
						<p className="senly-invoice__summary-due">
							{copy.due} {invoice.dueOn}
						</p>
					) : null}
				</div>
			</div>

			<div className="senly-invoice__body">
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
			</div>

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
