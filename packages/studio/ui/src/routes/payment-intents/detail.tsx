import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type { RefundFull } from "../../../../src/lanes/domain/contract";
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
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	formatMoney,
	PAYMENT_INTENT_STATUS_TONES,
	shortId,
} from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { usePaymentIntent } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import {
	CALLBACK_FILTER_LABELS,
	CALLBACK_TABLE_COLUMNS,
} from "../callbacks/related-columns";
import {
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	callbackKindLabel,
} from "../callbacks/search";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { RefundCreateSheet, RefundTransferSheet } from "../refunds/write";
import {
	PAYMENT_INTENT_STATUS_LABELS,
	providerReferenceFields,
} from "./format";
import { intentProviderCode } from "./lifecycle";
import { AttemptTimelineCard } from "./lifecycle-card";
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
	{ kind: "fields", title: "Attempt timeline", count: 3 },
	{ kind: "table", title: "Callbacks", rows: 1 },
	{ kind: "table", title: "Transactions", rows: 1 },
	{ kind: "table", title: "Refunds", rows: 1 },
	{ kind: "table", title: "Activity", rows: 2 },
	{ kind: "json", title: "Raw data" },
];

const referenceCell = (
	value: string | null,
	subject: string,
): ReactElement | null =>
	value === null ? null : <IdCell value={value} subject={subject} />;

export const PaymentIntentDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = usePaymentIntent(client, id);
	const [creatingRefund, setCreatingRefund] = useState(false);
	const [recordedRefund, setRecordedRefund] = useState<RefundFull | null>(null);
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
		paybillReceiptId,
		callbacks,
		refunds,
		refundTarget,
		checkoutSessionId,
	} = detail.data;
	const target = refundTarget ?? {
		mode: "provider" as const,
		network: null,
		networkName: null,
		payer: null,
		step: 1,
		refundable: intent.amount,
	};
	const amount = formatMoney(intent.amount, intent.currency);
	const refs = providerReferenceFields(intent.providerMetadata);
	const customerId = intent.customerId;
	const customerLabel =
		customerId === null ? null : (intent.customerName ?? shortId(customerId));
	const providerCode = intentProviderCode(detail.data);
	const failureReason =
		intent.error?.message ?? intent.failureMessage ?? "No reason was recorded.";
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;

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
						secondary={
							intent.status === "SUCCEEDED"
								? [
										{
											id: "refund",
											label: "Refund",
											icon: (
												<RotateCcw
													aria-hidden="true"
													data-icon="inline-start"
												/>
											),
											disabledReason:
												readOnly ??
												(target.mode === "none"
													? "This network does not take refunds"
													: target.refundable === 0
														? "This payment is fully refunded"
														: null),
											onSelect: () => setCreatingRefund(true),
										},
									]
								: []
						}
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
				<FieldGroup title="Provider references">
					<Field
						label={DETAIL_LABELS.phone}
						value={
							intent.phoneNumber === null ? null : (
								<span translate="no">{intent.phoneNumber}</span>
							)
						}
					/>
					<Field
						label={DETAIL_LABELS.providerReceipt}
						mono
						value={
							paybillReceiptId === null ? (
								referenceCell(refs.receipt, "receipt")
							) : (
								<Link
									className="domain-field__link"
									to="/receipts/$id"
									params={{ id: paybillReceiptId }}
									title={paybillReceiptId}
								>
									{refs.receipt ?? shortId(paybillReceiptId)}
								</Link>
							)
						}
					/>
					<Field
						label="Request ID"
						value={referenceCell(refs.requestId, "request ID")}
					/>
					<Field
						label="Merchant request ID"
						value={referenceCell(refs.merchantRequestId, "merchant request ID")}
					/>
					{intent.providerTransactionId === refs.requestId ? null : (
						<Field
							label="Provider transaction ID"
							hideWhenNull
							value={referenceCell(
								intent.providerTransactionId,
								"provider transaction ID",
							)}
						/>
					)}
				</FieldGroup>
			</KeyFacts>

			<AttemptTimelineCard detail={detail.data} />

			{intent.error === null &&
			providerCode === null &&
			refs.result === null ? null : (
				<Card className="domain-card">
					<h2 className="domain-card__title">Outcome</h2>
					<FieldGrid>
						<Field
							label={DETAIL_LABELS.providerResult}
							hideWhenNull
							mono
							value={providerCode}
						/>
						<Field
							label="Provider description"
							value={refs.result}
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
							`${callbackKindLabel(callback.kind)} callback`,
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

			<RefundCreateSheet
				paymentIntentId={intent.id}
				currency={intent.currency}
				target={target}
				existingRefunds={refunds}
				open={creatingRefund}
				onOpenChange={setCreatingRefund}
				onRecorded={setRecordedRefund}
			/>
			{recordedRefund === null ? null : (
				<RefundTransferSheet
					refund={recordedRefund}
					step
					open
					onOpenChange={(open) => {
						if (!open) setRecordedRefund(null);
					}}
				/>
			)}
		</DetailPage>
	);
};
