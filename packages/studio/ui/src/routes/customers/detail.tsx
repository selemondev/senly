import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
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
	ArrowLeft,
	Check,
	Copy,
	ExternalLink,
	Pencil,
	Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { JsonCode } from "../../components/json-code";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useCustomer } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { encodeFilter, initialTableSearch } from "../database/search";
import { useDomainClient } from "./client";

import "../domain.css";
import { DomainErrorPanel } from "./errors";
import { customerName } from "./format";
import { initialCustomersSearch } from "./search";
import { CustomerDeleteDialog, CustomerEditDialog } from "./write";

const route = getRouteApi("/customers/$id");

/** Rows a related-table skeleton stands in for while the read is in flight. */
const SKELETON_ROWS = 3;

/** How long a copy confirmation stays on screen. */
const COPIED_MS = 1600;

const RELATED_TITLES = [
	"Subscriptions",
	"Payment intents",
	"Transactions",
	"Invoices",
];

/**
 * Headers whose column carries money, and so is right-aligned: a reader
 * compares amounts by their last digit, not their first.
 */
const AMOUNT_HEADERS = ["Amount", "Total", "Amount due"];

/**
 * The domain lane speaks the SDK's public ids (`cus_<uuid>`), while the
 * explorer filters the physical column, which is a `uuid` — so the prefix has
 * to come off or Postgres rejects the value outright.
 */
const physicalId = (id: string): string => {
	const underscore = id.indexOf("_");
	return underscore === -1 ? id : id.slice(underscore + 1);
};

/**
 * Where a related record's id points. Payment intents and transactions have
 * their own screens as of Phase 3, so those ids navigate straight to the page;
 * subscriptions and invoices do not yet (Phase 5), so their ids still deep-link
 * into the database explorer, filtered to the one physical row.
 */
export type RelatedTarget =
	| { kind: "route"; to: "/payment-intents/$id" | "/transactions/$id" }
	| { kind: "explorer"; table: string; rowId: string };

export const relatedTarget = (table: string, id: string): RelatedTarget => {
	if (table === "payment_intents") {
		return { kind: "route", to: "/payment-intents/$id" };
	}
	if (table === "transactions") {
		return { kind: "route", to: "/transactions/$id" };
	}
	return { kind: "explorer", table, rowId: physicalId(id) };
};

/**
 * The async Clipboard API is the right path and the only one that works
 * without a selection, but it is also the one that is missing or denied most
 * often: it needs a secure context (Studio reached over the LAN is plain
 * http) and a permission the browser can refuse. So a refusal falls through
 * to the legacy selection-and-copy path rather than silently doing nothing.
 */
const writeClipboard = async (value: string): Promise<boolean> => {
	try {
		await navigator.clipboard.writeText(value);
		return true;
	} catch {
		// Missing API, insecure origin or a denied permission: try the old way.
	}
	const holder = document.createElement("textarea");
	holder.value = value;
	holder.readOnly = true;
	holder.style.position = "fixed";
	holder.style.top = "0";
	holder.style.opacity = "0";
	document.body.append(holder);
	holder.select();
	let copied = false;
	try {
		copied = document.execCommand("copy");
	} catch {
		copied = false;
	}
	holder.remove();
	return copied;
};

/**
 * `true` for one {@link COPIED_MS} window after `copy` succeeds, so the
 * affordance can say it worked instead of leaving the reader guessing whether
 * the click landed.
 */
const useCopy = (): [boolean, (value: string) => void] => {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), COPIED_MS);
		return () => {
			clearTimeout(timer);
		};
	}, [copied]);
	return [
		copied,
		(value) => {
			void writeClipboard(value).then(setCopied);
		},
	];
};

/**
 * A related record's id. Payment intents and transactions link to their own
 * screen; the rest have no screen yet, so their id links into the database
 * explorer filtered to that one row — a real destination that already exists,
 * rather than a dead link or an inert cell. Either way the label keeps the
 * public id, because that is the id the reader knows.
 */
const RowLink = ({
	table,
	id,
}: {
	table: string;
	id: string;
}): ReactElement => {
	const target = relatedTarget(table, id);
	if (target.kind === "route") {
		// A concrete `to` per branch: TanStack derives the params shape from the
		// literal route, and both of these carry the same `$id`.
		return target.to === "/transactions/$id" ? (
			<Link
				to="/transactions/$id"
				params={{ id }}
				className="domain-row-link"
				title={`Open ${id}`}
			>
				<span className="domain-row-link__id">{shortId(id)}</span>
			</Link>
		) : (
			<Link
				to="/payment-intents/$id"
				params={{ id }}
				className="domain-row-link"
				title={`Open ${id}`}
			>
				<span className="domain-row-link__id">{shortId(id)}</span>
			</Link>
		);
	}
	return (
		<Link
			to="/database/$table"
			params={{ table: target.table }}
			search={{
				...initialTableSearch("public"),
				filter: [
					encodeFilter({ column: "id", operator: "eq", value: target.rowId }),
				],
			}}
			className="domain-row-link"
			title={`Open ${target.table} row ${target.rowId}`}
		>
			<span className="domain-row-link__id">{shortId(id)}</span>
			<ExternalLink size={11} aria-hidden="true" />
		</Link>
	);
};

/** The customer's own id: monospace, and one click from the clipboard. */
const IdChip = ({ id }: { id: string }): ReactElement => {
	const [copied, copy] = useCopy();
	return (
		<span className="domain-chip-group">
			<button
				type="button"
				className="domain-chip"
				aria-label={`Copy customer id ${id}`}
				onClick={() => copy(id)}
			>
				<span className="domain-chip__value">{id}</span>
				{copied ? (
					<Check size={12} aria-hidden="true" />
				) : (
					<Copy size={12} aria-hidden="true" />
				)}
			</button>
			<span className="domain-chip__flash" role="status">
				{copied ? "Copied" : ""}
			</span>
		</span>
	);
};

/**
 * Metadata is arbitrary JSON: it can be two keys or two hundred. The block is
 * therefore bounded and scrollable by default, expands to a taller bound when
 * the reader wants to read it, and can be copied out whole — clipping it mid
 * value with no way to see the rest is what it did before.
 */
const MetadataBlock = ({ json }: { json: string }): ReactElement => {
	const [expanded, setExpanded] = useState(false);
	const [copied, copy] = useCopy();
	return (
		<div className="domain-metadata">
			<div className="domain-metadata__head">
				<span className="domain-field__label">Metadata</span>
				<div className="domain-metadata__actions">
					<Button
						variant="ghost"
						size="xs"
						aria-expanded={expanded}
						onClick={() => setExpanded(!expanded)}
					>
						{expanded ? "Collapse" : "Expand"}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						aria-label="Copy metadata"
						onClick={() => copy(json)}
					>
						{copied ? (
							<Check size={12} aria-hidden="true" />
						) : (
							<Copy size={12} aria-hidden="true" />
						)}
						{copied ? "Copied" : "Copy"}
					</Button>
				</div>
			</div>
			<pre className="domain-metadata__json" data-expanded={expanded}>
				<JsonCode value={json} />
			</pre>
		</div>
	);
};

const Field = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		{children}
	</div>
);

const RelatedCard = ({
	title,
	count,
	headers,
	children,
}: {
	title: string;
	count: number;
	headers: string[];
	children: ReactNode;
}): ReactElement => (
	<Card className="domain-panel">
		<div className="domain-panel__head">
			<h2 className="domain-panel__title">{title}</h2>
			<Badge variant="secondary">{count}</Badge>
		</div>
		{count === 0 ? (
			<p className="domain-panel__empty">{`No ${title.toLowerCase()} for this customer.`}</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						{headers.map((header) => (
							<TableHead
								key={header}
								className={
									AMOUNT_HEADERS.includes(header)
										? "domain-cell--amount"
										: undefined
								}
							>
								{header}
							</TableHead>
						))}
					</TableRow>
				</TableHeader>
				<TableBody>{children}</TableBody>
			</Table>
		)}
	</Card>
);

export const CustomerDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	// Once the delete lands, this page's read is switched off before the
	// invalidation reaches it: a disabled query is marked stale without being
	// refetched, so the reader never sees a flash of "No such customer" on
	// their way back to the list.
	const [deleted, setDeleted] = useState(false);
	const detail = useCustomer(client, id, !deleted);
	const [editing, setEditing] = useState(false);
	const [removing, setRemoving] = useState(false);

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
				<div className="domain-detail__head">
					<div className="domain-detail__heading">
						<Skeleton className="domain-line domain-line--title" />
						<Skeleton className="domain-line domain-line--id" />
					</div>
				</div>
				<Card className="domain-panel">
					<div className="domain-fields">
						{["Email", "Phone", "External ID", "Created"].map((label) => (
							<Field label={label} key={label}>
								<Skeleton className="domain-line domain-line--email" />
							</Field>
						))}
					</div>
				</Card>
				{RELATED_TITLES.map((title) => (
					<Card className="domain-panel" key={title}>
						<div className="domain-panel__head">
							<h2 className="domain-panel__title">{title}</h2>
						</div>
						<div className="domain-panel__skeleton">
							{Array.from({ length: SKELETON_ROWS }, (_, row) => (
								<Skeleton key={row} className="domain-line domain-line--row" />
							))}
						</div>
					</Card>
				))}
			</div>
		);
	}

	const { customer, subscriptions, paymentIntents, transactions, invoices } =
		detail.data;
	const metadata =
		customer.metadata === null || customer.metadata === undefined
			? null
			: JSON.stringify(customer.metadata, null, 2);

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__head">
				<div className="domain-detail__heading">
					<h1 className="domain-detail__title">{customerName(customer)}</h1>
					<div className="domain-detail__meta">
						<IdChip id={customer.id} />
						<span
							className="domain-detail__stamp"
							title={customer.createdAt}
						>{`Customer since ${formatDate(customer.createdAt)}`}</span>
					</div>
				</div>
				<div className="domain-detail__actions">
					<Link
						to="/database/$table"
						params={{ table: "customers" }}
						search={{
							...initialTableSearch("public"),
							filter: [
								encodeFilter({
									column: "id",
									operator: "eq",
									value: physicalId(customer.id),
								}),
							],
						}}
						className="domain-detail__database"
					>
						Open in database
						<ExternalLink size={12} aria-hidden="true" />
					</Link>
					<Button
						variant="outline"
						size="sm"
						disabled={handshake.readOnly}
						aria-label={
							handshake.readOnly
								? "Edit — unavailable, this connector is read-only"
								: "Edit"
						}
						onClick={() => setEditing(true)}
					>
						<Pencil size={13} aria-hidden="true" />
						Edit
					</Button>
					<Button
						variant="destructive"
						size="sm"
						disabled={handshake.readOnly}
						aria-label={
							handshake.readOnly
								? "Delete — unavailable, this connector is read-only"
								: "Delete"
						}
						onClick={() => setRemoving(true)}
					>
						<Trash2 size={13} aria-hidden="true" />
						Delete
					</Button>
				</div>
			</div>

			<Card className="domain-panel">
				<div className="domain-fields">
					<Field label="Email">
						{customer.email === null || customer.email === "" ? (
							<span className="domain-field__value domain-field__value--empty">
								—
							</span>
						) : (
							<a
								className="domain-field__link"
								href={`mailto:${customer.email}`}
							>
								{customer.email}
							</a>
						)}
					</Field>
					<Field label="Phone">
						{customer.phoneNumber === null || customer.phoneNumber === "" ? (
							<span className="domain-field__value domain-field__value--empty">
								—
							</span>
						) : (
							<a
								className="domain-field__link"
								href={`tel:${customer.phoneNumber}`}
							>
								{customer.phoneNumber}
							</a>
						)}
					</Field>
					<Field label="External ID">
						<span className="domain-field__value domain-field__value--mono">
							{orDash(customer.externalId)}
						</span>
					</Field>
					<Field label="Created">
						<span className="domain-field__value" title={customer.createdAt}>
							{formatDateTime(customer.createdAt)}
						</span>
					</Field>
				</div>
				{metadata === null ? null : <MetadataBlock json={metadata} />}
			</Card>

			<RelatedCard
				title="Subscriptions"
				count={subscriptions.length}
				headers={["Subscription", "Status", "Period ends", "Created"]}
			>
				{subscriptions.map((subscription) => (
					<TableRow key={subscription.id}>
						<TableCell>
							<RowLink table="subscriptions" id={subscription.id} />
						</TableCell>
						<TableCell>
							<Badge
								variant="secondary"
								className="domain-status"
								data-tone={statusTone(subscription.status)}
							>
								{subscription.status}
							</Badge>
							{subscription.cancelAtPeriodEnd ? (
								<span className="domain-note">cancels at period end</span>
							) : null}
						</TableCell>
						<TableCell title={subscription.currentPeriodEnd}>
							{formatDate(subscription.currentPeriodEnd)}
						</TableCell>
						<TableCell title={subscription.createdAt}>
							{formatDate(subscription.createdAt)}
						</TableCell>
					</TableRow>
				))}
			</RelatedCard>

			<RelatedCard
				title="Payment intents"
				count={paymentIntents.length}
				headers={["Payment intent", "Status", "Provider", "Amount", "Created"]}
			>
				{paymentIntents.map((intent) => (
					<TableRow key={intent.id}>
						<TableCell>
							<RowLink table="payment_intents" id={intent.id} />
						</TableCell>
						<TableCell>
							<Badge
								variant="secondary"
								className="domain-status"
								data-tone={statusTone(intent.status)}
							>
								{intent.status}
							</Badge>
						</TableCell>
						<TableCell className="domain-cell--muted">
							{intent.provider}
						</TableCell>
						<TableCell className="domain-cell--amount">
							{formatMoney(intent.amount, intent.currency)}
						</TableCell>
						<TableCell title={intent.createdAt}>
							{formatDate(intent.createdAt)}
						</TableCell>
					</TableRow>
				))}
			</RelatedCard>

			<RelatedCard
				title="Transactions"
				count={transactions.length}
				headers={["Transaction", "Type", "Status", "Amount", "Created"]}
			>
				{transactions.map((transaction) => (
					<TableRow key={transaction.id}>
						<TableCell>
							<RowLink table="transactions" id={transaction.id} />
						</TableCell>
						<TableCell className="domain-cell--muted">
							{transaction.type}
						</TableCell>
						<TableCell>
							<Badge
								variant="secondary"
								className="domain-status"
								data-tone={statusTone(transaction.status)}
							>
								{transaction.status}
							</Badge>
						</TableCell>
						<TableCell className="domain-cell--amount">
							{formatMoney(transaction.amount, transaction.currency)}
						</TableCell>
						<TableCell title={transaction.createdAt}>
							{formatDate(transaction.createdAt)}
						</TableCell>
					</TableRow>
				))}
			</RelatedCard>

			<RelatedCard
				title="Invoices"
				count={invoices.length}
				headers={[
					"Invoice",
					"Status",
					"Total",
					"Amount due",
					"Due date",
					"Created",
				]}
			>
				{invoices.map((invoice) => (
					<TableRow key={invoice.id}>
						<TableCell>
							<div className="domain-cell__stack">
								<span className="domain-cell__lead">{invoice.number}</span>
								<RowLink table="invoices" id={invoice.id} />
							</div>
						</TableCell>
						<TableCell>
							<Badge
								variant="secondary"
								className="domain-status"
								data-tone={statusTone(invoice.status)}
							>
								{invoice.status}
							</Badge>
						</TableCell>
						<TableCell className="domain-cell--amount">
							{formatMoney(invoice.total, invoice.currency)}
						</TableCell>
						<TableCell className="domain-cell--amount">
							{formatMoney(invoice.amountDue, invoice.currency)}
						</TableCell>
						<TableCell title={invoice.dueDate ?? undefined}>
							{formatDate(invoice.dueDate)}
						</TableCell>
						<TableCell title={invoice.createdAt}>
							{formatDate(invoice.createdAt)}
						</TableCell>
					</TableRow>
				))}
			</RelatedCard>
			<CustomerEditDialog
				customer={customer}
				open={editing}
				onOpenChange={setEditing}
			/>
			<CustomerDeleteDialog
				customer={customer}
				open={removing}
				onOpenChange={setRemoving}
				onDeleted={() => {
					setDeleted(true);
					void navigate({ to: "/customers", search: initialCustomersSearch });
				}}
			/>
		</div>
	);
};
