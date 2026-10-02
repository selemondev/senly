import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	RefundSummary,
	TransactionSummary,
} from "../../../../src/lanes/domain/contract";
import {
	Field,
	FieldGrid,
	FieldGroup,
	timeValue,
} from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import { RelatedCard, TimelineCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { physicalId } from "../../lib/detail-copy";
import { formatMoney, shortId, statusTone } from "../../lib/domain-format";
import {
	providerLabel,
	refundReasonLabel,
	TRANSACTION_STATUS_LABELS,
} from "../../lib/domain-labels";
import { usePaymentIntent } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { signedAmount } from "../transactions/list";
import { mpesaFields, PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { initialPaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/$id");

const SECTION = "Payment intents";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Transactions", rows: 1 },
	{ kind: "table", title: "Refunds", rows: 1 },
	{ kind: "table", title: "Timeline", rows: 2 },
	{ kind: "json", title: "Raw data" },
];

const TRANSACTION_COLUMNS: ReadonlyArray<DomainColumn<TransactionSummary>> = [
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
			<StatusBadge tone={statusTone(txn.status)}>
				{TRANSACTION_STATUS_LABELS[txn.status]}
			</StatusBadge>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (txn) => signedAmount(txn),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (txn) => <TimeCell iso={txn.createdAt} />,
	},
];

const REFUND_COLUMNS: ReadonlyArray<DomainColumn<RefundSummary>> = [
	{
		id: "id",
		header: "Refund",
		kind: "id",
		priority: 1,
		title: (refund) => refund.id,
		cell: (refund) => <span translate="no">{shortId(refund.id)}</span>,
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		// A refund is money going back, so it reads negative like a refund transaction.
		cell: (refund) => `\u2212${formatMoney(refund.amount, refund.currency)}`,
	},
	{
		id: "reason",
		header: "Reason",
		kind: "text",
		priority: 2,
		cell: (refund) => refundReasonLabel(refund.reason),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (refund) => <TimeCell iso={refund.createdAt} />,
	},
];

/** A `shortId` link to a related record, the whole id in its title. */
const RecordLink = ({
	to,
	id,
}: {
	to: "/subscriptions/$id" | "/invoices/$id";
	id: string;
}): ReactElement => (
	<Link className="domain-field__link" to={to} params={{ id }} title={id}>
		{shortId(id)}
	</Link>
);

export const PaymentIntentDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = usePaymentIntent(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const back = (
		<DetailBackLink to="/payment-intents" search={initialPaymentIntentsSearch}>
			{SECTION}
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { intent, events, transactions, refunds } = detail.data;
	const amount = formatMoney(intent.amount, intent.currency);
	const mpesa = mpesaFields(intent.providerMetadata);
	const customerId = intent.customerId;
	const customerLabel =
		customerId === null ? null : (intent.customerName ?? shortId(customerId));
	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={amount}
				kind="money"
				status={
					<StatusBadge
						tone={statusTone(intent.status)}
						title={intent.failureMessage ?? undefined}
					>
						{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
					</StatusBadge>
				}
				meta={[
					intent.status === "FAILED" && intent.failureMessage !== null ? (
						<span key="failure" className="domain-detail__failure">
							{intent.failureMessage}
						</span>
					) : null,
					customerId === null ? null : (
						<DetailStamp key="customer">
							{intent.customerName ?? (
								<span translate="no">{shortId(customerId)}</span>
							)}
						</DetailStamp>
					),
					<CreatedStamp key="created" iso={intent.createdAt} />,
				]}
				id={intent.id}
				idLabel="Copy payment intent id"
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Customer"
						mono={intent.customerName === null}
						value={
							customerId === null ? null : (
								<Link
									className="domain-field__link"
									to="/customers/$id"
									params={{ id: customerId }}
									title={
										intent.customerName === null
											? customerId
											: `${intent.customerName} · ${customerId}`
									}
								>
									{customerLabel}
								</Link>
							)
						}
					/>
					<Field
						label="Subscription"
						mono
						hideWhenNull
						value={
							intent.subscriptionId === null ? null : (
								<RecordLink
									to="/subscriptions/$id"
									id={intent.subscriptionId}
								/>
							)
						}
					/>
					<Field
						label="Invoice"
						mono
						hideWhenNull
						value={
							intent.invoiceId === null ? null : (
								<RecordLink to="/invoices/$id" id={intent.invoiceId} />
							)
						}
					/>
					<Field label="Provider" value={providerLabel(intent.provider)} />
					<Field label="Description" value={intent.description} />
					<Field
						label="Completed"
						value={timeValue(intent.completedAt)}
						hideWhenNull
					/>
					<Field
						label="Canceled"
						value={timeValue(intent.canceledAt)}
						hideWhenNull
					/>
					<Field label="Updated" value={timeValue(intent.updatedAt)} />
					<Field
						label="Idempotency key"
						value={intent.idempotencyKey}
						title={intent.idempotencyKey ?? undefined}
						mono
						truncate
						hideWhenNull
					/>
				</FieldGrid>
				<FieldGroup title="M-Pesa">
					<Field
						label="Phone"
						value={
							intent.phoneNumber === null ? null : (
								<span translate="no">{intent.phoneNumber}</span>
							)
						}
					/>
					<Field label="Receipt" value={mpesa.receipt} mono />
					<Field
						label="Checkout request ID"
						value={mpesa.checkoutRequestId}
						title={mpesa.checkoutRequestId ?? undefined}
						mono
						truncate
					/>
					<Field
						label="Merchant request ID"
						value={mpesa.merchantRequestId}
						title={mpesa.merchantRequestId ?? undefined}
						mono
						truncate
					/>
					<Field label="Result" value={mpesa.result} />
					{/* Daraja's checkout request id is the intent's provider id; repeat it only when they differ. */}
					{intent.providerTransactionId === mpesa.checkoutRequestId ? null : (
						<Field
							label="Provider transaction ID"
							value={intent.providerTransactionId}
							title={intent.providerTransactionId ?? undefined}
							mono
							truncate
							hideWhenNull
						/>
					)}
				</FieldGroup>
			</Card>

			<RelatedCard
				title="Transactions"
				columns={TRANSACTION_COLUMNS}
				rows={transactions}
				limit={DETAIL_RELATED_LIMIT}
				empty="No transactions for this payment intent yet."
			/>

			<RelatedCard
				title="Refunds"
				columns={REFUND_COLUMNS}
				rows={refunds}
				limit={DETAIL_RELATED_LIMIT}
				empty="No refunds for this payment intent yet."
			/>

			<TimelineCard
				events={events}
				record="payment intent"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "payment_intent",
							objectId: physicalId(intent.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
			/>

			<JsonCard
				title="Raw data"
				sections={[
					{ label: "Provider metadata", value: intent.providerMetadata },
					{ label: "Last error", value: intent.lastError },
					{ label: "Metadata", value: intent.metadata },
				]}
			/>
		</DetailPage>
	);
};
