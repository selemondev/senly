import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { getRouteApi } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import { payoutNeedsReview } from "../../../../src/lanes/domain/contract";
import {
	CALLBACK_FILTER_LABELS,
	CALLBACK_TABLE_COLUMNS,
} from "../../components/callback-columns";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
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
	DetailStamp,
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
import { callbackActivityRow } from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { shortId } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { usePayout } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import {
	cancelDisabledReason,
	isPayoutOutcomeUnknown,
	PAYOUT_STATUS_LABELS,
	PAYOUT_STATUS_TONES,
	payoutAmount,
	PAYOUT_NOTICE_TITLES,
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
				notFound="unknown_payout"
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
	const reconciliation = payoutNeedsReview(payout)
		? "Reconcile this payout with the provider first"
		: null;
	const processReason =
		reconciliation ??
		processDisabledReason(payout.status, outcomeUnknown) ??
		(payout.sendStatus !== "not_sent"
			? "This payout has already been sent"
			: !payout.canProcess
				? "No configured provider can send this payout"
				: null);
	const cancelReason =
		reconciliation ?? cancelDisabledReason(payout.status, outcomeUnknown);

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
								? "Outcome unknown"
								: PAYOUT_STATUS_LABELS[payout.status]}
						</StatusBadge>
					}
					meta={[
						<DetailStamp key="customer">
							{payout.customerName ?? (
								<span translate="no">{shortId(payout.customerId)}</span>
							)}
						</DetailStamp>,
						<DetailStamp key="provider">
							{providerLabel(payout.provider)}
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
			attention={
				<>
					{outcomeUnknown ? (
						<AttentionBanner
							tone="warning"
							title={PAYOUT_NOTICE_TITLES.outcome_unknown}
						>
							The provider may have received this payout. Check the transfer
							with the provider before taking further action. Do not resend it.
						</AttentionBanner>
					) : null}
					{failed ? (
						<AttentionBanner title="Payout failed">{reason}</AttentionBanner>
					) : null}
					{payout.notices
						.filter((notice) => notice.kind !== "outcome_unknown")
						.map((notice) => (
							<Alert key={notice.kind} variant="warning" role="note">
								<TriangleAlert aria-hidden="true" />
								<AlertTitle>{PAYOUT_NOTICE_TITLES[notice.kind]}</AlertTitle>
								{notice.reason === null ? null : (
									<AlertDescription>
										{"Reason: "}
										<code translate="no">{notice.reason}</code>
									</AlertDescription>
								)}
							</Alert>
						))}
				</>
			}
			main={
				<>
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
