import { Card } from "@senly/ui/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";

import type { CustomerDetailSummary } from "../../../../src/lanes/domain/contract";
import { TimeCell } from "../../components/time-cell";
import { formatMoney } from "../../lib/domain-format";

const Stat = ({
	label,
	value,
	note,
	empty = false,
}: {
	label: string;
	value: ReactNode;
	note?: ReactNode;
	empty?: boolean;
}): ReactElement => (
	<div className="customer-summary__item">
		<dt className="customer-summary__label">{label}</dt>
		<dd
			className={
				empty
					? "customer-summary__value customer-summary__value--empty"
					: "customer-summary__value"
			}
		>
			{value}
		</dd>
		{note === undefined ? null : (
			<dd className="customer-summary__note">{note}</dd>
		)}
	</div>
);

export const CustomerSummaryStrip = ({
	summary,
	subscriptionCount,
}: {
	summary: CustomerDetailSummary;
	subscriptionCount: number;
}): ReactElement => {
	const { totalPaid, amountOwed, activeSubscriptions, lastPayment } = summary;
	return (
		<Card className="domain-card" aria-label="Customer summary">
			<dl className="customer-summary">
				<Stat
					label="Total paid"
					value={formatMoney(totalPaid.amount, totalPaid.currency)}
				/>
				<Stat
					label="Amount owed"
					value={formatMoney(amountOwed.amount, amountOwed.currency)}
					note={
						amountOwed.amount > 0
							? "Open invoices not yet paid"
							: "No open invoices"
					}
				/>
				<Stat
					label="Active subscriptions"
					value={activeSubscriptions}
					note={`of ${subscriptionCount} in total`}
				/>
				{lastPayment === null ? (
					<Stat
						label="Last payment"
						value="—"
						note="No completed payments yet"
						empty
					/>
				) : (
					<Stat
						label="Last payment"
						value={
							<Link
								to="/transactions/$id"
								params={{ id: lastPayment.transactionId }}
								className="domain-field__link"
								title={lastPayment.transactionId}
							>
								{formatMoney(lastPayment.amount, lastPayment.currency)}
							</Link>
						}
						note={<TimeCell iso={lastPayment.at} />}
					/>
				)}
			</dl>
		</Card>
	);
};
