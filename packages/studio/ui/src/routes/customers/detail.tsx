import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Plus, Scale } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { CUSTOMER_DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	CustomerDetail,
	CustomerInvoice,
	CustomerSubscription,
	InvoiceCollectionMethod,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailStamp,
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
	TransactionsCard,
} from "../../components/related-cards";
import { TimeCell } from "../../components/time-cell";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatMoney,
	handshakeTimeZone,
	shortId,
} from "../../lib/domain-format";
import { useCustomer } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { initialBenefitGrantsSearch } from "../benefit-grants/search";
import {
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
} from "../benefits/state";
import { initialCheckoutSessionsSearch } from "../checkout-sessions/search";
import { encodeFilter, initialTableSearch } from "../database/search";
import { initialEventsSearch } from "../events/search";
import { InvoiceStatusBadge } from "../invoices/detail";
import { invoiceNumberLabel } from "../invoices/format";
import { initialInvoicesSearch } from "../invoices/search";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import { initialPaymentMethodsSearch } from "../payment-methods/search";
import { PaymentMethodCreateSheet } from "../payment-methods/write";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { periodEnd } from "../subscriptions/format";
import { initialSubscriptionsSearch } from "../subscriptions/search";
import { initialTransactionsSearch } from "../transactions/search";
import {
	BalanceAdjustSheet,
	BalanceHistoryCard,
	formatBalance,
} from "./balance";
import { useDomainClient } from "./client";

import "../domain.css";
import { CurrentBenefitsCard } from "./current-benefits";
import { customerName, defaultTimeZoneLabel } from "./format";
import { initialCustomersSearch } from "./search";
import { UsageLimitsCard } from "./usage-limits";
import { CustomerDeleteDialog, CustomerEditDialog } from "./write";

const route = getRouteApi("/customers/$id");

const EDIT_HOTKEY: RawHotkey = { key: "E" };

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 4 },
	{ kind: "table", title: "Balance history", rows: 2 },
	{ kind: "table", title: "Payment methods", rows: 1 },
	{ kind: "table", title: "Subscriptions", rows: 3 },
	{ kind: "table", title: "Invoices", rows: 3 },
	{ kind: "table", title: "Payment intents", rows: 3 },
	{ kind: "table", title: "Transactions", rows: 3 },
	{ kind: "table", title: "Current benefits", rows: 2 },
	{ kind: "table", title: "Usage limits", rows: 2 },
	{ kind: "table", title: "Benefit grants", rows: 2 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Metadata" },
];

const muted = <span className="domain-cell--muted">—</span>;

const PAYMENT_METHOD_COLUMNS: ReadonlyArray<
	DomainColumn<CustomerDetail["paymentMethods"][number]>
> = [
	{
		id: "phone",
		header: "Phone number",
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

const BENEFIT_GRANT_COLUMNS: ReadonlyArray<
	DomainColumn<CustomerDetail["benefitGrants"][number]>
> = [
	{
		id: "id",
		header: "Grant",
		kind: "id",
		priority: 1,
		cell: (row) => (
			<Link
				to="/benefit-grants/$id"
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
		id: "benefit",
		header: "Benefit",
		kind: "text",
		priority: 1,
		cell: (row) => (
			<Link
				to="/benefits/$id"
				params={{ id: row.benefitId }}
				className="domain-field__link"
				title={`Open ${row.benefitId}`}
			>
				<span className="domain-cell__clip" title={row.benefitName}>
					{row.benefitName}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => <BenefitGrantStatusBadge status={row.status} />,
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 2,
		cell: (row) =>
			row.fulfillmentStatus === null ? (
				muted
			) : (
				<BenefitDeliveryBadge status={row.fulfillmentStatus} />
			),
	},
	{
		id: "granted",
		header: "Granted",
		kind: "datetime",
		priority: 3,
		cell: (row) =>
			row.grantedAt === null ? muted : <TimeCell iso={row.grantedAt} />,
	},
];

export const CustomerDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const detail = useCustomer(client, id, !deleted);
	const [editing, setEditing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [addingMethod, setAddingMethod] = useState(false);
	const [adjusting, setAdjusting] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const writable =
		detail.error === null && detail.data !== undefined && !handshake.readOnly;
	const deletable = (detail.data?.customer.balance ?? 0) === 0;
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
							id: "customer.balance",
							label: "Grant or debit balance…",
							group: "This page",
							keywords: ["credit", "balance", "adjust"],
							run: () => setAdjusting(true),
						},
						...(deletable
							? [
									{
										id: "customer.delete",
										label: "Delete customer…",
										group: "This page",
										keywords: ["remove"],
										run: () => setRemoving(true),
									},
								]
							: []),
					]
				: [],
		[writable, deletable],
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
		paymentMethods,
		benefitGrants,
		usageAlerts,
		testClock,
	} = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const name = customerName(customer);

	return (
		<DetailPage title={name} section="Customers">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={name}
				meta={[
					<CreatedStamp key="created" iso={customer.createdAt} />,
					...(testClock === null
						? []
						: [
								<DetailStamp
									key="clock"
									title="This customer bills on a test clock"
								>
									Clock:{" "}
									<Link
										to="/test-clocks/$id"
										params={{ id: testClock.id }}
										className="domain-field__link"
									>
										{testClock.name}
									</Link>{" "}
									· <TimeCell iso={testClock.frozenTime} />
								</DetailStamp>,
							]),
				]}
				id={customer.id}
				idSubject="customer ID"
				actions={
					<DetailActions
						menuLabel="More customer actions"
						secondary={[
							{
								id: "edit",
								label: "Edit",
								name: "Edit customer",
								icon: <Pencil aria-hidden="true" data-icon="inline-start" />,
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
								disabledReason:
									readOnly ??
									(customer.balance > 0
										? `A customer with a balance of ${formatBalance(customer.balance)} cannot be deleted. Debit the balance to ${formatBalance(0)} first.`
										: null),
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
					<Field
						label="Time zone"
						value={
							customer.timeZone ??
							defaultTimeZoneLabel(handshakeTimeZone(handshake))
						}
						mono={customer.timeZone !== null}
					/>
					<Field label="Balance" value={formatBalance(customer.balance)} />
				</FieldGrid>
			</Card>

			<BalanceHistoryCard
				client={client}
				customerId={customer.id}
				enabled={!deleted}
				actions={
					<DetailActions
						menuLabel="More balance actions"
						secondary={[
							{
								id: "adjust-balance",
								label: "Grant or debit",
								name: "Grant or debit balance",
								icon: <Scale aria-hidden="true" data-icon="inline-start" />,
								disabledReason: readOnly,
								onSelect: () => setAdjusting(true),
							},
						]}
					/>
				}
			/>

			<RelatedCard
				title="Payment methods"
				columns={PAYMENT_METHOD_COLUMNS}
				rows={paymentMethods}
				empty="No payment methods for this customer yet."
				limit={CUSTOMER_DETAIL_RELATED_LIMIT}
				viewAll={
					<Link
						to="/payment-methods"
						search={{ ...initialPaymentMethodsSearch, customer: customer.id }}
						className="domain-field__link"
						aria-label="View all payment methods"
					>
						View all
					</Link>
				}
				actions={
					<DetailActions
						menuLabel="More payment method actions"
						secondary={[
							{
								id: "add-payment-method",
								label: "Add payment method",
								icon: <Plus aria-hidden="true" data-icon="inline-start" />,
								disabledReason: readOnly,
								onSelect: () => setAddingMethod(true),
							},
						]}
					/>
				}
			/>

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
			<TransactionsCard
				transactions={transactions}
				record="customer"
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
			<CurrentBenefitsCard
				client={client}
				customerId={customer.id}
				enabled={!deleted}
			/>
			<UsageLimitsCard
				client={client}
				customerId={customer.id}
				alerts={usageAlerts}
				enabled={!deleted}
			/>
			<RelatedCard
				title="Benefit grants"
				columns={BENEFIT_GRANT_COLUMNS}
				rows={benefitGrants}
				empty="No benefit grants for this customer yet."
				limit={CUSTOMER_DETAIL_RELATED_LIMIT}
				viewAll={
					<Link
						to="/benefit-grants"
						search={{ ...initialBenefitGrantsSearch, customer: customer.id }}
						className="domain-field__link"
						aria-label="View all benefit grants"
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
			<PaymentMethodCreateSheet
				customerId={customer.id}
				open={addingMethod}
				onOpenChange={setAddingMethod}
			/>
			<BalanceAdjustSheet
				customerId={customer.id}
				customerName={name}
				balance={customer.balance}
				open={adjusting}
				onOpenChange={setAdjusting}
			/>
		</DetailPage>
	);
};
