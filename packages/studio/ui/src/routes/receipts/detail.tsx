import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type { ReceiptCandidateAttempt } from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import {
	AttentionBanner,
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
import type { SkeletonLayout } from "../../components/detail-page";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatAssetAmount,
	formatMoney,
	shortId,
} from "../../lib/domain-format";
import {
	receiptReviewReasonLabel,
	sentenceCase,
} from "../../lib/domain-labels";
import { useReceipt } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import {
	attemptStatusTone,
	blockTimeDeltaText,
	PAYER_CLAIM_TEXT,
} from "../payment-intents/lifecycle";
import { ReceiptMatchBadge } from "./list";
import {
	ReceiptReassignCard,
	ReceiptResolveCard,
	RESOLVE_ANCHOR,
} from "./resolve";
import { initialReceiptsSearch, RECEIPT_MATCH_REASON_LABELS } from "./search";

import "./receipts.css";

const route = getRouteApi("/receipts/$id");

const SECTION = "Receipts";

const TABLE = "payment_receipts";

const SKELETON: SkeletonLayout = {
	main: [{ kind: "json", title: "Raw data" }],
};

interface ReceiptChainFacts {
	sender: string | null;
	blockTime: string | null;
	assetId: string | null;
	assetAmount: string | null;
	assetSymbol: string | null;
	assetDecimals: number | null;
}

const exactAmountText = (
	facts: ReceiptChainFacts,
	candidate: ReceiptCandidateAttempt,
): string | null => {
	if (facts.assetAmount === null) return null;
	return facts.assetId === candidate.assetId
		? formatAssetAmount(
				facts.assetAmount,
				candidate.assetSymbol,
				candidate.assetDecimals,
			)
		: formatAssetAmount(
				facts.assetAmount,
				facts.assetSymbol ?? facts.assetId,
				facts.assetDecimals,
			);
};

export const CandidateAttemptRow = ({
	candidate,
	chainFacts,
	selectable,
	selected,
	onSelect,
}: {
	candidate: ReceiptCandidateAttempt;
	chainFacts: ReceiptChainFacts;
	selectable: boolean;
	selected: boolean;
	onSelect: () => void;
}): ReactElement => {
	const shortfallText =
		candidate.shortfallDisplay === null
			? null
			: `Short by ${candidate.shortfallDisplay} ${candidate.assetSymbol}`;
	const blockDelta = blockTimeDeltaText(
		chainFacts.blockTime,
		candidate.createdAt,
	);
	const exactAmount = exactAmountText(chainFacts, candidate);

	return (
		<div
			className="receipt-candidate"
			data-testid={`receipt-candidate-${candidate.attemptId}`}
		>
			<div className="receipt-candidate__head">
				<div className="receipt-candidate__ids">
					<RecordLink
						link={{
							to: "/payment-intents/$id",
							params: { id: candidate.paymentIntentId },
						}}
						id={candidate.paymentIntentId}
					/>
					<span className="domain-note" translate="no">
						{candidate.attemptId}
					</span>
					<StatusBadge tone={attemptStatusTone(candidate.status)}>
						{sentenceCase(candidate.status)}
					</StatusBadge>
					{shortfallText === null ? null : (
						<span
							className="domain-note"
							data-testid={`receipt-shortfall-${candidate.attemptId}`}
						>
							{shortfallText}
						</span>
					)}
				</div>
				{selectable ? (
					<Button
						size="xs"
						variant="outline"
						aria-pressed={selected}
						onClick={onSelect}
					>
						{selected ? "Selected" : "Select"}
					</Button>
				) : null}
			</div>
			<FieldGrid>
				<Field
					label="Amount"
					value={formatMoney(candidate.amount, candidate.currency)}
				/>
				<Field
					label="Customer"
					hideWhenNull
					value={
						candidate.customerId === null ? null : (
							<Link
								className="domain-field__link"
								to="/customers/$id"
								params={{ id: candidate.customerId }}
							>
								{candidate.customerName ?? shortId(candidate.customerId)}
							</Link>
						)
					}
				/>
				<Field
					label="Invoice"
					hideWhenNull
					value={
						candidate.invoiceId === null ? null : (
							<RecordLink
								link={{
									to: "/invoices/$id",
									params: { id: candidate.invoiceId },
								}}
								id={candidate.invoiceId}
								label={candidate.invoiceNumber}
							/>
						)
					}
				/>
				<Field
					label="Hint reference"
					mono
					hideWhenNull
					value={candidate.hintReference}
				/>
				<Field
					label="Payer claim"
					value={
						candidate.payerMatchesSender === "claimed" ? (
							<span
								className="domain-note"
								data-testid={`receipt-payer-claim-${candidate.attemptId}`}
							>
								{PAYER_CLAIM_TEXT}
							</span>
						) : (
							"None"
						)
					}
				/>
				<Field
					label="Chain sender"
					mono
					value={
						chainFacts.sender === null ? null : (
							<span data-testid={`receipt-chain-sender-${candidate.attemptId}`}>
								<IdCell value={chainFacts.sender} subject="chain sender" />
							</span>
						)
					}
				/>
				<Field
					label="Block time"
					value={
						chainFacts.blockTime === null ? null : (
							<span data-testid={`receipt-block-time-${candidate.attemptId}`}>
								<StreamTimeCell iso={chainFacts.blockTime} />
								{blockDelta === null ? null : (
									<span className="domain-note">{` (${blockDelta})`}</span>
								)}
							</span>
						)
					}
				/>
				<Field
					label="Exact amount"
					mono
					value={
						exactAmount === null ? null : (
							<span data-testid={`receipt-exact-amount-${candidate.attemptId}`}>
								{exactAmount}
							</span>
						)
					}
				/>
				<Field
					label="Attempt created"
					value={<StreamTimeCell iso={candidate.createdAt} />}
				/>
			</FieldGrid>
		</div>
	);
};

export const ReceiptDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	return <ReceiptView key={id} id={id} />;
};

const ReceiptView = ({ id }: { id: string }): ReactElement => {
	const client = useDomainClient();
	const detail = useReceipt(client, id);
	const { handshake } = useConnection();
	const heading = useRef<HTMLHeadingElement>(null);
	const [selectedAttemptId, setSelectedAttemptId] = useState("");
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

	const back = (
		<DetailBackLink to="/receipts" search={initialReceiptsSearch}>
			{SECTION}
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				notFound="unknown_receipt"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		receipt,
		hintingAttempts,
		suggestedMatches,
		canReassignCredit,
		unresolvedOver7Days,
		raw,
	} = detail.data;
	const amount = formatMoney(receipt.amount, receipt.currency);

	const status = receipt.status.toUpperCase();
	const open =
		(status === "UNMATCHED" || status === "NEEDS_REVIEW") &&
		receipt.match !== "matched" &&
		receipt.match !== "credited" &&
		receipt.match !== "ignored";

	const chainFacts: ReceiptChainFacts = {
		sender: receipt.payerIdentifier,
		blockTime: receipt.occurredAt,
		assetId: receipt.assetId,
		assetAmount: receipt.assetAmount,
		assetSymbol: receipt.assetSymbol,
		assetDecimals: receipt.assetDecimals,
	};
	const hasSuggestedMatches =
		suggestedMatches.short.length > 0 || suggestedMatches.late.length > 0;

	return (
		<DetailPage
			title={amount}
			section={SECTION}
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Payment receipt"
					title={amount}
					kind="money"
					status={<ReceiptMatchBadge match={receipt.match} />}
					meta={[
						<DetailStamp key="number">
							<span translate="no">{receipt.receiptNumber}</span>
						</DetailStamp>,
						receipt.networkName === null && receipt.network === null ? null : (
							<DetailStamp key="network">
								<span>{receipt.networkName ?? receipt.network}</span>
							</DetailStamp>
						),
					]}
					createdAt={receipt.createdAt}
					updatedAt={receipt.updatedAt}
					id={receipt.id}
					idSubject="receipt ID"
					actions={
						<DetailActions
							menuLabel="More receipt actions"
							menu={[openInDatabaseMenuItem({ table: TABLE, id: receipt.id })]}
						/>
					}
				/>
			}
			attention={
				<>
					{unresolvedOver7Days ? (
						<AttentionBanner
							tone="warning"
							title="Unresolved for more than 7 days"
						>
							This receipt has remained unresolved for over 7 days. Review the
							sender, hinting attempts, and suggested matches, then resolve or
							ignore it.
						</AttentionBanner>
					) : null}
					{open ? (
						<AttentionBanner
							tone="warning"
							title={
								receipt.match === "unverified"
									? "Waiting for provider"
									: "No invoice matched this payment"
							}
							action={
								<Link
									className="domain-field__link"
									to="/receipts/$id"
									params={{ id: receipt.id }}
									hash={RESOLVE_ANCHOR}
								>
									Resolve the receipt
								</Link>
							}
						>
							{receipt.reviewReason !== null
								? receiptReviewReasonLabel(receipt.reviewReason)
								: receipt.matchReason === null
									? null
									: RECEIPT_MATCH_REASON_LABELS[receipt.matchReason]}
						</AttentionBanner>
					) : null}
				</>
			}
			main={
				<>
					{hintingAttempts.length > 0 ? (
						<Card
							className="domain-card"
							data-testid="receipt-hinting-attempts"
						>
							<h2 className="domain-card__title">
								{`Hinting attempts (${hintingAttempts.length})`}
							</h2>
							{hintingAttempts.length >= 2 ? (
								<p className="receipt-resolve__irreversible" role="alert">
									Multiple payment attempts hint at this receipt. A payer claim
									is never proof of ownership.
								</p>
							) : null}
							<div className="receipt-candidates">
								{hintingAttempts.map((candidate) => (
									<CandidateAttemptRow
										key={candidate.attemptId}
										chainFacts={chainFacts}
										candidate={candidate}
										selectable={open}
										selected={selectedAttemptId === candidate.attemptId}
										onSelect={() => setSelectedAttemptId(candidate.attemptId)}
									/>
								))}
							</div>
						</Card>
					) : null}

					{hasSuggestedMatches ? (
						<Card
							className="domain-card"
							data-testid="receipt-suggested-matches"
						>
							<h2 className="domain-card__title">Suggested matches</h2>
							{suggestedMatches.short.length > 0 ? (
								<div className="receipt-candidates">
									<h3 className="receipt-candidates__subhead">
										Short transfers
									</h3>
									{suggestedMatches.short.map((candidate) => (
										<CandidateAttemptRow
											key={candidate.attemptId}
											chainFacts={chainFacts}
											candidate={candidate}
											selectable={open}
											selected={selectedAttemptId === candidate.attemptId}
											onSelect={() => setSelectedAttemptId(candidate.attemptId)}
										/>
									))}
								</div>
							) : null}
							{suggestedMatches.late.length > 0 ? (
								<div className="receipt-candidates">
									<h3 className="receipt-candidates__subhead">
										Late attempts (released within 7 days)
									</h3>
									{suggestedMatches.late.map((candidate) => (
										<CandidateAttemptRow
											key={candidate.attemptId}
											chainFacts={chainFacts}
											candidate={candidate}
											selectable={open}
											selected={selectedAttemptId === candidate.attemptId}
											onSelect={() => setSelectedAttemptId(candidate.attemptId)}
										/>
									))}
								</div>
							) : null}
						</Card>
					) : null}

					{open ? (
						<ReceiptResolveCard
							key={receipt.id}
							detail={detail.data}
							selectedAttemptId={selectedAttemptId}
							onSelectAttempt={setSelectedAttemptId}
							readOnly={handshake.readOnly ? READ_ONLY_REASON : null}
						/>
					) : null}

					{canReassignCredit ? (
						<ReceiptReassignCard
							key={`${receipt.id}:reassign`}
							receipt={receipt}
							readOnly={handshake.readOnly ? READ_ONLY_REASON : null}
						/>
					) : null}

					<RawDataCard table={TABLE} id={receipt.id} record={raw} />
				</>
			}
		/>
	);
};
