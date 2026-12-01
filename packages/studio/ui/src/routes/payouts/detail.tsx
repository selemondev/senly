import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	CALLBACK_FILTER_LABELS,
	CALLBACK_TABLE_COLUMNS,
} from "../../components/callback-columns";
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
import { callbackActivityRow } from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { formatMoney, shortId } from "../../lib/domain-format";
import { usePayout } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import {
	cancelDisabledReason,
	isPayoutOutcomeUnknown,
	PAYOUT_STATUS_LABELS,
	PAYOUT_STATUS_TONES,
	payoutAmount,
	payoutNoticeTitle,
	payoutTimeline,
	processDisabledReason,
} from "./format";
import { initialPayoutsSearch } from "./search";
import { PayoutCancelDialog, PayoutProcessDialog } from "./write";

import "./payouts.css";

const route = getRouteApi("/payouts/$id");

const SECTION = "Payouts";

const TABLE = "payouts";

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
	const outcomeUnknown = isPayoutOutcomeUnknown(payout);
	const processReason = processDisabledReason(payout.status, outcomeUnknown);
	const cancelReason = cancelDisabledReason(payout.status, outcomeUnknown);

	const process: DetailAction | undefined = outcomeUnknown
		? undefined
		: {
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
		(callback) => callback.providerCode !== null,
	);
	const providerCode = resultCallback?.providerCode ?? payout.providerCode;
	const failed = payout.status === "FAILED" && !outcomeUnknown;
	const reason = failed
		? (payout.failureMessage ?? "No reason was recorded.")
		: null;

	const timelineRows: ActivityRow[] = payoutTimeline(payout).map((entry) => ({
		id: entry.id,
		kind: "timeline",
		at: entry.iso,
		title: `Payout ${entry.label.toLowerCase()}`,
	}));

	return (
		<DetailPage
			title={amount}
			section={SECTION}
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Payout"
					title={amount}
					kind="money"
					status={
						<StatusBadge
							tone={
								outcomeUnknown ? "warning" : PAYOUT_STATUS_TONES[payout.status]
							}
						>
							{outcomeUnknown
								? "outcome_unknown"
								: PAYOUT_STATUS_LABELS[payout.status]}
						</StatusBadge>
					}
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
			}
			aside={
				<>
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
							{
								label: "Account",
								value: payout.account,
								hideWhenNull: true,
							},
							{
								label: "Send status",
								mono: true,
								value: payout.sendStatus,
								hideWhenNull: true,
							},
							{
								label: DETAIL_LABELS.phone,
								mono: true,
								value: payout.phoneNumber,
							},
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
								label: DETAIL_LABELS.providerReceipt,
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
								value: payout.description,
								hideWhenNull: true,
							},
							{
								label: "Request reference",
								mono: true,
								value: payout.originatorConversationId,
							},
							{
								label: "Provider reference",
								mono: true,
								value: payout.conversationId,
								hideWhenNull: true,
							},
						]}
					/>

					<MetadataCard metadata={payout.metadata} />
				</>
			}
			main={
				<>
					{outcomeUnknown ? (
						<AttentionBanner tone="warning" title="outcome_unknown">
							The provider start outcome is unknown. Do not resend this payout;
							reconcile the transfer with the provider first.
						</AttentionBanner>
					) : null}

					{failed ? (
						<AttentionBanner title="Payout failed">{reason}</AttentionBanner>
					) : null}

					{payout.notices.length === 0 ? null : (
						<div className="payout-notices">
							{payout.notices.map((notice) => (
								<Alert key={notice.kind} variant="warning" role="note">
									<TriangleAlert aria-hidden="true" />
									<AlertTitle>{payoutNoticeTitle(notice)}</AlertTitle>
									{notice.reason === null ? null : (
										<AlertDescription>
											{"Reason: "}
											<code translate="no">{notice.reason}</code>
										</AlertDescription>
									)}
								</Alert>
							))}
						</div>
					)}

					{(payout.error === null || payout.status === "SUCCEEDED") &&
					providerCode === null ? null : (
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
							{payout.error === null || payout.status === "SUCCEEDED" ? null : (
								<PaymentErrorFields error={payout.error} />
							)}
						</Card>
					)}

					<RelatedPagedTable
						relation="payouts.callbacks"
						parentId={payout.id}
						title="Callbacks"
						noun="callbacks"
						columns={CALLBACK_TABLE_COLUMNS}
						filterLabels={CALLBACK_FILTER_LABELS}
					/>

					<ActivityCard
						record="payout"
						rows={[
							...timelineRows,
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
						id={payout.id}
						record={{ providerMetadata: payout.providerMetadata }}
					/>

					{processReason === null && !outcomeUnknown ? (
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
				</>
			}
		/>
	);
};
