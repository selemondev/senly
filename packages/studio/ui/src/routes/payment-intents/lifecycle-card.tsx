import { Card } from "@senly/ui/react/card";
import type { ReactElement } from "react";

import { paymentAttemptKind } from "../../../../src/lanes/domain/contract";
import type {
	PaymentAttemptSummary,
	PaymentIntentDetail,
} from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import { Field, FieldGrid } from "../../components/detail-fields";
import { PaymentErrorFields } from "../../components/payment-error";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import {
	formatAssetAmount,
	formatMoney,
	shortId,
} from "../../lib/domain-format";
import { providerLabel, sentenceCase } from "../../lib/domain-labels";
import {
	attemptStatusTone,
	blockTimeDeltaText,
	payerMatchLabel,
} from "./lifecycle";

const AttemptItem = ({
	attempt,
	index,
	single,
}: {
	attempt: PaymentAttemptSummary;
	index: number | null;
	single: boolean;
}): ReactElement => {
	const checkout = paymentAttemptKind(attempt.flow) === "checkout";
	const networkLabel =
		attempt.networkName === attempt.network
			? sentenceCase(attempt.network)
			: attempt.networkName;
	const label = checkout
		? single
			? null
			: providerLabel(attempt.provider)
		: networkLabel;
	const line =
		single && (attempt.providerReference || attempt.transactionHash)
			? null
			: attempt.paymentLine;
	const claimText = payerMatchLabel(attempt.payerMatchesSender);
	const dispute = attempt.disputeFacts;
	const delta =
		dispute === null
			? null
			: blockTimeDeltaText(dispute.blockTime, dispute.attemptCreatedAt);

	return (
		<div
			className="domain-card"
			data-testid={`attempt-timeline-item-${attempt.id}`}
		>
			<div className="domain-related__head">
				<h3 className="domain-card__title">
					<span>{`Attempt ${index === null ? shortId(attempt.id) : index + 1}`}</span>
					{label ? <span className="domain-note">{label}</span> : null}
				</h3>
				<StatusBadge tone={attemptStatusTone(attempt.status)}>
					{sentenceCase(attempt.status)}
				</StatusBadge>
			</div>
			<FieldGrid>
				<Field
					label="Flow"
					value={attempt.flow === null ? null : sentenceCase(attempt.flow)}
					hideWhenNull
				/>
				<Field
					label="Amount"
					value={formatMoney(attempt.amount, attempt.currency)}
				/>
				<Field
					label="Asset amount"
					mono
					hideWhenNull
					value={
						attempt.assetAmount === null ||
						(attempt.assetSymbol === attempt.currency &&
							attempt.assetAmount === String(attempt.amount))
							? null
							: formatAssetAmount(
									attempt.assetAmount,
									attempt.assetSymbol,
									attempt.assetDecimals,
								)
					}
				/>
				<Field
					label="Payer"
					mono
					hideWhenNull
					value={
						attempt.payer === null ? null : (
							<span translate="no">{attempt.payer.display}</span>
						)
					}
				/>
				<Field
					label="Receiving address"
					mono
					hideWhenNull
					value={
						attempt.receivingAddress === null ? null : (
							<IdCell
								value={attempt.receivingAddress}
								subject="receiving address"
							/>
						)
					}
				/>
				{claimText === null ? null : (
					<Field
						label="Payer match"
						value={
							<span
								className="domain-note"
								data-testid={`payer-match-claim-${attempt.id}`}
							>
								{claimText}
							</span>
						}
					/>
				)}
				<Field
					label="Provider code"
					mono
					hideWhenNull
					value={attempt.error?.providerCode ?? null}
				/>
				<Field
					label="Payment line"
					hideWhenNull
					value={
						line === null ? null : line.explorerUrl === null ? (
							<IdCell value={line.text} subject="payment line" />
						) : (
							<a
								className="domain-field__link"
								href={line.explorerUrl}
								target="_blank"
								rel="noreferrer"
							>
								{line.text}
							</a>
						)
					}
				/>
				<Field
					label="Created"
					value={<StreamTimeCell iso={attempt.createdAt} />}
				/>
				<Field
					label="Expires"
					hideWhenNull
					value={
						attempt.expiresAt === null ? null : (
							<StreamTimeCell iso={attempt.expiresAt} />
						)
					}
				/>
			</FieldGrid>
			{attempt.error === null ? null : (
				<PaymentErrorFields error={attempt.error} />
			)}
			{dispute === null ? null : (
				<div
					className="domain-stack"
					data-testid={`attempt-dispute-facts-${attempt.id}`}
				>
					<h4 className="domain-card__title">Dispute chain facts</h4>
					<FieldGrid>
						<Field
							label="Chain sender"
							mono
							value={
								dispute.sender === null ? null : (
									<IdCell value={dispute.sender} subject="chain sender" />
								)
							}
						/>
						<Field
							label="Block time"
							value={
								dispute.blockTime === null ? null : (
									<>
										<StreamTimeCell iso={dispute.blockTime} />
										{delta === null ? null : (
											<span className="domain-note">{` (${delta})`}</span>
										)}
									</>
								)
							}
						/>
						<Field
							label="Attempt created"
							value={<StreamTimeCell iso={dispute.attemptCreatedAt} />}
						/>
						<Field
							label="Exact amount"
							mono
							value={
								dispute.exactAmount === null
									? null
									: formatAssetAmount(
											dispute.exactAmount,
											dispute.assetSymbol,
											attempt.assetDecimals,
										)
							}
						/>
						<Field
							label="Transaction hash"
							hideWhenNull
							value={
								dispute.transactionHash === null ? null : (
									<IdCell
										value={dispute.transactionHash}
										subject="transaction hash"
									/>
								)
							}
						/>
					</FieldGrid>
				</div>
			)}
		</div>
	);
};

export const AttemptTimelineCard = ({
	detail,
}: {
	detail: PaymentIntentDetail;
}): ReactElement => (
	<Card className="domain-card" data-testid="attempt-timeline-card">
		<h2 className="domain-card__title">Attempt timeline</h2>
		{detail.attempts.length === 0 ? (
			<p className="domain-related__empty">
				No payment attempts recorded for this intent yet.
			</p>
		) : (
			<div className="domain-stack">
				{detail.attemptsTruncated ? (
					<p className="domain-note">
						Showing {detail.attempts.length} attempts, including the most
						recent.
					</p>
				) : null}
				{detail.attempts.map((attempt, index) => (
					<AttemptItem
						key={attempt.id}
						attempt={attempt}
						index={detail.attemptsTruncated ? null : index}
						single={detail.attempts.length === 1}
					/>
				))}
			</div>
		)}
	</Card>
);
