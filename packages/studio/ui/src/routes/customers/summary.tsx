import { Link } from "@tanstack/react-router";

import type { CustomerDetailSummary } from "../../../../src/lanes/domain/contract";
import type { FieldProps } from "../../components/detail-fields";
import { TimeCell } from "../../components/time-cell";
import { formatMoney } from "../../lib/domain-format";

export const summaryFacts = (
	summary: CustomerDetailSummary,
	subscriptionCount: number,
): ReadonlyArray<FieldProps & { key: string }> => {
	const { totalPaid, amountOwed, activeSubscriptions, lastPayment } = summary;
	return [
		{
			key: "total-paid",
			label: "Total paid",
			value: formatMoney(totalPaid.amount, totalPaid.currency),
		},
		{
			key: "amount-owed",
			label: "Amount owed",
			value: formatMoney(amountOwed.amount, amountOwed.currency),
		},
		{
			key: "active-subscriptions",
			label: "Active subscriptions",
			value: `${activeSubscriptions} of ${subscriptionCount}`,
		},
		{
			key: "last-payment",
			label: "Last payment",
			value:
				lastPayment === null ? null : (
					<>
						<Link
							to="/transactions/$id"
							params={{ id: lastPayment.transactionId }}
							className="domain-field__link"
							title={lastPayment.transactionId}
						>
							{formatMoney(lastPayment.amount, lastPayment.currency)}
						</Link>{" "}
						<TimeCell iso={lastPayment.at} />
					</>
				),
		},
	];
};
