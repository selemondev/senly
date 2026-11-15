import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type {
	CustomerStateUsageLimit,
	CustomerUsageAlert,
} from "../../../../src/lanes/domain/contract";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import type { DomainClient } from "../../lib/domain-client";
import { shortId } from "../../lib/domain-format";
import { useCustomerState } from "../../lib/queries";
import { stateUnavailableNote } from "./customer-state-view";
import { DomainErrorPanel } from "./errors";

const TITLE = "Usage limits";

const EMPTY =
	"No usage limits for this customer yet. Each limit appears here with its usage for the current period.";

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
	const loading =
		alerts.length > 0 && state.data === undefined && state.error === null;

	return (
		<Card className="domain-card" aria-busy={loading}>
			<div className="domain-related__head">
				<h2 className="domain-card__title">
					{TITLE}
					<Badge variant="secondary">{COUNT.format(alerts.length)}</Badge>
				</h2>
			</div>
			{alerts.length > 0 && note !== null ? (
				<p className="domain-related__summary">{note}</p>
			) : null}
			{rows.length === 0 ? (
				<p className="domain-related__empty">{EMPTY}</p>
			) : (
				<ul className="customer-limits" aria-label={TITLE}>
					{rows.map((row) => (
						<li className="customer-limits__item" key={row.id}>
							<span className="customer-limits__head" title={row.id}>
								<AppliesToCell row={row} />
								{row.usage.kind === "known" && row.usage.limit.blocked ? (
									<StatusBadge tone="negative">Blocked</StatusBadge>
								) : null}
							</span>
							<dl className="customer-limits__facts">
								<div className="customer-limits__fact">
									<dt>Limit</dt>
									<dd>{row.limit === null ? muted : unitsLabel(row.limit)}</dd>
								</div>
								<div className="customer-limits__fact">
									<dt>This period</dt>
									<dd>
										<UsageCell usage={row.usage} />
									</dd>
								</div>
								<div className="customer-limits__fact">
									<dt>Alerts at</dt>
									<dd>
										{row.thresholds.length === 0
											? muted
											: row.thresholds
													.map((threshold) =>
														threshold.type === "PERCENT"
															? `${COUNT.format(threshold.value)}%`
															: unitsLabel(threshold.value),
													)
													.join(", ")}
									</dd>
								</div>
								<div className="customer-limits__fact">
									<dt>Hard cap</dt>
									<dd>{row.stopAtLimit ? "Yes" : "No"}</dd>
								</div>
							</dl>
						</li>
					))}
				</ul>
			)}
			{alerts.length > 0 && state.error !== null && note === null ? (
				<DomainErrorPanel
					error={state.error}
					showBack={false}
					onRetry={() => void state.refetch()}
				/>
			) : null}
		</Card>
	);
};
