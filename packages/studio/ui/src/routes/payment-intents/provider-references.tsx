import { Card } from "@senly/ui/react/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import {
	paymentAttemptKind,
	settledAttempt,
} from "../../../../src/lanes/domain/contract";
import type { PaymentIntentDetail } from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import { Field, FieldGrid } from "../../components/detail-fields";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { shortId } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { providerReferenceFields } from "./format";

const referenceCell = (
	value: string | null,
	subject: string,
): ReactElement | null =>
	value === null ? null : <IdCell value={value} subject={subject} />;

export const ProviderReferences = ({
	detail,
}: {
	detail: PaymentIntentDetail;
}): ReactElement | null => {
	const { intent, attempts } = detail;
	const attempt = settledAttempt(attempts) ?? attempts.at(-1);
	const kind = paymentAttemptKind(attempt?.flow ?? "");
	const provider = attempt?.provider || intent.provider;
	const payer = attempt?.payer;
	const address =
		kind === "transfer" && payer?.type === "address" ? payer.display : null;
	const hash = kind === "transfer" ? (attempt?.transactionHash ?? null) : null;
	const explorerUrl = attempt?.paymentLine?.explorerUrl ?? null;
	const phone =
		!attempt ||
		(kind === "prompt" &&
			attempts.length === 1 &&
			(!payer || payer.type === "phone"))
			? (intent.phoneNumber ?? payer?.display ?? null)
			: (kind === "transfer" || kind === "prompt") && payer?.type === "phone"
				? payer.display
				: null;
	const refs = providerReferenceFields(intent.providerMetadata);
	const receiptId = detail.paybillReceiptId;
	const showRequests = kind === "prompt" || !attempt;
	const requestId = showRequests ? refs.requestId : null;
	const merchantRequestId = showRequests ? refs.merchantRequestId : null;
	const reference = attempt?.providerReference ?? null;
	const transaction = intent.providerTransactionId;
	const known = [hash, refs.receipt, requestId, merchantRequestId];
	if (
		!provider &&
		!address &&
		!phone &&
		!receiptId &&
		!reference &&
		!transaction &&
		!known.some(Boolean)
	)
		return null;

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Provider references</h2>
			<FieldGrid>
				<Field label="Provider" hideWhenNull value={providerLabel(provider)} />
				<Field
					label={DETAIL_LABELS.phone}
					hideWhenNull
					value={phone ? <span translate="no">{phone}</span> : null}
				/>
				<Field
					label="Payer address"
					hideWhenNull
					value={referenceCell(address, "payer address")}
				/>
				<Field
					label="Transaction hash"
					hideWhenNull
					mono
					truncate
					title={hash ?? undefined}
					value={
						hash && explorerUrl ? (
							<a
								className="domain-field__link"
								href={explorerUrl}
								target="_blank"
								rel="noreferrer"
							>
								{hash}
							</a>
						) : (
							referenceCell(hash, "transaction hash")
						)
					}
				/>
				<Field
					label={DETAIL_LABELS.providerReceipt}
					hideWhenNull
					mono
					value={
						receiptId === null ? (
							referenceCell(refs.receipt, "receipt")
						) : (
							<Link
								className="domain-field__link"
								to="/receipts/$id"
								params={{ id: receiptId }}
								title={receiptId}
							>
								{refs.receipt ?? shortId(receiptId)}
							</Link>
						)
					}
				/>
				<Field
					label="Request ID"
					hideWhenNull
					value={referenceCell(requestId, "request ID")}
				/>
				<Field
					label="Merchant request ID"
					hideWhenNull
					value={referenceCell(merchantRequestId, "merchant request ID")}
				/>
				<Field
					label="Provider reference"
					hideWhenNull
					value={
						known.includes(reference)
							? null
							: referenceCell(reference, "provider reference")
					}
				/>
				<Field
					label="Provider transaction ID"
					hideWhenNull
					value={
						transaction === reference || known.includes(transaction)
							? null
							: referenceCell(transaction, "provider transaction ID")
					}
				/>
			</FieldGrid>
		</Card>
	);
};
