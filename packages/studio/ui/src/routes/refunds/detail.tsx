import { Card } from "@senly/ui/react/card";
import { toast } from "@senly/ui/react/toast";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	ProviderCallbackOutcome,
	RefundFull,
	RefundTransferStatus,
} from "../../../../src/lanes/domain/contract";
import {
	CALLBACK_FILTER_LABELS,
	CALLBACK_TABLE_COLUMNS,
} from "../../components/callback-columns";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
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
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { PaymentErrorFields } from "../../components/payment-error";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import {
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	callbackKindLabel,
} from "../../lib/callback-labels";
import {
	callbackActivityRow,
	eventActivityRow,
} from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { formatDateTime, formatMoney, shortId } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import {
	providerLabel,
	refundReasonLabel,
	refundReviewLabel,
	sentenceCase,
} from "../../lib/domain-labels";
import {
	useCancelRefund,
	useProcessRefund,
	useRefund,
} from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import {
	REFUND_SCREENING_LABELS,
	REFUND_TRANSFER_STATUS_LABELS,
	RefundApprovalLink,
	refundApprovalText,
	RefundTransferSheet,
} from "./write";

const route = getRouteApi("/refunds/$id");

const SECTION = "Refunds";

const TABLE = "refunds";

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 8 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "table", title: "Callbacks", rows: 1 },
		{ kind: "table", title: "Activity", rows: 2 },
		{ kind: "json", title: "Raw data" },
	],
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
	PENDING: "Pending",
	PROCESSING: "Processing",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	CANCELED: "Canceled",
	OUTCOME_UNKNOWN: "outcome_unknown",
};

const STATUS_TONES: Readonly<Record<string, StatusTone>> = {
	PENDING: "warning",
	PROCESSING: "info",
	SUCCEEDED: "positive",
	FAILED: "negative",
	CANCELED: "neutral",
	OUTCOME_UNKNOWN: "warning",
};

const TRANSFER_STATUS_TONES: Record<RefundTransferStatus, StatusTone> = {
	awaiting_approval: "warning",
	awaiting_transfer: "warning",
	checking: "info",
	verified: "positive",
	rejected: "negative",
	missing: "negative",
};

export const isRefundOutcomeUnknown = (
	refund: Pick<RefundFull, "sendStatus" | "status" | "error">,
): boolean =>
	refund.sendStatus === "outcome_unknown" ||
	refund.status.toUpperCase() === "OUTCOME_UNKNOWN" ||
	refund.error?.code === "reversal_outcome_unknown";

export const isRefundAwaitingApproval = (
	refund: Pick<RefundFull, "transferStatus">,
): boolean => refund.transferStatus === "awaiting_approval";

export const refundAllowsResend = (
	refund: Pick<
		RefundFull,
		"sendStatus" | "status" | "error" | "mode" | "transferStatus"
	>,
): boolean =>
	!isRefundOutcomeUnknown(refund) &&
	!isRefundAwaitingApproval(refund) &&
	refund.mode === "provider" &&
	(refund.status === "PENDING" || refund.status === "FAILED");

export const refundAllowsAttachTransaction = (
	refund: Pick<RefundFull, "status" | "transferStatus">,
): boolean =>
	refund.status === "PENDING" && refund.transferStatus === "awaiting_transfer";

export const RefundDetailView = ({
	refund,
	events,
	callbacks,
	readOnly = false,
	onResend,
	onCancel,
	onAttach,
	resending = false,
	canceling = false,
	showRelated = true,
}: {
	refund: RefundFull;
	events: ReadonlyArray<{
		id: string;
		type: string;
		createdAt: string;
		deliveryCount: number;
		failedDeliveries: number;
	}>;
	callbacks: ReadonlyArray<{
		id: string;
		kind: string;
		outcome: ProviderCallbackOutcome;
		providerCode: string | null;
		providerReference: string | null;
		createdAt: string;
	}>;
	readOnly?: boolean;
	onResend?: () => void;
	onCancel?: () => void;
	onAttach?: () => void;
	resending?: boolean;
	canceling?: boolean;
	showRelated?: boolean;
}): ReactElement => {
	const heading = useRef<HTMLHeadingElement>(null);
	const back = (
		<DetailBackLink to="/payment-intents" search={initialPaymentIntentsSearch}>
			Payment intents
		</DetailBackLink>
	);
	const amount = `\u2212${formatMoney(refund.amount, refund.currency)}`;
	const providerCode =
		callbacks.find((callback) => callback.providerCode !== null)
			?.providerCode ??
		refund.error?.providerCode ??
		null;
	const outcomeUnknown = isRefundOutcomeUnknown(refund);
	const canResend = refundAllowsResend(refund);
	const canAttach = refundAllowsAttachTransaction(refund);
	const failed = refund.status === "FAILED" && !outcomeUnknown;
	const reason = failed
		? (refund.error?.message ?? "No reason was recorded.")
		: null;
	const review =
		refund.review === null ? null : refundReviewLabel(refund.review.reason);
	const readOnlyReason = readOnly ? READ_ONLY_REASON : null;

	const displayStatus = outcomeUnknown
		? "outcome_unknown"
		: (STATUS_LABELS[refund.status.toUpperCase()] ??
			sentenceCase(refund.status));
	const displayTone: StatusTone = outcomeUnknown
		? "warning"
		: (STATUS_TONES[refund.status.toUpperCase()] ?? "neutral");

	const secondaryActions = [
		...(canResend && onResend !== undefined
			? [
					{
						id: "resend",
						label: "Resend refund",
						pending: resending,
						disabledReason: readOnlyReason,
						onSelect: onResend,
					},
				]
			: []),
		...(canAttach && onAttach !== undefined
			? [
					{
						id: "attach",
						label: "Attach transfer",
						disabledReason: readOnlyReason,
						onSelect: onAttach,
					},
				]
			: []),
	];

	const timelineRows: ActivityRow[] = [
		{ id: "created", at: refund.createdAt, title: "Refund created" },
		...(refund.succeededAt === null
			? []
			: [
					{
						id: "succeeded",
						at: refund.succeededAt,
						title: "Refund succeeded",
					},
				]),
		...(refund.failedAt === null
			? []
			: [{ id: "failed", at: refund.failedAt, title: "Refund failed" }]),
		...(refund.canceledAt === null
			? []
			: [{ id: "canceled", at: refund.canceledAt, title: "Refund canceled" }]),
	].map((entry) => ({ ...entry, kind: "timeline" as const }));

	return (
		<DetailPage
			title={amount}
			section={SECTION}
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Refund"
					title={amount}
					kind="money"
					status={
						<StatusBadge tone={displayTone} data-testid="refund-status-badge">
							{displayStatus}
						</StatusBadge>
					}
					createdAt={refund.createdAt}
					updatedAt={refund.updatedAt}
					testClock={
						refund.testClockId === null ? null : { id: refund.testClockId }
					}
					id={refund.id}
					idSubject="refund ID"
					actions={
						<DetailActions
							menuLabel="More refund actions"
							secondary={secondaryActions}
							menu={[
								openInDatabaseMenuItem({ table: TABLE, id: refund.id }),
								...(onCancel !== undefined &&
								!outcomeUnknown &&
								(refund.status === "PENDING" || refund.status === "FAILED")
									? [
											{
												id: "cancel",
												label: "Cancel refund",
												destructive: true,
												disabledReason: canceling
													? "Canceling refund"
													: readOnlyReason,
												onSelect: onCancel,
											},
										]
									: []),
							]}
						/>
					}
				/>
			}
			attention={
				<>
					{outcomeUnknown ? (
						<AttentionBanner tone="warning" title="outcome_unknown">
							The provider start outcome is unknown. Do not resend this refund;
							reconcile the transfer with the provider first.
						</AttentionBanner>
					) : null}
					{refund.transferStatus === "awaiting_approval" ? (
						<AttentionBanner
							tone="warning"
							title="Waiting for a second operator"
							action={
								refund.approvalId === null ? undefined : (
									<RefundApprovalLink approvalId={refund.approvalId} />
								)
							}
						>
							{refundApprovalText(refund)}
						</AttentionBanner>
					) : null}
					{refund.transferStatus === "awaiting_transfer" &&
					refund.status === "PENDING" ? (
						<AttentionBanner tone="warning" title="Waiting for the transfer">
							{`Send ${formatMoney(refund.amount, refund.currency)} to the destination, then attach the transaction reference.`}
						</AttentionBanner>
					) : null}
					{refund.transferStatus === "checking" ? (
						<AttentionBanner tone="warning" title="Checking the transfer">
							{refund.transferFailsAt === null
								? "Senly is reading the attached transfer on chain."
								: `Senly has not found the transfer on chain yet. The refund fails at ${formatDateTime(refund.transferFailsAt)} if it is still not found.`}
						</AttentionBanner>
					) : null}
					{failed ? (
						<AttentionBanner title="Refund failed">{reason}</AttentionBanner>
					) : null}
					{review === null ? null : (
						<AttentionBanner tone="warning" title="Needs review">
							{review}
						</AttentionBanner>
					)}
				</>
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{
								label: "Payment intent",
								value: (
									<RecordLink
										link={{
											to: "/payment-intents/$id",
											params: { id: refund.paymentIntentId },
										}}
										id={refund.paymentIntentId}
									/>
								),
							},
							{
								label: "Customer",
								mono: refund.customerName === null,
								value: (
									<Link
										className="domain-field__link"
										to="/customers/$id"
										params={{ id: refund.customerId }}
										title={refund.customerId}
									>
										{refund.customerName ?? shortId(refund.customerId)}
									</Link>
								),
							},
							{
								label: "Transaction",
								hideWhenNull: true,
								value:
									refund.transactionId === null ? null : (
										<RecordLink
											link={{
												to: "/transactions/$id",
												params: { id: refund.transactionId },
											}}
											id={refund.transactionId}
										/>
									),
							},
							{ label: "Mode", value: sentenceCase(refund.mode) },
							{
								label: "Send status",
								mono: true,
								hideWhenNull: true,
								value: refund.sendStatus,
							},
							{ label: "Reason", value: refundReasonLabel(refund.reason) },
							{
								label: "Refunded via",
								value: refund.fromBalance
									? "Customer balance"
									: refund.provider === null
										? "Provider"
										: providerLabel(refund.provider),
							},
							{
								label: "Reference",
								value: refund.reference,
								mono: true,
								hideWhenNull: true,
							},
							{
								label: DETAIL_LABELS.providerReceipt,
								value: refund.providerReference,
								mono: true,
								hideWhenNull: true,
							},
							{ label: "Description", value: refund.description },
							...(refund.transferStatus === null
								? []
								: [
										{
											label: "Transfer status",
											title: refund.transferStatus,
											value: (
												<StatusBadge
													tone={TRANSFER_STATUS_TONES[refund.transferStatus]}
													data-testid="refund-transfer-status"
												>
													{REFUND_TRANSFER_STATUS_LABELS[refund.transferStatus]}
												</StatusBadge>
											),
										},
										{
											label: "Network",
											value: refund.network,
											mono: true,
											hideWhenNull: true,
										},
										{
											label: "Destination",
											value: refund.destination,
											mono: true,
											hideWhenNull: true,
										},
										{
											label: "Destination override",
											value: refund.destinationOverride ? "Yes" : "No",
										},
										{
											label: "Sent from",
											value: refund.sentFrom,
											mono: true,
											hideWhenNull: true,
										},
										{
											label: "Transfer reference",
											value: refund.providerReceipt,
											mono: true,
											hideWhenNull: true,
										},
										{
											label: "Screening",
											title: refund.screeningResult ?? undefined,
											value:
												refund.screeningResult === null
													? "Not screened"
													: REFUND_SCREENING_LABELS[refund.screeningResult],
										},
										{
											label: "Screened",
											value:
												refund.screenedAt === null
													? null
													: formatDateTime(refund.screenedAt),
											hideWhenNull: true,
										},
										{
											label: "Fails if not found",
											value:
												refund.transferFailsAt === null
													? null
													: formatDateTime(refund.transferFailsAt),
											hideWhenNull: true,
										},
										{
											label: "Failed check",
											value: refund.errorField,
											mono: true,
											hideWhenNull: true,
										},
									]),
							{
								label: "Review required",
								value:
									refund.reviewRequiredAt === null
										? null
										: formatDateTime(refund.reviewRequiredAt),
								hideWhenNull: true,
							},
							{
								label: "Review reason",
								value: refund.reviewReason,
								mono: true,
								hideWhenNull: true,
							},
							{
								label: "Idempotency key",
								value: refund.idempotencyKey,
								title: refund.idempotencyKey ?? undefined,
								mono: true,
								truncate: true,
								hideWhenNull: true,
							},
						]}
					/>

					<MetadataCard metadata={refund.metadata} />
				</>
			}
			main={
				<>
					{refund.error === null && providerCode === null ? null : (
						<Card className="domain-card">
							<h2 className="domain-card__title">Outcome</h2>
							<FieldGrid>
								<Field
									label={DETAIL_LABELS.providerResult}
									hideWhenNull
									mono
									value={providerCode}
								/>
							</FieldGrid>
							{refund.error === null ? null : (
								<PaymentErrorFields error={refund.error} />
							)}
						</Card>
					)}

					{showRelated ? (
						<RelatedPagedTable
							relation="refunds.callbacks"
							parentId={refund.id}
							title="Callbacks"
							noun="callbacks"
							columns={CALLBACK_TABLE_COLUMNS}
							filterLabels={CALLBACK_FILTER_LABELS}
						/>
					) : null}

					<ActivityCard
						record="refund"
						rows={[
							...timelineRows,
							...events.map((event) => eventActivityRow(event, "event")),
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
					/>

					<RawDataCard
						table={TABLE}
						id={refund.id}
						record={{
							providerMetadata: refund.providerMetadata,
							lastError: refund.error,
						}}
					/>
				</>
			}
		/>
	);
};

export const RefundDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useRefund(client, id);
	const processRefund = useProcessRefund(client, id);
	const cancelRefund = useCancelRefund(client, id);
	const [attaching, setAttaching] = useState(false);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const back = (
		<DetailBackLink to="/payment-intents" search={initialPaymentIntentsSearch}>
			Payment intents
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				notFound="unknown_refund"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { refund, events, callbacks } = detail.data;
	return (
		<>
			<RefundDetailView
				refund={refund}
				events={events}
				callbacks={callbacks}
				readOnly={handshake.readOnly}
				resending={processRefund.isPending}
				canceling={cancelRefund.isPending}
				onResend={() => {
					processRefund.mutate(undefined, {
						onSuccess: () => toast.success({ title: "Refund sent" }),
					});
				}}
				onCancel={() => {
					cancelRefund.mutate(undefined, {
						onSuccess: () => toast.success({ title: "Refund canceled" }),
					});
				}}
				onAttach={() => setAttaching(true)}
			/>
			<RefundTransferSheet
				refund={refund}
				open={attaching}
				onOpenChange={setAttaching}
			/>
		</>
	);
};
