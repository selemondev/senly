import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { toast } from "@senly/ui/toast";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type { PaymentIntentFull } from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import { SheetError } from "../../components/sheet-error";
import { disabledActionLabel } from "../../lib/detail-copy";
import { formatMoney, shortId } from "../../lib/domain-format";
import { useCreditPaymentIntentBalance } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "./reconciliation.css";

export const ReconciliationCard = ({
	intent,
	readOnly,
}: {
	intent: PaymentIntentFull;
	readOnly: string | null;
}): ReactElement | null => {
	const client = useDomainClient();
	const credit = useCreditPaymentIntentBalance(client, intent.id, "inline");
	const { reconciliation } = intent;
	if (reconciliation === null) return null;

	const amount = formatMoney(intent.amount, intent.currency);
	const credited = reconciliation.creditedAt !== null;
	const pending = credit.isPending;

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Reconciliation</h2>
			<div className="reconciliation">
				<p className="reconciliation__summary">
					{credited
						? `${amount} was credited to the customer's balance.`
						: `M-PESA confirmed this prompt with receipt ${reconciliation.receiptNumber}, which another payment intent already recorded. Nothing was captured, so the customer paid ${amount} twice.`}
				</p>
				<FieldGrid>
					<Field label="Receipt" mono value={reconciliation.receiptNumber} />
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
				{credited ? null : (
					<>
						<SheetError error={credit.error} />
						<div className="reconciliation__actions">
							<Button
								size="sm"
								pending={pending}
								disabled={readOnly !== null}
								focusableWhenDisabled
								aria-label={
									readOnly === null
										? undefined
										: disabledActionLabel(
												`Credit ${amount} to balance`,
												readOnly,
											)
								}
								onClick={() => {
									if (pending || readOnly !== null) return;
									credit.mutate(undefined, {
										onSuccess: () => {
											toast.success({
												title: "Balance credited",
												description: amount,
											});
										},
									});
								}}
							>
								{`Credit ${amount} to balance`}
							</Button>
						</div>
					</>
				)}
			</div>
		</Card>
	);
};
