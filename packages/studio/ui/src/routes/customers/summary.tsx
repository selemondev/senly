import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	CustomerDetailSummary,
	MoneyLine,
} from "../../../../src/lanes/domain/contract";
import type { FieldProps } from "../../components/detail-fields";
import { TimeCell } from "../../components/time-cell";
import { formatMoney } from "../../lib/domain-format";

export const MoneyLines = ({
	lines,
	testId,
}: {
	lines: ReadonlyArray<MoneyLine>;
	testId?: string;
}): ReactElement | null => {
	if (lines.length === 0) return null;
	return (
		<span
			data-testid={testId}
			style={{
				display: "inline-flex",
				flexDirection: "column",
				gap: "0.15rem",
			}}
		>
			{lines.map((line) => (
				<span key={line.currency} data-currency={line.currency} translate="no">
					{formatMoney(line.amount, line.currency)}
				</span>
			))}
		</span>
	);
};

export const summaryFacts = (
	summary: CustomerDetailSummary,
	subscriptionCount: number,
): ReadonlyArray<FieldProps & { key: string }> => {
	const { totalPaid, amountOwed, activeSubscriptions, lastPayment } = summary;
	return [
		{
			key: "total-paid",
			label: "Total paid",
			value: <MoneyLines lines={totalPaid} testId="summary-total-paid" />,
		},
		{
			key: "amount-owed",
			label: "Amount owed",
			value: <MoneyLines lines={amountOwed} testId="summary-amount-owed" />,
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
