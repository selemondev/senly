import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	PaymentAttemptSummary,
	PaymentIntentDetail,
} from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import { Field, FieldGroup } from "../../components/detail-fields";
import { RecordLink } from "../../components/detail-layout";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { shortId } from "../../lib/domain-format";
import { providerReferenceFields } from "./format";

const referenceCell = (
	value: string | null,
	subject: string,
): ReactElement | null =>
	value === null ? null : <IdCell value={value} subject={subject} />;

const ChainReferences = ({
	detail,
	attempt,
}: {
	detail: PaymentIntentDetail;
	attempt: PaymentAttemptSummary;
}): ReactElement => {
	const { intent, paybillReceiptId } = detail;
	const payer = attempt.payer?.display ?? intent.phoneNumber;
	const hash = attempt.transactionHash;
	const explorerUrl = attempt.paymentLine?.explorerUrl ?? null;
	return (
		<FieldGroup title="Provider references">
			<Field
				label="Payer address"
				mono
				truncate
				title={payer ?? undefined}
				value={payer}
			/>
			<Field
				label="Transaction hash"
				mono
				truncate
				title={hash ?? undefined}
				value={
					hash === null ? null : explorerUrl === null ? (
						hash
					) : (
						<a
							className="domain-field__link"
							href={explorerUrl}
							target="_blank"
							rel="noreferrer"
						>
							{hash}
						</a>
					)
				}
			/>
			<Field
				label={DETAIL_LABELS.providerReceipt}
				hideWhenNull
				value={
					paybillReceiptId === null ? null : (
						<RecordLink
							link={{ to: "/receipts/$id", params: { id: paybillReceiptId } }}
							id={paybillReceiptId}
						/>
					)
				}
			/>
			{intent.providerTransactionId === hash ? null : (
				<Field
					label="Provider transaction ID"
					hideWhenNull
					value={referenceCell(
						intent.providerTransactionId,
						"provider transaction ID",
					)}
				/>
			)}
		</FieldGroup>
	);
};

const MobileMoneyReferences = ({
	detail,
}: {
	detail: PaymentIntentDetail;
}): ReactElement => {
	const { intent, paybillReceiptId } = detail;
	const refs = providerReferenceFields(intent.providerMetadata);
	return (
		<FieldGroup title="Provider references">
			<Field
				label={DETAIL_LABELS.phone}
				value={
					intent.phoneNumber === null ? null : (
						<span translate="no">{intent.phoneNumber}</span>
					)
				}
			/>
			<Field
				label={DETAIL_LABELS.providerReceipt}
				mono
				value={
					paybillReceiptId === null ? (
						referenceCell(refs.receipt, "receipt")
					) : (
						<Link
							className="domain-field__link"
							to="/receipts/$id"
							params={{ id: paybillReceiptId }}
							title={paybillReceiptId}
						>
							{refs.receipt ?? shortId(paybillReceiptId)}
						</Link>
					)
				}
			/>
			<Field
				label="Request ID"
				value={referenceCell(refs.requestId, "request ID")}
			/>
			<Field
				label="Merchant request ID"
				value={referenceCell(refs.merchantRequestId, "merchant request ID")}
			/>
			{intent.providerTransactionId === refs.requestId ? null : (
				<Field
					label="Provider transaction ID"
					hideWhenNull
					value={referenceCell(
						intent.providerTransactionId,
						"provider transaction ID",
					)}
				/>
			)}
		</FieldGroup>
	);
};

export const ProviderReferences = ({
	detail,
}: {
	detail: PaymentIntentDetail;
}): ReactElement => {
	const attempt =
		detail.attempts.findLast(
			(candidate) =>
				candidate.status === "SUCCEEDED" ||
				candidate.status === "SUCCEEDED_LATE",
		) ?? detail.attempts.at(-1);
	return attempt?.payer?.type === "address" ? (
		<ChainReferences detail={detail} attempt={attempt} />
	) : (
		<MobileMoneyReferences detail={detail} />
	);
};
