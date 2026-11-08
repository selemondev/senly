import { Skeleton } from "@senly/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type {
	CustomerStateUsageLimit,
	CustomerUsageAlert,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import type { DomainClient } from "../../lib/domain-client";
import { shortId } from "../../lib/domain-format";
import { useCustomerState } from "../../lib/queries";
import { stateUnavailableNote } from "./customer-state-view";
import { DomainErrorPanel } from "./errors";

const TITLE = "Usage limits";

const EMPTY = "No usage limits";

const COUNT = new Intl.NumberFormat("en-US");

type UsageView =
	| { kind: "loading" }
	| { kind: "missing" }
	| { kind: "known"; limit: CustomerStateUsageLimit };

type UsageLimitRow = CustomerUsageAlert & { usage: UsageView };

const muted = <span className="domain-cell--muted">—</span>;

const unitsLabel = (units: number): string =>
	units === 1 ? "1 unit" : `${COUNT.format(units)} units`;

const AppliesToCell = ({ row }: { row: UsageLimitRow }): ReactElement => {
	if (row.meterId !== null) {
		return (
			<Link
				to="/meters/$id"
				params={{ id: row.meterId }}
				className="domain-field__link"
				title={`Open ${row.meterId}`}
			>
				{row.meterName ?? (
					<span className="domain-row-link__id" translate="no">
						{shortId(row.meterId)}
					</span>
				)}
			</Link>
		);
	}
	if (row.subscriptionItemId === null) return muted;
	const item = (
		<span className="domain-row-link__id" translate="no">
			{shortId(row.subscriptionItemId)}
		</span>
	);
	return row.subscriptionId === null ? (
		item
	) : (
		<Link
			to="/subscriptions/$id"
			params={{ id: row.subscriptionId }}
			className="domain-row-link"
			title={row.subscriptionItemId}
		>
			{item}
		</Link>
	);
};

const UsageCell = ({ usage }: { usage: UsageView }): ReactElement => {
	switch (usage.kind) {
		case "loading":
			return (
				<Skeleton
					className="domain-line domain-line--label"
					aria-hidden="true"
				/>
			);
		case "missing":
			return muted;
		case "known":
			return (
				<span className="customer-benefits__stack">
					<span>{unitsLabel(usage.limit.usage)}</span>
					<TimeCell
						iso={usage.limit.periodStart}
						format="date"
						prefix="Since"
					/>
				</span>
			);
	}
};

const COLUMNS: ReadonlyArray<DomainColumn<UsageLimitRow>> = [
	{
		id: "alert",
		header: "Usage alert",
		kind: "id",
		priority: 2,
		cell: (row) => (
			<span className="domain-row-link__id" translate="no" title={row.id}>
				{shortId(row.id)}
			</span>
		),
	},
	{
		id: "appliesTo",
		header: "Meter or item",
		kind: "text",
		priority: 1,
		cell: (row) => <AppliesToCell row={row} />,
	},
	{
		id: "limit",
		header: "Limit",
		kind: "text",
		priority: 1,
		cell: (row) => (row.limit === null ? muted : unitsLabel(row.limit)),
	},
	{
		id: "thresholds",
		header: "Thresholds",
		kind: "text",
		priority: 2,
		cell: (row) =>
			row.thresholds.length === 0
				? muted
				: row.thresholds
						.map((threshold) =>
							threshold.type === "PERCENT"
								? `${COUNT.format(threshold.value)}%`
								: unitsLabel(threshold.value),
						)
						.join(", "),
	},
	{
		id: "hardCap",
		header: "Hard cap",
		kind: "text",
		priority: 2,
		cell: (row) => (row.stopAtLimit ? "Yes" : "No"),
	},
	{
		id: "usage",
		header: "This period",
		kind: "text",
		priority: 1,
		cell: (row) => <UsageCell usage={row.usage} />,
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) =>
			row.usage.kind === "known" && row.usage.limit.blocked ? (
				<StatusBadge tone="negative">Blocked</StatusBadge>
			) : (
				muted
			),
	},
];

export const UsageLimitsCard = ({
	client,
	customerId,
	alerts,
	enabled,
}: {
	client: DomainClient;
	customerId: string;
	alerts: ReadonlyArray<CustomerUsageAlert>;
	enabled: boolean;
}): ReactElement => {
	const state = useCustomerState(client, customerId, enabled);
	const rows = useMemo<UsageLimitRow[]>(() => {
		const limits = new Map(
			(state.data?.usageLimits ?? []).map((limit) => [
				limit.usageAlertId,
				limit,
			]),
		);
		return alerts.map((alert) => {
			const limit = limits.get(alert.id);
			const usage: UsageView =
				limit !== undefined
					? { kind: "known", limit }
					: state.data === undefined && state.error === null
						? { kind: "loading" }
						: { kind: "missing" };
			return { ...alert, usage };
		});
	}, [alerts, state.data, state.error]);
	const note = state.error === null ? null : stateUnavailableNote(state.error);

	return (
		<RelatedCard
			title={TITLE}
			columns={COLUMNS}
			rows={rows}
			empty={EMPTY}
			busy={
				alerts.length > 0 && state.data === undefined && state.error === null
			}
			summary={alerts.length > 0 ? note : null}
			footer={
				alerts.length > 0 && state.error !== null && note === null ? (
					<DomainErrorPanel
						error={state.error}
						showBack={false}
						onRetry={() => void state.refetch()}
					/>
				) : null
			}
		/>
	);
};
