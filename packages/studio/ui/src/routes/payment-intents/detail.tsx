import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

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
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import {
	failureTitle,
	PaymentErrorFields,
} from "../../components/payment-error";
import { TRANSACTION_TABLE_COLUMNS } from "../../components/related-cards";
import { RelatedPagedTable } from "../../components/related-table";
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
import { providerLabel } from "../../lib/domain-labels";
import { usePaymentIntent } from "../../lib/queries";
import {
	CALLBACK_FILTER_LABELS,
	CALLBACK_TABLE_COLUMNS,
} from "../callbacks/related-columns";
import {
	CALLBACK_KIND_LABELS,
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
} from "../callbacks/search";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { mpesaFields, PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { intentResultCode, intentResultSentence } from "./lifecycle";
import { LifecycleCard } from "./lifecycle-card";
import { ReconciliationCard } from "./reconciliation";
import {
	REFUND_TABLE_COLUMNS,
	TRANSACTION_FILTER_LABELS,
} from "./related-columns";
import { initialPaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/$id");

const SECTION = "Payment intents";

const TABLE = "payment_intents";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "fields", title: "Lifecycle", count: 5 },
	{ kind: "table", title: "Callbacks", rows: 1 },
	{ kind: "table", title: "Transactions", rows: 1 },
	{ kind: "table", title: "Refunds", rows: 1 },
	{ kind: "table", title: "Activity", rows: 2 },
	{ kind: "json", title: "Raw data" },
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

	const { intent, events, paybillReceiptId, callbacks, checkoutSessionId } =
		detail.data;
	const amount = formatMoney(intent.amount, intent.currency);
	const mpesa = mpesaFields(intent.providerMetadata);
	const customerId = intent.customerId;
	const customerLabel =
		customerId === null ? null : (intent.customerName ?? shortId(customerId));
	const resultCode = intentResultCode(detail.data);
	const resultSentence = intentResultSentence(detail.data);
	const failureReason =
		resultSentence ?? intent.failureMessage ?? "No reason was recorded.";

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
				</AttentionBanner>
			) : null}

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

			<RelatedPagedTable
				relation="payment-intents.callbacks"
				parentId={intent.id}
				title="Callbacks"
				noun="callbacks"
				columns={CALLBACK_TABLE_COLUMNS}
				filterLabels={CALLBACK_FILTER_LABELS}
			/>

			<RelatedPagedTable
				relation="payment-intents.transactions"
				parentId={intent.id}
				title="Transactions"
				noun="transactions"
				columns={TRANSACTION_TABLE_COLUMNS}
				filterLabels={TRANSACTION_FILTER_LABELS}
			/>

			<RelatedPagedTable
				relation="payment-intents.refunds"
				parentId={intent.id}
				title="Refunds"
				noun="refunds"
				columns={REFUND_TABLE_COLUMNS}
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
