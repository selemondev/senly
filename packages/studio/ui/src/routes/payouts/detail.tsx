import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import { DetailActions } from "../../components/detail-actions";
import type { DetailAction } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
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
import { PaymentErrorFields } from "../../components/payment-error";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney, shortId } from "../../lib/domain-format";
import { usePayout } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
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
import type { PayoutTimelineEntry } from "./format";
import { initialPayoutsSearch } from "./search";
import { PayoutCancelDialog, PayoutProcessDialog } from "./write";

import "./payouts.css";

const route = getRouteApi("/payouts/$id");

const SECTION = "Payouts";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Timeline", rows: 2 },
];

const TIMELINE_COLUMNS: ReadonlyArray<DomainColumn<PayoutTimelineEntry>> = [
	{
		id: "event",
		header: "Event",
		kind: "text",
		priority: 1,
		cell: (entry) => entry.label,
	},
	{
		id: "time",
		header: "Time",
		kind: "datetime",
		priority: 1,
		cell: (entry) => <TimeCell iso={entry.iso} />,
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

	const { payout } = detail.data;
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
	const cancel: DetailAction = {
		id: "cancel",
		label: "Cancel payout",
		disabledReason: readOnly ?? cancelReason,
		onSelect: () => setCanceling(true),
	};
	const customerLabel = payout.customerName ?? shortId(payout.customerId);

	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={amount}
				kind="money"
				status={
					<StatusBadge tone={PAYOUT_STATUS_TONES[payout.status]}>
						{PAYOUT_STATUS_LABELS[payout.status]}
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
					<CreatedStamp key="created" iso={payout.createdAt} />,
				]}
				id={payout.id}
				idSubject="payout ID"
				actions={
					<DetailActions
						menuLabel="More payout actions"
						primary={process}
						secondary={[cancel]}
					/>
				}
			/>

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

			{payout.error === null || payout.status === "SUCCEEDED" ? null : (
				<Card className="domain-card">
					<h2 className="domain-card__title">Failure reason</h2>
					<PaymentErrorFields error={payout.error} />
				</Card>
			)}

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Customer"
						mono={payout.customerName === null}
						value={
							<Link
								className="domain-field__link"
								to="/customers/$id"
								params={{ id: payout.customerId }}
								title={payout.customerId}
							>
								{customerLabel}
							</Link>
						}
					/>
					<Field label="Recipient phone" mono value={payout.phoneNumber} />
					<Field
						label="Recipient name"
						value={payout.receiverName}
						hideWhenNull
					/>
					<Field
						label="Funded from"
						value={payout.fromBalance ? "Customer balance" : null}
						hideWhenNull
					/>
					<Field
						label="Receipt"
						mono
						value={payout.providerReference}
						hideWhenNull
					/>
					<Field
						label="Fee"
						value={
							payout.fee === null
								? null
								: formatMoney(payout.fee, payout.currency)
						}
						hideWhenNull
					/>
					<Field
						label="Description"
						span="full"
						value={payout.description}
						hideWhenNull
					/>
					<Field
						label="Originator conversation ID"
						mono
						value={payout.originatorConversationId}
					/>
					<Field
						label="Conversation ID"
						mono
						value={payout.conversationId}
						hideWhenNull
					/>
					<Field
						label="Test clock"
						mono
						value={payout.testClockId}
						hideWhenNull
					/>
					<Field label="Updated" value={timeValue(payout.updatedAt)} />
				</FieldGrid>
			</Card>

			<RelatedCard
				title="Timeline"
				columns={TIMELINE_COLUMNS}
				rows={payoutTimeline(payout)}
				empty="No events recorded for this payout."
			/>

			<JsonCard
				title="Raw data"
				sections={[
					{ label: "Provider metadata", value: payout.providerMetadata },
					{ label: "Metadata", value: payout.metadata },
				]}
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
