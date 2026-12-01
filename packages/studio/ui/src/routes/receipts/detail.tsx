import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type { ReceiptCandidateAttempt } from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import {
	AttentionBanner,
	KeyFacts,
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
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	formatAssetAmount,
	formatDateTime,
	formatMoney,
	listTimeTitle,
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
	blockTimeDeltaText,
	PAYER_CLAIM_TEXT,
} from "../payment-intents/lifecycle";
import { receiptAssetAmount } from "./format";
import { ReceiptMatchBadge } from "./list";
import { ReceiptReassignCard, ReceiptResolveCard } from "./resolve";
import { initialReceiptsSearch, RECEIPT_MATCH_REASON_LABELS } from "./search";

import "./receipts.css";

const route = getRouteApi("/receipts/$id");

const SECTION = "Receipts";

const TABLE = "payment_receipts";

const SKELETON: SkeletonLayout = {
	aside: [{ kind: "fields", title: "Payment details", count: 8 }],
	main: [
		{ kind: "fields", title: "Match", count: 2 },
		{ kind: "fields", title: "Payer", count: 3 },
		{ kind: "fields", title: "Matched to", count: 3 },
		{ kind: "json", title: "Raw data" },
	],
};

const formatProviderTime = (raw: string): string => {
	const parts = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw);
	if (parts === null) return raw;
	const [, year, month, day, hour, minute, second] = parts;
	return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
};

const formatBalance = (raw: string, currency: string): string => {
	const amount = Number(raw.replaceAll(",", "").trim());
	if (raw.trim() === "" || !Number.isFinite(amount)) return raw;
	try {
		return new Intl.NumberFormat("en-US", {
			style: "currency",
			currency: currency.toUpperCase(),
		}).format(amount);
	} catch {
		return raw;
	}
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
					<StatusBadge tone="neutral">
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
						variant={selected ? "secondary" : "outline"}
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
								<time
									dateTime={chainFacts.blockTime}
									title={listTimeTitle(chainFacts.blockTime)}
								>
									{formatDateTime(chainFacts.blockTime)}
								</time>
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
					value={
						<time
							dateTime={candidate.createdAt}
							title={listTimeTitle(candidate.createdAt)}
						>
							{formatDateTime(candidate.createdAt)}
						</time>
					}
				/>
			</FieldGrid>
		</div>
	);
};

export const ReceiptDetailPage = (): ReactElement => {
	const { id } = route.useParams();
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
		resolution,
		canReassignCredit,
		unresolvedOver7Days,
		raw,
	} = detail.data;
	const amount = formatMoney(receipt.amount, receipt.currency);
	const { customerId, invoiceId, paymentIntentId, transactionId, callbackId } =
		receipt;
	const reviewable =
		receipt.status === "UNMATCHED" ||
		receipt.status === "NEEDS_REVIEW" ||
		receipt.match === "unmatched" ||
		receipt.match === "needs_review" ||
		receipt.match === "unverified";
	const open =
		reviewable &&
		receipt.match !== "matched" &&
		receipt.match !== "credited" &&
		receipt.match !== "ignored";
	const fullSender =
		receipt.payerIdentifier ?? receipt.payer?.display ?? receipt.payerPhone;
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
			aside={
				<>
					<KeyFacts
						title="Payment details"
						facts={[
							{
								label: DETAIL_LABELS.providerReceipt,
								value: receipt.receiptNumber,
								mono: true,
								hideWhenNull: true,
							},
							{
								label: "Status",
								value: sentenceCase(receipt.status),
							},
							{
								label: "Network",
								value: receipt.networkName ?? receipt.network,
								hideWhenNull: true,
							},
							{
								label: "Asset amount",
								value: receiptAssetAmount(receipt),
								mono: true,
								hideWhenNull: true,
							},
							{
								label: "Review reason",
								value:
									receipt.reviewReason === null
										? null
										: receiptReviewReasonLabel(receipt.reviewReason),
								hideWhenNull: true,
							},
							{
								label: "Screening result",
								value:
									receipt.screening === null
										? null
										: receipt.screening.reason === null
											? sentenceCase(receipt.screening.status)
											: `${sentenceCase(receipt.screening.status)} · ${receipt.screening.reason}`,
								hideWhenNull: true,
							},
							{
								label: "Account number",
								value: receipt.accountReference,
								title: receipt.accountReference,
								mono: true,
								truncate: true,
								hideWhenNull: true,
							},
							{
								label: "Payment line",
								value:
									receipt.paymentLine === null ? (
										receipt.paybill || null
									) : receipt.paymentLine.explorerUrl === null ? (
										receipt.paymentLine.text
									) : (
										<a
											className="domain-field__link"
											href={receipt.paymentLine.explorerUrl}
											target="_blank"
											rel="noreferrer"
										>
											{receipt.paymentLine.text}
										</a>
									),
								mono: true,
								hideWhenNull: true,
							},
							{
								label: "Received at",
								value: (
									<time
										dateTime={receipt.receivedAt}
										title={listTimeTitle(receipt.receivedAt)}
									>
										{formatDateTime(receipt.receivedAt)}
									</time>
								),
							},
							{
								label: "Provider time",
								value: formatProviderTime(receipt.providerTime),
								title: receipt.providerTime,
								mono: true,
								hideWhenNull: true,
							},
							{
								label: "Balance after",
								value:
									receipt.balanceAfter === null
										? null
										: formatBalance(receipt.balanceAfter, receipt.currency),
								title: receipt.balanceAfter ?? undefined,
								mono: true,
								hideWhenNull: true,
							},
							{
								label: "External reference",
								value: receipt.externalReference,
								title: receipt.externalReference ?? undefined,
								mono: true,
								truncate: true,
								hideWhenNull: true,
							},
							{
								label: "Receiver reference",
								value: receipt.receiverReference,
								title: receipt.receiverReference ?? undefined,
								mono: true,
								truncate: true,
								hideWhenNull: true,
							},
							{
								label: "Callback",
								hideWhenNull: true,
								value: callbackId,
								title: callbackId ?? undefined,
								mono: true,
								truncate: true,
							},
						]}
					/>
				</>
			}
			main={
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
						>
							{receipt.reviewReason !== null
								? receiptReviewReasonLabel(receipt.reviewReason)
								: receipt.matchReason === null
									? null
									: RECEIPT_MATCH_REASON_LABELS[receipt.matchReason]}
						</AttentionBanner>
					) : null}

					<Card className="domain-card">
						<h2 className="domain-card__title">Match</h2>
						<FieldGrid>
							<Field
								label="Result"
								value={<ReceiptMatchBadge match={receipt.match} />}
							/>
							<Field
								label="Reason"
								value={
									receipt.matchReason === null
										? null
										: RECEIPT_MATCH_REASON_LABELS[receipt.matchReason]
								}
							/>
						</FieldGrid>
					</Card>

					<Card className="domain-card">
						<h2 className="domain-card__title">Payer</h2>
						<FieldGrid>
							<Field label="Name" value={receipt.payerName} />
							<Field
								label="Sender"
								mono
								value={
									fullSender === "" ? null : receipt.payerPhoneMasked &&
									  (receipt.payer === null ||
											receipt.payer.type === "phone") ? (
										<>
											<IdCell
												value={fullSender}
												subject="sender"
												shorten={(sender) => sender}
											/>
											<span className="domain-note">Masked</span>
										</>
									) : (
										<IdCell
											value={fullSender}
											subject="sender"
											shorten={(sender) => sender}
										/>
									)
								}
							/>
							<Field
								label="Customer"
								mono={receipt.customerName === null}
								hideWhenNull
								value={
									customerId === null ? null : (
										<Link
											className="domain-field__link"
											to="/customers/$id"
											params={{ id: customerId }}
											title={
												receipt.customerName === null
													? customerId
													: `${receipt.customerName} · ${customerId}`
											}
										>
											{receipt.customerName ?? shortId(customerId)}
										</Link>
									)
								}
							/>
						</FieldGrid>
					</Card>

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

					{resolution !== null ? (
						<Card
							className="domain-card"
							data-testid="receipt-resolution-summary"
						>
							<h2 className="domain-card__title">Resolution</h2>
							<FieldGrid>
								<Field label="Action" value={sentenceCase(resolution.action)} />
								<Field label="Actor" mono value={resolution.actor} />
								<Field label="Note" value={resolution.note} />
								<Field
									label="Resolved at"
									value={
										<time
											dateTime={resolution.resolvedAt}
											title={listTimeTitle(resolution.resolvedAt)}
										>
											{formatDateTime(resolution.resolvedAt)}
										</time>
									}
								/>
							</FieldGrid>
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
					) : (
						<Card className="domain-card">
							<h2 className="domain-card__title">
								{receipt.match === "credited" ? "Credited to" : "Matched to"}
							</h2>
							<FieldGrid>
								<Field
									label="Invoice"
									hideWhenNull
									value={
										invoiceId === null ? null : (
											<RecordLink
												link={{
													to: "/invoices/$id",
													params: { id: invoiceId },
												}}
												id={invoiceId}
												label={receipt.invoiceNumber}
											/>
										)
									}
								/>
								<Field
									label="Payment intent"
									hideWhenNull
									value={
										paymentIntentId === null ? null : (
											<RecordLink
												link={{
													to: "/payment-intents/$id",
													params: { id: paymentIntentId },
												}}
												id={paymentIntentId}
											/>
										)
									}
								/>
								<Field
									label="Transaction"
									hideWhenNull
									value={
										transactionId === null ? null : (
											<RecordLink
												link={{
													to: "/transactions/$id",
													params: { id: transactionId },
												}}
												id={transactionId}
											/>
										)
									}
								/>
							</FieldGrid>
						</Card>
					)}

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
