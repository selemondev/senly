import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import { RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import type { MrrReportPeriod } from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { DomainEmpty } from "../../components/domain-list-table";
import { RelatedCard } from "../../components/related-cards";
import { formatMoney } from "../../lib/domain-format";
import { useMrrReport, useRevenueReport } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";

type VatBasis = "both" | "cash" | "accrual";

const BASIS_ITEMS: Record<VatBasis, string> = {
	both: "Cash & accrual",
	cash: "Cash basis",
	accrual: "Accrual basis",
};

const isVatBasis = (value: unknown): value is VatBasis =>
	value === "both" || value === "cash" || value === "accrual";

type VatRow = {
	id: string;
	period: string;
	currency: string;
	vatDueCash: number;
	vatDueAccrual: number;
	netRevenue: number;
};

export type MrrCurrencyGroup = {
	currency: string;
	periods: MrrReportPeriod[];
};

const periodLabel = (periodStart: string): string =>
	periodStart.length >= 7 ? periodStart.slice(0, 7) : periodStart;

export const groupMrrByCurrency = (
	periods: ReadonlyArray<MrrReportPeriod>,
): MrrCurrencyGroup[] => {
	const byCurrency = new Map<string, MrrReportPeriod[]>();
	for (const entry of periods) {
		const bucket = byCurrency.get(entry.currency);
		if (bucket === undefined) {
			byCurrency.set(entry.currency, [entry]);
		} else {
			bucket.push(entry);
		}
	}
	return [...byCurrency.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([currency, items]) => ({
			currency,
			periods: [...items].sort((a, b) =>
				a.periodStart.localeCompare(b.periodStart),
			),
		}));
};

export const MrrCurrencyCard = ({
	group,
}: {
	group: MrrCurrencyGroup;
}): ReactElement => {
	const latest = group.periods[group.periods.length - 1] ?? null;
	return (
		<Card
			className="domain-card"
			data-testid={`mrr-card-${group.currency}`}
			data-currency={group.currency}
		>
			<div className="domain-related__head">
				<h3 className="domain-card__title">
					MRR
					<Badge variant="secondary" translate="no">
						{group.currency}
					</Badge>
				</h3>
				{latest === null ? null : (
					<span className="domain-cell--muted" translate="no">
						{periodLabel(latest.periodStart)}
					</span>
				)}
			</div>
			{latest === null ? (
				<p className="domain-related__empty">
					No MRR recorded for {group.currency} in this range.
				</p>
			) : (
				<div className="domain-stack">
					<p
						className="domain-list__title"
						data-testid={`mrr-amount-${group.currency}`}
						translate="no"
					>
						{formatMoney(latest.mrr, group.currency)}
					</p>
					<p className="domain-cell--muted">
						{`${latest.activeCustomers} active ${latest.activeCustomers === 1 ? "customer" : "customers"}`}
					</p>
				</div>
			)}
		</Card>
	);
};

export const ReportsPage = (): ReactElement => {
	const client = useDomainClient();
	const [basis, setBasis] = useState<VatBasis>("both");
	const query = useMemo(() => ({ interval: "month" as const }), []);
	const mrr = useMrrReport(client, query);
	const revenue = useRevenueReport(client, query);

	const { refresh, refreshing } = useRefresh(async () => {
		await Promise.all([mrr.refetch(), revenue.refetch()]);
	});

	const mrrGroups = useMemo<MrrCurrencyGroup[]>(
		() => groupMrrByCurrency(mrr.data?.data ?? []),
		[mrr.data],
	);

	const vatRows = useMemo<VatRow[]>(() => {
		const entries = revenue.data?.data ?? [];
		const rows: VatRow[] = entries.map((entry) => ({
			id: `${entry.currency}:${entry.periodStart}`,
			period: periodLabel(entry.periodStart),
			currency: entry.currency,
			vatDueCash: entry.vatDueCash,
			vatDueAccrual: entry.vatDueAccrual,
			netRevenue: entry.netRevenue,
		}));
		return rows.sort(
			(a, b) =>
				b.period.localeCompare(a.period) ||
				a.currency.localeCompare(b.currency),
		);
	}, [revenue.data]);

	const vatColumns = useMemo<ReadonlyArray<DomainColumn<VatRow>>>(() => {
		const cols: DomainColumn<VatRow>[] = [
			{
				id: "period",
				header: "Period",
				kind: "id",
				priority: 1,
				cell: (row) => <span translate="no">{row.period}</span>,
			},
			{
				id: "currency",
				header: "Currency",
				kind: "id",
				priority: 1,
				cell: (row) => <span translate="no">{row.currency}</span>,
			},
		];
		if (basis === "both" || basis === "cash") {
			cols.push({
				id: "vatCash",
				header: "VAT due (cash)",
				kind: "money",
				priority: 1,
				cell: (row) => formatMoney(row.vatDueCash, row.currency),
			});
		}
		if (basis === "both" || basis === "accrual") {
			cols.push({
				id: "vatAccrual",
				header: "VAT due (accrual)",
				kind: "money",
				priority: 1,
				cell: (row) => formatMoney(row.vatDueAccrual, row.currency),
			});
		}
		cols.push({
			id: "netRevenue",
			header: "Net revenue",
			kind: "money",
			priority: 2,
			cell: (row) => formatMoney(row.netRevenue, row.currency),
		});
		return cols;
	}, [basis]);

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Reports</h1>
				</div>
				<div className="domain-list__tools">
					<Select
						items={BASIS_ITEMS}
						value={basis}
						onValueChange={(next) => {
							if (isVatBasis(next)) setBasis(next);
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter VAT basis"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="both">{BASIS_ITEMS.both}</SelectItem>
							<SelectItem value="cash">{BASIS_ITEMS.cash}</SelectItem>
							<SelectItem value="accrual">{BASIS_ITEMS.accrual}</SelectItem>
						</SelectContent>
					</Select>
					<Button
						variant="ghost"
						size="icon"
						aria-label="Refresh reports"
						pending={refreshing}
						onClick={refresh}
					>
						<RefreshCw aria-hidden="true" />
					</Button>
				</div>
			</div>

			<section
				aria-labelledby="reports-mrr-heading"
				className="domain-stack"
				data-pending={mrr.isPending || undefined}
			>
				<h2 id="reports-mrr-heading" className="domain-card__title">
					Monthly recurring revenue
				</h2>
				{mrr.error !== null ? (
					<DomainErrorPanel
						error={mrr.error}
						showBack={false}
						onRetry={() => void mrr.refetch()}
					/>
				) : mrr.data === undefined ? (
					<Card className="domain-card" aria-busy="true">
						<div className="domain-skeleton-rows" aria-hidden="true">
							<Skeleton className="domain-line domain-line--row" />
						</div>
					</Card>
				) : mrrGroups.length === 0 ? (
					<DomainEmpty
						title="No MRR data yet"
						body="Active subscriptions produce one MRR card per currency."
					/>
				) : (
					<div
						className="domain-stack"
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(auto-fit, minmax(15rem, 1fr))",
							gap: "1rem",
						}}
					>
						{mrrGroups.map((group) => (
							<MrrCurrencyCard key={group.currency} group={group} />
						))}
					</div>
				)}
			</section>

			<section aria-labelledby="reports-vat-heading" className="domain-stack">
				<h2 id="reports-vat-heading" className="domain-card__title">
					VAT due
				</h2>
				{revenue.error !== null ? (
					<DomainErrorPanel
						error={revenue.error}
						showBack={false}
						onRetry={() => void revenue.refetch()}
					/>
				) : revenue.data === undefined ? (
					<Card className="domain-card" aria-busy="true">
						<div className="domain-skeleton-rows" aria-hidden="true">
							<Skeleton className="domain-line domain-line--row" />
							<Skeleton className="domain-line domain-line--row" />
						</div>
					</Card>
				) : (
					<RelatedCard
						title="VAT due by period, currency, and basis"
						columns={vatColumns}
						rows={vatRows}
						empty="No VAT activity recorded for this range."
						busy={revenue.isFetching}
					/>
				)}
			</section>
		</div>
	);
};
