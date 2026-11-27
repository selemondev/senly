import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import {
	Field as FormField,
	FieldControl,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { toast } from "@senly/ui/toast";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import type {
	ProviderCallbackOutcome,
	RefundFull,
} from "../../../../src/lanes/domain/contract";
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
import type { SkeletonCard } from "../../components/detail-page";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { PaymentErrorFields } from "../../components/payment-error";
import { RelatedPagedTable } from "../../components/related-table";
import { SheetError } from "../../components/sheet-error";
import { StatusBadge } from "../../components/status-badge";
import {
	callbackActivityRow,
	eventActivityRow,
} from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { formatMoney, shortId } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import {
	providerLabel,
	refundReasonLabel,
	refundReviewLabel,
	sentenceCase,
} from "../../lib/domain-labels";
import {
	useAttachRefundTransaction,
	useCancelRefund,
	useProcessRefund,
	useRefund,
} from "../../lib/queries";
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
import { initialPaymentIntentsSearch } from "../payment-intents/search";

const route = getRouteApi("/refunds/$id");

const SECTION = "Refunds";

const TABLE = "refunds";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Callbacks", rows: 1 },
	{ kind: "table", title: "Activity", rows: 2 },
	{ kind: "json", title: "Metadata" },
	{ kind: "json", title: "Raw data" },
];

const STATUS_LABELS: Readonly<Record<string, string>> = {
	PENDING: "Pending",
	PROCESSING: "Processing",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	CANCELED: "Canceled",
	AWAITING_APPROVAL: "Awaiting approval",
	OUTCOME_UNKNOWN: "outcome_unknown",
};

const STATUS_TONES: Readonly<Record<string, StatusTone>> = {
	PENDING: "warning",
	PROCESSING: "info",
	SUCCEEDED: "positive",
	FAILED: "negative",
	CANCELED: "neutral",
	AWAITING_APPROVAL: "warning",
	OUTCOME_UNKNOWN: "warning",
};

export const isRefundOutcomeUnknown = (
	refund: Pick<RefundFull, "sendStatus" | "status" | "error">,
): boolean =>
	refund.sendStatus === "outcome_unknown" ||
	refund.status.toUpperCase() === "OUTCOME_UNKNOWN" ||
	refund.error?.code === "reversal_outcome_unknown";

export const isRefundAwaitingApproval = (
	refund: Pick<RefundFull, "status">,
): boolean => refund.status.toUpperCase() === "AWAITING_APPROVAL";

export const refundAllowsResend = (
	refund: Pick<RefundFull, "sendStatus" | "status" | "error" | "mode">,
): boolean =>
	!isRefundOutcomeUnknown(refund) &&
	!isRefundAwaitingApproval(refund) &&
	refund.mode === "provider" &&
	(refund.status === "PENDING" || refund.status === "FAILED");

export const refundAllowsAttachTransaction = (
	refund: Pick<RefundFull, "sendStatus" | "status" | "error" | "transactionId">,
): boolean =>
	!isRefundOutcomeUnknown(refund) &&
	!isRefundAwaitingApproval(refund) &&
	refund.transactionId === null &&
	refund.status.toUpperCase() === "APPROVED";

const AttachTransactionSheet = ({
	refundId,
	open,
	onOpenChange,
}: {
	refundId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const attach = useAttachRefundTransaction(
		client,
		refundId,
		open ? "inline" : "toast",
	);
	const [providerReference, setProviderReference] = useState("");
	const [error, setError] = useState<string | undefined>(undefined);
	const inputId = useId();

	const submit = (): void => {
		const trimmed = providerReference.trim();
		if (trimmed === "") {
			setError("Enter a transaction reference");
			return;
		}
		setError(undefined);
		attach.mutate(
			{ providerReference: trimmed },
			{
				onSuccess: () => {
					toast.success({ title: "Transaction attached" });
					setProviderReference("");
					onOpenChange(false);
				},
			},
		);
	};

	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Attach transaction</SheetTitle>
					<SheetDescription>
						Attach the settled provider transaction reference to this approved
						refund.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body">
					<FormField name="providerReference" invalid={error !== undefined}>
						<FieldLabel htmlFor={inputId}>Transaction reference</FieldLabel>
						<FieldControl
							id={inputId}
							value={providerReference}
							placeholder="Provider receipt or transaction hash"
							disabled={attach.isPending}
							autoComplete="off"
							spellCheck={false}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								setError(undefined);
								setProviderReference(event.target.value);
							}}
						/>
						<FieldError match={error !== undefined}>{error}</FieldError>
					</FormField>
					<SheetError error={attach.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={attach.isPending} onClick={submit}>
						Attach transaction
					</Button>
				</SheetFooter>
			</SheetContent>
		</Sheet>
	);
};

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
	const awaitingApproval = isRefundAwaitingApproval(refund);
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
						label: "Attach transaction",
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
		<DetailPage title={amount} section={SECTION}>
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

			{outcomeUnknown ? (
				<AttentionBanner tone="warning" title="outcome_unknown">
					The provider start outcome is unknown. Do not resend this refund;
					reconcile the transfer with the provider first.
				</AttentionBanner>
			) : null}

			{awaitingApproval ? (
				<AttentionBanner tone="warning" title="Waiting for second approver">
					This refund is awaiting approval from a second approver. Attaching a
					transaction stays disabled until the refund is approved.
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

			<MetadataCard metadata={refund.metadata} />

			<RawDataCard
				table={TABLE}
				id={refund.id}
				record={{
					providerMetadata: refund.providerMetadata,
					lastError: refund.error,
				}}
			/>
		</DetailPage>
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
			<AttachTransactionSheet
				refundId={refund.id}
				open={attaching}
				onOpenChange={setAttaching}
			/>
		</>
	);
};
