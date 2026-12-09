import { toast } from "@senly/ui/react/toast";
import { getRouteApi } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	ProviderCallbackOutcome,
	RefundFull,
} from "../../../../src/lanes/domain/contract";
import {
	CALLBACK_FILTER_LABELS,
	CALLBACK_TABLE_COLUMNS,
} from "../../components/callback-columns";
import { DetailActions } from "../../components/detail-actions";
import {
	ActivityCard,
	AttentionBanner,
	RawDataCard,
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
import { formatDateTime, formatMoney } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { refundReviewLabel, sentenceCase } from "../../lib/domain-labels";
import {
	useCancelRefund,
	useProcessRefund,
	useRefund,
} from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import {
	RefundApprovalLink,
	refundApprovalText,
	RefundTransferSheet,
} from "./write";

const route = getRouteApi("/refunds/$id");

const SECTION = "Refunds";

const TABLE = "refunds";

const SKELETON: SkeletonLayout = {
	main: [
		{ kind: "table", title: "Callbacks", rows: 1 },
		{ kind: "table", title: "Activity", rows: 2 },
		{ kind: "json", title: "Raw data" },
	],
};

const STATUS_LABELS = {
	PENDING: "Pending",
	PROCESSING: "Processing",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	CANCELED: "Canceled",
	OUTCOME_UNKNOWN: "outcome_unknown",
} as const satisfies Record<string, string>;

type KnownRefundStatus = keyof typeof STATUS_LABELS;

const STATUS_TONES = {
	PENDING: "warning",
	PROCESSING: "info",
	SUCCEEDED: "positive",
	FAILED: "negative",
	CANCELED: "neutral",
	OUTCOME_UNKNOWN: "warning",
} as const satisfies Record<KnownRefundStatus, StatusTone>;

const isKnownRefundStatus = (status: string): status is KnownRefundStatus =>
	Object.hasOwn(STATUS_LABELS, status);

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

	const outcomeUnknown = isRefundOutcomeUnknown(refund);
	const canResend = refundAllowsResend(refund);
	const canAttach = refundAllowsAttachTransaction(refund);
	const failed = refund.status === "FAILED" && !outcomeUnknown;
	const reason = failed
		? (refund.error?.message ??
			(refund.errorField === null
				? "No reason was recorded."
				: `The ${refund.errorField} check failed.`))
		: null;
	const review =
		refund.review !== null
			? refundReviewLabel(refund.review.reason)
			: refund.reviewReason === null
				? null
				: `Review required (${refund.reviewReason}).`;
	const readOnlyReason = readOnly ? READ_ONLY_REASON : null;

	const normalizedStatus = refund.status.toUpperCase();
	const knownStatus = isKnownRefundStatus(normalizedStatus)
		? normalizedStatus
		: null;
	const displayStatus = outcomeUnknown
		? "outcome_unknown"
		: knownStatus === null
			? sentenceCase(refund.status)
			: STATUS_LABELS[knownStatus];
	const displayTone: StatusTone = outcomeUnknown
		? "warning"
		: knownStatus === null
			? "neutral"
			: STATUS_TONES[knownStatus];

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
			main={
				<>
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
