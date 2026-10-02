import { Badge } from "@senly/ui/badge";
import { Button, buttonVariants } from "@senly/ui/button";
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
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink, Pencil, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { JsonCode } from "../../components/json-code";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import {
	providerLabel,
	TRANSACTION_STATUS_LABELS,
	TRANSACTION_TYPE_LABELS,
} from "../../lib/domain-labels";
import { useCustomer } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { initialCheckoutSessionsSearch } from "../checkout-sessions/search";
import { encodeFilter, initialTableSearch } from "../database/search";
import { InvoiceStatusBadge } from "../invoices/detail";
import { showsAmountDue } from "../invoices/format";
import { paymentIntentStatusLabel } from "../payment-intents/format";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { useBackToList } from "./back-to-list";
import { useDomainClient } from "./client";
import { CopyIcon, IdChip, useCopy } from "./copy";

import "../domain.css";
import { DomainErrorPanel } from "./errors";
import { customerName } from "./format";
import { initialCustomersSearch } from "./search";
import { CustomerDeleteDialog, CustomerEditDialog } from "./write";

const route = getRouteApi("/customers/$id");

const SKELETON_ROWS = 3;

const EDIT_HOTKEY: RawHotkey = { key: "E" };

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

/** The tables whose rows the related cards list, each with its own screen. */
type RelatedTable =
	| "subscriptions"
	| "payment_intents"
	| "transactions"
	| "invoices";

export const relatedTarget = (
	table: RelatedTable,
):
	| "/subscriptions/$id"
	| "/payment-intents/$id"
	| "/transactions/$id"
	| "/invoices/$id" => {
	switch (table) {
		case "subscriptions":
			return "/subscriptions/$id";
		case "payment_intents":
			return "/payment-intents/$id";
		case "transactions":
			return "/transactions/$id";
		case "invoices":
			return "/invoices/$id";
	}
};

/**
 * A related record's link, labelled with the public id the reader knows
 * unless `children` names the record another way.
 */
const RowLink = ({
	table,
	id,
	children,
}: {
	table: RelatedTable;
	id: string;
	children?: ReactNode;
}): ReactElement => {
	const label = children ?? (
		<span className="domain-row-link__id" translate="no">
			{shortId(id)}
		</span>
	);
	// A concrete `to` per branch: TanStack derives the params shape from the
	// literal route, and all of these carry the same `$id`.
	switch (relatedTarget(table)) {
		case "/transactions/$id":
			return (
				<Link
					to="/transactions/$id"
					params={{ id }}
					className="domain-row-link"
					title={`Open ${id}`}
				>
					{label}
				</Link>
			);
		case "/payment-intents/$id":
			return (
				<Link
					to="/payment-intents/$id"
					params={{ id }}
					className="domain-row-link"
					title={`Open ${id}`}
				>
					{label}
				</Link>
			);
		case "/invoices/$id":
			return (
				<Link
					to="/invoices/$id"
					params={{ id }}
					className="domain-row-link"
					title={`Open ${id}`}
				>
					{label}
				</Link>
			);
		case "/subscriptions/$id":
			return (
				<Link
					to="/subscriptions/$id"
					params={{ id }}
					className="domain-row-link"
					title={`Open ${id}`}
				>
					{label}
				</Link>
			);
	}
};

/**
 * Metadata is arbitrary JSON of any size, so the block is bounded and
 * scrollable, expands on request, and can be copied out whole.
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
					{/* Same confirmation as IdChip: a stable name, the icon swap as
					    the visible cue, and an always-mounted status for readers. */}
					<Button
						variant="ghost"
						size="xs"
						aria-label="Copy metadata"
						onClick={() => copy(json)}
					>
						<CopyIcon copied={copied} placement="inline-start" />
						Copy
					</Button>
					<span className="studio-visually-hidden" role="status">
						{copied ? "Copied metadata" : ""}
					</span>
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
			<Table className="domain-related-table" density="compact">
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
	const backToList = useBackToList();
	const writable =
		detail.error === null && detail.data !== undefined && !handshake.readOnly;
	const actions = useMemo<StudioAction[]>(
		() =>
			writable
				? [
						{
							id: "customer.edit",
							label: "Edit customer",
							group: "This page",
							hotkey: EDIT_HOTKEY,
							keywords: ["update", "change"],
							run: () => setEditing(true),
						},
						{
							id: "customer.delete",
							label: "Delete customer…",
							group: "This page",
							keywords: ["remove"],
							run: () => setRemoving(true),
						},
					]
				: [],
		[writable],
	);
	useRegisterActions(actions);

	const back = (
		<Link
			to="/customers"
			search={initialCustomersSearch}
			className="domain-detail__back"
			onClick={backToList}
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

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1 className="domain-detail__title">{customerName(customer)}</h1>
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
							className={buttonVariants({ variant: "outline", size: "sm" })}
						>
							Open in database
							<ExternalLink
								size={12}
								aria-hidden="true"
								data-icon="inline-end"
							/>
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
							<Pencil size={13} aria-hidden="true" data-icon="inline-start" />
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
							<Trash2 size={13} aria-hidden="true" data-icon="inline-start" />
							Delete
						</Button>
					</div>
				</div>
				<div className="domain-detail__meta">
					<IdChip id={customer.id} label="Copy customer id" />
					<span
						className="domain-detail__stamp"
						title={customer.createdAt}
					>{`Customer since ${formatDate(customer.createdAt)}`}</span>
					<Link
						to="/checkout-sessions"
						search={{ ...initialCheckoutSessionsSearch, customer: customer.id }}
						className="domain-field__link"
					>
						Checkout sessions
					</Link>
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
						<span
							className="domain-field__value domain-field__value--mono"
							translate="no"
						>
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
				headers={[
					"Subscription",
					"Status",
					"Cancels at period end",
					"Period ends",
					"Created",
				]}
			>
				{subscriptions.map((subscription) => (
					<TableRow key={subscription.id}>
						<TableCell>
							<RowLink table="subscriptions" id={subscription.id} />
						</TableCell>
						<TableCell>
							<SubscriptionStatusBadge status={subscription.status} />
						</TableCell>
						{subscription.cancelAtPeriodEnd ? (
							<TableCell>Yes</TableCell>
						) : (
							<TableCell className="domain-cell--muted">—</TableCell>
						)}
						<TableCell>
							<TimeCell iso={subscription.currentPeriodEnd} format="date" />
						</TableCell>
						<TableCell>
							<TimeCell iso={subscription.createdAt} />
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
								{paymentIntentStatusLabel(intent.status)}
							</Badge>
						</TableCell>
						<TableCell className="domain-cell--muted">
							{providerLabel(intent.provider)}
						</TableCell>
						<TableCell className="domain-cell--amount">
							{formatMoney(intent.amount, intent.currency)}
						</TableCell>
						<TableCell>
							<TimeCell iso={intent.createdAt} />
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
							{TRANSACTION_TYPE_LABELS[transaction.type]}
						</TableCell>
						<TableCell>
							<StatusBadge tone={statusTone(transaction.status)}>
								{TRANSACTION_STATUS_LABELS[transaction.status]}
							</StatusBadge>
						</TableCell>
						<TableCell className="domain-cell--amount">
							{formatMoney(transaction.amount, transaction.currency)}
						</TableCell>
						<TableCell>
							<TimeCell iso={transaction.createdAt} />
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
							<RowLink table="invoices" id={invoice.id}>
								<span className="domain-row-link__id" translate="no">
									{invoice.number}
								</span>
							</RowLink>
						</TableCell>
						<TableCell>
							<InvoiceStatusBadge
								status={invoice.status}
								dueDate={invoice.dueDate}
							/>
						</TableCell>
						<TableCell className="domain-cell--amount">
							{formatMoney(invoice.total, invoice.currency)}
						</TableCell>
						<TableCell className="domain-cell--amount">
							{showsAmountDue(invoice.status) ? (
								formatMoney(invoice.amountDue, invoice.currency)
							) : (
								<span className="domain-cell--muted">—</span>
							)}
						</TableCell>
						<TableCell>
							<TimeCell
								iso={showsAmountDue(invoice.status) ? invoice.dueDate : null}
								format="date"
							/>
						</TableCell>
						<TableCell>
							<TimeCell iso={invoice.createdAt} />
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
