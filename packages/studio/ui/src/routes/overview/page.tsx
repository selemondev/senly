import { Card } from "@senly/ui/react/card";
import { Skeleton } from "@senly/ui/react/skeleton";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import {
	OVERVIEW_SCAN_CAP,
	PENDING_PAYOUT_STATUSES,
	UNFINISHED_PAYMENT_INTENT_STATUSES,
} from "../../../../src/lanes/domain/contract";
import type {
	OverviewMoney,
	OverviewMoneyTotal,
	OverviewStuck,
	OverviewStuckKind,
} from "../../../../src/lanes/domain/contract";
import { EmptyCell, MoneyCell } from "../../components/cells";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedTable } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { formatMoney } from "../../lib/domain-format";
import { useOverviewMoney } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { initialInvoicesSearch } from "../invoices/search";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import { initialPayoutsSearch } from "../payouts/search";
import { initialReceiptsSearch } from "../receipts/search";

import "../domain.css";
import "./overview.css";

const COUNT = new Intl.NumberFormat("en-US");

const STUCK_LABELS: Record<OverviewStuckKind, string> = {
	unfinished_payment_intents: "Payment intents unfinished after 1 hour",
	payment_intents_to_reconcile: "Payment intents that need reconciliation",
	unmatched_receipts: "Unmatched receipts",
	pending_payouts: "Payouts pending after 1 hour",
	failed_payouts: "Failed payouts",
	past_due_invoices: "Past-due invoices",
};

const StuckLink = ({
	kind,
	stuckBefore,
}: {
	kind: OverviewStuckKind;
	stuckBefore: string;
}): ReactElement => {
	const label = STUCK_LABELS[kind];
	const className = "domain-field__link";
	switch (kind) {
		case "unfinished_payment_intents":
			return (
				<Link
					to="/payment-intents"
					search={{
						...initialPaymentIntentsSearch,
						status: [...UNFINISHED_PAYMENT_INTENT_STATUSES],
						created_before: stuckBefore,
					}}
					className={className}
				>
					{label}
				</Link>
			);
		case "payment_intents_to_reconcile":
			return (
				<Link
					to="/payment-intents"
					search={{ ...initialPaymentIntentsSearch, reconciliation: true }}
					className={className}
				>
					{label}
				</Link>
			);
		case "unmatched_receipts":
			return (
				<Link
					to="/receipts"
					search={{ ...initialReceiptsSearch, match: ["unmatched"] }}
					className={className}
				>
					{label}
				</Link>
			);
		case "pending_payouts":
			return (
				<Link
					to="/payouts"
					search={{
						...initialPayoutsSearch,
						status: [...PENDING_PAYOUT_STATUSES],
						created_before: stuckBefore,
					}}
					className={className}
				>
					{label}
				</Link>
			);
		case "failed_payouts":
			return (
				<Link
					to="/payouts"
					search={{ ...initialPayoutsSearch, status: ["FAILED"] }}
					className={className}
				>
					{label}
				</Link>
			);
		case "past_due_invoices":
			return (
				<Link
					to="/invoices"
					search={{ ...initialInvoicesSearch, status: ["PAST_DUE"] }}
					className={className}
				>
					{label}
				</Link>
			);
	}
};

type StuckRow = OverviewStuck & { id: string; stuckBefore: string };

const STUCK_COLUMNS: ReadonlyArray<DomainColumn<StuckRow>> = [
	{
		id: "kind",
		header: "Category",
		kind: "text",
		priority: 1,
		className: "overview__stuck-kind",
		cell: (row) => <StuckLink kind={row.kind} stuckBefore={row.stuckBefore} />,
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (row) =>
			row.totals.length === 0 ? (
				<EmptyCell />
			) : (
				<span className="overview__amounts">
					{row.totals.map((total) => (
						<MoneyCell
							key={total.currency}
							amount={total.amount}
							currency={total.currency}
						/>
					))}
				</span>
			),
	},
	{
		id: "count",
		header: "Count",
		kind: "count",
		priority: 1,
		cell: (row) =>
			row.count === 0 ? (
				<span className="overview__none">None</span>
			) : (
				<StatusBadge tone="warning">
					{row.capped
						? `${COUNT.format(OVERVIEW_SCAN_CAP)}+`
						: COUNT.format(row.count)}
				</StatusBadge>
			),
	},
];

const plural = (count: number, one: string, many: string): string =>
	count === 1 ? `1 ${one}` : `${COUNT.format(count)} ${many}`;

const Figure = ({
	label,
	total,
	context,
}: {
	label: string;
	total: OverviewMoneyTotal;
	context: string;
}): ReactElement => (
	<div className="overview__figure" data-currency={total.currency}>
		<dt className="overview__figure-label">{label}</dt>
		<dd className="overview__figure-value" translate="no">
			{formatMoney(total.amount, total.currency)}
		</dd>
		<dd className="overview__figure-context">{context}</dd>
	</div>
);

const FigureSkeleton = (): ReactElement => (
	<div className="overview__figure">
		<dt>
			<Skeleton className="overview__skeleton-label" />
		</dt>
		<dd className="overview__figure-value">
			<Skeleton className="overview__skeleton-value" />
		</dd>
		<dd className="overview__figure-context">
			<Skeleton className="overview__skeleton-label" />
		</dd>
	</div>
);

const MoneyIn = ({
	money,
}: {
	money: OverviewMoney | undefined;
}): ReactElement => {
	const empty =
		money !== undefined &&
		money.received.length === 0 &&
		money.refunded.length === 0;
	return (
		<Card
			className="domain-card"
			aria-labelledby="overview-money-in"
			aria-busy={money === undefined}
			role="region"
		>
			<div className="overview__card-head">
				<h2 id="overview-money-in" className="domain-card__title">
					Money in
				</h2>
				<p className="overview__window">Last 30 days</p>
			</div>
			{money === undefined ? (
				<dl className="overview__figures">
					<FigureSkeleton />
					<FigureSkeleton />
				</dl>
			) : empty ? (
				<p className="domain-related__empty">
					No payments succeeded in the last 30 days.
				</p>
			) : (
				<dl className="overview__figures">
					{money.received.map((total) => (
						<Figure
							key={`received-${total.currency}`}
							label="Received"
							total={total}
							context={plural(total.count, "payment", "payments")}
						/>
					))}
					{money.refunded.map((total) => (
						<Figure
							key={`refunded-${total.currency}`}
							label="Refunded"
							total={total}
							context={plural(total.count, "refund", "refunds")}
						/>
					))}
				</dl>
			)}
		</Card>
	);
};

const MoneyStuck = ({
	money,
}: {
	money: OverviewMoney | undefined;
}): ReactElement => (
	<Card
		className="domain-card"
		aria-labelledby="overview-money-stuck"
		aria-busy={money === undefined}
		role="region"
	>
		<div className="overview__card-head">
			<h2 id="overview-money-stuck" className="domain-card__title">
				Money stuck
			</h2>
		</div>
		{money === undefined ? (
			<Skeleton className="overview__skeleton-table" />
		) : (
			<RelatedTable
				label="Money stuck"
				columns={STUCK_COLUMNS}
				rows={money.stuck.map((row) => ({
					...row,
					id: row.kind,
					stuckBefore: money.stuckBefore,
				}))}
			/>
		)}
	</Card>
);

export const OverviewPage = (): ReactElement => {
	const client = useDomainClient();
	const query = useOverviewMoney(client);
	const money = query.data;

	return (
		<div className="overview">
			<h1 className="domain-list__title">Overview</h1>
			{query.error !== null && money === undefined ? (
				<DomainErrorPanel
					error={query.error}
					showBack={false}
					onRetry={() => {
						void query.refetch();
					}}
				/>
			) : (
				<>
					<MoneyIn money={money} />
					<MoneyStuck money={money} />
				</>
			)}
		</div>
	);
};
