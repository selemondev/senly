import { Card } from "@senly/ui/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type { PaymentIntentFull } from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import { formatMoney, shortId } from "../../lib/domain-format";

import "./reconciliation.css";

export const ReconciliationCard = ({
	intent,
}: {
	intent: PaymentIntentFull;
}): ReactElement | null => {
	const { reconciliation } = intent;
	if (reconciliation === null) return null;

	const amount = formatMoney(intent.amount, intent.currency);
	const credited = reconciliation.creditedAt !== null;

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Reconciliation</h2>
			<div className="reconciliation">
				<p className="reconciliation__summary">
					{`M-PESA confirmed this prompt with receipt ${reconciliation.receiptNumber}, which another payment intent already recorded. Nothing was captured${credited ? `, and ${amount} was credited to the customer's balance` : ""}.`}
				</p>
				<FieldGrid>
					<Field
						label="M-PESA receipt"
						mono
						value={reconciliation.receiptNumber}
					/>
					<Field
						label="Recorded on"
						mono
						value={
							<Link
								className="domain-field__link"
								to="/payment-intents/$id"
								params={{ id: reconciliation.holderPaymentIntentId }}
								title={reconciliation.holderPaymentIntentId}
							>
								{shortId(reconciliation.holderPaymentIntentId)}
							</Link>
						}
					/>
					<Field label="Flagged" value={timeValue(reconciliation.flaggedAt)} />
					<Field
						label="Credited"
						value={timeValue(reconciliation.creditedAt)}
						hideWhenNull
					/>
				</FieldGrid>
			</div>
		</Card>
	);
};
