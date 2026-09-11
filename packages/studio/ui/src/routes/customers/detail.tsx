import { Badge } from "@senly/ui/badge";
import { Skeleton } from "@senly/ui/skeleton";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { useCustomer } from "../../lib/queries";
import { encodeFilter, initialTableSearch } from "../database/search";
import { useDomainClient } from "./client";

import "./domain.css";
import { DomainErrorPanel } from "./errors";
import { customerLabel, formatDateTime, formatMoney, orDash } from "./format";
import { initialCustomersSearch } from "./search";

const route = getRouteApi("/customers/$id");

/** Rows a related-table skeleton stands in for while the read is in flight. */
const SKELETON_ROWS = 3;

/**
 * A related record has no screen of its own yet, so its id links into the
 * database explorer filtered to that one row: a real destination that already
 * exists, rather than a dead link or an inert cell.
 *
 * The domain lane speaks the SDK's public ids (`sub_<uuid>`), while the
 * explorer filters the physical column, which is a `uuid` — so the prefix has
 * to come off or Postgres rejects the value outright. The label keeps the
 * public id, because that is the id the reader knows.
 */
const RowLink = ({
	table,
	id,
}: {
	table: string;
	id: string;
}): ReactElement => {
	const underscore = id.indexOf("_");
	const rowId = underscore === -1 ? id : id.slice(underscore + 1);
	return (
		<Link
			to="/database/$table"
			params={{ table }}
			search={{
				...initialTableSearch("public"),
				filter: [encodeFilter({ column: "id", operator: "eq", value: rowId })],
			}}
			className="domain-row-link"
			title={`Open ${table} row ${rowId}`}
		>
			<span className="domain-row-link__id">{id}</span>
			<ExternalLink size={12} aria-hidden="true" />
		</Link>
	);
};

const Fact = ({ label, value }: { label: string; value: string }) => (
	<div className="studio-fact">
		<dt>{label}</dt>
		<dd>{value}</dd>
	</div>
);

const RelatedTable = ({
	title,
	headers,
	empty,
	children,
}: {
	title: string;
	headers: string[];
	empty: boolean;
	children: ReactNode;
}): ReactElement => (
	<section className="domain-related">
		<h2 className="domain-related__title">{title}</h2>
		{empty ? (
			<p className="domain-related__empty">Nothing here yet.</p>
		) : (
			<table className="domain-table">
				<thead>
					<tr>
						{headers.map((header) => (
							<th key={header}>{header}</th>
						))}
					</tr>
				</thead>
				<tbody>{children}</tbody>
			</table>
		)}
	</section>
);

export const CustomerDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useCustomer(client, id);

	const back = (
		<Link
			to="/customers"
			search={initialCustomersSearch}
			className="domain-detail__back"
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Customers
		</Link>
	);

	if (detail.error !== null) {
		return (
			<div className="domain-detail">
				{back}
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			</div>
		);
	}

	// The loading state keeps the page's frame — heading, identity block and
	// the three related sections — so the layout does not jump when the read
	// lands, and the reader can already see what is coming.
	if (detail.data === undefined) {
		return (
			<div className="domain-detail" aria-busy="true">
				{back}
				<Skeleton className="domain-detail__title-skeleton" />
				<div className="domain-card">
					<dl className="studio-facts">
						{["Email", "Phone", "External id", "Created"].map((label) => (
							<div className="studio-fact" key={label}>
								<dt>{label}</dt>
								<dd>
									<Skeleton className="domain-detail__value-skeleton" />
								</dd>
							</div>
						))}
					</dl>
				</div>
				{["Subscriptions", "Payment intents", "Invoices"].map((title) => (
					<section className="domain-related" key={title}>
						<h2 className="domain-related__title">{title}</h2>
						<div className="domain-related__skeleton">
							{Array.from({ length: SKELETON_ROWS }, (_, row) => (
								<Skeleton key={row} className="domain-related__skeleton-row" />
							))}
						</div>
					</section>
				))}
			</div>
		);
	}

	const { customer, subscriptions, paymentIntents, invoices } = detail.data;
	const metadata =
		customer.metadata === null || customer.metadata === undefined
			? null
			: JSON.stringify(customer.metadata, null, 2);

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__head">
				<h1 className="domain-detail__title">{customerLabel(customer)}</h1>
				<Badge variant="secondary">
					<span className="domain-detail__id">{customer.id}</span>
				</Badge>
			</div>

			<div className="domain-card">
				<dl className="studio-facts">
					<Fact label="Email" value={orDash(customer.email)} />
					<Fact label="Phone" value={orDash(customer.phoneNumber)} />
					<Fact label="External id" value={orDash(customer.externalId)} />
					<Fact label="Created" value={formatDateTime(customer.createdAt)} />
				</dl>
				{metadata === null ? null : (
					<div className="domain-card__metadata">
						<span className="domain-card__metadata-label">metadata</span>
						<pre className="domain-card__json">{metadata}</pre>
					</div>
				)}
			</div>

			<RelatedTable
				title={`Subscriptions (${subscriptions.length})`}
				headers={["id", "status", "period end", "created"]}
				empty={subscriptions.length === 0}
			>
				{subscriptions.map((subscription) => (
					<tr key={subscription.id}>
						<td>
							<RowLink table="subscriptions" id={subscription.id} />
						</td>
						<td>
							<span className="domain-status">{subscription.status}</span>
							{subscription.cancelAtPeriodEnd ? (
								<span className="domain-note">cancels at period end</span>
							) : null}
						</td>
						<td>{formatDateTime(subscription.currentPeriodEnd)}</td>
						<td>{formatDateTime(subscription.createdAt)}</td>
					</tr>
				))}
			</RelatedTable>

			<RelatedTable
				title={`Payment intents (${paymentIntents.length})`}
				headers={["id", "status", "amount", "created"]}
				empty={paymentIntents.length === 0}
			>
				{paymentIntents.map((intent) => (
					<tr key={intent.id}>
						<td>
							<RowLink table="payment_intents" id={intent.id} />
						</td>
						<td>
							<span className="domain-status">{intent.status}</span>
						</td>
						<td className="domain-table__amount">
							{formatMoney(intent.amount, intent.currency)}
						</td>
						<td>{formatDateTime(intent.createdAt)}</td>
					</tr>
				))}
			</RelatedTable>

			<RelatedTable
				title={`Invoices (${invoices.length})`}
				headers={["id", "number", "status", "total", "due", "created"]}
				empty={invoices.length === 0}
			>
				{invoices.map((invoice) => (
					<tr key={invoice.id}>
						<td>
							<RowLink table="invoices" id={invoice.id} />
						</td>
						<td>{invoice.number}</td>
						<td>
							<span className="domain-status">{invoice.status}</span>
						</td>
						<td className="domain-table__amount">
							{formatMoney(invoice.total, invoice.currency)}
						</td>
						<td className="domain-table__amount">
							{formatMoney(invoice.amountDue, invoice.currency)}
						</td>
						<td>{formatDateTime(invoice.createdAt)}</td>
					</tr>
				))}
			</RelatedTable>
		</div>
	);
};
