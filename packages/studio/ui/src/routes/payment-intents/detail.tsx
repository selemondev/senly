import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	ProviderCallbackSummary,
	RefundSummary,
} from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, FieldGroup } from "../../components/detail-fields";
import {
	ActivityCard,
	AttentionBanner,
	KeyFacts,
	MetadataCard,
	RawDataCard,
	RecordLink,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import {
	failureTitle,
	PaymentErrorFields,
} from "../../components/payment-error";
import { RelatedCard, TransactionsCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import {
	callbackActivityRow,
	eventActivityRow,
} from "../../lib/detail-activity";
import { physicalId } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	formatMoney,
	PAYMENT_INTENT_STATUS_TONES,
	shortId,
} from "../../lib/domain-format";
import {
	providerLabel,
	refundReasonLabel,
	refundReviewLabel,
} from "../../lib/domain-labels";
import { usePaymentIntent } from "../../lib/queries";
import { CallbackOutcomeBadge } from "../callbacks/list";
import {
	CALLBACK_KIND_LABELS,
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	initialCallbacksSearch,
} from "../callbacks/search";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { mpesaFields, PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { intentResultCode, intentResultSentence } from "./lifecycle";
import { LifecycleCard } from "./lifecycle-card";
import { ReconciliationCard } from "./reconciliation";
import { initialPaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/$id");

const SECTION = "Payment intents";

const TABLE = "payment_intents";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "table", title: "Lifecycle", rows: 2 },
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Callbacks", rows: 1 },
	{ kind: "table", title: "Transactions", rows: 1 },
	{ kind: "table", title: "Refunds", rows: 1 },
	{ kind: "table", title: "Activity", rows: 2 },
	{ kind: "json", title: "Raw data" },
];

const REFUND_COLUMNS: ReadonlyArray<DomainColumn<RefundSummary>> = [
	{
		id: "id",
		header: "Refund",
		kind: "id",
		priority: 1,
		title: (refund) => refund.id,
		cell: (refund) => (
			<Link
				to="/refunds/$id"
				params={{ id: refund.id }}
				className="domain-row-link"
				title={refund.id}
			>
				<span translate="no">{shortId(refund.id)}</span>
			</Link>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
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
		id: "review",
		header: "Review",
		kind: "text",
		priority: 1,
		cell: (refund) =>
			refund.review ? refundReviewLabel(refund.review.reason) : "\u2014",
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (refund) => <TimeCell iso={refund.createdAt} />,
	},
];

const CALLBACK_COLUMNS: ReadonlyArray<DomainColumn<ProviderCallbackSummary>> = [
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 1,
		cell: (callback) => (
			<Link
				to="/callbacks/$id"
				params={{ id: callback.id }}
				className="domain-row-link"
			>
				<TimeCell iso={callback.createdAt} />
			</Link>
		),
	},
	{
		id: "kind",
		header: "Kind",
		kind: "text",
		priority: 1,
		cell: (callback) => CALLBACK_KIND_LABELS[callback.kind],
	},
	{
		id: "outcome",
		header: DETAIL_LABELS.handling,
		kind: "status",
		priority: 1,
		cell: (callback) => (
			<CallbackOutcomeBadge
				outcome={callback.outcome}
				code={callback.outcomeCode}
			/>
		),
	},
	{
		id: "resultCode",
		header: DETAIL_LABELS.mpesaResult,
		kind: "id",
		priority: 2,
		cell: (callback) =>
			callback.resultCode === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<span translate="no">{callback.resultCode}</span>
			),
	},
];

const mpesaReference = (
	value: string | null,
	subject: string,
): ReactElement | null =>
	value === null ? null : <IdCell value={value} subject={subject} />;

export const PaymentIntentDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = usePaymentIntent(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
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

	const {
		intent,
		events,
		transactions,
		refunds,
		paybillReceiptId,
		callbacks,
		checkoutSessionId,
	} = detail.data;
	const amount = formatMoney(intent.amount, intent.currency);
	const mpesa = mpesaFields(intent.providerMetadata);
	const customerId = intent.customerId;
	const customerLabel =
		customerId === null ? null : (intent.customerName ?? shortId(customerId));
	const resultCode = intentResultCode(detail.data);
	const resultSentence = intentResultSentence(detail.data);
	const noCallback =
		intent.status === "PROCESSING" &&
		callbacks.length === 0 &&
		intent.callback === "none";
	const failureReason =
		resultSentence ?? intent.failureMessage ?? "No reason was recorded.";
	const statusReason =
		intent.status === "FAILED"
			? { text: `Failed: ${failureReason}`, tone: "negative" as const }
			: intent.status === "SUCCEEDED" && intent.receiptNumber !== null
				? {
						text: `Paid: M-PESA receipt ${intent.receiptNumber}.`,
						tone: "positive" as const,
					}
				: intent.status === "PROCESSING"
					? {
							text: noCallback
								? "Waiting for the M-PESA callback."
								: "Waiting for the customer to answer the prompt.",
							tone: "warning" as const,
						}
					: null;

	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Payment intent"
				title={amount}
				kind="money"
				status={
					<StatusBadge
						tone={PAYMENT_INTENT_STATUS_TONES[intent.status]}
						title={failureTitle(intent.failureCode, intent.failureMessage)}
					>
						{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
					</StatusBadge>
				}
				statusReason={statusReason}
				meta={[
					customerId === null ? null : (
						<DetailStamp key="customer">
							{intent.customerName ?? (
								<span translate="no">{shortId(customerId)}</span>
							)}
						</DetailStamp>
					),
				]}
				createdAt={intent.createdAt}
				updatedAt={intent.updatedAt}
				id={intent.id}
				idSubject="payment intent ID"
				actions={
					<DetailActions
						menuLabel="More payment intent actions"
						menu={[openInDatabaseMenuItem({ table: TABLE, id })]}
					/>
				}
			/>

			{intent.status === "FAILED" ? (
				<AttentionBanner title="Payment failed">
					{failureReason}
					{intent.error?.action === undefined || intent.error.action === null
						? null
						: ` ${intent.error.action}`}
				</AttentionBanner>
			) : null}

			{noCallback ? (
				<AttentionBanner
					tone="warning"
					title="No M-PESA callback yet"
					action={
						<Link
							to="/callbacks"
							search={initialCallbacksSearch}
							className="domain-field__link"
						>
							Check recent callbacks
						</Link>
					}
				>
					Daraja posts the result to the callback URL Senly sent with the
					prompt. Daraja cannot reach an app on localhost without a public
					tunnel.
				</AttentionBanner>
			) : null}

			<LifecycleCard detail={detail.data} />

			{intent.error === null &&
			resultCode === null &&
			mpesa.result === null ? null : (
				<Card className="domain-card">
					<h2 className="domain-card__title">Outcome</h2>
					<FieldGrid>
						<Field
							label={DETAIL_LABELS.mpesaResult}
							hideWhenNull
							value={
								resultCode === null ? null : (
									<>
										<code translate="no">{resultCode}</code>
										{resultSentence === null ? null : (
											<span className="domain-note">{resultSentence}</span>
										)}
									</>
								)
							}
						/>
						<Field
							label="Daraja description"
							value={mpesa.result}
							hideWhenNull
						/>
					</FieldGrid>
					{intent.error === null ? null : (
						<PaymentErrorFields error={intent.error} />
					)}
				</Card>
			)}

			<ReconciliationCard key={intent.id} intent={intent} />

			<KeyFacts
				facts={[
					{
						label: "Customer",
						mono: intent.customerName === null,
						value:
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
							),
					},
					{
						label: "Subscription",
						hideWhenNull: true,
						value:
							intent.subscriptionId === null ? null : (
								<RecordLink
									link={{
										to: "/subscriptions/$id",
										params: { id: intent.subscriptionId },
									}}
									id={intent.subscriptionId}
								/>
							),
					},
					{
						label: "Invoice",
						hideWhenNull: true,
						value:
							intent.invoiceId === null ? null : (
								<RecordLink
									link={{
										to: "/invoices/$id",
										params: { id: intent.invoiceId },
									}}
									id={intent.invoiceId}
								/>
							),
					},
					{
						label: "Checkout session",
						hideWhenNull: true,
						value:
							checkoutSessionId === null ? null : (
								<RecordLink
									link={{
										to: "/checkout-sessions/$id",
										params: { id: checkoutSessionId },
									}}
									id={checkoutSessionId}
								/>
							),
					},
					{ label: "Provider", value: providerLabel(intent.provider) },
					{ label: "Description", value: intent.description },
					{
						label: DETAIL_LABELS.completed,
						value:
							intent.completedAt === null ? null : (
								<TimeCell iso={intent.completedAt} />
							),
						hideWhenNull: true,
					},
					{
						label: "Canceled",
						value:
							intent.canceledAt === null ? null : (
								<TimeCell iso={intent.canceledAt} />
							),
						hideWhenNull: true,
					},
					{
						label: "Idempotency key",
						value: intent.idempotencyKey,
						title: intent.idempotencyKey ?? undefined,
						mono: true,
						truncate: true,
						hideWhenNull: true,
					},
				]}
			>
				<FieldGroup title="M-PESA references">
					<Field
						label={DETAIL_LABELS.phone}
						value={
							intent.phoneNumber === null ? null : (
								<span translate="no">{intent.phoneNumber}</span>
							)
						}
					/>
					<Field
						label={DETAIL_LABELS.mpesaReceipt}
						mono
						value={
							paybillReceiptId === null ? (
								mpesaReference(mpesa.receipt, "M-PESA receipt")
							) : (
								<Link
									className="domain-field__link"
									to="/receipts/$id"
									params={{ id: paybillReceiptId }}
									title={paybillReceiptId}
								>
									{mpesa.receipt ?? shortId(paybillReceiptId)}
								</Link>
							)
						}
					/>
					<Field
						label="Checkout request ID"
						value={mpesaReference(
							mpesa.checkoutRequestId,
							"checkout request ID",
						)}
					/>
					<Field
						label="Merchant request ID"
						value={mpesaReference(
							mpesa.merchantRequestId,
							"merchant request ID",
						)}
					/>
					{intent.providerTransactionId === mpesa.checkoutRequestId ? null : (
						<Field
							label="Provider transaction ID"
							hideWhenNull
							value={mpesaReference(
								intent.providerTransactionId,
								"provider transaction ID",
							)}
						/>
					)}
				</FieldGroup>
			</KeyFacts>

			<RelatedCard
				title="Callbacks"
				columns={CALLBACK_COLUMNS}
				rows={callbacks}
				limit={DETAIL_RELATED_LIMIT}
				empty="No callbacks for this payment intent yet. Daraja callbacks appear here when the customer answers the prompt."
				viewAll={
					<Link
						to="/callbacks"
						search={{ ...initialCallbacksSearch, paymentIntent: intent.id }}
						className="domain-field__link"
						aria-label="View all callbacks"
					>
						View all
					</Link>
				}
			/>

			<TransactionsCard transactions={transactions} record="payment intent" />

			<RelatedCard
				title="Refunds"
				columns={REFUND_COLUMNS}
				rows={refunds}
				limit={DETAIL_RELATED_LIMIT}
				empty="No refunds for this payment intent yet."
				footer={refunds.map((refund) =>
					refund.error === null ? null : (
						<div key={refund.id}>
							<h3 className="domain-card__subtitle">
								Last error on refund{" "}
								<span translate="no" title={refund.id}>
									{shortId(refund.id)}
								</span>
							</h3>
							<PaymentErrorFields error={refund.error} />
						</div>
					),
				)}
			/>

			<ActivityCard
				record="payment intent"
				rows={[
					...events.map((event) => eventActivityRow(event)),
					...callbacks.map((callback) =>
						callbackActivityRow(
							callback,
							`${CALLBACK_KIND_LABELS[callback.kind]} callback`,
							{
								label: CALLBACK_OUTCOME_LABELS[callback.outcome],
								tone: CALLBACK_OUTCOME_TONES[callback.outcome],
							},
						),
					),
				]}
				viewAll={{
					link: {
						to: "/events",
						search: {
							...initialEventsSearch,
							objectType: "payment_intent",
							objectId: physicalId(intent.id),
						},
					},
					subject: "timeline events",
				}}
			/>

			<MetadataCard metadata={intent.metadata} />

			<RawDataCard
				table={TABLE}
				id={intent.id}
				record={{
					providerMetadata: intent.providerMetadata,
					lastError: intent.lastError,
				}}
			/>
		</DetailPage>
	);
};
