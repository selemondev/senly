import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import type { ProviderCallbackSummary } from "../../../../src/lanes/domain/contract";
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
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { PaymentErrorFields } from "../../components/payment-error";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import { darajaResultMeaning } from "../../lib/daraja-results";
import {
	callbackActivityRow,
	eventActivityRow,
} from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { formatMoney, shortId } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { refundReasonLabel, refundReviewLabel } from "../../lib/domain-labels";
import { useRefund } from "../../lib/queries";
import { CallbackOutcomeBadge } from "../callbacks/list";
import {
	CALLBACK_KIND_LABELS,
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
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
	{ kind: "json", title: "Raw data" },
];

const STATUS_LABELS: Readonly<Record<string, string>> = {
	PENDING: "Pending",
	PROCESSING: "Processing",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	CANCELED: "Canceled",
};

const STATUS_TONES: Readonly<Record<string, StatusTone>> = {
	PENDING: "warning",
	PROCESSING: "info",
	SUCCEEDED: "positive",
	FAILED: "negative",
	CANCELED: "neutral",
};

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
				<StreamTimeCell iso={callback.createdAt} />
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
		id: "handling",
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
		id: "result",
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

export const RefundDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useRefund(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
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
	const amount = `\u2212${formatMoney(refund.amount, refund.currency)}`;
	const resultCode =
		callbacks.find(
			(callback) =>
				callback.kind === "reversal" && callback.resultCode !== null,
		)?.resultCode ??
		refund.error?.providerCode ??
		null;
	const resultSentence = darajaResultMeaning("reversal", resultCode);
	const failed = refund.status === "FAILED";
	const reason = failed
		? (resultSentence ?? refund.error?.message ?? "No reason was recorded.")
		: null;
	const review =
		refund.review === null ? null : refundReviewLabel(refund.review.reason);
	const statusReason =
		failed && reason !== null
			? { text: `Failed: ${reason}`, tone: "negative" as const }
			: refund.status === "PROCESSING"
				? {
						text: "Waiting for the M-PESA reversal result.",
						tone: "warning" as const,
					}
				: null;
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
					<StatusBadge tone={STATUS_TONES[refund.status] ?? "neutral"}>
						{STATUS_LABELS[refund.status] ?? refund.status}
					</StatusBadge>
				}
				statusReason={statusReason}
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
						menu={[openInDatabaseMenuItem({ table: TABLE, id })]}
					/>
				}
			/>

			{failed ? (
				<AttentionBanner title="Refund failed">
					{reason}
					{refund.error?.action === undefined || refund.error.action === null
						? null
						: ` ${refund.error.action}`}
				</AttentionBanner>
			) : null}

			{review === null ? null : (
				<AttentionBanner tone="warning" title="Needs review">
					{review}
				</AttentionBanner>
			)}

			{refund.error === null && resultCode === null ? null : (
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
					</FieldGrid>
					{refund.error === null ? null : (
						<PaymentErrorFields error={refund.error} />
					)}
				</Card>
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
					{ label: "Reason", value: refundReasonLabel(refund.reason) },
					{
						label: "Refunded to",
						value: refund.fromBalance ? "Customer balance" : "M-PESA",
					},
					{
						label: DETAIL_LABELS.mpesaReceipt,
						value: refund.providerReference,
						mono: true,
						hideWhenNull: true,
					},
					{ label: "Description", value: refund.description, span: "full" },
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

			<RelatedCard
				title="Callbacks"
				columns={CALLBACK_COLUMNS}
				rows={callbacks}
				limit={5}
				empty="No callbacks for this refund yet. M-PESA reversal results appear here."
			/>

			<ActivityCard
				record="refund"
				rows={[
					...timelineRows,
					...events.map((event) => eventActivityRow(event, "event")),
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
