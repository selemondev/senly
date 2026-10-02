import { Card } from "@senly/ui/card";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { CUSTOMER_DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	CustomerInvoice,
	CustomerSubscription,
	CustomerTransaction,
	InvoiceCollectionMethod,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import {
	PaymentIntentsCard,
	RelatedCard,
	TimelineCard,
} from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney, shortId, statusTone } from "../../lib/domain-format";
import { TRANSACTION_STATUS_LABELS } from "../../lib/domain-labels";
import { useCustomer } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { initialCheckoutSessionsSearch } from "../checkout-sessions/search";
import { encodeFilter, initialTableSearch } from "../database/search";
import { initialEventsSearch } from "../events/search";
import { InvoiceStatusBadge } from "../invoices/detail";
import { initialInvoicesSearch } from "../invoices/search";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { periodEnd } from "../subscriptions/format";
import { initialSubscriptionsSearch } from "../subscriptions/search";
import { signedAmount } from "../transactions/list";
import { initialTransactionsSearch } from "../transactions/search";
import { useDomainClient } from "./client";

import "../domain.css";
import { customerName } from "./format";
import { initialCustomersSearch } from "./search";
import { CustomerDeleteDialog, CustomerEditDialog } from "./write";

const route = getRouteApi("/customers/$id");

const EDIT_HOTKEY: RawHotkey = { key: "E" };

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 3 },
	{ kind: "table", title: "Subscriptions", rows: 3 },
	{ kind: "table", title: "Invoices", rows: 3 },
	{ kind: "table", title: "Payment intents", rows: 3 },
	{ kind: "table", title: "Transactions", rows: 3 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Metadata" },
];

const muted = <span className="domain-cell--muted">—</span>;

const SUBSCRIPTION_COLUMNS: ReadonlyArray<DomainColumn<CustomerSubscription>> =
	[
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
			// The customer row types the method as a string; an unknown one reads as itself.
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

const INVOICE_COLUMNS: ReadonlyArray<DomainColumn<CustomerInvoice>> = [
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
					{row.number}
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
		cell: (row) =>
			(row.status === "DRAFT" || row.status === "OPEN") &&
			row.dueDate !== null ? (
				<TimeCell iso={row.dueDate} format="date" prefix="Due" />
			) : (
				muted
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

const TRANSACTION_COLUMNS: ReadonlyArray<DomainColumn<CustomerTransaction>> = [
	{
		id: "id",
		header: "Transaction",
		kind: "id",
		priority: 1,
		cell: (row) => (
			<Link
				to="/transactions/$id"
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
		cell: (row) => (
			<StatusBadge tone={statusTone(row.status)}>
				{TRANSACTION_STATUS_LABELS[row.status]}
			</StatusBadge>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (row) => signedAmount(row),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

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
	const heading = useRef<HTMLHeadingElement>(null);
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
		<DetailBackLink to="/customers" search={initialCustomersSearch}>
			Customers
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Customers"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		customer,
		subscriptions,
		paymentIntents,
		transactions,
		invoices,
		events,
	} = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const name = customerName(customer);

	return (
		<DetailPage title={name} section="Customers">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={name}
				meta={[<CreatedStamp key="created" iso={customer.createdAt} />]}
				id={customer.id}
				idLabel="Copy customer id"
				actions={
					<DetailActions
						menuLabel="More customer actions"
						secondary={[
							{
								id: "edit",
								label: "Edit",
								name: "Edit customer",
								icon: (
									<Pencil
										size={13}
										aria-hidden="true"
										data-icon="inline-start"
									/>
								),
								disabledReason: readOnly,
								onSelect: () => setEditing(true),
							},
						]}
						menu={[
							{
								id: "database",
								label: "Open in database",
								render: (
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
									/>
								),
							},
							{
								id: "checkout",
								label: "View checkout sessions",
								render: (
									<Link
										to="/checkout-sessions"
										search={{
											...initialCheckoutSessionsSearch,
											customer: customer.id,
										}}
									/>
								),
							},
							{
								id: "delete",
								label: "Delete customer…",
								destructive: true,
								disabledReason: readOnly,
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Email"
						value={
							customer.email === null || customer.email === "" ? null : (
								<a
									className="domain-field__link"
									href={`mailto:${customer.email}`}
								>
									{customer.email}
								</a>
							)
						}
					/>
					<Field
						label="Phone"
						value={
							customer.phoneNumber === null ||
							customer.phoneNumber === "" ? null : (
								<a
									className="domain-field__link"
									href={`tel:${customer.phoneNumber}`}
								>
									{customer.phoneNumber}
								</a>
							)
						}
					/>
					<Field label="External ID" value={customer.externalId} mono />
				</FieldGrid>
			</Card>

			<RelatedCard
				title="Subscriptions"
				columns={SUBSCRIPTION_COLUMNS}
				rows={subscriptions}
				empty="No subscriptions for this customer yet."
				limit={CUSTOMER_DETAIL_RELATED_LIMIT}
				viewAll={
					<Link
						to="/subscriptions"
						search={{ ...initialSubscriptionsSearch, customer: customer.id }}
						className="domain-field__link"
						aria-label="View all subscriptions"
					>
						View all
					</Link>
				}
			/>
			<RelatedCard
				title="Invoices"
				columns={INVOICE_COLUMNS}
				rows={invoices}
				empty="No invoices for this customer yet."
				limit={CUSTOMER_DETAIL_RELATED_LIMIT}
				viewAll={
					<Link
						to="/invoices"
						search={{ ...initialInvoicesSearch, customer: customer.id }}
						className="domain-field__link"
						aria-label="View all invoices"
					>
						View all
					</Link>
				}
			/>
			<PaymentIntentsCard
				intents={paymentIntents}
				record="customer"
				limit={CUSTOMER_DETAIL_RELATED_LIMIT}
				viewAll={
					<Link
						to="/payment-intents"
						search={{ ...initialPaymentIntentsSearch, customer: customer.id }}
						className="domain-field__link"
						aria-label="View all payment intents"
					>
						View all
					</Link>
				}
			/>
			<RelatedCard
				title="Transactions"
				columns={TRANSACTION_COLUMNS}
				rows={transactions}
				empty="No transactions for this customer yet."
				limit={CUSTOMER_DETAIL_RELATED_LIMIT}
				viewAll={
					<Link
						to="/transactions"
						search={{ ...initialTransactionsSearch, customer: customer.id }}
						className="domain-field__link"
						aria-label="View all transactions"
					>
						View all
					</Link>
				}
			/>
			<TimelineCard
				events={events}
				record="customer"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "customer",
							objectId: physicalId(customer.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
			/>
			<JsonCard
				title="Metadata"
				sections={[{ label: "Metadata", value: customer.metadata }]}
			/>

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
		</DetailPage>
	);
};
