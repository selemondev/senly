import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type { ProviderCallbackSummary } from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import {
	ActivityCard,
	AttentionBanner,
	KeyFacts,
	MetadataCard,
	RawDataCard,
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
import { PaymentErrorFields } from "../../components/payment-error";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import { darajaResultMeaning } from "../../lib/daraja-results";
import { callbackActivityRow } from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { formatMoney, shortId } from "../../lib/domain-format";
import { usePayout } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { CallbackOutcomeBadge } from "../callbacks/list";
import {
	CALLBACK_KIND_LABELS,
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	initialCallbacksSearch,
} from "../callbacks/search";
import { useDomainClient } from "../customers/client";
import {
	cancelDisabledReason,
	PAYOUT_STATUS_LABELS,
	PAYOUT_STATUS_TONES,
	payoutAmount,
	payoutNoticeCopy,
	payoutTimeline,
	processDisabledReason,
} from "./format";
import { initialPayoutsSearch } from "./search";
import { PayoutCancelDialog, PayoutProcessDialog } from "./write";

import "./payouts.css";

const route = getRouteApi("/payouts/$id");

const SECTION = "Payouts";

const TABLE = "payouts";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Callbacks", rows: 1 },
	{ kind: "table", title: "Activity", rows: 2 },
	{ kind: "json", title: "Raw data" },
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

export const PayoutDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = usePayout(client, id);
	const [processing, setProcessing] = useState(false);
	const [canceling, setCanceling] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const back = (
		<DetailBackLink to="/payouts" search={initialPayoutsSearch}>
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

	const { payout, callbacks } = detail.data;
	const amount = payoutAmount(payout);
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const processReason = processDisabledReason(payout.status);
	const cancelReason = cancelDisabledReason(payout.status);

	const process: DetailAction = {
		id: "process",
		label: "Process payout",
		disabledReason: readOnly ?? processReason,
		onSelect: () => setProcessing(true),
	};
	const cancel: DetailMenuItem = {
		id: "cancel",
		label: "Cancel payout…",
		destructive: true,
		disabledReason: readOnly ?? cancelReason,
		onSelect: () => setCanceling(true),
	};
	const customerLabel = payout.customerName ?? shortId(payout.customerId);
	const resultCallback = callbacks.find(
		(callback) =>
			callback.kind === "b2c_result" && callback.resultCode !== null,
	);
	const resultCode = resultCallback?.resultCode ?? payout.providerCode;
	const resultSentence = darajaResultMeaning("b2c", resultCode);
	const failed = payout.status === "FAILED";
	const reason = failed
		? (resultSentence ?? payout.failureMessage ?? "No reason was recorded.")
		: null;
	const statusReason =
		failed && reason !== null
			? { text: `Failed: ${reason}`, tone: "negative" as const }
			: payout.status === "PENDING"
				? {
						text: "Pending: Process payout sends it to M-PESA. Cancel it to close it without sending.",
						tone: "warning" as const,
					}
				: payout.status === "PROCESSING"
					? {
							text: "Waiting for the M-PESA result.",
							tone: "warning" as const,
						}
					: null;

	const timelineRows: ActivityRow[] = payoutTimeline(payout).map((entry) => ({
		id: entry.id,
		kind: "timeline",
		at: entry.iso,
		title: `Payout ${entry.label.toLowerCase()}`,
	}));

	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Payout"
				title={amount}
				kind="money"
				status={
					<StatusBadge tone={PAYOUT_STATUS_TONES[payout.status]}>
						{PAYOUT_STATUS_LABELS[payout.status]}
					</StatusBadge>
				}
				statusReason={statusReason}
				meta={[
					<DetailStamp key="customer">
						{payout.customerName ?? (
							<span translate="no">{shortId(payout.customerId)}</span>
						)}
					</DetailStamp>,
					<DetailStamp key="phone">
						<span translate="no">{payout.phoneNumber}</span>
					</DetailStamp>,
				]}
				createdAt={payout.createdAt}
				updatedAt={payout.updatedAt}
				testClock={
					payout.testClockId === null ? null : { id: payout.testClockId }
				}
				id={payout.id}
				idSubject="payout ID"
				actions={
					<DetailActions
						menuLabel="More payout actions"
						primary={process}
						menu={[cancel, openInDatabaseMenuItem({ table: TABLE, id })]}
					/>
				}
			/>

			{failed ? (
				<AttentionBanner title="Payout failed">
					{reason}
					{payout.error?.action === undefined || payout.error.action === null
						? null
						: ` ${payout.error.action}`}
				</AttentionBanner>
			) : null}

			{payout.notices.length === 0 ? null : (
				<div className="payout-notices">
					{payout.notices.map((notice) => (
						<Alert key={notice.kind} variant="warning" role="note">
							<TriangleAlert aria-hidden="true" />
							<AlertTitle>{payoutNoticeCopy(notice).title}</AlertTitle>
							<AlertDescription className="payout-notice__body">
								{payoutNoticeCopy(notice).body}
								{notice.reason === null ? null : (
									<>
										{" Reason: "}
										<code translate="no">{notice.reason}</code>
									</>
								)}
							</AlertDescription>
						</Alert>
					))}
				</div>
			)}

			{(payout.error === null || payout.status === "SUCCEEDED") &&
			resultCode === null ? null : (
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
					{payout.error === null || payout.status === "SUCCEEDED" ? null : (
						<PaymentErrorFields error={payout.error} />
					)}
				</Card>
			)}

			<KeyFacts
				facts={[
					{
						label: "Customer",
						mono: payout.customerName === null,
						value: (
							<Link
								className="domain-field__link"
								to="/customers/$id"
								params={{ id: payout.customerId }}
								title={payout.customerId}
							>
								{customerLabel}
							</Link>
						),
					},
					{ label: DETAIL_LABELS.phone, mono: true, value: payout.phoneNumber },
					{
						label: "Recipient name",
						value: payout.receiverName,
						hideWhenNull: true,
					},
					{
						label: "Funded from",
						value: payout.fromBalance ? "Customer balance" : null,
						hideWhenNull: true,
					},
					{
						label: DETAIL_LABELS.mpesaReceipt,
						mono: true,
						value: payout.providerReference,
						hideWhenNull: true,
					},
					{
						label: "Fee",
						value:
							payout.fee === null
								? null
								: formatMoney(payout.fee, payout.currency),
						hideWhenNull: true,
					},
					{
						label: "Description",
						span: "full",
						value: payout.description,
						hideWhenNull: true,
					},
					{
						label: "Originator conversation ID",
						mono: true,
						value: payout.originatorConversationId,
					},
					{
						label: "Conversation ID",
						mono: true,
						value: payout.conversationId,
						hideWhenNull: true,
					},
				]}
			/>

			<RelatedCard
				title="Callbacks"
				columns={CALLBACK_COLUMNS}
				rows={callbacks}
				limit={5}
				empty="No callbacks for this payout yet. B2C result and timeout callbacks from Daraja appear here."
				viewAll={
					<Link
						to="/callbacks"
						search={{
							...initialCallbacksSearch,
							q: payout.originatorConversationId,
						}}
						className="domain-field__link"
						aria-label="View all callbacks"
					>
						View all
					</Link>
				}
			/>

			<ActivityCard
				record="payout"
				rows={[
					...timelineRows,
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

			<MetadataCard metadata={payout.metadata} />

			<RawDataCard
				table={TABLE}
				id={payout.id}
				record={{ providerMetadata: payout.providerMetadata }}
			/>

			{processReason === null ? (
				<PayoutProcessDialog
					payout={payout}
					open={processing}
					onOpenChange={setProcessing}
				/>
			) : null}
			{cancelReason === null ? (
				<PayoutCancelDialog
					payout={payout}
					open={canceling}
					onOpenChange={setCanceling}
				/>
			) : null}
		</DetailPage>
	);
};
